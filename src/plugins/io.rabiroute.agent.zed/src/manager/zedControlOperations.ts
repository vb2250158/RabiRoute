import type { ApiOperationDefinition, ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { createAgentProviderControlOperationContract as contract } from "@rabiroute/host-api/shared/agentProviderControlContract";

const json = (schema: Record<string, unknown>) => ({ mediaType: "application/json", schema });
const failure = {
  type: "object",
  additionalProperties: false,
  required: ["ok"],
  properties: { ok: { const: false }, error: { type: "string" } }
} as const;
const success = { type: "object", additionalProperties: true } as const;

export type ZedControlOperationsContext = Readonly<{
  getZedStatus(): Promise<Record<string, unknown>>;
  openZed(request: Readonly<{ executable?: string; workspace?: string }>): Record<string, unknown> | Promise<Record<string, unknown>>;
}>;

/**
 * Two read/act contracts for the manual-handoff adapter. Neither can deliver a message:
 * `status` only stats documented local paths and reads the `agent_servers` entry names
 * from settings.json, and `open` only launches the user's own editor. There is no
 * prompt, thread or turn endpoint to publish, because Zed is the ACP client and starts
 * agents itself.
 */
export function createZedControlOperations(context: ZedControlOperationsContext): readonly ApiOperationDefinition[] {
  return [
    {
      contract: contract(
        "manager.agent.zed.status",
        "GET",
        "/api/agent/zed-status",
        "Read Zed CLI/editor discovery, documented config and data paths, local database counts, configured agent_servers entry names and the manual-handoff capabilities without installing, signing in or opening the editor.",
        { "200": json(success), "500": json(failure) },
        {
          mode: "read",
          description: "Stats the documented Zed install, `%APPDATA%\\Zed` settings and `%LOCALAPPDATA%\\Zed` data paths, counts local SQLite databases and registry-downloaded ACP agents, and reports capabilities. It never launches the editor, writes configuration, reads thread content or returns agent_servers commands or environment blocks."
        },
        {
          strategy: "repeatable-read",
          description: "Read the same native status again. A discovered CLI, a configured agent_servers entry or an existing history database does not prove that a prompt was delivered or that an Agent Panel thread ran."
        }
      ),
      handler: async (input): Promise<ApiOperationResult> => {
        try {
          input.signal?.throwIfAborted();
          return { status: 200, body: await context.getZedStatus() };
        } catch (error) {
          return { status: 500, body: { ok: false, error: error instanceof Error ? error.message : String(error) } };
        }
      }
    },
    {
      contract: contract(
        "manager.agent.zed.open",
        "POST",
        "/api/agent/zed-open",
        "Open the user's Zed editor, optionally on a workspace folder. This is a handoff target only and never injects a prompt or claims an Agent Panel thread.",
        { "200": json(success), "500": json(failure) },
        {
          mode: "open-external-app",
          description: "Launches the configured or discovered zed CLI with an optional existing workspace directory, or starts the GUI binary without arguments, falling back to the platform app launcher. No prompt, thread or configuration is handed to the editor."
        },
        {
          strategy: "inspect-external-app-no-replay",
          description: "Zed belongs to the user and may already be running; opening it again only focuses or starts it. There is no delivery idempotency key because no message crosses this boundary."
        },
        true
      ),
      handler: async (input): Promise<ApiOperationResult> => {
        try {
          input.signal?.throwIfAborted();
          const body = (input.body ?? {}) as { executable?: unknown; workspace?: unknown };
          const executable = typeof body.executable === "string" ? body.executable : undefined;
          const workspace = typeof body.workspace === "string" ? body.workspace : undefined;
          return {
            status: 200,
            body: await context.openZed({
              ...(executable ? { executable } : {}),
              ...(workspace ? { workspace } : {})
            })
          };
        } catch (error) {
          return { status: 500, body: { ok: false, error: error instanceof Error ? error.message : String(error) } };
        }
      }
    }
  ];
}

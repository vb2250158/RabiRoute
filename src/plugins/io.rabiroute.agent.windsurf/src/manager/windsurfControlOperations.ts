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

export type WindsurfControlOperationsContext = Readonly<{
  getWindsurfStatus(): Promise<Record<string, unknown>>;
  openWindsurf(request: Readonly<{ executable?: string; workspace?: string }>): Record<string, unknown> | Promise<Record<string, unknown>>;
}>;

/**
 * Two read/act contracts for the manual-handoff adapter. Neither can deliver a message:
 * `status` only stats documented local paths, and `open` only launches the user's own
 * editor. There is no prompt, session or turn endpoint to publish.
 */
export function createWindsurfControlOperations(context: WindsurfControlOperationsContext): readonly ApiOperationDefinition[] {
  return [
    {
      contract: contract(
        "manager.agent.windsurf.status",
        "GET",
        "/api/agent/windsurf-status",
        "Read Windsurf editor discovery, documented configuration paths, Cascade history counts and the manual-handoff capabilities without installing, logging in or opening the editor.",
        { "200": json(success), "500": json(failure) },
        {
          mode: "read",
          description: "Stats the documented Windsurf install and `~/.codeium/windsurf` paths, counts local Cascade history and hook transcript entries, and reports capabilities. It never launches the editor, writes configuration or reads conversation content."
        },
        {
          strategy: "repeatable-read",
          description: "Read the same native status again. A discovered executable or an existing history folder does not prove that a prompt was delivered or that Cascade ran."
        }
      ),
      handler: async (input): Promise<ApiOperationResult> => {
        try {
          input.signal?.throwIfAborted();
          return { status: 200, body: await context.getWindsurfStatus() };
        } catch (error) {
          return { status: 500, body: { ok: false, error: error instanceof Error ? error.message : String(error) } };
        }
      }
    },
    {
      contract: contract(
        "manager.agent.windsurf.open",
        "POST",
        "/api/agent/windsurf-open",
        "Open the user's Windsurf editor, optionally on a workspace folder. This is a handoff target only and never injects a prompt or claims a Cascade session.",
        { "200": json(success), "500": json(failure) },
        {
          mode: "open-external-app",
          description: "Launches the configured or discovered Windsurf executable with an optional existing workspace directory, falling back to the platform app launcher. No prompt, session or configuration is handed to the editor."
        },
        {
          strategy: "inspect-external-app-no-replay",
          description: "Windsurf belongs to the user and may already be running; opening it again only focuses or starts it. There is no delivery idempotency key because no message crosses this boundary."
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
            body: await context.openWindsurf({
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

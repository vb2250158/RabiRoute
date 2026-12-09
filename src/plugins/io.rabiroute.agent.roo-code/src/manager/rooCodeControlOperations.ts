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

export type RooCodeControlOperationsContext = Readonly<{
  getRooCodeStatus(): Promise<Record<string, unknown>>;
  openRooCodeIde(request: Readonly<{ executable?: string; workspace?: string }>): Record<string, unknown> | Promise<Record<string, unknown>>;
}>;

/**
 * Two contracts for the CLI-owned adapter. Neither can deliver a message: `status` only
 * reads documented local paths, and `open-ide` only launches the user's own editor.
 * There is no prompt or session endpoint to publish here — delivery happens through the
 * Agent adapter path, and session listing is workspace-scoped inside the scan.
 */
export function createRooCodeControlOperations(context: RooCodeControlOperationsContext): readonly ApiOperationDefinition[] {
  return [
    {
      contract: contract(
        "manager.agent.rooCode.status",
        "GET",
        "/api/agent/roo-code-status",
        "Read Roo Code CLI discovery (with identity confirmation), provider credential state, documented data paths, extension task counts and capabilities without installing, logging in or executing a prompt.",
        { "200": json(success), "500": json(failure) },
        {
          mode: "read",
          description:
            "Runs `roo --version` and `roo --help` to confirm the binary is Roo Code (a same-named foreign `roo` is rejected), stats `~/.roo`, `~/.roo/cli` and the editor global-storage task trees, and reports capabilities. It never installs, logs in, opens a TUI or starts a prompt."
        },
        {
          strategy: "repeatable-read",
          description:
            "Read the same native status again. A discovered executable or an existing API key environment variable does not prove that a prompt executed successfully, and sessions are only listable per workspace."
        }
      ),
      handler: async (input): Promise<ApiOperationResult> => {
        try {
          input.signal?.throwIfAborted();
          return { status: 200, body: await context.getRooCodeStatus() };
        } catch (error) {
          return { status: 500, body: { ok: false, error: String(error) } };
        }
      }
    },
    {
      contract: contract(
        "manager.agent.rooCode.open-ide",
        "POST",
        "/api/agent/roo-code-open-ide",
        "Open the editor that hosts the Roo Code extension. This is a view entry only and never injects a message, creates a task or claims a CLI session.",
        { "200": json(success), "500": json(failure) },
        {
          mode: "open-external-app",
          description:
            "Launches the detected editor executable with an optional existing workspace folder. No prompt, task, file or configuration is handed to the IDE; extension tasks and CLI tasks are different stores."
        },
        {
          strategy: "inspect-external-app-no-replay",
          description:
            "The editor is owned by the user and may already be running; opening it again only focuses or starts the app. There is no delivery idempotency key because no message crosses this boundary."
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
            body: await context.openRooCodeIde({
              ...(executable ? { executable } : {}),
              ...(workspace ? { workspace } : {})
            })
          };
        } catch (error) {
          return { status: 500, body: { ok: false, error: String(error) } };
        }
      }
    }
  ];
}

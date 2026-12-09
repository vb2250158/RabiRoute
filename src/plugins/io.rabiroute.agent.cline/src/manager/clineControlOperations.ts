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

export type ClineControlOperationsContext = Readonly<{
  getClineStatus(): Promise<Record<string, unknown>>;
  openClineIde(request: Readonly<{ executable?: string; folder?: string }>): Record<string, unknown> | Promise<Record<string, unknown>>;
}>;

export function createClineControlOperations(context: ClineControlOperationsContext): readonly ApiOperationDefinition[] {
  return [
    {
      contract: contract(
        "manager.agent.cline.status",
        "GET",
        "/api/agent/cline-status",
        "Read Cline CLI/extension discovery, credentials file state, data paths and saved sessions without installing, logging in or executing a prompt.",
        { "200": json(success), "500": json(failure) },
        {
          mode: "read",
          description:
            "Reads the `cline` executable, `cline -V`, the VS Code extension folders, `settings/providers.json` and `cline history --json`; it never installs, logs in, opens a TUI or starts a prompt."
        },
        {
          strategy: "repeatable-read",
          description:
            "Read the same native status again. A discovered executable or a configured provider file does not prove that a prompt executed successfully."
        }
      ),
      handler: async (input): Promise<ApiOperationResult> => {
        try {
          input.signal?.throwIfAborted();
          return { status: 200, body: await context.getClineStatus() };
        } catch (error) {
          return { status: 500, body: { ok: false, error: String(error) } };
        }
      }
    },
    {
      contract: contract(
        "manager.agent.cline.open-ide",
        "POST",
        "/api/agent/cline-open-ide",
        "Open the editor that hosts the Cline extension. This is a view entry only and never injects a message or claims a session.",
        { "200": json(success), "500": json(failure) },
        {
          mode: "open-external-app",
          description:
            "Launches the detected editor executable with an optional folder. No prompt, session, file or configuration is handed to the IDE; extension tasks and CLI sessions are different stores."
        },
        {
          strategy: "inspect-external-app-no-replay",
          description:
            "The editor is owned by the user and may already be running; opening it again only focuses or starts the app. There is no idempotency key and nothing to replay for delivery."
        },
        true
      ),
      handler: async (input): Promise<ApiOperationResult> => {
        try {
          input.signal?.throwIfAborted();
          const body = (input.body ?? {}) as { executable?: unknown; folder?: unknown };
          const executable = typeof body.executable === "string" ? body.executable : undefined;
          const folder = typeof body.folder === "string" ? body.folder : undefined;
          return {
            status: 200,
            body: await context.openClineIde({
              ...(executable ? { executable } : {}),
              ...(folder ? { folder } : {})
            })
          };
        } catch (error) {
          return { status: 500, body: { ok: false, error: String(error) } };
        }
      }
    }
  ];
}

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

export type KiloControlOperationsContext = Readonly<{
  getKiloStatus(): Promise<Record<string, unknown>>;
  openKiloIde(request: Readonly<{ executable?: string; folder?: string }>): Record<string, unknown> | Promise<Record<string, unknown>>;
}>;

export function createKiloControlOperations(context: KiloControlOperationsContext): readonly ApiOperationDefinition[] {
  return [
    {
      contract: contract(
        "manager.agent.kilo-code.status",
        "GET",
        "/api/agent/kilo-status",
        "Read Kilo Code CLI/extension discovery, provider credential file state, storage paths and saved sessions without installing, logging in or executing a prompt.",
        { "200": json(success), "500": json(failure) },
        {
          mode: "read",
          description:
            "Reads the `kilo` / `kilocode` executable, `kilo --version`, the editor extension folders, `auth.json` provider keys and `kilo session list --format json --all`; it never installs, logs in, opens a TUI or starts a prompt."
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
          return { status: 200, body: await context.getKiloStatus() };
        } catch (error) {
          return { status: 500, body: { ok: false, error: String(error) } };
        }
      }
    },
    {
      contract: contract(
        "manager.agent.kilo-code.open-ide",
        "POST",
        "/api/agent/kilo-open-ide",
        "Open the editor that hosts the Kilo Code extension. This is a view entry only and never injects a message or claims a session.",
        { "200": json(success), "500": json(failure) },
        {
          mode: "open-external-app",
          description:
            "Launches the detected editor executable with an optional folder. No prompt, session, file or configuration is handed to the IDE; the IDE shares the CLI session store but is not the live owner of a `kilo run` turn."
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
            body: await context.openKiloIde({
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

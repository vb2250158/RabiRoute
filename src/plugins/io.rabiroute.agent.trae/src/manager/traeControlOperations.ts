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

export type TraeControlOperationsContext = Readonly<{
  getTraeStatus(): Promise<Record<string, unknown>>;
  openTraeIde(request: Readonly<{ executable?: string }>): Record<string, unknown> | Promise<Record<string, unknown>>;
}>;

export function createTraeControlOperations(context: TraeControlOperationsContext): readonly ApiOperationDefinition[] {
  return [
    {
      contract: contract(
        "manager.agent.trae.status",
        "GET",
        "/api/agent/trae-status",
        "Read TraeCode CLI install, version, login and Trae IDE discovery without installing, logging in or executing a prompt.",
        { "200": json(success), "500": json(failure) },
        { mode: "read", description: "Reads local CLI/IDE presence, the installer-owned version file, `traecli login status` and `~/.trae/traecli.toml`; it never installs, logs in, opens a TUI or starts a prompt." },
        { strategy: "repeatable-read", description: "Read the same native status again. A discovered executable or a saved token does not prove that a prompt was executed." }
      ),
      handler: async (input): Promise<ApiOperationResult> => {
        try {
          input.signal?.throwIfAborted();
          return { status: 200, body: await context.getTraeStatus() };
        } catch (error) {
          return { status: 500, body: { ok: false, error: String(error) } };
        }
      }
    },
    {
      contract: contract(
        "manager.agent.trae.open-ide",
        "POST",
        "/api/agent/trae-open-ide",
        "Open the user's Trae IDE. This is a view entry only and never injects a message or claims a session.",
        { "200": json(success), "500": json(failure) },
        { mode: "open-external-app", description: "Launches the Trae IDE executable or its shell:AppsFolder entry with no arguments. No prompt, session, file or configuration is handed to the IDE." },
        { strategy: "inspect-external-app-no-replay", description: "The IDE is owned by the user and may already be running; opening it again only focuses or starts the app. There is no idempotency key and nothing to replay for delivery." },
        true
      ),
      handler: async (input): Promise<ApiOperationResult> => {
        try {
          input.signal?.throwIfAborted();
          const body = (input.body ?? {}) as { executable?: unknown };
          const executable = typeof body.executable === "string" ? body.executable : undefined;
          return { status: 200, body: await context.openTraeIde(executable ? { executable } : {}) };
        } catch (error) {
          return { status: 500, body: { ok: false, error: String(error) } };
        }
      }
    }
  ];
}

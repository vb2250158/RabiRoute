import type { ApiOperationDefinition, ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { createAgentProviderControlOperationContract as contract } from "@rabiroute/host-api/shared/agentProviderControlContract";
import { AIDER_INSTALL_DOC_URL, AIDER_KEYS_DOC_URL } from "../aiderDiscovery.js";

const json = (schema: Record<string, unknown>) => ({ mediaType: "application/json", schema });
const failure = {
  type: "object",
  additionalProperties: false,
  required: ["ok"],
  properties: { ok: { const: false }, error: { type: "string" } }
} as const;
const success = { type: "object", additionalProperties: true } as const;

export type AiderControlOperationsContext = Readonly<{
  getAiderStatus(): Promise<Record<string, unknown>>;
}>;

export function createAiderControlOperations(context: AiderControlOperationsContext): readonly ApiOperationDefinition[] {
  return [
    {
      contract: contract(
        "manager.agent.aider.status",
        "GET",
        "/api/agent/aider-status",
        "Read aider install, launcher version, resolved model, credential presence, config files and project history evidence without installing or executing a prompt.",
        { "200": json(success), "500": json(failure) },
        {
          mode: "read",
          description: "Reads local launcher layout, `aider --version`, `.aider.conf.yml`, `.env` and `.aider.chat.history.md` evidence. It never installs aider, never writes user configuration and never starts a prompt."
        },
        {
          strategy: "repeatable-read",
          description: `Read the same native status again. A discovered launcher or a detected API-key variable does not prove that a prompt was executed; the first real delivery is what confirms the model and credentials. Install guidance: ${AIDER_INSTALL_DOC_URL}. Keys: ${AIDER_KEYS_DOC_URL}.`
        }
      ),
      handler: async (input): Promise<ApiOperationResult> => {
        try {
          input.signal?.throwIfAborted();
          return { status: 200, body: await context.getAiderStatus() };
        } catch (error) {
          return { status: 500, body: { ok: false, error: String(error) } };
        }
      }
    }
  ];
}

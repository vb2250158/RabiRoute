import type { ApiOperationDefinition, ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { createAgentProviderControlOperationContract as contract } from "@rabiroute/host-api/shared/agentProviderControlContract";
import { GOOSE_INSTALL_DOC_URL } from "../gooseContract.js";

const json = (schema: Record<string, unknown>) => ({ mediaType: "application/json", schema });
const failure = {
  type: "object",
  additionalProperties: false,
  required: ["ok"],
  properties: { ok: { const: false }, error: { type: "string" } }
} as const;

export type GooseControlOperationsContext = {
  getGooseStatus(): Promise<Record<string, unknown>>;
};

/**
 * One read-only control surface for goose.
 *
 * The adapter deliberately exposes no install action: goose is installed
 * outside RabiRoute (official script or desktop installer), and this package
 * must not modify the user's machine on its own. The card offers the official
 * command and documentation instead, which is enough for a user to act.
 */
export function createGooseControlOperations(context: GooseControlOperationsContext): readonly ApiOperationDefinition[] {
  return [
    {
      contract: contract(
        "manager.agent.goose.status",
        "GET",
        "/api/agent/goose-status",
        "Read goose executable discovery, configuration file, provider/model selection and the read-only session inventory without starting a model turn.",
        {
          "200": json({
            type: "object",
            additionalProperties: true,
            required: ["installed", "binPath", "configFile", "auth"],
            properties: {
              installed: { type: "boolean" },
              launchKind: { type: "string" },
              binPath: { type: "string" },
              version: { type: "string" },
              configFile: { type: "string" },
              configFileExists: { type: "boolean" },
              secretsFile: { type: "string" },
              dataDir: { type: "string" },
              sessionsDb: { type: "string" },
              sessionDbPresent: { type: "boolean" },
              sessionSource: { type: "string" },
              installCommand: { type: "string" },
              auth: { type: "object", additionalProperties: true },
              projectCount: { type: "integer", minimum: 0 },
              sessionCount: { type: "integer", minimum: 0 },
              warnings: { type: "array", items: { type: "string" } }
            }
          }),
          "500": json(failure)
        },
        {
          mode: "read",
          description: "Read native executable discovery, the existing goose configuration and the read-only session inventory; never installs packages, logs in, writes the database or executes prompts."
        },
        {
          strategy: "repeatable-read",
          description: `Read the same native status again. A discovered executable or a saved provider does not prove a new goose turn executed. Install goose from ${GOOSE_INSTALL_DOC_URL} and configure a provider with goose configure.`
        }
      ),
      handler: async (): Promise<ApiOperationResult> => {
        try {
          return { status: 200, body: await context.getGooseStatus() };
        } catch (error) {
          return { status: 500, body: { ok: false, error: error instanceof Error ? error.message : String(error) } };
        }
      }
    }
  ];
}

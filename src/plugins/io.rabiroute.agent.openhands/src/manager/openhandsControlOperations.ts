import type { ApiOperationDefinition, ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { createAgentProviderControlOperationContract as contract } from "@rabiroute/host-api/shared/agentProviderControlContract";
import { OPENHANDS_DOC_URL, OPENHANDS_SERVER_DOC_URL } from "../openhandsContract.js";

const json = (schema: Record<string, unknown>) => ({ mediaType: "application/json", schema });
const failure = {
  type: "object",
  additionalProperties: false,
  required: ["ok"],
  properties: { ok: { const: false }, error: { type: "string" } }
} as const;

export type OpenHandsControlOperationsContext = {
  getOpenHandsStatus(): Promise<Record<string, unknown>>;
  checkOpenHandsHealth(): Promise<Record<string, unknown>>;
};

export function createOpenHandsControlOperations(context: OpenHandsControlOperationsContext): readonly ApiOperationDefinition[] {
  return [
    {
      contract: contract(
        "manager.agent.openhands.status",
        "GET",
        "/api/agent/openhands-status",
        "Read the existing OpenHands launcher, state directory, service address and health without starting the service or sending a prompt.",
        {
          "200": json({
            type: "object",
            additionalProperties: true,
            required: ["installed", "baseUrl", "forms", "triState"],
            properties: {
              installed: { type: "boolean" },
              baseUrl: { type: "string" },
              forms: { type: "object", additionalProperties: true },
              triState: { type: "object", additionalProperties: true },
              endpoint: { type: "object", additionalProperties: true },
              hasCredential: { type: "boolean" },
              commands: { type: "object", additionalProperties: true },
              nodeSatisfies: { type: "boolean" },
              warnings: { type: "array", items: { type: "string" } }
            }
          }),
          "500": json(failure)
        },
        {
          mode: "read",
          description: "Read native PATH/state-directory discovery plus one Agent Server `/alive` probe; never installs, starts, logs in or executes prompts."
        },
        {
          strategy: "repeatable-read",
          description: `Read the same status again. A reachable port does not prove a delivery works; install guidance lives in ${OPENHANDS_DOC_URL} and the REST contract in ${OPENHANDS_SERVER_DOC_URL}.`
        }
      ),
      handler: async (): Promise<ApiOperationResult> => {
        try {
          return { status: 200, body: await context.getOpenHandsStatus() };
        } catch (error) {
          return { status: 500, body: { ok: false, error: error instanceof Error ? error.message : "OpenHands status is unavailable." } };
        }
      }
    },
    {
      contract: contract(
        "manager.agent.openhands.health",
        "POST",
        "/api/agent/openhands-health",
        "Probe the OpenHands Agent Server `/alive` endpoint once and report the actionable next step.",
        {
          "200": json({
            type: "object",
            additionalProperties: false,
            required: ["ok", "checkedAt", "baseUrl", "detail", "triState"],
            properties: {
              ok: { type: "boolean" },
              checkedAt: { type: "string" },
              baseUrl: { type: "string" },
              detail: { type: "string" },
              triState: { type: "object", additionalProperties: true }
            }
          }),
          "500": json(failure)
        },
        {
          mode: "read",
          description: "One explicit health probe. It does not list conversations, create a conversation, send a message or change service state."
        },
        {
          strategy: "inspect-service-no-replay",
          receiptPath: "/api/agent/openhands-status",
          description: "An unhealthy probe is not retried automatically. Start the service and probe again; a probe result is never treated as proof that a message was delivered."
        }
      ),
      handler: async (): Promise<ApiOperationResult> => {
        try {
          return { status: 200, body: await context.checkOpenHandsHealth() };
        } catch (error) {
          return { status: 500, body: { ok: false, error: error instanceof Error ? error.message : "OpenHands health is unavailable." } };
        }
      }
    }
  ];
}

import type { ApiOperationDefinition, ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { createAgentProviderControlOperationContract as contract } from "@rabiroute/host-api/shared/agentProviderControlContract";
import { IFLOW_CLI_INSTALL_COMMAND, IFLOW_DOC_URL, IFLOW_SITE_URL } from "../iflowCliContract.js";

const json = (schema: Record<string, unknown>) => ({ mediaType: "application/json", schema });
const failure = {
  type: "object",
  additionalProperties: false,
  required: ["ok"],
  properties: { ok: { const: false }, error: { type: "string" }, stderr: { type: "string" } }
} as const;

export type IflowControlOperationsContext = {
  installIflowCli(): Promise<{ stdout?: string; stderr?: string }>;
  getIflowStatus(): Promise<Record<string, unknown>>;
};

export function createIflowControlOperations(context: IflowControlOperationsContext): readonly ApiOperationDefinition[] {
  return [
    {
      contract: contract(
        "manager.agent.iflow.install",
        "POST",
        "/api/agent/iflow-install",
        `Install the existing global ${IFLOW_CLI_INSTALL_COMMAND} package through its native process owner.`,
        {
          "200": json({
            type: "object",
            additionalProperties: false,
            required: ["ok", "stdout", "stderr"],
            properties: { ok: { const: true }, stdout: { type: "string" }, stderr: { type: "string" } }
          }),
          "500": json(failure)
        },
        {
          mode: "global-package-install",
          description: "Run the native npm global installation once, with its existing 180-second process timeout; wait for actual process and stdio close before completing or retiring."
        },
        {
          strategy: "inspect-installation-no-replay",
          receiptPath: "/api/agent/iflow-status",
          description: "No idempotency key exists. Inspect the installed CLI status after timeout or failure before another explicit install request; do not automatically replay a global installation."
        },
        true
      ),
      handler: async input => {
        try {
          input.signal?.throwIfAborted();
          const { stdout = "", stderr = "" } = await context.installIflowCli();
          return { status: 200, body: { ok: true, stdout: stdout.trim(), stderr: stderr.trim() } };
        } catch (error) {
          const detail = error as { message?: string; stderr?: string };
          return {
            status: 500,
            body: {
              ok: false,
              ...(detail?.message === undefined ? {} : { error: detail.message }),
              ...(detail?.stderr === undefined ? {} : { stderr: detail.stderr })
            }
          };
        }
      }
    },
    {
      contract: contract(
        "manager.agent.iflow.status",
        "GET",
        "/api/agent/iflow-status",
        "Read the existing iFlow CLI executable discovery, cached credential state and project inventory without starting the CLI.",
        {
          "200": json({
            type: "object",
            additionalProperties: true,
            required: ["installed", "home", "auth"],
            properties: {
              installed: { type: "boolean" },
              launchKind: { type: "string" },
              executablePath: { type: "string" },
              home: { type: "string" },
              homeSource: { type: "string" },
              homeExists: { type: "boolean" },
              entries: { type: "array", items: { type: "string" } },
              auth: { type: "object", additionalProperties: true },
              projectCount: { type: "integer", minimum: 0 },
              warnings: { type: "array", items: { type: "string" } },
              unverified: { type: "array", items: { type: "string" } }
            }
          }),
          "500": json(failure)
        },
        {
          mode: "read",
          description: "Read native executable discovery, existing iFlow CLI credential files and project inventory; does not install packages, log in or execute prompts."
        },
        {
          strategy: "repeatable-read",
          description: `Read the same native status again. A discovered executable or saved credential does not prove a new Agent prompt was executed. Install with ${IFLOW_CLI_INSTALL_COMMAND}; see ${IFLOW_DOC_URL} and ${IFLOW_SITE_URL}.`
        }
      ),
      handler: async (): Promise<ApiOperationResult> => {
        try {
          return { status: 200, body: await context.getIflowStatus() };
        } catch (error) {
          return { status: 500, body: { ok: false, error: String(error) } };
        }
      }
    }
  ];
}

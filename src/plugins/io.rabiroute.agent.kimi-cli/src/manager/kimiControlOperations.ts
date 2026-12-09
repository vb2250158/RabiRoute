import type { ApiOperationDefinition, ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { createAgentProviderControlOperationContract as contract } from "@rabiroute/host-api/shared/agentProviderControlContract";
import { KIMI_CODE_DOC_URL, KIMI_CODE_INSTALL_COMMAND, KIMI_CODE_INSTALL_SCRIPT_PS1 } from "../kimiCliContract.js";

const json = (schema: Record<string, unknown>) => ({ mediaType: "application/json", schema });
const failure = {
  type: "object",
  additionalProperties: false,
  required: ["ok"],
  properties: { ok: { const: false }, error: { type: "string" }, stderr: { type: "string" } }
} as const;

export type KimiControlOperationsContext = {
  installKimiCli(): Promise<{ stdout?: string; stderr?: string }>;
  getKimiCliStatus(): Promise<Record<string, unknown>>;
};

export function createKimiControlOperations(context: KimiControlOperationsContext): readonly ApiOperationDefinition[] {
  return [
    {
      contract: contract(
        "manager.agent.kimi.install",
        "POST",
        "/api/agent/kimi-install",
        `Install the existing global ${KIMI_CODE_INSTALL_COMMAND} package through its native process owner.`,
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
          description: "Run the native npm global installation once, with its existing 240-second process timeout; wait for actual process and stdio close before completing or retiring."
        },
        {
          strategy: "inspect-installation-no-replay",
          receiptPath: "/api/agent/kimi-status",
          description: "No idempotency key exists. Inspect the installed CLI status after timeout or failure before another explicit install request; do not automatically replay a global installation."
        },
        true
      ),
      handler: async input => {
        try {
          input.signal?.throwIfAborted();
          const { stdout = "", stderr = "" } = await context.installKimiCli();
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
        "manager.agent.kimi.status",
        "GET",
        "/api/agent/kimi-status",
        "Read the existing Kimi Code CLI executable discovery, cached credential state and session inventory without starting the CLI.",
        {
          "200": json({
            type: "object",
            additionalProperties: true,
            required: ["installed", "kimiHome", "auth"],
            properties: {
              installed: { type: "boolean" },
              launchKind: { type: "string" },
              executablePath: { type: "string" },
              kimiHome: { type: "string" },
              auth: { type: "object", additionalProperties: true },
              projectCount: { type: "integer", minimum: 0 },
              sessionCount: { type: "integer", minimum: 0 },
              dataEntries: { type: "array", items: { type: "string" } },
              warnings: { type: "array", items: { type: "string" } }
            }
          }),
          "500": json(failure)
        },
        {
          mode: "read",
          description: "Read native executable discovery, existing Kimi Code credential files and session inventory; does not install packages, log in or execute prompts."
        },
        {
          strategy: "repeatable-read",
          description: `Read the same native status again. A discovered executable or saved credential does not prove a new Agent prompt was executed. Install with ${KIMI_CODE_INSTALL_COMMAND} or the official script (${KIMI_CODE_INSTALL_SCRIPT_PS1}); see ${KIMI_CODE_DOC_URL}.`
        }
      ),
      handler: async (): Promise<ApiOperationResult> => {
        try {
          return { status: 200, body: await context.getKimiCliStatus() };
        } catch (error) {
          return { status: 500, body: { ok: false, error: String(error) } };
        }
      }
    }
  ];
}

import type { ApiOperationDefinition, ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { createAgentProviderControlOperationContract as contract } from "@rabiroute/host-api/shared/agentProviderControlContract";
import { QWEN_CODE_DOC_URL, QWEN_CODE_INSTALL_COMMAND } from "../qwenCodeContract.js";

const json = (schema: Record<string, unknown>) => ({ mediaType: "application/json", schema });
const failure = {
  type: "object",
  additionalProperties: false,
  required: ["ok"],
  properties: { ok: { const: false }, error: { type: "string" }, stderr: { type: "string" } }
} as const;

export type QwenControlOperationsContext = {
  installQwenCode(): Promise<{ stdout?: string; stderr?: string }>;
  getQwenCodeStatus(): Promise<Record<string, unknown>>;
};

export function createQwenControlOperations(context: QwenControlOperationsContext): readonly ApiOperationDefinition[] {
  return [
    {
      contract: contract(
        "manager.agent.qwen.install",
        "POST",
        "/api/agent/qwen-install",
        `Install the existing global ${QWEN_CODE_INSTALL_COMMAND} package through its native process owner.`,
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
          receiptPath: "/api/agent/qwen-status",
          description: "No idempotency key exists. Inspect the installed CLI status after timeout or failure before another explicit install request; do not automatically replay a global installation."
        },
        true
      ),
      handler: async input => {
        try {
          input.signal?.throwIfAborted();
          const { stdout = "", stderr = "" } = await context.installQwenCode();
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
        "manager.agent.qwen.status",
        "GET",
        "/api/agent/qwen-status",
        "Read the existing Qwen Code executable discovery, cached credential state and session inventory without starting the CLI.",
        {
          "200": json({
            type: "object",
            additionalProperties: true,
            required: ["installed", "qwenHome", "auth"],
            properties: {
              installed: { type: "boolean" },
              launchKind: { type: "string" },
              executablePath: { type: "string" },
              qwenHome: { type: "string" },
              runtimeBaseDir: { type: "string" },
              auth: { type: "object", additionalProperties: true },
              projectCount: { type: "integer", minimum: 0 },
              sessionCount: { type: "integer", minimum: 0 },
              qwenCliEntries: { type: "array", items: { type: "string" } },
              boundSessionState: { type: "string" },
              warnings: { type: "array", items: { type: "string" } }
            }
          }),
          "500": json(failure)
        },
        {
          mode: "read",
          description: "Read native executable discovery, existing Qwen Code credential files and session inventory; does not install packages, log in or execute prompts."
        },
        {
          strategy: "repeatable-read",
          description: `Read the same native status again. A discovered executable or saved credential does not prove a new Agent prompt was executed. Install with ${QWEN_CODE_INSTALL_COMMAND}; see ${QWEN_CODE_DOC_URL}.`
        }
      ),
      handler: async (): Promise<ApiOperationResult> => {
        try {
          return { status: 200, body: await context.getQwenCodeStatus() };
        } catch (error) {
          return { status: 500, body: { ok: false, error: String(error) } };
        }
      }
    }
  ];
}

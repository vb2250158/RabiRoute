import type { ApiOperationDefinition, ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { createAgentProviderControlOperationContract as contract } from "@rabiroute/host-api/shared/agentProviderControlContract";
import { GEMINI_CLI_DOC_URL, GEMINI_CLI_INSTALL_COMMAND } from "../geminiCliContract.js";

const json = (schema: Record<string, unknown>) => ({ mediaType: "application/json", schema });
const failure = {
  type: "object",
  additionalProperties: false,
  required: ["ok"],
  properties: { ok: { const: false }, error: { type: "string" }, stderr: { type: "string" } }
} as const;

export type GeminiControlOperationsContext = {
  installGeminiCli(): Promise<{ stdout?: string; stderr?: string }>;
  getGeminiCliStatus(): Promise<Record<string, unknown>>;
};

export function createGeminiControlOperations(context: GeminiControlOperationsContext): readonly ApiOperationDefinition[] {
  return [
    {
      contract: contract(
        "manager.agent.gemini.install",
        "POST",
        "/api/agent/gemini-install",
        `Install the existing global ${GEMINI_CLI_INSTALL_COMMAND} package through its native process owner.`,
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
          receiptPath: "/api/agent/gemini-status",
          description: "No idempotency key exists. Inspect the installed CLI status after timeout or failure before another explicit install request; do not automatically replay a global installation."
        },
        true
      ),
      handler: async input => {
        try {
          input.signal?.throwIfAborted();
          const { stdout = "", stderr = "" } = await context.installGeminiCli();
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
        "manager.agent.gemini.status",
        "GET",
        "/api/agent/gemini-status",
        "Read the existing Gemini CLI executable discovery, cached credential state and session inventory without starting the CLI.",
        {
          "200": json({
            type: "object",
            additionalProperties: true,
            required: ["installed", "geminiHome", "auth"],
            properties: {
              installed: { type: "boolean" },
              launchKind: { type: "string" },
              executablePath: { type: "string" },
              geminiHome: { type: "string" },
              auth: { type: "object", additionalProperties: true },
              projectCount: { type: "integer", minimum: 0 },
              sessionCount: { type: "integer", minimum: 0 },
              antigravityDirs: { type: "array", items: { type: "string" } },
              geminiCliEntries: { type: "array", items: { type: "string" } },
              looksLikeAntigravityOnly: { type: "boolean" },
              warnings: { type: "array", items: { type: "string" } }
            }
          }),
          "500": json(failure)
        },
        {
          mode: "read",
          description: "Read native executable discovery, existing Gemini CLI credential files and session inventory; does not install packages, log in or execute prompts."
        },
        {
          strategy: "repeatable-read",
          description: `Read the same native status again. A discovered executable or saved credential does not prove a new Agent prompt was executed. Install with ${GEMINI_CLI_INSTALL_COMMAND}; see ${GEMINI_CLI_DOC_URL}.`
        }
      ),
      handler: async (): Promise<ApiOperationResult> => {
        try {
          return { status: 200, body: await context.getGeminiCliStatus() };
        } catch (error) {
          return { status: 500, body: { ok: false, error: String(error) } };
        }
      }
    }
  ];
}

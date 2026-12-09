import type { ApiOperationDefinition, ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { createAgentProviderControlOperationContract as contract } from "@rabiroute/host-api/shared/agentProviderControlContract";
import { AMP_DOC_URL, AMP_NPM_INSTALL_COMMAND } from "../ampContract.js";

const json = (schema: Record<string, unknown>) => ({ mediaType: "application/json", schema });
const failure = {
  type: "object",
  additionalProperties: false,
  required: ["ok"],
  properties: { ok: { const: false }, error: { type: "string" }, stderr: { type: "string" } }
} as const;

export type AmpControlOperationsContext = {
  installAmpCli(): Promise<{ stdout?: string; stderr?: string }>;
  getAmpCliStatus(): Promise<Record<string, unknown>>;
};

export function createAmpControlOperations(context: AmpControlOperationsContext): readonly ApiOperationDefinition[] {
  return [
    {
      contract: contract(
        "manager.agent.amp.install",
        "POST",
        "/api/agent/amp-install",
        `Install the existing global ${AMP_NPM_INSTALL_COMMAND} package through its native process owner.`,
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
          receiptPath: "/api/agent/amp-status",
          description: "No idempotency key exists. Inspect the installed CLI status after timeout or failure before another explicit install request; do not automatically replay a global installation."
        },
        true
      ),
      handler: async input => {
        try {
          input.signal?.throwIfAborted();
          const { stdout = "", stderr = "" } = await context.installAmpCli();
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
        "manager.agent.amp.status",
        "GET",
        "/api/agent/amp-status",
        "Read the existing Amp CLI executable discovery, saved credential evidence and account list without starting a turn.",
        {
          "200": json({
            type: "object",
            additionalProperties: true,
            required: ["installed", "binPath", "loggedIn", "authMessage"],
            properties: {
              installed: { type: "boolean" },
              binPath: { type: "string" },
              launchSource: { type: "string" },
              version: { type: "string" },
              loggedIn: { type: "boolean" },
              authMethod: { type: "string" },
              authMessage: { type: "string" },
              authDetails: { type: "array", items: { type: "string" } },
              configDir: { type: "string" },
              settingsFiles: { type: "array", items: { type: "string" } },
              installHome: { type: "string" },
              installHomeExists: { type: "boolean" },
              installCommands: { type: "object", additionalProperties: true },
              docsUrl: { type: "string" },
              threadUrlPrefix: { type: "string" },
              warnings: { type: "array", items: { type: "string" } }
            }
          }),
          "500": json(failure)
        },
        {
          mode: "read",
          description: "Read native executable discovery, Amp user settings evidence and `amp account list`; does not install packages, log in or execute prompts."
        },
        {
          strategy: "repeatable-read",
          description: `Read the same native status again. A discovered executable or saved account does not prove a new Agent prompt was executed. Install with ${AMP_NPM_INSTALL_COMMAND}; see ${AMP_DOC_URL}.`
        }
      ),
      handler: async (): Promise<ApiOperationResult> => {
        try {
          return { status: 200, body: await context.getAmpCliStatus() };
        } catch (error) {
          return { status: 500, body: { ok: false, error: String(error) } };
        }
      }
    }
  ];
}

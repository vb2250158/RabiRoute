import type { ApiOperationDefinition, ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { createAgentProviderControlOperationContract as contract } from "@rabiroute/host-api/shared/agentProviderControlContract";

export type KiroStatusOperationsContext = {
  getKiroStatus(): Promise<Record<string, unknown>>;
};

const json = (schema: Record<string, unknown>): { mediaType: string; schema: Record<string, unknown> } => ({
  mediaType: "application/json",
  schema
});

const statusSchema = {
  type: "object",
  additionalProperties: false,
  required: ["installed", "binPath", "cliVersion", "loggedIn", "authMessage", "authKind", "apiKeyPresent",
    "configHome", "configHomeExists", "ideInstalled", "idePath", "installCommands", "loginCommand",
    "updateCommand", "docsUrl", "headlessDocsUrl", "sessionDocsUrl", "downloadUrl",
    "restartManagerAfterInstall", "supportsSpecMode"],
  properties: {
    installed: { type: "boolean" },
    binPath: { type: "string" },
    cliVersion: { type: "string" },
    loggedIn: { type: "boolean" },
    authMessage: { type: "string" },
    authKind: { type: "string" },
    apiKeyPresent: { type: "boolean" },
    configHome: { type: "string" },
    configHomeExists: { type: "boolean" },
    ideInstalled: { type: "boolean" },
    idePath: { type: "string" },
    installCommands: {
      type: "object",
      additionalProperties: false,
      required: ["windows", "posix", "brew"],
      properties: {
        windows: { type: "string" },
        posix: { type: "string" },
        brew: { type: "string" }
      }
    },
    loginCommand: { type: "string" },
    updateCommand: { type: "string" },
    docsUrl: { type: "string" },
    headlessDocsUrl: { type: "string" },
    sessionDocsUrl: { type: "string" },
    downloadUrl: { type: "string" },
    restartManagerAfterInstall: { type: "boolean" },
    supportsSpecMode: { type: "boolean" }
  }
};

const failure = {
  type: "object",
  additionalProperties: false,
  required: ["ok"],
  properties: { ok: { const: false }, error: { type: "string" } }
};

/** Read-only environment report. Never installs, logs in, mints a session or delivers a prompt. */
export function createKiroStatusOperations(context: KiroStatusOperationsContext): readonly ApiOperationDefinition[] {
  return [{
    contract: contract(
      "manager.agent.kiro.status",
      "GET",
      "/api/agent/kiro-status",
      "Read Kiro CLI installation, version, sign-in state, the separate Kiro IDE boundary and the official install/login commands without starting the CLI runtime.",
      { "200": json(statusSchema), "500": json(failure) },
      {
        mode: "read",
        description: "Reads local executable candidates, the ~/.kiro configuration home, the Kiro IDE install boundary and, when the CLI is present, `kiro-cli whoami --format json`."
      },
      {
        strategy: "repeatable-read",
        description: "Read the same native status again. A detected executable, a saved login flag or an API key variable does not prove a delivery turn ran."
      }
    ),
    handler: async (): Promise<ApiOperationResult> => {
      try {
        return { status: 200, body: await context.getKiroStatus() };
      } catch (error) {
        return { status: 500, body: { ok: false, error: error instanceof Error ? error.message : String(error) } };
      }
    }
  }];
}

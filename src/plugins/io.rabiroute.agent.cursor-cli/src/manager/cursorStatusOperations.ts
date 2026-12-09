import type { ApiOperationDefinition, ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { createAgentProviderControlOperationContract as contract } from "@rabiroute/host-api/shared/agentProviderControlContract";

export type CursorStatusOperationsContext = {
  getCursorStatus(): Promise<Record<string, unknown>>;
};

const json = (schema: Record<string, unknown>): { mediaType: string; schema: Record<string, unknown> } => ({
  mediaType: "application/json",
  schema
});

const statusSchema = {
  type: "object",
  additionalProperties: false,
  required: ["installed", "binPath", "cliVersion", "loggedIn", "authMessage", "cliConfigPath",
    "desktopInstalled", "desktopPath", "installCommands", "loginCommand", "docsUrl", "downloadUrl",
    "restartManagerAfterInstall"],
  properties: {
    installed: { type: "boolean" },
    binPath: { type: "string" },
    cliVersion: { type: "string" },
    loggedIn: { type: "boolean" },
    authMessage: { type: "string" },
    cliConfigPath: { type: "string" },
    desktopInstalled: { type: "boolean" },
    desktopPath: { type: "string" },
    installCommands: {
      type: "object",
      additionalProperties: false,
      required: ["windows", "posix"],
      properties: { windows: { type: "string" }, posix: { type: "string" } }
    },
    loginCommand: { type: "string" },
    docsUrl: { type: "string" },
    downloadUrl: { type: "string" },
    restartManagerAfterInstall: { type: "boolean" }
  }
};

const failure = {
  type: "object",
  additionalProperties: false,
  required: ["ok"],
  properties: { ok: { const: false }, error: { type: "string" } }
};

/** Read-only environment report. Never installs, logs in, mints a chat or delivers a prompt. */
export function createCursorStatusOperations(context: CursorStatusOperationsContext): readonly ApiOperationDefinition[] {
  return [{
    contract: contract(
      "manager.agent.cursor.status",
      "GET",
      "/api/agent/cursor-status",
      "Read Cursor CLI installation, version, login state, desktop-install boundary and the official install/login commands without starting the CLI runtime.",
      { "200": json(statusSchema), "500": json(failure) },
      {
        mode: "read",
        description: "Reads local executable candidates, the Cursor CLI config path and, when the CLI is present, `cursor-agent status --format json`."
      },
      {
        strategy: "repeatable-read",
        description: "Read the same native status again. A detected executable or a saved login flag does not prove a delivery turn ran."
      }
    ),
    handler: async (): Promise<ApiOperationResult> => {
      try {
        return { status: 200, body: await context.getCursorStatus() };
      } catch (error) {
        return { status: 500, body: { ok: false, error: error instanceof Error ? error.message : String(error) } };
      }
    }
  }];
}

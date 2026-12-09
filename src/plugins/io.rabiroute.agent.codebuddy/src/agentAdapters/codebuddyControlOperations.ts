import type { ApiOperationDefinition, ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { createAgentProviderControlOperationContract as contract } from "@rabiroute/host-api/shared/agentProviderControlContract";
import { probeCodebuddyAuth } from "../codebuddyCli.js";
import { getCodebuddyStatus } from "./codebuddyManagerApi.js";

const json = (schema: Record<string, unknown>) => ({ mediaType: "application/json", schema });
const failure = { type: "object", additionalProperties: false, required: ["ok"], properties: { ok: { const: false }, error: { type: "string" } } };

export type CodebuddyControlOperationsContext = Readonly<{
  getStatus(): Promise<Record<string, unknown>>;
  checkAuth(): Promise<Record<string, unknown>>;
}>;

const defaultContext: CodebuddyControlOperationsContext = {
  getStatus: getCodebuddyStatus,
  checkAuth: async () => ({ ...await probeCodebuddyAuth() })
};

export function createCodebuddyControlOperations(
  context: CodebuddyControlOperationsContext = defaultContext
): readonly ApiOperationDefinition[] {
  return [
    {
      contract: contract("manager.agent.codebuddy.status", "GET", "/api/agent/codebuddy-status",
        "Read CodeBuddy CLI discovery, native conversation store and the last recorded delivery state without executing a prompt.",
        {
          "200": json({ type: "object", additionalProperties: true, required: ["installed", "binPath", "home"], properties: {
            installed: { type: "boolean" }, binPath: { type: "string" }, version: { type: "string" }, home: { type: "string" },
            loggedIn: { type: ["boolean", "null"] }, authMessage: { type: "string" }, statePath: { type: "string" }
          } }),
          "500": json(failure)
        },
        { mode: "read", description: "Read executable discovery, the native conversation directory and the local adapter state file; no prompt, login or session is created." },
        { strategy: "repeatable-read", description: "Read the same status again. A discovered executable is not proof that CodeBuddy is signed in or that a prompt was executed." }),
      handler: async () => {
        try {
          return { status: 200, body: await context.getStatus() };
        } catch (error) {
          return { status: 500, body: { ok: false, error: String(error) } } satisfies ApiOperationResult;
        }
      }
    },
    {
      contract: contract("manager.agent.codebuddy.auth", "POST", "/api/agent/codebuddy-auth",
        "Run one real CodeBuddy prompt with session persistence disabled to prove whether the local account is signed in.",
        {
          "200": json({ type: "object", additionalProperties: false, required: ["ok", "loggedIn", "detail"], properties: {
            ok: { const: true }, loggedIn: { type: "boolean" }, detail: { type: "string" },
            category: { type: "string" }, cliPath: { type: "string" }, version: { type: "string" }
          } }),
          "500": json(failure)
        },
        { mode: "authenticated-probe", description: "The native CLI executes one prompt with --no-session-persistence, so no conversation is created. On a signed-in machine this consumes one model request." },
        { strategy: "repeatable-explicit-check", description: "Only an explicit user action may repeat this probe. It never creates a conversation and never rewrites an existing one." }, true),
      handler: async input => {
        try {
          input.signal?.throwIfAborted();
          const result = await context.checkAuth();
          return { status: 200, body: { ok: true, ...result } };
        } catch (error) {
          return { status: 500, body: { ok: false, error: String(error) } } satisfies ApiOperationResult;
        }
      }
    }
  ];
}

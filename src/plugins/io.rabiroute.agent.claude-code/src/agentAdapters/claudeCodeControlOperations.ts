/**
 * Explicit Manager operations owned by this package: status, one-shot installation and the
 * interactive-login hand-off. None of them executes a prompt or creates a session.
 */

import type { ApiOperationDefinition, ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { createAgentProviderControlOperationContract as contract } from "@rabiroute/host-api/shared/agentProviderControlContract";
import type { ClaudeCodeLoginGuidance } from "../manager/claudeCodeControlService.js";

export type ClaudeCodeControlOperationsContext = Readonly<{
  installClaudeCode(): Promise<{ stdout?: string; stderr?: string }>;
  getClaudeCodeStatus(): Promise<Record<string, unknown>>;
  describeInstallFailure(error: unknown): { error: string; stderr?: string };
  startClaudeCodeLogin(): ClaudeCodeLoginGuidance;
}>;

const json = (schema: Record<string, unknown>) => ({ mediaType: "application/json", schema });
const failure = {
  type: "object",
  additionalProperties: false,
  required: ["ok"],
  properties: { ok: { const: false }, error: { type: "string" }, stderr: { type: "string" } }
};

export function createClaudeCodeControlOperations(context: ClaudeCodeControlOperationsContext): readonly ApiOperationDefinition[] {
  return [
    {
      contract: contract(
        "manager.agent.claude-code.status",
        "GET",
        "/api/agent/claude-code-status",
        "Read Claude Code CLI installation, login and session-store facts without executing a prompt.",
        {
          "200": json({
            type: "object",
            additionalProperties: true,
            required: ["installed", "binPath", "loggedIn", "claudeHome", "sessionRoot", "warnings"],
            properties: {
              installed: { type: "boolean" },
              binPath: { type: "string" },
              binCandidates: { type: "array", items: { type: "string" } },
              version: { type: ["string", "null"] },
              loggedIn: { type: "boolean" },
              authSource: { type: "string" },
              authMethod: { type: "string" },
              configDirectory: { type: "string" },
              loginExpiresAt: { type: ["string", "null"] },
              claudeHome: { type: "string" },
              claudeHomeSource: { type: "string" },
              sessionRoot: { type: "string" },
              projectCount: { type: "integer" },
              sessionCount: { type: "integer" },
              desktopInstalled: { type: "boolean" },
              desktopDataRoot: { type: "string" },
              warnings: { type: "array", items: { type: "string" } }
            }
          }),
          "500": json(failure)
        },
        { mode: "read", description: "Reads the CLI executable, `claude auth status` and the transcript directory. It never installs, logs in or runs a prompt." },
        { strategy: "repeatable-read", description: "Read the same native status again. A discovered executable or saved credential does not prove a prompt was executed." }),
      handler: async (): Promise<ApiOperationResult> => {
        try { return { status: 200, body: await context.getClaudeCodeStatus() }; }
        catch (error) { return { status: 500, body: { ok: false, error: String(error) } }; }
      }
    },
    {
      contract: contract(
        "manager.agent.claude-code.install",
        "POST",
        "/api/agent/claude-code-install",
        "Run the official global npm installation of @anthropic-ai/claude-code once, from the user's explicit request.",
        {
          "200": json({
            type: "object",
            additionalProperties: false,
            required: ["ok", "stdout", "stderr"],
            properties: { ok: { const: true }, stdout: { type: "string" }, stderr: { type: "string" } }
          }),
          "500": json(failure)
        },
        { mode: "global-package-install", description: "Runs the native npm global installation with its configured process timeout and waits for the actual process and stdio close." },
        { strategy: "inspect-installation-no-replay", receiptPath: "/api/agent/claude-code-status", description: "No idempotency key exists. Inspect the installed CLI status after a timeout or failure before asking for another installation; a global installation is never replayed automatically." },
        true
      ),
      handler: async input => {
        try {
          input.signal?.throwIfAborted();
          const { stdout = "", stderr = "" } = await context.installClaudeCode();
          return { status: 200, body: { ok: true, stdout: stdout.trim(), stderr: stderr.trim() } };
        } catch (error) {
          return { status: 500, body: { ok: false, ...context.describeInstallFailure(error) } };
        }
      }
    },
    {
      contract: contract(
        "manager.agent.claude-code.login",
        "POST",
        "/api/agent/claude-code-login",
        "Return the original interactive login hand-off; this operation never starts a login process.",
        {
          "200": json({
            type: "object",
            additionalProperties: false,
            required: ["ok", "kind", "command", "message"],
            properties: {
              ok: { const: true },
              kind: { const: "manual" },
              command: { type: "string" },
              docsUrl: { type: "string" },
              message: { type: "string" }
            }
          }),
          "500": json(failure)
        },
        { mode: "account-login-handoff", description: "Claude Code login is an interactive browser authorization owned by the user's terminal; RabiRoute returns the exact command instead of driving it." },
        { strategy: "manual-login", receiptPath: "/api/agent/claude-code-status", description: "Run the returned command in a terminal, finish the browser authorization, then read the status again." }),
      handler: async (): Promise<ApiOperationResult> => {
        try {
          const guidance = context.startClaudeCodeLogin();
          return {
            status: 200,
            body: {
              ok: true,
              kind: guidance.kind,
              command: guidance.command,
              docsUrl: guidance.docsUrl,
              message: guidance.message
            }
          };
        } catch (error) { return { status: 500, body: { ok: false, error: String(error) } }; }
      }
    }
  ];
}

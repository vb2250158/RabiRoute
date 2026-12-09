import assert from "node:assert/strict";
import test from "node:test";
import {
  buildClaudeArguments,
  classifyClaudeCodeFailure,
  classifyClaudeSpawnError,
  claudePromptFileInstruction,
  isClaudeSessionId,
  maxInlinePromptCharacters,
  normalizeClaudePermissionMode,
  parseClaudeJsonOutput,
  resolveClaudeCodeConfiguration,
  verifyClaudeSessionIdentity
} from "./claudeCodeConfig.js";

const uuid = "550e8400-e29b-41d4-a716-446655440000";

test("Claude Code configuration prefers the route-scoped environment over the saved route fields", () => {
  const configuration = resolveClaudeCodeConfiguration(
    { RABI_CLAUDE_SESSION_ID: uuid, RABI_CLAUDE_SESSION_NAME: "From env", RABI_CLAUDE_CWD: "C:\\work\\env", RABI_CLAUDE_PERMISSION_MODE: "acceptEdits" },
    { claudeSessionId: "11111111-1111-1111-1111-111111111111", claudeSessionName: "Route name", claudeCwd: "C:\\work\\route", claudeBin: "", claudePermissionMode: "plan" }
  );
  assert.equal(configuration.sessionId, uuid);
  assert.equal(configuration.sessionName, "From env");
  assert.equal(configuration.cwd, "C:\\work\\env");
  assert.equal(configuration.permissionMode, "acceptEdits");
  assert.equal(configuration.bin, "");
});

test("Claude Code configuration falls back to route fields and never widens permissions by itself", () => {
  const configuration = resolveClaudeCodeConfiguration({}, {
    claudeSessionId: ` ${uuid} `,
    claudeSessionName: "  My route ",
    claudeCwd: "C:\\work",
    claudeBin: "C:\\bin\\claude.exe",
    claudePermissionMode: "nonsense"
  });
  assert.equal(configuration.sessionId, uuid);
  assert.equal(configuration.sessionName, "My route");
  assert.equal(configuration.bin, "C:\\bin\\claude.exe");
  assert.equal(configuration.permissionMode, "");
  assert.equal(normalizeClaudePermissionMode("bypassPermissions"), "bypassPermissions");
  assert.equal(normalizeClaudePermissionMode("BYPASS"), "");
});

test("Only a UUID is a bindable Claude Code session identity", () => {
  assert.equal(isClaudeSessionId(uuid), true);
  assert.equal(isClaudeSessionId(uuid.toUpperCase()), true);
  assert.equal(isClaudeSessionId("my-session-name"), false);
  assert.equal(isClaudeSessionId(""), false);
});

test("A creating delivery fixes the session identity instead of resuming one", () => {
  const args = buildClaudeArguments({ sessionId: "", createSessionId: uuid, sessionName: "Rabi", prompt: "hello" });
  assert.deepEqual(args.slice(0, 4), ["-p", "--output-format", "json", "--session-id"]);
  assert.equal(args[4], uuid);
  assert.deepEqual(args.slice(5, 7), ["--name", "Rabi"]);
  assert.equal(args.at(-1), "hello");
  assert.equal(args.includes("--resume"), false);
});

test("A resumed delivery continues the bound session and never passes --session-id", () => {
  const args = buildClaudeArguments({ sessionId: uuid, createSessionId: "", prompt: "again", permissionMode: "plan", model: "sonnet" });
  assert.deepEqual(args.slice(0, 6), ["-p", "--output-format", "json", "--resume", uuid, "--permission-mode"]);
  assert.equal(args[6], "plan");
  assert.equal(args[7], "--model");
  assert.equal(args[8], "sonnet");
  assert.equal(args.at(-1), "again");
  assert.equal(args.includes("--session-id"), false);
  assert.equal(args.includes("--name"), false);
});

test("Long prompts are handed over through the private prompt file", () => {
  const prompt = "x".repeat(maxInlinePromptCharacters + 1);
  const args = buildClaudeArguments({ sessionId: uuid, prompt, promptPath: "C:\\data\\claude-prompts\\1.txt" });
  assert.equal(args.at(-1), claudePromptFileInstruction("C:\\data\\claude-prompts\\1.txt"));
  assert.match(args.at(-1)!, /C:\\data\\claude-prompts\\1\.txt/);
  assert.equal(args.includes(prompt), false);
});

test("A prompt that is too long without a file is rejected instead of truncated", () => {
  assert.throws(
    () => buildClaudeArguments({ sessionId: uuid, prompt: "x".repeat(maxInlinePromptCharacters + 5) }),
    /too long/
  );
});

test("The JSON result reader accepts the documented shape and ignores unknown fields", () => {
  const parsed = parseClaudeJsonOutput(JSON.stringify({ type: "result", subtype: "success", result: "done", session_id: uuid, is_error: false, total_cost_usd: 0.02 }));
  assert.equal(parsed.sessionId, uuid);
  assert.equal(parsed.result, "done");
  assert.equal(parsed.totalCostUsd, 0.02);

  const noisy = parseClaudeJsonOutput(`update available\n${JSON.stringify({ session_id: uuid })}`);
  assert.equal(noisy.sessionId, uuid);
  assert.equal(parseClaudeJsonOutput("not json").sessionId, undefined);
});

test("Identity verification refuses a different returned session", () => {
  assert.equal(verifyClaudeSessionIdentity(uuid, uuid.toUpperCase()), undefined);
  const mismatch = verifyClaudeSessionIdentity(uuid, "11111111-1111-1111-1111-111111111111");
  assert.equal(mismatch?.category, "session-mismatch");
  const missing = verifyClaudeSessionIdentity(uuid, undefined);
  assert.equal(missing?.category, "unreadable-result");
});

test("Failures are classified into actionable categories", () => {
  assert.equal(classifyClaudeCodeFailure({ code: 1, signal: null, stdout: "", stderr: "No conversation found with session ID: x" }).category, "session-missing");
  assert.equal(classifyClaudeCodeFailure({ code: 1, signal: null, stdout: "", stderr: "Invalid API key · Please run /login" }).category, "auth");
  assert.equal(classifyClaudeCodeFailure({ code: 1, signal: null, stdout: "", stderr: "Invalid session ID" }).category, "invalid-session-id");
  assert.equal(classifyClaudeCodeFailure({ code: 1, signal: null, stdout: "", stderr: "Working directory is a network path" }).category, "workspace");
  assert.equal(classifyClaudeCodeFailure({ code: null, signal: "SIGTERM", stdout: "", stderr: "" }).category, "terminated");
  const generic = classifyClaudeCodeFailure({ code: 2, signal: null, stdout: "", stderr: "boom" });
  assert.equal(generic.category, "cli-error");
  assert.match(generic.message, /boom/);
  assert.match(generic.nextStep, /CLI/);
});

test("Spawn errors distinguish a missing CLI from a missing working directory", () => {
  assert.equal(classifyClaudeSpawnError(Object.assign(new Error("spawn claude ENOENT"), { code: "ENOENT" }), "claude", "C:\\work").category, "not-installed");
  assert.equal(
    classifyClaudeSpawnError(Object.assign(new Error("spawn C:\\nope ENOENT"), { code: "ENOENT" }), "C:\\nope", "C:\\nope").category,
    "workspace"
  );
});

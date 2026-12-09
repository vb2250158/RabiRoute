import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { codebuddyPromptArgs, parseCodebuddyStreamEvents, planCodebuddyDelivery, summarizeCodebuddyStream } from "./codebuddyCli.js";

function tempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "codebuddy-cli-"));
}

function seedSession(home: string, sessionId: string, workspace: string, text = "第一条消息"): string {
  const directory = path.join(home, "projects", "seed-workspace");
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, `${sessionId}.jsonl`);
  fs.writeFileSync(file, `${JSON.stringify({
    id: `message-${sessionId}`, timestamp: 1_796_000_000_000, type: "message", role: "user",
    content: [{ type: "input_text", text }], sessionId, cwd: workspace
  })}\n`, "utf8");
  return file;
}

const WORKSPACE = path.join(os.tmpdir(), "rabiroute-codebuddy-test-workspace");

test("a saved session ID resumes that exact conversation", () => {
  const home = tempHome();
  fs.mkdirSync(WORKSPACE, { recursive: true });
  const sessionId = "01a1db9b-0000-7000-8000-0000000000a1";
  seedSession(home, sessionId, WORKSPACE);
  const plan = planCodebuddyDelivery(home, { threadId: sessionId, workspace: WORKSPACE });
  assert.equal(plan.sessionId, sessionId);
  assert.equal(plan.created, false);
  assert.equal(plan.resumed, true);
  assert.equal(plan.workspace, path.resolve(WORKSPACE));
});

test("an empty binding creates one deterministic session instead of a random one", () => {
  const home = tempHome();
  const first = planCodebuddyDelivery(home, { workspace: WORKSPACE, sessionName: "Rabi 主角色" });
  const second = planCodebuddyDelivery(home, { workspace: WORKSPACE, sessionName: "Rabi 主角色" });
  assert.equal(first.created, true);
  assert.equal(first.sessionId, second.sessionId);
  assert.match(first.sessionId, /^rabi-[0-9a-f]{20}$/);
});

test("a deterministic create key resumes the conversation it already created", () => {
  const home = tempHome();
  const first = planCodebuddyDelivery(home, { workspace: WORKSPACE, sessionName: "Rabi 主角色" });
  assert.equal(first.created, true);
  // First delivery wrote this conversation under the deterministic key.
  seedSession(home, first.sessionId, WORKSPACE, "第一条消息");
  const second = planCodebuddyDelivery(home, { workspace: WORKSPACE, sessionName: "Rabi 主角色" });
  assert.equal(second.created, false);
  assert.equal(second.resumed, true);
  assert.equal(second.sessionId, first.sessionId);
});

test("a missing saved ID falls back to the newest same-name session in that workspace", () => {
  const home = tempHome();
  fs.mkdirSync(WORKSPACE, { recursive: true });
  const older = "01a1db9b-0000-7000-8000-0000000000b1";
  const newer = "01a1db9b-0000-7000-8000-0000000000b2";
  const olderFile = seedSession(home, older, WORKSPACE, "hello");
  fs.appendFileSync(olderFile, `${JSON.stringify({ type: "ai-title", timestamp: 1_796_000_001_000, aiTitle: "Rabi", sessionId: older, cwd: WORKSPACE })}\n`, "utf8");
  const newerFile = seedSession(home, newer, WORKSPACE, "hello");
  fs.appendFileSync(newerFile, `${JSON.stringify({ type: "ai-title", timestamp: 1_796_000_500_000, aiTitle: "Rabi", sessionId: newer, cwd: WORKSPACE })}\n`, "utf8");
  fs.utimesSync(newerFile, new Date(), new Date(Date.now() + 10_000));
  const plan = planCodebuddyDelivery(home, { workspace: WORKSPACE, sessionName: "Rabi" });
  assert.equal(plan.created, false);
  assert.equal(plan.sessionId, newer);
});

test("a saved session in another workspace fails closed with both paths", () => {
  const home = tempHome();
  const sessionId = "01a1db9b-0000-7000-8000-0000000000c1";
  seedSession(home, sessionId, path.join(os.tmpdir(), "another-workspace"));
  assert.throws(
    () => planCodebuddyDelivery(home, { threadId: sessionId, workspace: WORKSPACE }),
    (error: unknown) => (error as { category?: string }).category === "session-workspace-mismatch"
      && /another-workspace/.test((error as Error).message)
  );
});

test("an invalid saved ID is reported and never treated as a task identity", () => {
  const home = tempHome();
  const plan = planCodebuddyDelivery(home, { threadId: "../../etc", workspace: WORKSPACE, sessionName: "Rabi" });
  assert.equal(plan.created, true);
  assert.ok(plan.warnings.some(warning => /不是合法的 CodeBuddy 会话 ID/.test(warning)));
});

test("the prompt travels on stdin and the target session is selected by argument", () => {
  const resumed = codebuddyPromptArgs({ sessionId: "rabi-1", resumed: true });
  assert.deepEqual(resumed, ["-p", "--output-format", "stream-json", "--resume", "rabi-1"]);
  const created = codebuddyPromptArgs({ sessionId: "rabi-2", resumed: false });
  assert.deepEqual(created, ["-p", "--output-format", "stream-json", "--session-id", "rabi-2"]);
  const configured = codebuddyPromptArgs({ sessionId: "rabi-3", resumed: true },
    { permissionMode: "plan", model: "glm-5.1" });
  assert.deepEqual(configured.slice(5), ["--permission-mode", "plan", "--model", "glm-5.1"]);
});

test("stream-json parsing ignores banner lines and keeps every event", () => {
  const stdout = [
    "PowerShell version detection failed for \"powershell.EXE\"",
    JSON.stringify({ type: "system", subtype: "init", session_id: "s1", model: "hy4flash" }),
    "",
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "OK" }] } }),
    "{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"session_id\":\"s1\",\"result\":\"done\"}"
  ].join("\n");
  const events = parseCodebuddyStreamEvents(stdout);
  assert.equal(events.length, 3);
  const summary = summarizeCodebuddyStream(events);
  assert.equal(summary.sessionId, "s1");
  assert.equal(summary.model, "hy4flash");
  assert.equal(summary.resultText, "done");
  assert.equal(summary.isError, false);
  assert.equal(summary.authRequired, false);
});

test("an in-band 401 is recognized as an authentication failure", () => {
  const detail = "401 Authentication required. Please use /login command to sign in to your account";
  const events = parseCodebuddyStreamEvents(JSON.stringify({
    type: "result", subtype: "error_during_execution", is_error: true, session_id: "s2",
    errors: [detail], errors_info: [{ status: 401, code: 401, category: "auth", details: detail }]
  }));
  const summary = summarizeCodebuddyStream(events);
  assert.equal(summary.isError, true);
  assert.equal(summary.sessionId, "s2");
  assert.equal(summary.errorCategory, "auth");
  assert.equal(summary.authRequired, true);
  assert.ok(summary.errors.some(text => text.includes("401")));
});

test("an authentication failure without a category is still detected from its text", () => {
  const summary = summarizeCodebuddyStream(parseCodebuddyStreamEvents(JSON.stringify({
    type: "result", is_error: true, errors: ["401 Authentication required. Please use /login command to sign in to your account"]
  })));
  assert.equal(summary.authRequired, true);
});

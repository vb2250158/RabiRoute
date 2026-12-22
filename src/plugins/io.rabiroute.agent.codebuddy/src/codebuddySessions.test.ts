import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  codebuddySessionIdFor,
  markCodebuddyTranscript,
  findCodebuddySession,
  findCodebuddySessionByName,
  isCodebuddySessionId,
  listCodebuddySessions,
  normalizeWorkspacePath,
  observeCodebuddyDelivery,
  readCodebuddySession,
  sameWorkspace
} from "./codebuddySessions.js";

const WORKSPACE = "C:\\work\\demo";

function workspaceSlug(): string {
  // CodeBuddy's slug is irrelevant to discovery: the reader uses records, so any
  // directory name is acceptable here.
  return "c-work-demo";
}

function writeTranscript(home: string, sessionId: string, records: unknown[]): string {
  const directory = path.join(home, "projects", workspaceSlug());
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, `${sessionId}.jsonl`);
  fs.writeFileSync(file, records.map(record => JSON.stringify(record)).join("\n") + "\n", "utf8");
  return file;
}

function tempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "codebuddy-sessions-"));
}

function userRecord(sessionId: string, text: string, timestamp = 1_796_000_000_000) {
  return {
    id: `user-${timestamp}`,
    timestamp,
    type: "message",
    role: "user",
    content: [{ type: "input_text", text }],
    sessionId,
    cwd: WORKSPACE
  };
}

function assistantRecord(sessionId: string, text: string, options: { timestamp?: number; error?: boolean; errorMessage?: string } = {}) {
  return {
    id: `assistant-${options.timestamp ?? 1_796_000_001_000}`,
    parentId: `user-${options.timestamp ?? 1_796_000_000_000}`,
    timestamp: options.timestamp ?? 1_796_000_001_000,
    type: "message",
    role: "assistant",
    status: options.error ? "incomplete" : "completed",
    content: [{ type: "output_text", text }],
    sessionId,
    cwd: WORKSPACE,
    ...(options.error ? { providerData: { error: { code: 401, message: options.errorMessage ?? text } } } : {})
  };
}

test("a native transcript yields its session identity, workspace and AI title", () => {
  const home = tempHome();
  const sessionId = "01a1db9b-7805-7d9f-8a68-a47ffabeab3a";
  const file = writeTranscript(home, sessionId, [
    userRecord(sessionId, "帮我整理今天的新闻"),
    { type: "ai-title", timestamp: 1_796_000_002_000, aiTitle: "收集今日 AI 新闻", sessionId, cwd: WORKSPACE },
    assistantRecord(sessionId, "好的")
  ]);
  const summary = readCodebuddySession(file);
  assert.ok(summary);
  assert.equal(summary.id, sessionId);
  assert.equal(summary.name, "收集今日 AI 新闻");
  assert.equal(summary.projectPath, WORKSPACE);
  assert.equal(summary.updatedAt, new Date(1_796_000_002_000).toISOString());
  assert.equal(summary.titled, true);
});

test("a session-meta title is the newest visible name", () => {
  const home = tempHome();
  const sessionId = "01a1db9b-0000-7000-8000-000000000001";
  const file = writeTranscript(home, sessionId, [
    userRecord(sessionId, "first prompt"),
    { type: "ai-title", timestamp: 1_796_000_002_000, aiTitle: "旧标题", sessionId, cwd: WORKSPACE },
    { type: "session-meta", timestamp: 1_796_000_003_000, sessionId, cwd: WORKSPACE,
      meta: { "codebuddy.ai/sessionTitle": [{ type: "ai-title", aiTitle: "新标题" }] } }
  ]);
  const summary = readCodebuddySession(file);
  assert.equal(summary?.name, "新标题");
});

test("a transcript without a title falls back to its first user message", () => {
  const home = tempHome();
  const sessionId = "01a1db9b-0000-7000-8000-000000000002";
  const file = writeTranscript(home, sessionId, [userRecord(sessionId, "只回答两个字：可用")]);
  const summary = readCodebuddySession(file);
  assert.equal(summary?.name, "只回答两个字：可用");
  assert.equal(summary?.titled, false);
});

test("empty transcripts and non-object lines are ignored instead of invented", () => {
  const home = tempHome();
  const directory = path.join(home, "projects", workspaceSlug());
  fs.mkdirSync(directory, { recursive: true });
  const empty = path.join(directory, "empty-session.jsonl");
  fs.writeFileSync(empty, "", "utf8");
  assert.equal(readCodebuddySession(empty), undefined);
  const garbage = path.join(directory, "garbage-session.jsonl");
  fs.writeFileSync(garbage, "not json\n{bad}\n", "utf8");
  assert.equal(readCodebuddySession(garbage), undefined);
  assert.equal(listCodebuddySessions(home).sessions.length, 0);
});

test("discovery lists every transcript newest-first and collects projects", () => {
  const home = tempHome();
  const older = "01a1db9b-0000-7000-8000-00000000000a";
  const newer = "01a1db9b-0000-7000-8000-00000000000b";
  writeTranscript(home, older, [userRecord(older, "较早的会话", 1_796_000_000_000), assistantRecord(older, "ok", { timestamp: 1_796_000_000_500 })]);
  const otherDirectory = path.join(home, "projects", "c-work-other");
  fs.mkdirSync(otherDirectory, { recursive: true });
  fs.writeFileSync(path.join(otherDirectory, `${newer}.jsonl`), [
    JSON.stringify({ ...userRecord(newer, "较新的会话", 1_796_000_100_000), cwd: "C:\\work\\other" })
  ].join("\n") + "\n", "utf8");
  const listing = listCodebuddySessions(home);
  assert.deepEqual(listing.sessions.map(session => session.id), [newer, older]);
  assert.deepEqual(listing.projects.sort(), [WORKSPACE, "C:\\work\\other"].sort());
  assert.equal(listing.truncated, false);
});

test("an exact native session ID is found across workspaces", () => {
  const home = tempHome();
  const sessionId = "01a1db9b-0000-7000-8000-00000000000c";
  writeTranscript(home, sessionId, [userRecord(sessionId, "hi")]);
  assert.equal(findCodebuddySession(home, sessionId)?.id, sessionId);
  assert.equal(findCodebuddySession(home, "missing-session"), undefined);
  assert.equal(findCodebuddySession(home, "../../escape"), undefined);
});

test("name lookup requires the configured workspace and picks the newest match", () => {
  const sessions = [
    { id: "a", name: "Rabi", projectPath: "C:\\work\\one", updatedAt: "2026-12-01T00:00:00.000Z", fileUpdatedAt: "", titled: true, transcriptPath: "", size: 0 },
    { id: "b", name: "Rabi", projectPath: "C:\\work\\two", updatedAt: "2026-12-02T00:00:00.000Z", fileUpdatedAt: "", titled: true, transcriptPath: "", size: 0 },
    { id: "c", name: "Rabi", projectPath: "C:\\work\\one", updatedAt: "2026-12-03T00:00:00.000Z", fileUpdatedAt: "", titled: true, transcriptPath: "", size: 0 }
  ] as const;
  assert.equal(findCodebuddySessionByName([...sessions], "Rabi", "C:\\work\\one")?.id, "c");
  assert.equal(findCodebuddySessionByName([...sessions], "Rabi", undefined)?.id, "c");
  assert.equal(findCodebuddySessionByName([...sessions], "Other", "C:\\work\\one"), undefined);
});

test("a session ID for a named binding is deterministic per name and workspace", () => {
  const first = codebuddySessionIdFor("Rabi 主角色", WORKSPACE);
  assert.equal(first, codebuddySessionIdFor("Rabi 主角色", WORKSPACE));
  assert.equal(first, codebuddySessionIdFor(" Rabi 主角色 ", "c:/work/demo/"));
  assert.notEqual(first, codebuddySessionIdFor("Rabi 主角色", "C:\\work\\other"));
  assert.equal(isCodebuddySessionId(first), true);
  assert.equal(isCodebuddySessionId("../bad"), false);
});

test("workspace comparison normalizes separators, case and trailing slashes", () => {
  assert.equal(normalizeWorkspacePath("C:\\Work\\Demo\\"), "c:/work/demo");
  assert.equal(sameWorkspace("C:\\Work\\Demo\\", "c:/work/demo"), true);
  assert.equal(sameWorkspace("C:\\work\\demo", "C:\\work\\other"), false);
  assert.equal(sameWorkspace(undefined, "C:\\work\\demo"), false);
});

test("delivery observation matches the delivered text and reports the native error", async () => {
  const home = tempHome();
  const sessionId = "01a1db9b-0000-7000-8000-00000000000d";
  const file = writeTranscript(home, sessionId, [userRecord(sessionId, "first")]);
  const before = markCodebuddyTranscript(file);
  assert.equal(before.size, fs.statSync(file).size);
  fs.appendFileSync(file, [
    JSON.stringify(userRecord(sessionId, "RabiRoute 注入测试", 1_796_000_010_000)),
    JSON.stringify(assistantRecord(sessionId, "401 Unauthorized", {
      timestamp: 1_796_000_010_500,
      error: true,
      errorMessage: "401 Authentication required. Please use /login command to sign in to your account"
    }))
  ].join("\n") + "\n", "utf8");
  const observation = await observeCodebuddyDelivery(file, "RabiRoute 注入测试", before);
  assert.equal(observation.observed, true);
  assert.equal(observation.recordCount, 3);
  assert.equal(observation.errorCode, 401);
  assert.match(observation.errorText ?? "", /401 Authentication required/);
  assert.equal(observation.status, "incomplete");
});

test("delivery observation reports a completed reply and an unobserved message", async () => {
  const home = tempHome();
  const sessionId = "01a1db9b-0000-7000-8000-00000000000e";
  const file = writeTranscript(home, sessionId, [userRecord(sessionId, "first")]);
  const before = markCodebuddyTranscript(file);
  fs.appendFileSync(file, [
    JSON.stringify(userRecord(sessionId, "第二条消息", 1_796_000_020_000)),
    JSON.stringify(assistantRecord(sessionId, "RabiRoute 重复注入成功", { timestamp: 1_796_000_020_500 }))
  ].join("\n") + "\n", "utf8");
  const observed = await observeCodebuddyDelivery(file, "第二条消息", before);
  assert.equal(observed.observed, true);
  assert.equal(observed.replyText, "RabiRoute 重复注入成功");
  assert.equal(observed.errorText, undefined);
  const missing = await observeCodebuddyDelivery(file, "从未发送过的消息", markCodebuddyTranscript(file));
  assert.equal(missing.observed, false);
});

import assert from "node:assert/strict";
import syncFs from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { createCopilotNativeThreadOperations, listCopilotNativeThreads, readCopilotNativeMessages } from "./copilotNativeThreads.js";
import { readCopilotSessions, resolveCopilotSessionId } from "./copilotSessions.js";

test("GitHub Copilot CLI reads native message events for the workspace-scoped session", async testContext => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-copilot-native-"));
  testContext.after(() => fs.rm(home, { recursive: true, force: true }));
  const id = "123e4567-e89b-12d3-a456-426614174000";
  const directory = path.join(home, "session-state", id);
  const cwd = path.join(home, "workspace");
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, "workspace.yaml"), `id: ${id}\nname: Test native chat\ncwd: ${JSON.stringify(cwd)}\n`);
  const events = path.join(directory, "events.jsonl");
  await fs.writeFile(events, [
    { type: "session.start", data: { sessionId: id } },
    { type: "user.message", data: { content: "test question" } },
    { type: "assistant.message_delta", data: { content: "partial" } },
    { type: "assistant.message", data: { content: "native reply" } }
  ].map(value => JSON.stringify(value)).join("\n"));
  const [thread] = await listCopilotNativeThreads(home);
  assert.equal(thread.summary.cwd, cwd);
  assert.equal(thread.summary.title, "Test native chat");
  assert.deepEqual((await readCopilotNativeMessages(thread)).map(row => [row.sequence, row.record.content]), [[2, "test question"], [4, "native reply"]]);
  await fs.writeFile(events, JSON.stringify({ type: "session.start", data: { sessionId: "different-session" } }));
  await assert.rejects(readCopilotNativeMessages(thread), /record changed/);
});

const sessionIds = Array.from({ length: 32 }, (_, index) => `123e4567-e89b-12d3-a456-${String(index).padStart(12, "0")}`);
const directory = (name: string) => ({ name, isDirectory: () => true });

function syntheticHome(t: TestContext) {
  const previous = process.env.COPILOT_HOME;
  const home = path.join(os.tmpdir(), `rabi-copilot-mock-${process.pid}`);
  process.env.COPILOT_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.COPILOT_HOME;
    else process.env.COPILOT_HOME = previous;
  });
  return home;
}

test("Copilot scans yield, limit parallel reads and retain directory order across bad entries", async t => {
  const home = syntheticHome(t);
  const ids = [...sessionIds].reverse();
  t.mock.method(fs, "readdir", async () => [
    directory("not-a-session"), { name: ids[0], isDirectory: () => false }, ...ids.map(directory)
  ]);
  let active = 0;
  let peak = 0;
  const finished: string[] = [];
  t.mock.method(fs, "readFile", async (file: string) => {
    const id = path.basename(path.dirname(file));
    peak = Math.max(peak, ++active);
    await nextTurn();
    if (id === ids[0]) await nextTurn();
    --active;
    finished.push(id);
    if (id === ids[2]) throw new Error("unreadable");
    if (id === ids[3]) return `id: ${ids[1]}`;
    return `id: ${id}\nname: 'Copilot''s session'\nuser_named: true\n`;
  });
  const result = readCopilotSessions(home);
  await nextTurn();
  assert.ok(active > 0, "the event loop remains available with outstanding reads");
  const sessions = await result;
  assert.equal(peak, 4);
  assert.equal(finished.length, ids.length);
  assert.notEqual(finished[0], ids[0]);
  assert.deepEqual(sessions.map(session => session.id), ids.filter(id => id !== ids[2] && id !== ids[3]));
  assert.ok(sessions.every(session => session.userNamed && session.name === "Copilot's session"));
});

test("Copilot stops scheduling reads on request cancellation and drains in-flight work", async t => {
  const home = syntheticHome(t);
  const lifecycle = new AbortController();
  const request = new AbortController();
  const operations = createCopilotNativeThreadOperations(() => false, lifecycle.signal);
  const query = { query: "", allowedWorkspaces: [], limit: 20, offset: 0 };
  const scans = t.mock.method(fs, "readdir", async () => sessionIds.map(directory));
  const signals: AbortSignal[] = [];
  let active = 0;
  t.mock.method(fs, "readFile", async (_file: string, options: { signal: AbortSignal }) => {
    signals.push(options.signal);
    ++active;
    await nextTurn();
    request.abort(new Error("request cancelled"));
    await nextTurn();
    --active;
    options.signal.throwIfAborted();
  });
  await assert.rejects(async () => operations["threads.list"](query, { signal: request.signal }), /request cancelled/);
  assert.equal(active, 0);
  assert.equal(signals.length, 4);
  assert.ok(signals.every(signal => signal.aborted));
  lifecycle.abort(new Error("plugin retired"));
  await assert.rejects(async () => operations["threads.read"]({ threadId: sessionIds[0] }), /plugin retired/);
  await assert.rejects(resolveCopilotSessionId({ id: sessionIds[0], home }, request.signal), /request cancelled/);
  assert.equal(scans.mock.callCount(), 1);
  assert.equal(signals.length, 4);
});

test("Copilot filters and pages valid sessions, rejects duplicates and rechecks write permission after I/O", async t => {
  const home = syntheticHome(t);
  const cwd = path.join(home, "workspace");
  const [first, other, conflict, last] = sessionIds;
  const ids = [first, other, conflict, conflict.toUpperCase(), last];
  const reads: string[] = [];
  let readOnly = false;
  let revokeAt = 0;
  const operations = createCopilotNativeThreadOperations(() => readOnly, new AbortController().signal);
  t.mock.method(fs, "readdir", async () => ids.map(directory));
  t.mock.method(fs, "readFile", async (file: string) => {
    const id = path.basename(path.dirname(file)).toLowerCase();
    reads.push(id);
    if (reads.length === revokeAt) readOnly = true;
    return `id: ${id}\nname: Chat\ncwd: ${JSON.stringify(id === other ? home : cwd)}\nupdated_at: ${id === first ? "2026-01-01" : "2026-01-02"}\n`;
  });
  const query = { query: "CHAT", allowedWorkspaces: [cwd], offset: 1, limit: 1 };
  assert.deepEqual(await operations["threads.list"](query), [{ id: first, title: "Chat", cwd, updatedAt: "2026-01-01" }]);
  reads.length = 0;
  assert.equal(await operations["threads.read"]({ threadId: conflict }), undefined);
  assert.deepEqual(reads, [conflict, conflict]);
  await assert.rejects(async () => operations["threads.history"]({ sessionId: conflict }), { statusCode: 404 });
  const message = { prompt: "test", threadId: first, cwd };
  await assert.rejects(async () => operations["threads.send"]({ ...message, cwd: home }), /selected workspace/);
  reads.length = 0;
  revokeAt = 2;
  await assert.rejects(async () => operations["threads.send"](message), /read-only/);
  assert.deepEqual(reads, [first, first], "the queued send revalidates its own session before writing");
  reads.length = 0;
  await assert.rejects(async () => operations["threads.send"](message), /read-only/);
  assert.deepEqual(reads, []);
});

test("Copilot rejects a workspace change on the final exact-ID read before launching the queued send", async t => {
  const home = syntheticHome(t);
  const cwd = path.join(home, "original");
  const id = sessionIds[0];
  const operations = createCopilotNativeThreadOperations(() => false, new AbortController().signal);
  let reads = 0;
  t.mock.method(fs, "readdir", async () => [directory(id)]);
  t.mock.method(fs, "readFile", async () => {
    const workspace = ++reads === 3 ? path.join(home, "other") : cwd;
    return `id: ${id}\ncwd: ${JSON.stringify(workspace)}\n`;
  });
  t.mock.method(syncFs, "mkdirSync", () => undefined);
  t.mock.method(syncFs, "writeFileSync", () => undefined);
  const invocation = { assertCurrent() {
    // Stop a regression at the last permission check, before a real CLI could run.
    if (reads === 3) throw new Error("mismatched workspace reached the launch guard");
  } };
  await assert.rejects(async () => operations["threads.send"]({ threadId: id, cwd, prompt: "fixture" }, invocation), /selected workspace/);
  assert.equal(reads, 3);
});

test("Copilot distinguishes an absent session root, unavailable storage and cancelled enumeration", async t => {
  const home = syntheticHome(t);
  const request = new AbortController();
  const operations = createCopilotNativeThreadOperations(() => false, new AbortController().signal);
  const query = { query: "", allowedWorkspaces: [], limit: 10, offset: 0 };
  let code = "ENOENT";
  t.mock.method(fs, "readdir", async () => {
    if (code === "ABORT") request.abort(new Error("cancel enumeration"));
    throw Object.assign(new Error("directory unavailable"), { code });
  });
  assert.deepEqual(await operations["threads.list"](query), []);
  for (code of ["EACCES", "EIO"]) {
    await assert.rejects(async () => operations["threads.list"](query), { code });
  }
  code = "ABORT";
  await assert.rejects(readCopilotSessions(home, request.signal), /cancel enumeration/);
});

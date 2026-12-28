import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readClineHistory, type ClineHistoryReadResult } from "./clineCli.js";
import { createHistoryWorkerQueue, runThreadHistory } from "./clineThreadHistory.js";
import { parseClineHistoryJson } from "./clineSessions.js";
import { createClineThreads } from "./clineThreads.js";

test("Agent Sessions reads the exact native Cline messages artifact and resumes in its original workspace", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cline-threads-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const id = "session_1";
  const sessionDir = path.join(dir, id);
  await fs.mkdir(sessionDir);
  const file = path.join(sessionDir, `${id}.messages.json`);
  const messages = [
    { role: "user", content: "question" },
    { role: "tool", content: "hidden" },
    { role: "assistant", content: [{ type: "text", text: "answer" }] }
  ];
  await fs.writeFile(file, JSON.stringify({ version: 1, agent: "lead", sessionId: id, messages }));
  const sends: unknown[] = [];
  const threads = createClineThreads({ sessionsDir: dir, list: async () => ({ ok: true, records: [{
    sessionId: id, name: "Original", workspace: "/work", updatedAt: "", updatedAtMs: 0, status: "idle", provider: "fixture", model: "fixture",
    isSubagent: false, userNamed: true
  }] }), notify: async (prompt, options) => {
    await options?.assertAuthorized?.();
    sends.push([prompt, options?.sessionId, options?.cwd]);
    return id;
  } });
  const [thread] = await threads.list({ query: "original", limit: 5, offset: 0, allowedWorkspaces: ["/work"] });
  assert.equal(thread.id, id);
  assert.equal((await threads.read(id)).cwd, "/work");
  const recent = await threads.history({ sessionId: id, limit: 1 });
  assert.equal(recent.entries[0].record.content, "answer");
  assert.equal((await threads.history({ sessionId: id, cursor: recent.nextCursor })).entries[0].record.content, "question");
  await fs.writeFile(file, JSON.stringify({ version: 1, sessionId: "other", messages }));
  await assert.rejects(threads.history({ sessionId: id }), /mismatched messages artifact/);
  await assert.rejects(threads.send({ threadId: "other", prompt: "no" }), { code: "DELIVERY_NOT_SENT" });
  await assert.rejects(threads.send({ threadId: id, cwd: "/other", prompt: "no" }), { code: "DELIVERY_NOT_SENT" });
  await assert.rejects(threads.send({ threadId: id, prompt: "no" }, () => { throw new Error("retired"); }), /retired/);
  assert.equal((await threads.send({ threadId: id, prompt: "continue" })).acceptedBy, "cline_cli");
  assert.deepEqual(sends, [["continue", id, "/work"]]);
});

const page = { query: "", limit: 1, offset: 0, allowedWorkspaces: [] as string[] };
const rows = parseClineHistoryJson(JSON.stringify([
  { sessionId: "child", isSubagent: true, cwd: "/a" },
  { sessionId: "first", cwd: "/a" },
  null,
  { sessionId: "second", cwd: "/b" }
]))!;

test("concurrent directory pages share only the same source and limit, and each caller keeps its filters", async () => {
  const sizes: number[] = [];
  const threads = createClineThreads({ list: async input => {
    sizes.push(input!.limit!);
    return { ok: true, records: rows };
  } });
  const pages = await Promise.all([
    threads.list(page),
    threads.list({ ...page, offset: 1 }),
    threads.list({ ...page, query: "SeConD", allowedWorkspaces: ["/b"] }),
    threads.list({ ...page, allowedWorkspaces: ["/a"], query: "second" }),
    threads.list({ ...page, offset: 1000 })
  ]);
  assert.deepEqual(pages.map(items => items.map(item => item.id)), [["first"], ["second"], ["second"], [], []]);
  assert.deepEqual(sizes, [1000, 1001]);
  await threads.list(page);
  assert.deepEqual(sizes, [1000, 1001, 1000]);
});

test("directory failures propagate; neither late reads nor an old page can authorize delivery", async () => {
  let calls = 0;
  const threads = createClineThreads({
    list: async () => {
      if (++calls === 1) return { ok: false, error: "fixture failed" };
      return { ok: true, records: calls === 2 ? rows : [] };
    },
    notify: async () => assert.fail("stale directory entry reached delivery")
  });
  await assert.rejects(threads.list(page), /fixture failed/);
  const current = threads.list(page);
  await assert.rejects(threads.send({ threadId: "first", prompt: "unreachable" }), { code: "DELIVERY_NOT_SENT" });
  assert.equal((await current)[0].id, "first");
  assert.equal(calls, 3);
});

test("an in-flight directory is isolated by Cline data source", async t => {
  const previous = process.env.CLINE_DATA_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.CLINE_DATA_DIR;
    else process.env.CLINE_DATA_DIR = previous;
  });
  const threads = createClineThreads({ list: async () => ({
    ok: true, records: rows.filter(item => item.sessionId === process.env.CLINE_DATA_DIR)
  }) });
  process.env.CLINE_DATA_DIR = "first";
  const first = threads.list(page);
  process.env.CLINE_DATA_DIR = "second";
  const second = threads.list(page);
  assert.equal((await first)[0].id, "first");
  assert.equal((await second)[0].id, "second");
});

test("each waiter can leave independently, last cancellation retires the read, and a new request starts fresh", async () => {
  const reads: { signal: AbortSignal; finish: (value: ClineHistoryReadResult) => void }[] = [];
  const threads = createClineThreads({ list: input => new Promise(finish => { reads.push({ signal: input!.signal!, finish }); }) });
  const first = new AbortController();
  const other = new AbortController();
  const one = threads.list(page, first.signal);
  const two = threads.list(page, other.signal);
  first.abort(new Error("first left"));
  await assert.rejects(one, /first left/);
  assert.equal(reads.length, 1);
  assert.equal(reads[0].signal.aborted, false);
  other.abort(new Error("last left"));
  await assert.rejects(two, /last left/);
  assert.equal(reads[0].signal.aborted, true);
  await assert.rejects(threads.list(page, other.signal), /last left/);
  const fresh = threads.list(page);
  reads[0].finish({ ok: true, records: [] });
  await new Promise<void>(resolve => setImmediate(resolve));
  const joined = threads.list(page);
  assert.equal(reads.length, 2);
  reads[1].finish({ ok: true, records: rows });
  assert.deepEqual((await Promise.all([fresh, joined])).map(items => items[0].id), ["first", "first"]);
});

test("a canceled slow probe retains the only worker slot until exit, while queued cancellations leave other reads intact", async () => {
  const workers: { signal: AbortSignal; exit: (records: unknown[]) => void }[] = [];
  const threads = createClineThreads({
    run: (_, signal) => new Promise(resolve => {
      workers.push({ signal, exit: records => resolve({ code: 0, stderr: "", stdout: JSON.stringify(records) }) });
    }),
    notify: async () => assert.fail("delivery must not reuse the directory snapshot")
  });
  for (let i = 0; i < 8; i++) {
    const cancel = new AbortController();
    const listing = threads.list(page, cancel.signal);
    cancel.abort(new Error("deadline"));
    await assert.rejects(listing, /deadline/);
  }
  const survivor = threads.list(page);
  const cancel = new AbortController();
  const joined = threads.list(page, cancel.signal);
  const independent = threads.read("first", cancel.signal);
  const send = threads.send({ threadId: "first", prompt: "never sent" });
  cancel.abort(new Error("left queue"));
  await assert.rejects(joined, /left queue/);
  await assert.rejects(independent, /left queue/);
  assert.equal(workers.length, 1);
  assert.equal(workers[0].signal.aborted, true);

  workers[0].exit([]);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(workers.length, 2);
  assert.equal(workers[1].signal.aborted, false);
  workers[1].exit([{ sessionId: "first", cwd: "/a" }]);
  assert.equal((await survivor)[0].id, "first");
  assert.equal(workers.length, 3);
  workers[2].exit([]);
  await assert.rejects(send, { code: "DELIVERY_NOT_SENT" });
  assert.equal(workers.length, 3);
});

test("worker failures release only their own instance's slot and preserve the queued source", async t => {
  const previous = process.env.CLINE_DATA_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.CLINE_DATA_DIR;
    else process.env.CLINE_DATA_DIR = previous;
  });
  const sources: (string | undefined)[] = [];
  const ok = { code: 0, stdout: "[]", stderr: "" };
  let fail!: (error: Error) => void;
  const run = createHistoryWorkerQueue((_, __, env) => {
    sources.push(env?.CLINE_DATA_DIR);
    if (sources.length === 1) return new Promise((_, reject) => { fail = reject; });
    return Promise.resolve(ok);
  });
  process.env.CLINE_DATA_DIR = "first";
  const failing = readClineHistory({ run });
  process.env.CLINE_DATA_DIR = "second";
  const queued = readClineHistory({ run });
  process.env.CLINE_DATA_DIR = "third";
  const other = createHistoryWorkerQueue(async () => ok);
  assert.equal((await readClineHistory({ run: other })).ok, true);
  assert.deepEqual(sources, ["first"]);
  fail(new Error("worker failed"));
  await assert.rejects(failing, /worker failed/);
  assert.equal((await queued).ok, true);
  assert.deepEqual(sources, ["first", "second"]);
});

test("a cold worker uses the original history arguments and reports missing or malformed results", async () => {
  const result = await readClineHistory({ bin: process.execPath, limit: 37, timeoutMs: 60_000, run: (command, signal) => {
    assert.deepEqual(command.args, ["history", "--json", "--limit", "37"]);
    assert.equal(command.file, process.execPath);
    assert.equal(command.windowsVerbatimArguments, false);
    return runThreadHistory({ ...command, args: ["-e", 'console.log(JSON.stringify([{ sessionId: "fixture", cwd: "/demo" }]))'] }, signal);
  } });
  assert.equal(result.ok && result.records[0]?.sessionId, "fixture");
  const missing = await readClineHistory({ bin: path.join(os.tmpdir(), "missing-cline-fixture", "no-such-binary.exe"),
    run: runThreadHistory, timeoutMs: 60_000 });
  assert.equal(missing.ok, false);
  const malformed = await readClineHistory({ bin: process.execPath, run: async () => ({ code: 0, stdout: "{}", stderr: "" }) });
  assert.equal(malformed.ok, false);
});

test("cancellation during worker startup prevents the synthetic executable from running", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cline-abort-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const marker = path.join(dir, "unexpected-start");
  const canceled = new AbortController();
  const reading = readClineHistory({ bin: process.execPath, signal: canceled.signal, run: (command, signal) =>
    runThreadHistory({ ...command, args: ["-e", 'require("node:fs").writeFileSync(process.argv[1], "started")', marker] }, signal) });
  canceled.abort(new Error("fixture canceled"));
  await assert.rejects(reading, /fixture canceled/);
  await assert.rejects(fs.access(marker), { code: "ENOENT" });
});

import assert from "node:assert/strict";
import fs, { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { planCodebuddyDelivery } from "./codebuddyCli.js";
import { markCodebuddyTranscript, observeCodebuddyDelivery } from "./codebuddySessions.js";
import { createCodebuddyThreads } from "./codebuddyThreads.js";

const id = "session-10";
const notSent = { code: "DELIVERY_NOT_SENT" };
function fixture(t: TestContext) {
  const home = mkdtempSync(path.join(os.tmpdir(), "rabi-codebuddy-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = path.join(home, "projects", "workspace");
  mkdirSync(cwd, { recursive: true });
  const file = path.join(cwd, id + ".jsonl");
  const user = { type: "message", role: "user", cwd, sessionId: id, content: [{ type: "input_text", text: "question" }] };
  writeFileSync(file, [
    JSON.stringify(user), "{torn", JSON.stringify({ ...user, role: "tool" }),
    JSON.stringify({ ...user, sessionId: "foreign", cwd: home, type: "ai-title", aiTitle: "other" }),
    JSON.stringify({ ...user, role: "assistant", id: "reply", timestamp: 100,
      content: [{ type: "output_text", text: "answer" }, { type: "thinking", text: "omit" }] })
  ].join("\n") + "\n");
  const state = { readOnly: false, confirm: true };
  const calls: string[] = [];
  const ops = createCodebuddyThreads(home, new AbortController().signal, () => state.readOnly, async (prompt, options) => {
    assert.ok(options?.exact);
    await options.exact.authorize();
    const plan = planCodebuddyDelivery(home, options);
    options.exact.onStart();
    calls.push(plan.sessionId, plan.workspace, prompt);
    return { ...plan, observed: state.confirm, durationMs: 0, exitCode: 0, recordCount: 1, nativeReceiptId: "native-id" };
  });
  return { home, cwd, file, ops, state, calls, user };
}

test("CodeBuddy filters transcripts by workspace and returns paged user/assistant text only", async t => {
  const { ops, cwd, home } = fixture(t);
  const list = { limit: 1, offset: 0, query: "question", allowedWorkspaces: [cwd] };
  assert.deepEqual((await ops["threads.list"](list)).map(row => row.id), [id]);
  assert.deepEqual(await ops["threads.list"]({ ...list, allowedWorkspaces: [home] }), []);
  const last = await ops["threads.history"]({ sessionId: id, limit: 1 });
  assert.equal(last.entries[0].record.content, "answer");
  const first = await ops["threads.history"]({ sessionId: id, cursor: last.nextCursor });
  assert.deepEqual(first.entries.map(e => e.record.content), ["question"]);
  assert.throws(() => ops["threads.read"]({ threadId: "../" + id }));
});

test("directory pages filter before offset, read only through lookahead and use no synchronous file I/O", async t => {
  const { cwd, file, home, ops, user } = fixture(t);
  const seed = (sessionId: string, seconds: number, ...lines: string[]) => {
    const target = path.join(cwd, sessionId + ".jsonl");
    writeFileSync(target, lines.join("\n") + "\n");
    fs.utimesSync(target, seconds, seconds);
    return target;
  };
  const message = (sessionId: string, workspace = cwd) => JSON.stringify({ ...user, sessionId, cwd: workspace });
  seed("unavailable", 800, message("unavailable", home));
  seed("unrelated", 700, JSON.stringify({ ...user, sessionId: "unrelated", content: [] }));
  const faulty = seed("faulty", 650, message("faulty"));
  fs.utimesSync(file, 600, 600);
  seed("torn", 500, "{bad");
  seed("second", 400, message("second"), "x".repeat(48 * 1024),
    JSON.stringify({ type: "ai-title", sessionId: "second", aiTitle: "Another question", timestamp: 900 }));
  const old = seed("old", 300, message("old"));

  const sync = (["readdirSync", "statSync", "lstatSync", "openSync", "readSync", "readFileSync"] as const)
    .map(key => t.mock.method(fs, key));
  const openFile = fs.promises.open;
  const open = t.mock.method(fs.promises, "open", async (...args: Parameters<typeof openFile>) => {
    const handle = await openFile(...args);
    if (args[0] === faulty) {
      const close = handle.close.bind(handle);
      t.mock.method(handle, "close", async () => {
        await close();
        throw new Error("simulated close failure");
      });
    }
    return handle;
  });
  const list = { limit: 1, offset: 0, query: " QUESTION ", allowedWorkspaces: [cwd] };
  const first = await ops["directory.list"](list);
  assert.deepEqual(first.threads.map(row => row.id), [id]);
  assert.equal(first.complete, false);
  assert.equal(first.nextOffset, 1);
  assert.ok(open.mock.calls.some(call => call.arguments[0] === faulty));
  assert.ok(!open.mock.calls.some(call => call.arguments[0] === old));
  const last = await ops["directory.list"]({ ...list, offset: 1, limit: 2 });
  assert.deepEqual(last.threads.map(row => [row.id, row.title]), [["second", "Another question"], ["old", "question"]]);
  assert.equal(last.complete, true);
  assert.equal(last.nextOffset, undefined);
  assert.deepEqual(await ops["threads.list"]({ ...list, offset: 3 }), []);
  for (const call of sync) assert.equal(call.mock.callCount(), 0);
});

test("a missing store is empty but unavailable CodeBuddy inventory rejects the refresh", async t => {
  const { home, cwd, ops } = fixture(t);
  const list = { query: "", limit: 1, offset: 0, allowedWorkspaces: [] };
  const root = path.join(home, "projects");
  let failed = root;
  let code = "ENOENT";
  const read = fs.promises.readdir;
  t.mock.method(fs.promises, "readdir", async (dir: fs.PathLike, options: { withFileTypes: true }) => {
    if (dir === failed) throw Object.assign(new Error("simulated directory error"), { code });
    return read(dir, options);
  });
  assert.deepEqual(await ops["directory.list"](list), { threads: [], complete: true });
  for (code of ["EACCES", "EIO"]) await assert.rejects(ops["directory.list"](list), { code });
  failed = cwd;
  await assert.rejects(ops["directory.list"](list), { code: "EIO" });
  failed = path.join(root, "unreadable");
  mkdirSync(failed);
  assert.deepEqual((await ops["directory.list"](list)).threads.map(row => row.id), [id]);
});

test("slow directory I/O leaves Manager responsive and retains capacity until cancelled I/O settles", async t => {
  const { home, ops } = fixture(t);
  const lifetime = new AbortController();
  const retiring = createCodebuddyThreads(home, lifetime.signal, () => true);
  const queued = new AbortController();
  const input = { query: "", limit: 1, offset: 0, allowedWorkspaces: [] };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const reads = t.mock.method(fs.promises, "readdir", async () => {
    await gate;
    return [];
  });
  try {
    await assert.rejects(ops["threads.list"](input, { signal: AbortSignal.abort() }), { name: "AbortError" });
    assert.equal(reads.mock.callCount(), 0);
    const first = retiring["directory.list"](input, { signal: new AbortController().signal });
    const second = ops["threads.list"](input);
    const third = ops["directory.list"](input, { signal: queued.signal });
    const fourth = ops["threads.list"](input);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(reads.mock.callCount(), 2);
    lifetime.abort(new Error("retired"));
    queued.abort(new Error("request ended"));
    await Promise.all([assert.rejects(first, /retired/), assert.rejects(third, /request ended/)]);
    assert.equal(reads.mock.callCount(), 2);
    release();
    assert.deepEqual(await Promise.all([second, fourth]), [[], []]);
    assert.equal(reads.mock.callCount(), 3);
  } finally { release(); }
});

test("a transcript opened after request cancellation is closed without reading its contents", async t => {
  const { ops, file } = fixture(t);
  const request = new AbortController();
  const handle = await fs.promises.open(file, "r");
  const stat = t.mock.method(handle, "stat");
  const close = t.mock.method(handle, "close");
  t.mock.method(fs.promises, "open", async () => {
    request.abort(new Error("cancelled during open"));
    return handle;
  });
  try {
    const list = { query: "", limit: 1, offset: 0, allowedWorkspaces: [] };
    await assert.rejects(ops["threads.list"](list, { signal: request.signal }), /cancelled during open/);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(stat.mock.callCount(), 0);
    assert.equal(close.mock.callCount(), 1);
  } finally { await handle.close(); }
});

test("CodeBuddy chat authorizes the exact session and never falls back to another session", async t => {
  const { ops, cwd, home, file, calls, state } = fixture(t);
  const input = { threadId: id, prompt: "next" };
  const delivery = { target: { sessionId: id }, prompt: input.prompt, executionOptions: { cwd } };
  await assert.rejects(ops["endpoint.execute"]({}), notSent);
  await assert.rejects(ops["endpoint.execute"]({}, { nativeArgs: [delivery, null, () => { throw new Error("revoked"); }] }), notSent);
  await assert.rejects(ops["threads.send"]({ ...input, threadId: "missing" }), notSent);
  await assert.rejects(ops["threads.send"]({ ...input, cwd: home }), notSent);
  await assert.rejects(ops["threads.send"]({ ...input, model: "unsupported" }), notSent);
  await assert.rejects(ops["threads.send"](input, { signal: AbortSignal.abort() }), notSent);
  state.readOnly = true;
  await assert.rejects(ops["threads.send"](input), notSent);
  state.readOnly = false;
  const receipt = await ops["endpoint.execute"]({}, { nativeArgs: [delivery, null, () => {}] });
  assert.equal(receipt.nativeReceiptId, "native-id");
  assert.deepEqual(calls, [id, cwd, input.prompt]);
  state.confirm = false;
  await assert.rejects(ops["threads.send"](input), { code: "AGENT_DELIVERY_UNCONFIRMED" });
  const duplicate = path.join(home, "projects", "duplicate");
  mkdirSync(duplicate);
  copyFileSync(file, path.join(duplicate, id + ".jsonl"));
  await assert.rejects(ops["threads.send"](input), notSent);
  assert.equal(calls.length, 6);
});

test("CodeBuddy receipt requires an exact new user record for this session", async t => {
  const { file, user } = fixture(t);
  const before = markCodebuddyTranscript(file);
  const append = (entry: object) => appendFileSync(file, JSON.stringify(entry) + "\n");
  const check = () => observeCodebuddyDelivery(file, "question", before);
  append({ ...user, sessionId: "foreign" });
  append({ ...user, content: [{ type: "input_text", text: "question with suffix" }] });
  assert.equal((await check()).observed, false);
  append({ ...user, id: "fresh" });
  assert.equal((await check()).nativeReceiptId, "fresh");
  writeFileSync(file, " ".repeat(before.size + 10) + "\n");
  append({ ...user, id: "rewritten" });
  assert.equal((await check()).observed, false);
});

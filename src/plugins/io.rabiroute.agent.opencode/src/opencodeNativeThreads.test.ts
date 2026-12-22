import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { OpencodeRunner } from "./opencodeCli.js";
import { createOpencodeNativeThreads } from "./opencodeNativeThreads.js";

const finish = (sessionID: string, messageID: string) =>
  JSON.stringify({ type: "step_finish", sessionID, part: { sessionID, messageID, reason: "stop" } });
const output = (stdout: string) => ({ stdout, stderr: "", code: 0, signal: null, timedOut: false });
const notSent = { code: "DELIVERY_NOT_SENT" };

function fixture(t: TestContext, run: OpencodeRunner) {
  const cwd = mkdtempSync(path.join(os.tmpdir(), "rabi opencode "));
  const file = path.join(cwd, "opencode.db");
  const db = new DatabaseSync(file);
  t.after(() => { db.close(); rmSync(cwd, { recursive: true, force: true }); });
  db.exec(`create table session(id text primary key, title, directory, parent_id, time_created, time_updated, time_archived);
    create table message(id text primary key, session_id, time_created, data);
    create table part(message_id, session_id, time_created, data);`);
  const add = db.prepare("insert into session values (?, 'same title', ?, ?, 100, 200, ?)");
  add.run("ses_test", cwd, null, null);
  add.run("ses_other", cwd, null, null);
  add.run("ses_child", cwd, "ses_test", null);
  add.run("ses_archived", cwd, null, 500);
  add.run("ses_unbound", null, null, null);
  const lifetime = new AbortController();
  const ops = createOpencodeNativeThreads(file, run, lifetime.signal);
  return { ops, db, cwd, lifetime };
}

test("OpenCode thread and Web chat resume the selected ID and return the final message receipt", async t => {
  const calls: Parameters<OpencodeRunner>[0][] = [];
  const { ops, cwd } = fixture(t, async input => {
    calls.push(input);
    return output(finish("ses_test", "msg_" + calls.length));
  });
  const input = { threadId: "ses_test", prompt: "hello & world", cwd };
  const first = await ops["threads.send"](input);
  let authorized = 0;
  const next = await ops["endpoint.execute"]({}, { nativeArgs: [
    { target: { sessionId: input.threadId }, prompt: "next", executionOptions: { cwd, localImages: [{ path: "test.png" }] } },
    null, () => { authorized++; }
  ] });
  assert.equal(authorized, 1);
  assert.deepEqual([first.nativeReceiptId, next.nativeReceiptId], ["msg_1", "msg_2"]);
  assert.deepEqual(calls.map(call => call.stdin), ["hello & world", "next"]);
  for (const call of calls) {
    assert.deepEqual(call.args.slice(0, 7), ["run", "--session", "ses_test", "--dir", cwd, "--format", "json"]);
    assert.equal(call.cwd, cwd);
  }
  assert.deepEqual(calls[1].args.slice(-2), ["--file", "test.png"]);
});

test("OpenCode checks exact owner, scope, authority and lifecycle before sending", async t => {
  let attempts = 0;
  const { ops, cwd, lifetime } = fixture(t, async () => { attempts++; return output(""); });
  const send = ops["threads.send"];
  const input = { threadId: "ses_test", prompt: "hello", cwd };
  for (const threadId of ["ses_child", "ses_archived", "ses_unbound", "missing", "ses_test ", "-x;"]) {
    await assert.rejects(send({ ...input, threadId }), notSent);
  }
  assert.equal(ops["threads.members"]({ parentThreadId: "ses_test" })[0].readOnly, true);
  await assert.rejects(send({ ...input, cwd: os.tmpdir() }), notSent);
  await assert.rejects(send(input, { signal: AbortSignal.abort() }), notSent);
  await assert.rejects(send(input, { assertCurrent: () => { throw new Error("revoked"); } }), notSent);
  await assert.rejects(ops["endpoint.execute"]({}), notSent);
  await assert.rejects(ops["endpoint.execute"]({}, { nativeArgs: [
    { target: { sessionId: input.threadId }, prompt: input.prompt, executionOptions: {} }, null,
    async () => { throw new Error("revoked"); }
  ] }), notSent);
  lifetime.abort();
  await assert.rejects(send(input), notSent);
  assert.equal(attempts, 0);
});

test("OpenCode rejects concurrent sends to the same session and releases the reservation on failure", async t => {
  let resume!: () => void;
  const blocked = new Promise<void>(resolve => { resume = resolve; });
  const { ops } = fixture(t, async ({ stdin, args }) => {
    if (stdin === "block") { await blocked; return output(""); }
    return output(finish(args[2], "msg_ok"));
  });
  const send = ops["threads.send"];
  const target = { threadId: "ses_test", prompt: "hello" };
  const first = send({ ...target, prompt: "block" });
  await assert.rejects(send(target), notSent);
  await assert.rejects(send(target), notSent);
  assert.equal((await send({ ...target, threadId: "ses_other" })).nativeReceiptId, "msg_ok");
  resume();
  await assert.rejects(first, { code: "AGENT_DELIVERY_UNCONFIRMED" });
  assert.equal((await send(target)).nativeReceiptId, "msg_ok");
});

test("OpenCode never retries a started turn on timeout, mixed identity or missing final evidence", async t => {
  const valid = finish("ses_test", "msg_1");
  const results = [
    output(finish("ses_other", "msg_1")), output(valid.replace('"part":{"sessionID":"ses_test"', '"part":{"sessionID":"ses_other"')),
    output(valid + '\n{"type":"step_start","sessionID":"ses_test"}'), output(valid.replace('"stop"', '"tool-calls"')),
    output(""), { ...output(valid), timedOut: true }, { ...output(valid), code: 1 }
  ];
  let count = 0;
  const { ops } = fixture(t, async () => results[count++]);
  for (const _ of results) {
    await assert.rejects(ops["threads.send"]({ threadId: "ses_test", prompt: "hello" }), { code: "AGENT_DELIVERY_UNCONFIRMED" });
  }
  assert.equal(count, results.length);
});

test("OpenCode history excludes synthetic and internal parts and uses the native thread cursor", t => {
  const { db, ops } = fixture(t, async () => output(""));
  const add = db.prepare("insert into message values (?, 'ses_test', ?, ?)");
  const part = db.prepare("insert into part values (?, 'ses_test', ?, ?)");
  add.run("first", 1, '{"role":"user"}');
  add.run("sys", 2, '{"role":"system"}');
  add.run("reply", 3, '{"role":"assistant"}');
  part.run("first", 1, '{"type":"text","text":"question"}');
  part.run("sys", 2, '{"type":"text","text":"private"}');
  part.run("reply", 3, '{"type":"text","text":"hidden","synthetic":true}');
  part.run("reply", 4, '{"type":"text","text":"answer"}');
  const page = ops["threads.history"]({ sessionId: "ses_test", limit: 1 });
  assert.equal(page.entries[0].record.content, "answer");
  assert.deepEqual(ops["threads.history"]({ sessionId: "ses_test", cursor: page.nextCursor }).entries.map(e => e.record.content), ["question"]);
  assert.throws(() => ops["threads.history"]({ sessionId: "ses_other", cursor: page.nextCursor }), /cursor/);
});

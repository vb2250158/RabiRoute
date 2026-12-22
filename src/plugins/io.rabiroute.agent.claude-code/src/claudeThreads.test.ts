import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { createClaudeThreads } from "./claudeThreads.js";

const id = "8946ba70-f3a5-40cf-a4db-1faf0afe7e44";
const other = "e0a95345-1653-4681-accc-7d848aaeed61";
const notSent = { code: "DELIVERY_NOT_SENT" };

function fixture(t: TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), "rabi-claude-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, "project");
  mkdirSync(cwd);
  const file = path.join(cwd, id + ".jsonl");
  const user = { cwd, type: "user", sessionId: id, message: { role: "user", content: "question" } };
  writeFileSync(file, [
    JSON.stringify({ ...user, isMeta: true, message: { content: "private" } }),
    JSON.stringify(user), "{invalid", JSON.stringify({ ...user, isSidechain: true }),
    JSON.stringify({ ...user, sessionId: other, customTitle: "unrelated" }),
    JSON.stringify({ type: "assistant", uuid: "reply", sessionId: id, message: {
      role: "assistant", content: [{ type: "thinking", text: "omit" }, { type: "text", text: "answer" }]
    } })
  ].join("\n"));
  const lifetime = new AbortController();
  const calls: string[] = [];
  const state = { readOnly: false, fail: false };
  const ops = createClaudeThreads(root, lifetime.signal, () => state.readOnly, () => ({
    async resume(request) {
      await request.beforeSend();
      request.onStart();
      calls.push(request.threadId, request.workspace, request.prompt, request.deliveryId ?? "");
      if (state.fail) throw new Error("lost receipt");
      return "native-receipt";
    }
  }));
  return { ops, root, cwd, file, lifetime, calls, state };
}

test("Claude Code filters by workspace before paging, and limits history to this transcript", async t => {
  const { ops, cwd, root } = fixture(t);
  const list = { limit: 1, offset: 0, query: "question", allowedWorkspaces: [cwd] };
  assert.deepEqual((await ops["threads.list"](list)).map(row => row.id), [id]);
  assert.deepEqual(await ops["threads.list"]({ ...list, allowedWorkspaces: [root] }), []);
  const last = await ops["threads.history"]({ sessionId: id, limit: 1 });
  assert.equal(last.entries[0].record.id, "reply");
  assert.equal(last.entries[0].record.content, "answer");
  const first = await ops["threads.history"]({ sessionId: id, cursor: last.nextCursor });
  assert.deepEqual(first.entries.map(e => e.record.content), ["question"]);
  await assert.rejects(ops["threads.read"]({ threadId: "../" + id }));
});

test("Claude Code resumes the original session and checks the authorization inside the queue", async t => {
  const { ops, cwd, calls, state } = fixture(t);
  const delivery = { target: { sessionId: id }, deliveryId: "id-1", prompt: "exact input", executionOptions: {} };
  let checks = 0;
  const receipt = await ops["endpoint.execute"]({}, { nativeArgs: [delivery, null, () => { checks++; }] });
  assert.equal(receipt.nativeReceiptId, "native-receipt");
  assert.equal(receipt.openedThread, false);
  assert.equal(checks, 1);
  assert.deepEqual(calls, [id, cwd, delivery.prompt, "id-1"]);
  await assert.rejects(ops["endpoint.execute"]({}, { nativeArgs: [delivery, null, () => { state.readOnly = true; }] }), notSent);
  assert.equal(calls.length, 4);
});

test("Claude Code rejects unknown, duplicate and mismatched targets, and never retries an unconfirmed turn", async t => {
  const { ops, cwd, root, file, lifetime, calls, state } = fixture(t);
  const input = { threadId: id, prompt: "next" };
  await assert.rejects(ops["threads.send"]({ ...input, threadId: other }), notSent);
  await assert.rejects(ops["threads.send"]({ ...input, cwd: root }), notSent);
  await assert.rejects(ops["threads.send"]({ ...input, imagePaths: ["ignored.png"] }), notSent);
  await assert.rejects(ops["threads.send"](input, { signal: AbortSignal.abort() }), notSent);
  await assert.rejects(ops["endpoint.execute"]({}), notSent);
  assert.deepEqual(calls, []);
  state.fail = true;
  await assert.rejects(ops["threads.send"](input), { code: "AGENT_DELIVERY_UNCONFIRMED" });
  mkdirSync(path.join(root, "other"));
  copyFileSync(file, path.join(root, "other", id + ".jsonl"));
  await assert.rejects(ops["threads.send"]({ ...input, cwd }), notSent);
  lifetime.abort();
  await assert.rejects(ops["threads.send"](input), notSent);
  assert.equal(calls.length, 4);
});

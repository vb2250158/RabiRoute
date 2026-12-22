import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

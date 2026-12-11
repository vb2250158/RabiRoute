import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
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

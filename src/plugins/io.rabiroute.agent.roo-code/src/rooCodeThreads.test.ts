import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRooCodeThreads } from "./rooCodeThreads.js";

test("Agent Sessions reads the Roo Code CLI transcript and resumes the exact original task", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "roo-code-threads-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const id = "ee4c47f5-54b6-4f80-96d7-078090ca43b5";
  const taskDir = path.join(root, id);
  await fs.mkdir(taskDir);
  const task = { id, task: "test task", status: "completed", ts: 1000, workspace: "/work" };
  await fs.writeFile(path.join(root, "_index.json"), JSON.stringify({ entries: [task] }));
  await fs.writeFile(path.join(taskDir, "history_item.json"), JSON.stringify(task));
  await fs.writeFile(path.join(taskDir, "ui_messages.json"), JSON.stringify([
    { type: "say", say: "task", ts: 1000, text: "question" },
    { type: "say", say: "command_output", ts: 1001, text: "private tool output" },
    { type: "say", say: "text", ts: 1002, text: "answer" }
  ]));
  const sends: unknown[] = [];
  const threads = createRooCodeThreads({ tasksDir: root, notify: async (prompt, options) => {
    sends.push([prompt, options]);
    return { sessionId: id, sessionReason: "id" };
  } });
  const [thread] = await threads.list({ query: "test", limit: 3, offset: 0, allowedWorkspaces: ["/work"] });
  assert.equal(thread.id, id);
  assert.equal(thread.status, "completed");
  assert.equal((await threads.read(id)).cwd, "/work");
  const recent = await threads.history({ sessionId: id, limit: 1 });
  assert.equal(recent.entries[0].record.content, "answer");
  assert.equal((await threads.history({ sessionId: id, cursor: recent.nextCursor })).entries[0].record.content, "question");
  await assert.rejects(threads.send({ threadId: "76172ce8-f502-4443-83d5-758f19953d35", prompt: "no" }), { code: "DELIVERY_NOT_SENT" });
  await assert.rejects(threads.send({ threadId: id, cwd: "/else", prompt: "no" }), { code: "DELIVERY_NOT_SENT" });
  assert.equal((await threads.send({ threadId: id, prompt: "continue" })).acceptedBy, "roo_code_cli");
  assert.deepEqual(sends, [["continue", { sessionId: id, sessionReason: "id", workspace: "/work" }]]);
});

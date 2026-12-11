import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { listQwenNativeThreads, readQwenNativeMessages } from "./qwenNativeThreads.js";

test("Qwen Code reads its native archive by exact id and excludes internal thought and other sessions", async testContext => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-qwen-native-"));
  testContext.after(() => fs.rm(home, { recursive: true, force: true }));
  const dir = path.join(home, "projects", "workspace", "chats", "archive");
  const cwd = path.join(home, "workspace");
  const id = "123e4567-e89b-12d3-a456-426614174000";
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${id}.jsonl`), [
    { sessionId: id, cwd, type: "user", message: { role: "user", parts: [{ text: "hello" }] } },
    { sessionId: "different-session", type: "user", message: { parts: [{ text: "unrelated" }] } },
    { sessionId: id, type: "assistant", message: { role: "model", parts: [{ text: "internal thought", thought: true }, { text: "visible reply" }] } }
  ].map(value => JSON.stringify(value)).join("\n"));
  const [thread] = listQwenNativeThreads(home);
  assert.equal(thread.summary.archived, true);
  assert.equal(thread.summary.cwd, cwd);
  assert.deepEqual((await readQwenNativeMessages(thread)).map(row => [row.sequence, row.record.content]), [[1, "hello"], [3, "visible reply"]]);
});

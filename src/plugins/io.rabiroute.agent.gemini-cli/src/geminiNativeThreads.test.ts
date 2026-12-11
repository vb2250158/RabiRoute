import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { listGeminiNativeThreads, readGeminiNativeMessages } from "./geminiNativeThreads.js";
import { planGeminiDelivery } from "./geminiCli.js";

test("Gemini CLI exposes native visible messages after a rewind and resumes their exact session", async testContext => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-gemini-native-"));
  testContext.after(() => fs.rm(home, { recursive: true, force: true }));
  const cwd = path.join(home, "workspace");
  const slug = path.join(home, "tmp", "workspace");
  const chats = path.join(slug, "chats");
  const id = "123e4567-e89b-12d3-a456-426614174000";
  await fs.mkdir(chats, { recursive: true });
  await fs.writeFile(path.join(slug, ".project_root"), cwd);
  await fs.writeFile(path.join(chats, "session-example.jsonl"), [
    { sessionId: id, summary: "Native thread" },
    { id: "a", type: "user", content: [{ text: "hello" }] },
    { id: "b", type: "gemini", content: "rewound" },
    { $rewindTo: "b" },
    { id: "c", type: "gemini", content: "initial" },
    { $patch: { id: "c", content: [{ text: "changed" }] } },
    { id: "d", type: "info", content: "internal" }
  ].map(value => JSON.stringify(value)).join("\n"));
  const [thread] = listGeminiNativeThreads(home);
  assert.equal(thread.summary.cwd, cwd);
  assert.equal(thread.summary.title, "Native thread");
  assert.deepEqual((await readGeminiNativeMessages(thread)).map(row => [row.sequence, row.record.role, row.record.content]), [[1, "user", "hello"], [3, "assistant", "changed"]]);
  const plan = planGeminiDelivery("continue", "prompt.txt", { kind: "command", command: "gemini" }, { sessionId: id, workspace: cwd });
  assert.equal(plan.cwd, cwd);
  assert.equal(plan.mode, "resume");
  assert.ok(plan.args.includes(id));
  assert.ok(!plan.args.includes("--session-id"));
});

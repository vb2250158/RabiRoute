import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { listCopilotNativeThreads, readCopilotNativeMessages } from "./copilotNativeThreads.js";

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
  const [thread] = listCopilotNativeThreads(home);
  assert.equal(thread.summary.cwd, cwd);
  assert.equal(thread.summary.title, "Test native chat");
  assert.deepEqual((await readCopilotNativeMessages(thread)).map(row => [row.sequence, row.record.content]), [[2, "test question"], [4, "native reply"]]);
  await fs.writeFile(events, JSON.stringify({ type: "session.start", data: { sessionId: "different-session" } }));
  await assert.rejects(readCopilotNativeMessages(thread), /record changed/);
});

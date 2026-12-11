import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { iflowProjectKey } from "./iflowCliContract.js";
import { createIflowSessionOperations } from "./sessions.js";

test("iFlow Agent Services use its own project records, and verify exact same-session native delivery", async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), "rabi-iflow-service-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cwd = path.join(home, "project");
  const key = iflowProjectKey(cwd);
  const transcripts = path.join(home, "projects", key);
  await mkdir(transcripts, { recursive: true });
  await mkdir(path.join(home, "config"));
  await writeFile(path.join(home, "config", "projects.json"), JSON.stringify({ [key]: { path: cwd } }));
  const sessionId = "session-native";
  const file = path.join(transcripts, sessionId + ".jsonl");
  const first = { timestamp: "2026-01-01T00:00:00.000Z", type: "user", content: "Original question" };
  const transcript = JSON.stringify(first) + "\ninvalid line\n" +
    JSON.stringify({ message: { role: "model", parts: [{ text: "Original answer" }, { functionCall: { name: "fixture" } }] } }) + "\n";
  await writeFile(file, transcript);
  let commands = 0;
  let appendReceipt = true;
  const native = {
    home: () => home,
    async sendTurn(input: { cwd: string; sessionId: string; prompt: string; beforeStart?(): void | Promise<void> }) {
      assert.equal(input.cwd, cwd);
      assert.equal(input.sessionId, sessionId);
      await input.beforeStart?.();
      commands++;
      if (appendReceipt) await appendFile(file, JSON.stringify({ type: "user", content: input.prompt }) + "\n");
      return { transcriptPath: file, start: Buffer.byteLength(transcript), submittedPrompt: input.prompt };
    }
  };
  const operations = createIflowSessionOperations(new AbortController().signal, () => false, native);
  const sessions = await operations["threads.list"]({ query: "original", limit: 10, offset: 0, allowedWorkspaces: [cwd] });
  assert.deepEqual((sessions as { id: string }[]).map(session => session.id), [sessionId]);
  const history = await operations["threads.history"]({ sessionId, limit: 1 }) as { entries: { record: { content: string } }[]; nextCursor: string };
  assert.equal(history.entries[0].record.content, "Original answer");
  const older = await operations["threads.history"]({ sessionId, cursor: history.nextCursor }) as typeof history;
  assert.equal(older.entries[0].record.content, "Original question");
  assert.equal(commands, 0);
  await assert.rejects(async () => operations["threads.send"]({ threadId: sessionId, cwd: home, prompt: "Wrong project" }), /工作目录/);
  const delivery = { target: { sessionId }, prompt: "Follow-up", executionOptions: { cwd } };
  let checks = 0;
  const sent = await operations["endpoint.execute"]({}, { nativeArgs: [delivery, undefined, () => { checks++; }] });
  assert.equal((sent as { threadId: string }).threadId, sessionId);
  assert.equal(checks, 2);
  appendReceipt = false;
  await assert.rejects(async () => operations["threads.send"]({ threadId: sessionId, cwd, prompt: "Unconfirmed" }),
    { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId });
});

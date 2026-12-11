import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { confirmCursorNativeResult, listCursorNativeThreads, readCursorNativeMessages } from "./cursorNativeThreads.js";

test("Cursor Agent CLI resolves its native chat storage and reads only a unique exact transcript", async testContext => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-cursor-native-"));
  testContext.after(() => fs.rm(home, { recursive: true, force: true }));
  const cwd = path.join(home, "workspace");
  const id = "123e4567-e89b-12d3-a456-426614174000";
  const hash = createHash("md5").update(cwd).digest("hex");
  const store = path.join(home, "chats", hash, id);
  await fs.mkdir(store, { recursive: true });
  const db = new DatabaseSync(path.join(store, "store.db"));
  try {
    db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)");
    const metadata = Buffer.from(JSON.stringify({ agentId: id, name: "Native chat" })).toString("hex");
    db.prepare("INSERT INTO meta VALUES (?, ?)").run("0", metadata);
  } finally { db.close(); }

  const transcript = path.join(home, "projects", "workspace", "agent-transcripts");
  await fs.mkdir(path.join(transcript, id), { recursive: true });
  const messages = [
    { role: "user", message: { content: [{ type: "text", text: "original question" }] } },
    { role: "assistant", message: { content: [{ type: "tool-call", text: "internal" }, { type: "text", text: "native reply" }] } }
  ].map(value => JSON.stringify(value)).join("\n");
  await fs.writeFile(path.join(transcript, id, `${id}.jsonl`), messages);
  const [record] = listCursorNativeThreads(home, [cwd]);
  assert.equal(record.summary.id, id);
  assert.equal(record.summary.cwd, cwd);
  assert.equal(record.summary.title, "Native chat");
  assert.equal(listCursorNativeThreads(home, [path.join(home, "other")])[0].summary.cwd, undefined);
  assert.deepEqual((await readCursorNativeMessages(id, [home])).map(row => row.record.content), ["original question", "native reply"]);
  await fs.writeFile(path.join(transcript, `${id}.jsonl`), "fixture conflict");
  await assert.rejects(readCursorNativeMessages(id, [home]), /unambiguous/);
});

test("Cursor Agent CLI only confirms a terminal result from the selected chat", () => {
  const id = "123e4567-e89b-12d3-a456-426614174000";
  const result = { type: "result", subtype: "success", is_error: false, session_id: id, request_id: "fixture-native-receipt" };
  assert.equal(confirmCursorNativeResult(`info\n${JSON.stringify(result)}`, id), "fixture-native-receipt");
  assert.throws(() => confirmCursorNativeResult(JSON.stringify({ ...result, session_id: "other-chat" }), id), { code: "AGENT_DELIVERY_UNCONFIRMED" });
  assert.throws(() => confirmCursorNativeResult(JSON.stringify({ type: "system", subtype: "init", session_id: id }), id), { code: "AGENT_DELIVERY_UNCONFIRMED" });
});

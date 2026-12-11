import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { zstdCompressSync } from "node:zlib";
import { createZedNativeThreads } from "./zedNativeThreads.js";

test("Zed lists native threads and pages JSON/zstd history by the original thread ID", async t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "rabi-zed-threads-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const nativeDb = path.join(directory, "threads.db");
  const firstFolder = path.join(directory, "app");
  const secondFolder = path.join(directory, "tools");
  const database = new DatabaseSync(nativeDb);
  database.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, summary TEXT, updated_at TEXT, data_type TEXT, data BLOB, folder_paths TEXT)");
  const put = database.prepare("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?)");
  put.run("thread-exact", "Native Zed old + new", "2026-12-10T22:47:00Z", "zstd", zstdCompressSync(JSON.stringify({
    version: "0.3.0",
    messages: [
      { User: { id: "message-native", content: [{ Text: "Inspect the project." }] } },
      { Agent: { content: [{ Thinking: { text: "hidden reasoning" } }, { Text: "The project is ready." }] } },
      { Compaction: { Summary: "Internal summary" } }
    ]
  })), `${firstFolder}\n${secondFolder}`);
  put.run("other", "legacy", "2026-12-10T20:00:00Z", "json", Buffer.from(JSON.stringify({
    version: "0.2.0", messages: [{ role: "assistant", segments: [{ type: "text", text: "Legacy message" }] }]
  })), "");
  database.close();
  const operations = createZedNativeThreads(nativeDb);
  assert.deepEqual((await operations["threads.list"]({ query: "", limit: 10, offset: 0, allowedWorkspaces: [secondFolder] })).map(row => row.id), ["thread-exact"]);
  assert.equal((await operations["threads.read"]({ threadId: "thread-exact" })).cwd, firstFolder);
  assert.deepEqual(await operations["threads.members"]({ parentThreadId: "thread-exact", query: "", limit: 10, offset: 0, allowedWorkspaces: [] }), []);
  const latest = await operations["threads.history"]({ sessionId: "thread-exact", limit: 1 });
  assert.deepEqual(latest.entries.map(entry => entry.record.content), ["The project is ready."]);
  assert.equal(latest.direction, "older");
  const earlier = await operations["threads.history"]({ sessionId: "thread-exact", cursor: latest.nextCursor });
  assert.equal(earlier.entries[0].record.id, "message-native");
  assert.deepEqual(earlier.entries.map(entry => entry.record.content), ["Inspect the project."]);
  assert.equal((await operations["threads.history"]({ sessionId: "other" })).entries[0].record.content, "Legacy message");
  await assert.rejects(operations["threads.history"]({ sessionId: "other", cursor: latest.nextCursor }), /cursor/);
  await assert.rejects(operations["threads.read"]({ threadId: "unknown" }), { code: "ZED_THREAD_NOT_FOUND" });
  assert.throws(operations["endpoint.execute"], { code: "DELIVERY_NOT_SENT" });
});

test("Zed lists only native child sessions of the requested parent and reads their own history", async t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "rabi-zed-subagents-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const nativeDb = path.join(directory, "threads.db");
  const database = new DatabaseSync(nativeDb);
  database.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, summary TEXT, updated_at TEXT, data_type TEXT, data BLOB, folder_paths TEXT, parent_id TEXT)");
  const put = database.prepare("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)");
  const store = (id: string, parent: string | null, folder: string | null, time: string) =>
    put.run(id, id, time, "zstd", zstdCompressSync(JSON.stringify({
      version: "0.3.0", messages: [{ User: { id: "prompt-" + id, content: [{ Text: "Work for " + id }] } },
        { Agent: { content: [{ Text: "Reply from " + id }] } }]
    })), folder, parent);
  store("parent:a", null, directory, "2026-12-10T21:00:00Z");
  store("parent:b", null, directory, "2026-12-10T20:00:00Z");
  store("child:a1", "parent:a", null, "2026-12-10T22:00:00Z");
  store("child:a2", "parent:a", null, "2026-12-10T23:00:00Z");
  store("grandchild:a2", "child:a2", null, "2026-12-11T01:00:00Z");
  store("child:b", "parent:b", null, "2026-12-10T20:00:00Z");
  store("orphan", "missing", directory, "2026-12-10T19:00:00Z");
  database.close();
  const operations = createZedNativeThreads(nativeDb);
  const input = { query: "", limit: 20, offset: 0, allowedWorkspaces: [directory] };
  assert.deepEqual((await operations["threads.list"](input)).map(row => row.id), ["parent:a", "parent:b", "orphan"]);
  const members = await operations["threads.members"]({ ...input, parentThreadId: "parent:a", limit: 1 });
  assert.deepEqual(members.map(row => [row.id, row.parentThreadId, row.readOnly, row.cwd]), [["child:a2", "parent:a", true, directory]]);
  assert.deepEqual((await operations["threads.members"]({ ...input, parentThreadId: "parent:a", offset: 1 })).map(row => row.id), ["child:a1"]);
  assert.equal((await operations["threads.read"]({ threadId: "child:a2" })).cwd, directory);
  const history = await operations["threads.history"]({ sessionId: "child:a2", limit: 1 });
  assert.deepEqual(history.entries.map(entry => entry.record.content), ["Reply from child:a2"]);
  await assert.rejects(operations["threads.history"]({ sessionId: "child:b", cursor: history.nextCursor }), /cursor/);
  await assert.rejects(operations["threads.members"]({ ...input, parentThreadId: "missing" }), { code: "ZED_THREAD_NOT_FOUND" });
});

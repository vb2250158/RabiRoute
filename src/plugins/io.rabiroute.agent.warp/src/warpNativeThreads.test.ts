import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { handleAgentThreadRequest } from "@rabiroute/host-api/agentThreads";
import { installAgentAdapterManifestReader } from "@rabiroute/host-api/shared/agentAdapterCapabilities";
import type { AgentManagerOperationInvoker } from "@rabiroute/host-api/agentAdapters/managerInvocation";
import type { AgentNativeOperation } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentAdapterInvocation } from "@rabiroute/plugin-sdk";
import { createWarpNativeThreads } from "./warpNativeThreads.js";

function varint(value: number) {
  const bytes = [];
  for (; value >= 128; value = Math.floor(value / 128)) bytes.push((value % 128) | 128);
  return Buffer.from([...bytes, value]);
}

function wire(number: number, value: string | Buffer | number): Buffer {
  if (typeof value === "number") return Buffer.concat([varint(number << 3), varint(value)]);
  const bytes = Buffer.from(value);
  return Buffer.concat([varint((number << 3) | 2), varint(bytes.length), bytes]);
}

test("Warp enumerates native IDs, restores old metadata and reads only the original root transcript", async t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "rabi-warp-native-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "warp.sqlite");
  const database = new DatabaseSync(file);
  database.exec("CREATE TABLE agent_conversations (conversation_id TEXT, last_modified_at TEXT); CREATE TABLE agent_tasks (conversation_id TEXT, task_id TEXT, task BLOB);");
  database.prepare("INSERT INTO agent_conversations VALUES (?, ?)").run("conversation-a", "2026-12-10 20:00:00");
  const userQuery = Buffer.concat([wire(1, "Review the patch"), wire(2, wire(1, wire(1, directory)))]);
  const user = Buffer.concat([wire(1, "user-native"), wire(2, userQuery), wire(14, wire(1, 1_700_000_000))]);
  const answer = wire(3, wire(1, "Review complete"));
  const hidden = wire(15, wire(1, "hidden reasoning"));
  const root = Buffer.concat([wire(1, "task-root"), wire(2, "Patch review"), wire(5, user), wire(5, hidden), wire(5, answer)]);
  const child = Buffer.concat([wire(1, "task-child"), wire(3, wire(1, "task-root")), wire(5, wire(3, wire(1, "child reply")))]);
  const insert = database.prepare("INSERT INTO agent_tasks VALUES (?, ?, ?)");
  insert.run("conversation-a", "task-root", root);
  insert.run("conversation-a", "task-child", child);
  database.close();
  const operations = createWarpNativeThreads([file]);
  const list = await operations["threads.list"]({ query: "review", limit: 20, offset: 0, allowedWorkspaces: [directory] });
  assert.deepEqual(list.map(row => row.id), ["conversation-a"]);
  assert.equal((await operations["threads.read"]({ threadId: "conversation-a" })).title, "Patch review");
  assert.deepEqual(await operations["threads.members"]({ parentThreadId: "conversation-a", query: "", limit: 10, offset: 0, allowedWorkspaces: [] }), []);
  const latest = await operations["threads.history"]({ sessionId: "conversation-a", limit: 1 });
  assert.equal(latest.direction, "older");
  assert.deepEqual(latest.entries.map(entry => entry.record.content), ["Review complete"]);
  const previous = await operations["threads.history"]({ sessionId: "conversation-a", cursor: latest.nextCursor });
  assert.deepEqual(previous.entries.map(entry => entry.record), [{
    type: "message", role: "user", content: "Review the patch", id: "user-native", timestamp: "2023-11-14T22:13:20.000Z"
  }]);
  await assert.rejects(operations["threads.read"]({ threadId: "task-root" }), { code: "WARP_CONVERSATION_NOT_FOUND" });
  assert.throws(operations["endpoint.execute"], { code: "DELIVERY_NOT_SENT" });
});

test("the shared Agent API exposes Warp independent local children and keeps exact child history", async t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "rabi-warp-subagents-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, "warp.sqlite");
  const otherFile = path.join(directory, "warp-other.sqlite");
  function seed(store: string, conversations: Array<[string, string | null, { remote?: boolean; hasTask?: boolean }]>) {
    const database = new DatabaseSync(store);
    database.exec("CREATE TABLE agent_conversations (conversation_id TEXT, last_modified_at TEXT, conversation_data TEXT, summary TEXT); CREATE TABLE agent_tasks (conversation_id TEXT, task_id TEXT, task BLOB);");
    const put = database.prepare("INSERT INTO agent_conversations VALUES (?, ?, ?, ?)");
    const putTask = database.prepare("INSERT INTO agent_tasks VALUES (?, ?, ?)");
    for (const [id, parent, options] of conversations) {
      put.run(id, "2026-12-10 20:00:00",
        JSON.stringify({ parent_conversation_id: parent, agent_name: id, is_remote_child: options.remote, server_conversation_token: "not public" }),
        JSON.stringify({ title: id, initial_working_directory: parent ? undefined : directory, is_restorable: true }));
      if (options.hasTask === false) continue;
      const taskId = "root-" + id;
      putTask.run(id, taskId, Buffer.concat([wire(1, taskId), wire(5, wire(2, wire(1, "Prompt to " + id))), wire(5, wire(3, wire(1, "Reply from " + id)))]));
    }
    // A dependency within the same conversation is a plan task, not an orchestrated child.
    if (store === file) putTask.run("parent", "todo", Buffer.concat([wire(1, "todo"), wire(3, wire(1, "root-parent"))]));
    database.close();
  }
  seed(file, [["parent", null, {}], ["other-parent", null, {}], ["child-1", "parent", {}], ["child-2", "parent", {}],
    ["child-other", "other-parent", {}], ["remote-shadow", "parent", { remote: true }], ["awaiting-data", "parent", { hasTask: false }]]);
  seed(otherFile, [["foreign-child", "parent", {}]]);
  const operations = createWarpNativeThreads([file, otherFile]);
  const registeredOperations: Record<string, AgentNativeOperation> = operations;
  const descriptor = JSON.parse(readFileSync(new URL("../agent-adapter.json", import.meta.url), "utf8"));
  t.after(installAgentAdapterManifestReader(() => [descriptor.manifest]));
  const invokeAgentOperation: AgentManagerOperationInvoker = async <T>(type: string, operation: string, payload: unknown, invocation?: AgentAdapterInvocation) => {
    assert.equal(type, "warp");
    return await registeredOperations[operation](payload, invocation) as T;
  };
  const opts = { allowedWorkspaces: [directory], invokeAgentOperation };
  const pageOne = await handleAgentThreadRequest({ action: "list", agentAdapter: "warp", parentThreadId: "parent", limit: 1 }, opts);
  assert.equal(pageOne.statusCode, 200);
  assert.equal(pageOne.data.nextOffset, 1);
  assert.deepEqual((pageOne.data.threads as Array<{ id: string; parentThreadId?: string; readOnly?: boolean }>).map(item =>
    [item.id, item.parentThreadId, item.readOnly]), [["child-1", "parent", true]]);
  const pageTwo = await handleAgentThreadRequest({ action: "list", agentAdapter: "warp", parentThreadId: "parent", offset: 1 }, opts);
  assert.deepEqual((pageTwo.data.threads as Array<{ id: string }>).map(item => item.id), ["child-2"]);
  const detail = await handleAgentThreadRequest({ action: "read", agentAdapter: "warp", threadId: "child-1", history: { limit: 1 } }, opts);
  const history = detail.data.history as { entries: Array<{ record: { content: string } }>; nextCursor: string };
  assert.deepEqual(history.entries.map(item => item.record.content), ["Reply from child-1"]);
  const metadata = await handleAgentThreadRequest({ action: "read", agentAdapter: "warp", threadId: "child-1" }, opts);
  assert.equal((metadata.data.thread as { cwd?: string }).cwd, directory);
  await assert.rejects(operations["threads.history"]({ sessionId: "child-2", cursor: history.nextCursor }), /cursor/);
  await assert.rejects(operations["threads.read"]({ threadId: "todo" }), { code: "WARP_CONVERSATION_NOT_FOUND" });
});

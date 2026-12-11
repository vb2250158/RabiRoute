import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { filterNativeAgentThreads, pageNativeAgentThreadMessages, type NativeThreadMessageEntry } from "./managerNativeOperations.js";

test("native thread filtering applies workspace and query before the newest-first page", () => {
  const workspace = path.resolve("fixture-workspace");
  const items = [
    { id: "a", title: "Sample first", cwd: workspace, updatedAt: "2026-01-01" },
    { id: "b", title: "Sample latest", cwd: workspace, updatedAt: "2026-01-03" },
    { id: "c", title: "Sample outside", cwd: path.resolve("fixture-other"), updatedAt: "2026-01-05" },
    { id: "d", title: "Other", cwd: workspace, updatedAt: "2026-01-04" }
  ];
  assert.deepEqual(filterNativeAgentThreads(items, { query: "sample", allowedWorkspaces: [`${workspace}${path.sep}`], offset: 1, limit: 1 }).map(item => item.id), ["a"]);
});

test("native history cursor retains original sequence across new messages and is tied to the same session", () => {
  const entry = (sequence: number): NativeThreadMessageEntry => ({ sequence, record: { type: "message", role: "user", content: `message ${sequence}` } });
  const older = [entry(2), entry(5), entry(11), entry(20)];
  const first = pageNativeAgentThreadMessages("session-a", "test-owner", older, { limit: 2 });
  assert.deepEqual(first.entries.map(item => item.sequence), [11, 20]);
  assert.ok(first.nextCursor);
  const next = pageNativeAgentThreadMessages("session-a", "test-owner", [...older, entry(22)], { limit: 2, cursor: first.nextCursor });
  assert.deepEqual(next.entries.map(item => item.sequence), [2, 5]);
  assert.equal(next.nextCursor, undefined);
  assert.throws(() => pageNativeAgentThreadMessages("session-b", "test-owner", older, { cursor: first.nextCursor }), /cursor/);
});

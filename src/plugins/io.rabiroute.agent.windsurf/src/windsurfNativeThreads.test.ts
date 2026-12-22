import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createWindsurfNativeThreads } from "./windsurfNativeThreads.js";

test("Windsurf exposes native Cascade transcript trajectories and pages visible text", async t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "rabi-windsurf-native-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(path.join(directory, "trajectory-a.jsonl"), [
    { status: "done", type: "user_input", trajectory_id: "different", user_input: { user_response: "foreign" } },
    { status: "done", type: "user_input", user_input: { user_response: "Inspect the workspace" } },
    { status: "done", type: "code_action", code_action: { new_content: "not a chat message" } },
    { status: "pending", type: "planner_response", planner_response: { response: "unfinished" } },
    { status: "done", id: "step-a", timestamp: "2026-12-22T06:00:00Z", type: "planner_response", planner_response: { response: "Workspace inspected" } }
  ].map(record => JSON.stringify(record)).join("\n") + "\n{");
  writeFileSync(path.join(directory, "notes.txt"), "This is not a Cascade artifact");
  const operations = createWindsurfNativeThreads(directory);
  const items = await operations["threads.list"]({ query: "inspect", limit: 10, offset: 0, allowedWorkspaces: [] });
  assert.deepEqual(items.map(row => row.id), ["trajectory-a"]);
  assert.equal(items[0].readOnly, true);
  assert.equal((await operations["threads.read"]({ threadId: "trajectory-a" })).title, "Inspect the workspace");
  const latest = await operations["threads.history"]({ sessionId: "trajectory-a", limit: 1 });
  assert.deepEqual(latest.entries.map(entry => entry.record.content), ["Workspace inspected"]);
  assert.equal(latest.entries[0].record.id, "step-a");
  assert.equal(latest.entries[0].record.timestamp, "2026-12-22T06:00:00Z");
  assert.equal(latest.direction, "older");
  const earlier = await operations["threads.history"]({ sessionId: "trajectory-a", cursor: latest.nextCursor });
  assert.deepEqual(earlier.entries.map(entry => entry.record.content), ["Inspect the workspace"]);
  await assert.rejects(operations["threads.history"]({ sessionId: "../trajectory-a" }), { code: "WINDSURF_TRANSCRIPT_NOT_FOUND" });
  assert.throws(operations["endpoint.execute"], { code: "DELIVERY_NOT_SENT" });
  assert.throws(operations["threads.send"], { code: "DELIVERY_NOT_SENT" });
});

test("Windsurf reads multiple batches and stops work when the request or plugin is disposed", async t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "rabi-windsurf-batch-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (let i = 0; i < 23; i++) writeFileSync(path.join(directory, i + ".jsonl"), JSON.stringify({
    status: "done", type: "user_input", user_input: { user_response: "Question " + i }
  }));
  const lifetime = new AbortController();
  const ops = createWindsurfNativeThreads(directory, lifetime.signal);
  const list = { query: "question", limit: 30, offset: 0, allowedWorkspaces: [] };
  assert.equal((await ops["threads.list"](list)).length, 23);
  await assert.rejects(ops["threads.list"](list, { signal: AbortSignal.abort() }), { name: "AbortError" });
  await assert.rejects(ops["threads.read"]({ threadId: "2" }, { assertCurrent() { throw new Error("stale"); } }), /stale/);
  lifetime.abort();
  await assert.rejects(ops["threads.history"]({ sessionId: "3" }), { name: "AbortError" });
});

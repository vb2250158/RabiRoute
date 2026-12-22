import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import {
  baseClaudeCodeState,
  createClaudeCodeNotifier,
  waitForClaudeProcess,
  type ClaudeCodeChild,
  type ClaudeCodeState,
  type ClaudeCodeStateStore
} from "./claudeCode.js";
import { renderRabiDelivery, type RabiDeliveryEnvelope } from "@rabiroute/host-api/shared/rabiMessage";

const firstSession = "550e8400-e29b-41d4-a716-446655440000";
const secondSession = "11111111-1111-1111-1111-111111111111";
const testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-claude-code-"));

test.after(() => { fs.rmSync(testDataDir, { recursive: true, force: true }); });

function envelope(deliveryId = "delivery-1"): RabiDeliveryEnvelope {
  return {
    messageSource: { type: "system", eventType: "manual_test", eventName: "手动测试", eventId: "test-event" },
    messageContent: "RabiRoute Claude Code adapter smoke test.",
    sentAt: "2027-01-02T03:04:05.000Z",
    deliveryId
  };
}

function memoryStore(): ClaudeCodeStateStore {
  let state: ClaudeCodeState = { ...baseClaudeCodeState("memory://claude-code-state.json") };
  return {
    path: state.statePath!,
    read: () => state,
    write: next => { state = next; }
  };
}

type SpawnedRun = Readonly<{ command: string; args: readonly string[]; options: Record<string, unknown>; child: ClaudeCodeChild }>;

function recordingSpawn(): { runs: SpawnedRun[]; spawn: (command: string, args: readonly string[], options: Record<string, unknown>) => ClaudeCodeChild } {
  const runs: SpawnedRun[] = [];
  return {
    runs,
    spawn(command, args, options) {
      const child = new ChildProcess();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      runs.push({ command, args, options, child: child as unknown as ClaudeCodeChild });
      return child as unknown as ClaudeCodeChild;
    }
  };
}

function complete(run: SpawnedRun, payload: Record<string, unknown>, code = 0, stderr = ""): void {
  const child = run.child;
  (child.stdout as PassThrough).end(JSON.stringify(payload));
  (child.stderr as PassThrough).end(stderr);
  (run.child as unknown as ChildProcess).emit("close", code, null);
}

test("A bound delivery runs exactly one claude -p turn that resumes the same session", async () => {
  const recorder = recordingSpawn();
  const notifier = createClaudeCodeNotifier({
    env: {},
    dataDir: testDataDir,
    routeFields: { claudeSessionId: firstSession, claudeSessionName: "Bound", claudeCwd: process.cwd() },
    stateStore: memoryStore(),
    spawnProcess: recorder.spawn,
    existsDirectory: () => true,
    now: () => new Date("2027-01-02T03:04:05.000Z")
  });
  const pending = notifier.notify(envelope());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(recorder.runs.length, 1);
  const run = recorder.runs[0]!;
  assert.equal(run.command, "claude");
  assert.deepEqual(run.args.slice(0, 5), ["-p", "--output-format", "json", "--resume", firstSession]);
  assert.equal(run.args.includes("--session-id"), false);
  assert.equal(run.args.at(-1), renderRabiDelivery(envelope()));
  assert.equal(run.options.cwd, process.cwd());
  complete(run, { type: "result", subtype: "success", result: "ok", session_id: firstSession });
  await pending;
  const state = notifier.readState();
  assert.equal(state.bound, true);
  assert.equal(state.monitorThreadId, firstSession);
  assert.equal(state.lastSessionId, firstSession);
  assert.equal(state.notificationCount, 1);
  assert.equal(state.recentDeliveries?.[0]?.outcome, "completed");
});

test("A delivery without a bound session fixes a new identity and records it for binding", async () => {
  const recorder = recordingSpawn();
  const notifier = createClaudeCodeNotifier({
    env: {},
    dataDir: testDataDir,
    routeFields: { claudeSessionName: "Fresh", claudeCwd: process.cwd() },
    stateStore: memoryStore(),
    spawnProcess: recorder.spawn,
    randomUUID: () => firstSession,
    existsDirectory: () => true
  });
  const pending = notifier.notify(envelope("create-1"));
  await new Promise(resolve => setImmediate(resolve));
  const run = recorder.runs[0]!;
  assert.deepEqual(run.args.slice(0, 4), ["-p", "--output-format", "json", "--session-id"]);
  assert.equal(run.args[4], firstSession);
  assert.equal(run.args[5], "--name");
  assert.equal(run.args[6], "Fresh");
  complete(run, { session_id: firstSession, result: "created" });
  await pending;
  const state = notifier.readState();
  assert.equal(state.lastCreatedSessionId, firstSession);
  assert.equal(state.lastCreatedSessionName, "Fresh");
});

test("Two deliveries on the same notifier keep a single session identity", async () => {
  const recorder = recordingSpawn();
  const notifier = createClaudeCodeNotifier({
    env: {},
    dataDir: testDataDir,
    routeFields: { claudeSessionId: firstSession, claudeCwd: process.cwd() },
    stateStore: memoryStore(),
    spawnProcess: recorder.spawn,
    existsDirectory: () => true
  });
  const first = notifier.notify(envelope("delivery-a"));
  await new Promise(resolve => setImmediate(resolve));
  complete(recorder.runs[0]!, { session_id: firstSession, result: "one" });
  await first;

  const second = notifier.notify(envelope("delivery-b"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(recorder.runs.length, 2);
  assert.deepEqual(recorder.runs[1]!.args.slice(3, 5), ["--resume", firstSession]);
  complete(recorder.runs[1]!, { session_id: firstSession, result: "two" });
  await second;
  assert.equal(recorder.runs[1]!.args.includes("--session-id"), false);
  assert.equal(notifier.readState().notificationCount, 2);
});

test("A returned session that is not the bound one fails closed", async () => {
  const recorder = recordingSpawn();
  const notifier = createClaudeCodeNotifier({
    env: {},
    dataDir: testDataDir,
    routeFields: { claudeSessionId: firstSession, claudeCwd: process.cwd() },
    stateStore: memoryStore(),
    spawnProcess: recorder.spawn,
    existsDirectory: () => true
  });
  const pending = notifier.notify(envelope("mismatch"));
  await new Promise(resolve => setImmediate(resolve));
  complete(recorder.runs[0]!, { session_id: secondSession, result: "elsewhere" });
  await assert.rejects(pending, (error: Error & { category?: string }) => {
    assert.equal(error.category, "session-mismatch");
    assert.match(error.message, /不一致/);
    return true;
  });
  const state = notifier.readState();
  assert.equal(state.bound, false);
  assert.equal(state.lastNotificationErrorCategory, "session-mismatch");
  assert.equal(state.recentDeliveries?.[0]?.outcome, "unknown");
});

test("A missing session is reported as session-missing instead of creating another one", async () => {
  const recorder = recordingSpawn();
  const notifier = createClaudeCodeNotifier({
    env: {},
    dataDir: testDataDir,
    routeFields: { claudeSessionId: firstSession, claudeCwd: process.cwd() },
    stateStore: memoryStore(),
    spawnProcess: recorder.spawn,
    existsDirectory: () => true
  });
  const pending = notifier.notify(envelope("missing"));
  await new Promise(resolve => setImmediate(resolve));
  complete(recorder.runs[0]!, { is_error: true }, 1, `No conversation found with session ID: ${firstSession}`);
  await assert.rejects(pending, (error: Error & { category?: string }) => {
    assert.equal(error.category, "session-missing");
    return true;
  });
  assert.equal(recorder.runs.length, 1);
  assert.match(notifier.readState().lastNotificationError ?? "", /会话不存在/);
});

test("Replaying the same delivery ID never spawns a second turn", async () => {
  const recorder = recordingSpawn();
  const notifier = createClaudeCodeNotifier({
    env: {},
    dataDir: testDataDir,
    routeFields: { claudeSessionId: firstSession, claudeCwd: process.cwd() },
    stateStore: memoryStore(),
    spawnProcess: recorder.spawn,
    existsDirectory: () => true
  });
  const pending = notifier.notify(envelope("replay"));
  await new Promise(resolve => setImmediate(resolve));
  complete(recorder.runs[0]!, { session_id: firstSession, result: "done" });
  await pending;
  await notifier.notify(envelope("replay"));
  assert.equal(recorder.runs.length, 1);

  const failing = notifier.notify(envelope("replay-2"));
  await new Promise(resolve => setImmediate(resolve));
  complete(recorder.runs[1]!, {}, 1, "boom");
  await assert.rejects(failing);
  await assert.rejects(notifier.notify(envelope("replay-2")), /不会再运行/);
  assert.equal(recorder.runs.length, 2);
});

test("A missing workspace directory fails before any CLI process starts", async () => {
  const recorder = recordingSpawn();
  const notifier = createClaudeCodeNotifier({
    env: {},
    dataDir: testDataDir,
    routeFields: { claudeSessionId: firstSession, claudeCwd: "C:\\definitely-missing-directory" },
    stateStore: memoryStore(),
    spawnProcess: recorder.spawn,
    existsDirectory: () => false
  });
  await assert.rejects(notifier.notify(envelope("no-dir")), (error: Error & { category?: string }) => {
    assert.equal(error.category, "workspace");
    return true;
  });
  assert.equal(recorder.runs.length, 0);
});

test("An invalid bound session ID is rejected instead of being passed to --resume", async () => {
  const recorder = recordingSpawn();
  const notifier = createClaudeCodeNotifier({
    env: {},
    dataDir: testDataDir,
    routeFields: { claudeSessionId: "my-named-session", claudeCwd: process.cwd() },
    stateStore: memoryStore(),
    spawnProcess: recorder.spawn,
    existsDirectory: () => true
  });
  await assert.rejects(notifier.notify(envelope("bad-id")), (error: Error & { category?: string }) => {
    assert.equal(error.category, "invalid-session-id");
    return true;
  });
  assert.equal(recorder.runs.length, 0);
});

test("A timeout stops the process tree and reports one timeout for this delivery only", async () => {
  const recorder = recordingSpawn();
  const stopped: string[] = [];
  const notifier = createClaudeCodeNotifier({
    env: {},
    dataDir: testDataDir,
    routeFields: { claudeSessionId: firstSession, claudeCwd: process.cwd() },
    stateStore: memoryStore(),
    spawnProcess: recorder.spawn,
    existsDirectory: () => true,
    deliveryTimeoutMs: 20,
    stopProcessTree: async child => { stopped.push(String(child.pid ?? "unknown")); }
  });
  const pending = notifier.notify(envelope("slow"));
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setTimeout(resolve, 40));
  complete(recorder.runs[0]!, {});
  await assert.rejects(pending, (error: Error & { category?: string }) => {
    assert.equal(error.category, "timeout");
    return true;
  });
  assert.equal(stopped.length, 1);
  assert.equal(notifier.readState().lastNotificationErrorCategory, "timeout");
});

test("Long prompts reach the CLI through the private file instruction", async () => {
  const recorder = recordingSpawn();
  const notifier = createClaudeCodeNotifier({
    env: {},
    dataDir: testDataDir,
    routeFields: { claudeSessionId: firstSession, claudeCwd: process.cwd() },
    stateStore: memoryStore(),
    spawnProcess: recorder.spawn,
    existsDirectory: () => true
  });
  const long = envelope("long");
  const pending = notifier.notify({ ...long, messageContent: "y".repeat(8_000) });
  await new Promise(resolve => setImmediate(resolve));
  const run = recorder.runs[0]!;
  assert.match(run.args.at(-1)!, /Read the complete UTF-8 task file/);
  assert.equal(run.args.includes("y".repeat(8_000)), false);
  complete(run, { session_id: firstSession });
  await pending;
});

test("An explicit per-delivery thread ID is the authoritative target session", async () => {
  const recorder = recordingSpawn();
  const notifier = createClaudeCodeNotifier({
    env: {},
    dataDir: testDataDir,
    routeFields: { claudeSessionId: firstSession, claudeCwd: process.cwd() },
    stateStore: memoryStore(),
    spawnProcess: recorder.spawn,
    existsDirectory: () => true
  });
  const pending = notifier.notify(envelope("explicit"), { threadId: secondSession });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(recorder.runs[0]!.args.slice(3, 5), ["--resume", secondSession]);
  complete(recorder.runs[0]!, { session_id: secondSession, result: "ok" });
  await pending;
  assert.equal(notifier.readState().monitorThreadId, secondSession);
  await assert.rejects(notifier.notify(envelope("explicit-bad"), { threadId: "not-a-uuid" }), (error: Error & { category?: string }) => {
    assert.equal(error.category, "invalid-session-id");
    return true;
  });
  assert.equal(recorder.runs.length, 1);
});

test("The process waiter resolves on close after a timeout without inventing success", async () => {
  const child = new ChildProcess();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  let stopped = 0;
  const waiting = waitForClaudeProcess(child as unknown as ClaudeCodeChild, 10, async () => { stopped += 1; });
  await new Promise(resolve => setTimeout(resolve, 25));
  child.emit("close", 0, null);
  const outcome = await waiting;
  assert.equal(outcome.timedOut, true);
  assert.equal(stopped, 1);
  assert.equal(outcome.code, 0);
});

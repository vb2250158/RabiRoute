import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { AsyncLocalStorage } from "node:async_hooks";
import { AgentRequestStore, AgentRequestStoreUnavailableError } from "./store.js";
import { executeEndpointAgentDelivery, EndpointDeliveryRecovery, type EndpointDeliveryOptions } from "./endpointDelivery.js";
import { configureTimeouts, readTimeoutOverrides } from "../shared/timeoutSettings.js";
import { acquireFileLockSync } from "../shared/filePersistence.js";
import { createOperationContext, installDataMutationAuditSink, runWithOperationContext } from "../observability/dataMutationAudit.js";

const preparation = () => ({ source: { threadId: "fixture-source", agentType: "agent" }, target: { threadId: "fixture-target", agentType: "agent" },
  responsePolicy: "required" as const, responseInstruction: "Return the fixture result." });

test("a later request can recover a failed initialization after the original child closes", { timeout: 15000 }, async t => {
  const f = await fixture(t), worker = path.join(f.root, "recoverable-worker.mjs");
  const store = f.store(undefined, { workerURL: pathToFileURL(worker), timeoutMs: 3000 });
  await assert.rejects(store.ready(), AgentRequestStoreUnavailableError);
  const source = new URL(import.meta.url.endsWith(".ts") ? "./persistenceWorker.ts" : "./persistenceWorker.js", import.meta.url).href;
  await fs.writeFile(worker, `await import(${JSON.stringify(source)});`);
  await Promise.all([store.ready(), store.ready(), store.ready()]);
  const created = await store.prepare(preparation());
  assert.equal(store.get(created.requestId!)?.status, "pending_delivery");
});

test("owner accepts the public timeout range and its real worker consumes only the committed timeout snapshot", { timeout: 15000 }, async t => {
  const previous = readTimeoutOverrides(), secret = process.env.RABI_TEST_PRIVATE_WORKER_VALUE;
  t.after(() => { configureTimeouts(previous); if (secret === undefined) delete process.env.RABI_TEST_PRIVATE_WORKER_VALUE; else process.env.RABI_TEST_PRIVATE_WORKER_VALUE = secret; });
  configureTimeouts({ ...previous, "backend.agentRequests.store.owner.timeoutMs": 600000, "storage.deliveryOwnerLock": 50 });
  process.env.RABI_TEST_PRIVATE_WORKER_VALUE = "fixture-private-value";
  // The launcher must read the configuration owner, not copy a mutable environment string.
  process.env.RABIROUTE_TIMEOUT_OVERRIDES = JSON.stringify({ "storage.deliveryOwnerLock": 1000 });
  const f = await fixture(t), owner = f.store();
  await owner.ready();
  const prepared = await owner.prepare(preparation());
  assert.equal(owner.get(prepared.requestId!)?.status, "pending_delivery");
  await owner.close();

  const release = acquireFileLockSync(`${f.statePath}.owner.lock`);
  t.after(release);
  const worker = path.join(f.root, "timeout-worker.mjs"), evidence = path.join(f.root, "timeout-evidence.json");
  const source = new URL(import.meta.url.endsWith(".ts") ? "./persistenceWorker.ts" : "./persistenceWorker.js", import.meta.url).href;
  const settings = new URL(import.meta.url.endsWith(".ts") ? "../shared/timeoutSettings.ts" : "../shared/timeoutSettings.js", import.meta.url).href;
  await fs.writeFile(worker, `import fs from 'node:fs';
const { readTimeoutOverrides } = await import(${JSON.stringify(settings)});
const snapshot = readTimeoutOverrides();
const open = fs.openSync, now = Date.now; let elapsed = 0, attempts = 0;
Date.now = () => now() + elapsed;
fs.openSync = function(file, ...args) {
  if (String(file) === process.argv[2] + '.owner.lock') {
    attempts++; elapsed += 10;
    fs.writeFileSync(${JSON.stringify(evidence)}, JSON.stringify({ attempts, snapshot, privateValue: process.env.RABI_TEST_PRIVATE_WORKER_VALUE ?? null }));
  }
  return Reflect.apply(open, this, [file, ...args]);
};
await import(${JSON.stringify(source)});
`);
  const contender = f.store(undefined, { workerURL: pathToFileURL(worker) });
  await assert.rejects(contender.ready(), AgentRequestStoreUnavailableError);
  await contender.close();
  const result = JSON.parse(await fs.readFile(evidence, "utf8"));
  assert.equal(result.snapshot["storage.deliveryOwnerLock"], 50);
  assert.equal(result.snapshot["backend.agentRequests.store.owner.timeoutMs"], 600000);
  assert.equal(result.privateValue, null);
  assert.ok(result.attempts >= 1 && result.attempts <= 5, "the real lock acquisition must consume the 50 ms override, not its 1000 ms default");
  for (const timeoutMs of [0, 2.5, 2147483648]) assert.throws(() => f.store(undefined, { timeoutMs }), /expected integer milliseconds/);
});

async function fixture(t: test.TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-agent-request-worker-"));
  const owners = new Set<AgentRequestStore>(), statePath = path.join(root, "agent-requests.json");
  t.after(async () => { await Promise.allSettled([...owners].map(owner => owner.close())); await fs.rm(root, { recursive: true, force: true }); });
  return { root, statePath, store(now?: () => Date, options?: ConstructorParameters<typeof AgentRequestStore>[2]) {
    const owner = new AgentRequestStore(statePath, now, options); owners.add(owner); return owner;
  } };
}
async function until(predicate: () => Promise<boolean> | boolean, timeoutMs = 5000) {
  const deadline = performance.now() + timeoutMs;
  while (!(await predicate())) { if (performance.now() >= deadline) throw new Error("Fixture condition did not become true."); await delay(10); }
}
type PauseStage = "before" | "after" | "reply" | "mismatch";
async function controlledWorker(root: string, stage?: PauseStage) {
  const source = new URL(import.meta.url.endsWith(".ts") ? "./persistenceWorker.ts" : "./persistenceWorker.js", import.meta.url).href;
  const file = path.join(root, "controlled-worker.mjs");
  await fs.writeFile(file, `import fs from 'node:fs';
const root = ${JSON.stringify(root)};
const original = fs.renameSync;
import { deserialize, serialize } from "node:v8";
const stage = ${JSON.stringify(stage)};
const pause = when => {
  if (stage !== when) return;
  const gate = root + "/pause-" + when;
  if (!fs.existsSync(gate)) return;
  fs.appendFileSync(root + "/writes", "x");
  process.send({ paused: when });
  const latch = new Int32Array(new SharedArrayBuffer(4));
  while (fs.existsSync(gate)) Atomics.wait(latch, 0, 0, 10);
};
if (stage === "reply" || stage === "mismatch") {
  const send = process.send.bind(process);
  process.send = function(message, ...rest) {
    if (message.channel === "agent-request-value" && message.id !== "ready" && message.end && !message.sequence) {
      pause(stage);
      if (stage === "mismatch") {
        const value = deserialize(message.bytes);
        message.bytes = serialize({ ...value, revision: value.revision + 1 });
      }
    }
    return send(message, ...rest);
  };
}
fs.renameSync = function(source, destination) {
  fs.writeFileSync(root + '/entered', '1');
  while (fs.existsSync(root + '/hold')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  if (fs.existsSync(root + '/fail')) throw new Error('fixture durable replacement failed');
  pause("before");
  original(source, destination);
  pause("after");
  if (fs.existsSync(root + '/die')) process.exit(81);
};
await import(${JSON.stringify(source)});
`);
  return pathToFileURL(file);
}

async function pauseAcknowledgement(t: test.TestContext, when: PauseStage) {
  const f = await fixture(t), store = f.store(undefined, { workerURL: await controlledWorker(f.root, when), timeoutMs: 60_000 });
  await store.ready();
  const child = (store as any).child as import("node:child_process").ChildProcess;
  const gate = path.join(f.root, "pause-" + when);
  const entered = new Promise<void>(resolve => child.on("message", (message: any) => {
    if (message?.paused === when) resolve();
  }));
  const release = () => fs.rm(gate, { force: true });
  const arm = async () => {
    await fs.writeFile(gate, "1");
    t.mock.timers.enable({ apis: ["setTimeout"] });
  };
  return { ...f, store, child, arm, entered, release };
}

for (const when of ["before", "after"] as const) {
  test("late owner reply " + when + " replacement publishes once without replaying the write", { timeout: 30_000 }, async t => {
    const f = await pauseAcknowledgement(t, when), { store, child } = f;
    const prepared = await store.prepare(preparation());
    await store.commit(prepared);
    const id = prepared.requestId!;
    const observed: (string | undefined)[] = [];
    store.onEndpointDeliveryChange(() => { observed.push(store.get(id)?.status); });
    await f.arm();
    try {
      const timedOut = assert.rejects(store.cancel(id, "Pause original cancellation."), (error: any) =>
        error.statusCode === 503 && error.commitState === "unknown" && error.retryable === false);
      const pending = assert.rejects(store.prepare(preparation()), (error: any) => error.commitState === "not_started");
      await f.entered;
      t.mock.timers.tick(60_000);
      await Promise.all([timedOut, pending]);
      assert.equal(store.getEndpointDeliveryEvidenceStatus().available, false);
      assert.throws(() => store.get(id), AgentRequestStoreUnavailableError);
      await assert.rejects(store.ready(), (error: any) => error.commitState === "unknown");
      await assert.rejects(store.prepare(preparation()), (error: any) => error.commitState === "not_started");
      assert.equal(observed.length, 0);
      assert.equal(JSON.parse(await fs.readFile(f.statePath, "utf8")).requests[id].status,
        when === "before" ? "awaiting_response" : "cancelled");
      await f.release();
      await until(() => observed.length === 1);
      await store.ready();
      assert.equal((store as any).child, child);
      assert.equal(child.killed, false);
      assert.equal(store.get(id)?.status, "cancelled");
      assert.equal(store.list().length, 1);
      assert.equal(await fs.readFile(path.join(f.root, "writes"), "utf8"), "x");
      assert.deepEqual(observed, ["cancelled"]);
    } finally { await f.release(); t.mock.timers.reset(); }
    await store.close();
  });
}

test("late owner reply has a final deadline and leaves a lost write fenced", { timeout: 30_000 }, async t => {
  const f = await pauseAcknowledgement(t, "after"), { store, child } = f;
  const created = await store.prepare(preparation());
  await store.commit(created);
  await f.arm();
  try {
    const failed = assert.rejects(store.cancel(created.requestId!), (error: any) => error.commitState === "unknown");
    await f.entered;
    t.mock.timers.tick(60_000); await failed;
    assert.equal(child.killed, false);
    t.mock.timers.tick(60_000);
    await assert.rejects(store.close(), (error: any) => error.commitState === "unknown");
    assert.ok(child.exitCode !== null || child.signalCode !== null);
    assert.throws(() => store.list(), AgentRequestStoreUnavailableError);
  } finally { await f.release(); t.mock.timers.reset(); }
});

function sendingFixture(store: AgentRequestStore, beforeReceipt?: () => Promise<void>) {
  const party = (id: string) => ({ threadId: id, agentAdapter: "dsh" as const, agentType: "agent",
    endpoint: { kind: "instance" as const, managerInstanceId: "manager", instanceId: id, nodeId: id, agentId: id,
      provider: "dsh", sessionId: id, authorizationIncarnation: "epoch" } });
  let dispatched = 0, deliveryId = "";
  const options: EndpointDeliveryOptions = { store, managerInstanceId: "manager", resolveSource: () => party("source"),
    resolveTarget: () => party("target"), resolveExecutionOptions: () => ({}), authorize: () => {}, reconcile: async () => undefined,
    dispatch: async delivery => {
      dispatched++; deliveryId = delivery.deliveryId;
      await beforeReceipt?.();
      return { deliveryId, generation: delivery.generation, promptHash: delivery.promptHash,
        executionOptionsHash: delivery.executionOptionsHash, endpoint: delivery.target, accepted: true, action: "started", transport: "fixture" };
    } };
  const request = { action: "send" as const, deliveryId: "delayed-receipt", sourceThreadId: "source", sourceAgentType: "agent" as const,
    threadId: "target", agentAdapter: "dsh" as const, responsePolicy: "none" as const, prompt: "fixture body",
    messageSource: { type: "agent" as const, agentAdapter: "dsh" as const, sessionId: "source", sessionName: "Source" } };
  return { options, request, dispatched: () => dispatched, id: () => deliveryId };
}

test("late owner reply to a delivered message restores its receipt with no second send", { timeout: 30_000 }, async t => {
  const f = await pauseAcknowledgement(t, "after"), { store } = f;
  const { options, request, dispatched, id } = sendingFixture(store, f.arm);
  try {
    const outcome = executeEndpointAgentDelivery(request, options);
    await f.entered;
    t.mock.timers.tick(60_000);
    assert.equal((await outcome).data.status, "delivery_unconfirmed");
    assert.equal(dispatched(), 1);
    await f.release();
    await until(() => store.getEndpointDeliveryEvidenceStatus().available);
    const receipt = await executeEndpointAgentDelivery({ action: "reconcile_delivery", deliveryId: id() }, options);
    assert.equal(receipt.data.status, "delivered");
    assert.equal(store.getEndpointDelivery(id())?.state, "committed");
    assert.equal(dispatched(), 1);
  } finally { await f.release(); t.mock.timers.reset(); }
  await store.close();
});

test("late owner reply during delivery binding keeps the original unknown result and never aborts or sends", { timeout: 30_000 }, async t => {
  const f = await pauseAcknowledgement(t, "after"), { store } = f;
  const original = store.bindEndpointDelivery.bind(store);
  let deliveryId = "";
  t.mock.method(store, "bindEndpointDelivery", async (delivery: Parameters<typeof original>[0]) => {
    deliveryId = delivery.deliveryId;
    await f.arm();
    return original(delivery);
  });
  const abort = t.mock.method(store, "abort");
  const { options, request, dispatched } = sendingFixture(store);
  try {
    const failed = assert.rejects(executeEndpointAgentDelivery(request, options),
      (error: any) => error.commitState === "unknown" && error.retryable === false);
    await f.entered;
    t.mock.timers.tick(60_000);
    await failed;
    assert.equal(abort.mock.callCount(), 0);
    await f.release();
    await until(() => store.getEndpointDeliveryEvidenceStatus().available);
    assert.equal(store.getEndpointDelivery(deliveryId)?.state, "prepared");
    assert.equal(dispatched(), 0);
  } finally { await f.release(); t.mock.timers.reset(); }
  await store.close();
});

test("a stopped phone request cannot run after its post-bind abort was queued behind a slow read", { timeout: 30_000 }, async t => {
  const f = await pauseAcknowledgement(t, "reply"), { store } = f;
  const fixture = sendingFixture(store), lifetime = new AbortController();
  const request = { ...fixture.request, deliveryId: "automation-" + "b".repeat(64),
    messageSource: { type: "message_adapter" as const, messageAdapter: "rabilink", conversationType: "private",
      conversationId: "fixture-phone", messageId: "rabilink-relay-chat-" + "b".repeat(64), senderName: "fixture" } };
  const options: EndpointDeliveryOptions = { ...fixture.options,
    resolveSource: () => ({ threadId: "", agentType: "agent",
      connection: { kind: "connection", managerInstanceId: "manager", transport: "local", id: "gateway" } }),
    resolveTarget: () => ({ threadId: "target", agentAdapter: "dsh", agentType: "agent",
      endpoint: { kind: "local", managerInstanceId: "manager", agentId: "local:dsh",
        provider: "dsh", sessionId: "target", authorizationIncarnation: "epoch" } }),
    assertRequestCurrent: () => lifetime.signal.throwIfAborted(),
    authorize: () => lifetime.signal.throwIfAborted()
  };
  const bind = store.bindEndpointDelivery.bind(store);
  let bound!: Parameters<typeof bind>[0], unrelated: Promise<void> | undefined;
  t.mock.method(store, "bindEndpointDelivery", async (record: Parameters<typeof bind>[0]) => {
    await bind(record);
    bound = record;
    await f.arm();
    unrelated = assert.rejects(store.readRequests(), (error: any) => error.commitState === "not_started");
    lifetime.abort();
  });
  let restarted: AgentRequestStore | undefined, recovery: EndpointDeliveryRecovery | undefined;
  try {
    const rejected = executeEndpointAgentDelivery(request, options).then(() => undefined, error => error);
    await f.entered;
    assert.equal(bound.recoverMobileChat, true);
    t.mock.timers.tick(60_000);
    await unrelated;
    const pending = store.pendingAcknowledgement;
    assert.ok(pending);
    await f.release();
    await pending;
    const observed = await rejected;
    assert.equal(fixture.dispatched(), 0);
    await store.close();
    restarted = new AgentRequestStore(f.statePath);
    await restarted.ready();
    recovery = new EndpointDeliveryRecovery({ ...fixture.options, store: restarted }, { mobileChatOnly: true, minimumDelayMs: 10 });
    const recover = recovery.recover.bind(recovery), flights: Promise<boolean>[] = [];
    t.mock.method(recovery, "recover", (id: string) => {
      const flight = recover(id);
      flights.push(flight);
      return flight;
    });
    await recovery.start();
    t.mock.timers.tick(10);
    await Promise.allSettled(flights);
    assert.equal(fixture.dispatched(), 0, "the ordinary phone recovery timer must not execute a refused request");
    assert.equal(flights.length, 0);
    assert.equal(restarted.hasEndpointDeliveryReservation(bound.deliveryId), false);
    assert.equal(observed, lifetime.signal.reason);
  } finally {
    await f.release();
    t.mock.timers.reset();
    await recovery?.stop();
    await restarted?.close();
  }
});

for (const scenario of ["required", "formal-reply", "reply-and-follow-up"] as const) {
  test("late explicit bind rejection returns the original slots " + scenario, { timeout: 30_000 }, async t => {
    const f = await pauseAcknowledgement(t, "reply"), { store } = f;
    const { options, request, dispatched } = sendingFixture(store);
    const original = scenario === "required" ? undefined : await store.prepare({
      source: await options.resolveTarget(request), target: await options.resolveSource(request),
      responsePolicy: "required", responseInstruction: "Return the fixture result."
    });
    if (original) await store.commit(original);
    const bind = store.bindEndpointDelivery.bind(store), fail = path.join(f.root, "fail");
    let bound!: Parameters<typeof bind>[0];
    t.mock.method(store, "bindEndpointDelivery", async (record: Parameters<typeof bind>[0]) => {
      bound = record;
      await fs.writeFile(fail, "1");
      await f.arm();
      return bind(record);
    });
    try {
      const failure = assert.rejects(executeEndpointAgentDelivery({
        ...request, responsePolicy: scenario === "formal-reply" ? "none" : "required",
        ...(scenario !== "formal-reply" && { responseInstruction: "Confirm." }),
        ...(original && { inReplyToRequestId: original.requestId, result: "Done", nextAction: "Review" })
      }, options), (error: any) => error.commitState === "unknown" && error.retryable === false);
      await f.entered;
      assert.ok(bound);
      t.mock.timers.tick(60_000);
      await failure;
      const pending = store.pendingAcknowledgement;
      assert.ok(pending);
      // Only the failed bind sees this fault. The compensating write must be able to commit.
      await fs.rm(fail, { force: true });
      await f.release();
      await pending;
      await store.ready();
      assert.equal(dispatched(), 0);
    } finally { await fs.rm(fail, { force: true }); await f.release(); t.mock.timers.reset(); }
    const stillReserved = store.hasEndpointDeliveryReservation(bound.deliveryId);
    await store.close();
    const restarted = new AgentRequestStore(f.statePath);
    try {
      await restarted.ready();
      assert.equal(await restarted.readEndpointDelivery(bound.deliveryId), undefined);
      assert.equal(restarted.hasEndpointDeliveryReservation(bound.deliveryId), false, "no ownerless reservation on disk");
      assert.equal(stillReserved, false, "the live projection must also be clear");
      if (bound.preparation.requestId) assert.equal(restarted.get(bound.preparation.requestId), undefined);
      if (original) {
        const record = restarted.get(original.requestId!);
        assert.equal(record?.status, "awaiting_response");
        assert.equal(record?.pendingResponseDeliveryId, undefined);
        assert.equal(record?.response, undefined);
      }
      assert.equal(dispatched(), 0);
    } finally { await restarted.close(); }
  });
}

for (const scenario of ["queued-abort", "foreign-unknown"] as const) {
  test("a refused post-bind guard never leaves an executable delivery " + scenario, { timeout: 30_000 }, async t => {
    const f = await pauseAcknowledgement(t, "reply"), { store } = f;
    const { options, request, dispatched } = sendingFixture(store);
    const bind = store.bindEndpointDelivery.bind(store);
    const refused = scenario === "queued-abort"
      ? new Error("The original request is no longer current.")
      : new AgentRequestStoreUnavailableError("The independent authorization proof is unavailable.", "unknown");
    let bound!: Parameters<typeof bind>[0], unrelated: Promise<void> | undefined;
    t.mock.method(store, "bindEndpointDelivery", async (record: Parameters<typeof bind>[0]) => {
      await bind(record);
      bound = record;
      options.authorize = () => { throw refused; };
      if (scenario === "queued-abort") {
        await f.arm();
        unrelated = assert.rejects(store.readRequests(), (error: any) => error.commitState === "not_started");
      }
    });
    let observed: unknown;
    try {
      const result = executeEndpointAgentDelivery({ ...request, responsePolicy: "required", responseInstruction: "Confirm." }, options)
        .then(() => undefined, error => error);
      if (scenario === "queued-abort") {
        await f.entered;
        t.mock.timers.tick(60_000);
        await unrelated;
        const pending = store.pendingAcknowledgement;
        assert.ok(pending);
        await f.release();
        await pending;
      }
      observed = await result;
      assert.ok(bound);
      assert.equal(dispatched(), 0);
    } finally {
      await f.release();
      if (scenario === "queued-abort") t.mock.timers.reset();
    }
    await store.close();
    const restarted = new AgentRequestStore(f.statePath);
    const recovery = new EndpointDeliveryRecovery({ ...options, store: restarted, authorize: () => {} }, { mobileChatOnly: true });
    try {
      await recovery.start();
      // An endpoint event is independent of the original HTTP request.
      await recovery.onEvent(bound.target);
      assert.equal(dispatched(), 0, "a refused delivery must not execute after restart");
      assert.equal(restarted.hasEndpointDeliveryReservation(bound.deliveryId), false);
      assert.equal(observed, refused);
    } finally { await recovery.stop(); await restarted.close(); }
  });
}

test("deferred abort preserves another generation, attempted deliveries, receipts and peer intake", { timeout: 30_000 }, async t => {
  const f = await pauseAcknowledgement(t, "reply"), { store } = f;
  const { options, request, dispatched } = sendingFixture(store);
  const offline: EndpointDeliveryOptions = { ...options,
    refreshEndpoints: async (_identities, phase) => { if (phase === "dispatch") throw new Error("offline"); } };
  for (const deliveryId of ["other-generation", "already-attempted", "successful-bind", "confirmed"]) {
    await executeEndpointAgentDelivery({ ...request, deliveryId, responsePolicy: "required",
      responseInstruction: "Confirm." }, deliveryId === "confirmed" ? options : offline);
  }
  const peer = await store.prepare({ ...preparation(), deliveryId: "original-peer", peerIntakeNonce: "owned-by-peer" });
  const byCaller = new Map(store.listEndpointDeliveryMetadata().map(row => [row.callerDeliveryId, row.deliveryId]));
  const attempted = byCaller.get("already-attempted")!;
  await store.markEndpointDispatching(attempted);
  await store.markEndpointNotSent(attempted);
  const records = [...byCaller.values()].map(id => store.getEndpointDelivery(id)!);
  assert.equal(records.length, 4);
  assert.equal(store.getEndpointDelivery(attempted)?.attemptCount, 1);
  assert.equal(store.getEndpointDelivery(attempted)?.state, "prepared");
  assert.equal(store.getEndpointDelivery(byCaller.get("confirmed")!)?.state, "committed");
  const prior = store.list();
  await f.arm();
  try {
    const waiting = assert.rejects(store.readRequests(), (error: any) => error.commitState === "not_started");
    await f.entered;
    t.mock.timers.tick(60_000);
    await waiting;
    const pending = store.pendingAcknowledgement;
    assert.ok(pending);
    for (const row of records) {
      const generation = row.callerDeliveryId === "other-generation" ? "obsolete"
        : row.callerDeliveryId === "successful-bind" ? undefined : row.generation;
      assert.equal(store.deferEndpointAbort(row.preparation, generation), true);
    }
    assert.equal(store.deferEndpointAbort(peer), true);
    await f.release();
    await pending;
    assert.deepEqual(store.list(), prior);
    for (const row of records) assert.deepEqual(store.getEndpointDelivery(row.deliveryId), row);
    assert.equal(dispatched(), 1);
  } finally { await f.release(); t.mock.timers.reset(); }
  await store.close();
});

for (const scenario of ["late-prepare", "queued-bind"] as const) {
  test("late owner reply releases only the unbound endpoint reservation " + scenario, { timeout: 30_000 }, async t => {
    const f = await pauseAcknowledgement(t, "after"), { store } = f;
    const { options, request, dispatched } = sendingFixture(store);
    const message = { ...request, responsePolicy: "required" as const, responseInstruction: "Report when done." };
    const prepare = store.prepare.bind(store), bind = store.bindEndpointDelivery.bind(store);
    let id = "", unrelated: Promise<void> | undefined;
    t.mock.method(store, "prepare", (...args: Parameters<typeof prepare>) => {
      if (args[0].deliveryId) id = args[0].deliveryId;
      return prepare(...args);
    });
    const observed: Array<boolean | null> = [];
    store.onEndpointDeliveryChange(() => {
      observed.push(store.getEndpointDeliveryEvidenceStatus().available ? store.hasEndpointDeliveryReservation(id) : null);
    });
    if (scenario === "queued-bind") {
      t.mock.method(store, "bindEndpointDelivery", async (record: Parameters<typeof bind>[0]) => {
        await f.arm();
        unrelated = assert.rejects(prepare(preparation()), (error: any) => error.commitState === "unknown");
        return bind(record);
      });
    } else await f.arm();
    try {
      const failure = assert.rejects(executeEndpointAgentDelivery(message, options), (error: any) =>
        error.commitState === (scenario === "late-prepare" ? "unknown" : "not_started"));
      await f.entered;
      observed.length = 0;
      t.mock.timers.tick(60_000);
      await failure;
      await unrelated;
      assert.ok(id);
      const pending = store.pendingAcknowledgement;
      assert.ok(pending);
      await f.release();
      await pending;
      // A read queued after settlement observes any serialized compensation.
      await store.readEndpointDelivery(id);
      assert.equal(store.hasEndpointDeliveryReservation(id), false);
      assert.deepEqual(observed, [false], "publish only the final reservation snapshot");
      assert.equal(dispatched(), 0);
    } finally { await f.release(); t.mock.timers.reset(); }
    await store.close();
  });
}

test("late owner reply preserves a pre-bind error when the abort itself was queued", { timeout: 30_000 }, async t => {
  const f = await pauseAcknowledgement(t, "after"), { store } = f;
  const { options, request, dispatched } = sendingFixture(store);
  const prepare = store.prepare.bind(store), denied = new Error("Request ended before binding.");
  let id = "", unrelated: Promise<void> | undefined;
  t.mock.method(store, "prepare", async (...args: Parameters<typeof prepare>) => {
    const result = await prepare(...args);
    id = result.deliveryId;
    await f.arm();
    unrelated = assert.rejects(prepare(preparation()), (error: any) => error.commitState === "unknown");
    options.assertRequestCurrent = () => { throw denied; };
    return result;
  });
  try {
    const failure = assert.rejects(executeEndpointAgentDelivery({ ...request, responsePolicy: "required",
      responseInstruction: "Confirm." }, options), error => error === denied);
    await f.entered;
    t.mock.timers.tick(60_000);
    await failure;
    const pending = store.pendingAcknowledgement;
    await f.release();
    await pending;
    assert.equal(store.hasEndpointDeliveryReservation(id), false);
    assert.equal(dispatched(), 0);
  } finally { await f.release(); await unrelated; t.mock.timers.reset(); }
  await store.close();
});

test("late owner reply returns an unbound formal reply slot without changing the original request", { timeout: 30_000 }, async t => {
  const f = await pauseAcknowledgement(t, "after"), { store } = f;
  const initial = await store.prepare(preparation());
  await store.commit(initial);
  const requestId = initial.requestId!;
  await f.arm();
  try {
    const error = assert.rejects(store.prepare({ source: initial.target, target: initial.source,
      responsePolicy: "none", inReplyToRequestId: requestId, deliveryId: "reply-slot", result: "Done", nextAction: "Review" },
      { releaseUnboundOnTimeout: true }), (reason: any) => reason.commitState === "unknown");
    await f.entered;
    t.mock.timers.tick(60_000);
    await error;
    const pending = store.pendingAcknowledgement;
    await f.release();
    await pending;
    assert.equal(store.get(requestId)?.status, "awaiting_response");
    assert.equal(store.get(requestId)?.pendingResponseDeliveryId, undefined);
    assert.equal(store.hasEndpointDeliveryReservation("reply-slot"), false);
  } finally { await f.release(); t.mock.timers.reset(); }
  await store.close();
});

test("late owner reply preserves peer intake for the original owner only", { timeout: 30_000 }, async t => {
  const f = await pauseAcknowledgement(t, "after"), { store } = f;
  const input = { ...preparation(), deliveryId: "peer-reservation", peerIntakeNonce: "same-intake" };
  await f.arm();
  try {
    const error = assert.rejects(store.prepare(input, { releaseUnboundOnTimeout: true }), (e: any) => e.commitState === "unknown");
    await f.entered;
    t.mock.timers.tick(60_000);
    await error;
    const pending = store.pendingAcknowledgement;
    await f.release();
    await pending;
    await assert.rejects(store.prepare({ ...input, peerIntakeNonce: "different" }),
      (e: any) => e.code === "AGENT_DELIVERY_RESERVATION_EXISTS");
    const original = await store.prepare(input);
    assert.equal(store.get(original.requestId!)?.status, "pending_delivery");
    assert.equal(original.deliveryId, input.deliveryId);
  } finally { await f.release(); t.mock.timers.reset(); }
  await store.close();
});

test("late owner reply retains one receipt event and never sends a second message", { timeout: 30_000 }, async t => {
  const f = await pauseAcknowledgement(t, "reply"), { store } = f;
  const { options, request, dispatched, id } = sendingFixture(store, async () => { throw new Error("Original receipt pending"); });
  await executeEndpointAgentDelivery(request, options);
  const record = store.getEndpointDelivery(id())!;
  assert.equal(record.state, "dispatching");
  let reads = 0;
  const recovery = new EndpointDeliveryRecovery({ ...options, reconcile: async () => { reads++; return undefined; } });
  await recovery.start();
  await f.arm();
  try {
    const error = assert.rejects(store.readEndpointDelivery(id()), AgentRequestStoreUnavailableError);
    await f.entered;
    t.mock.timers.tick(60_000);
    await error;
    const event = recovery.onEvent(record.target);
    const stopped = new EndpointDeliveryRecovery({ ...options, reconcile: async () => { reads += 10; return undefined; } });
    const discarded = stopped.onEvent(record.target);
    await stopped.stop();
    assert.equal(reads, 0);
    await f.release();
    await Promise.all([event, discarded]);
    assert.equal(reads, 1);
    assert.equal(dispatched(), 1);
  } finally { await f.release(); t.mock.timers.reset(); await recovery.stop(); }
  await store.close();
});

test("late owner reply allows recovery to start once and stop before readiness", { timeout: 30_000 }, async t => {
  const f = await pauseAcknowledgement(t, "reply"), { store } = f;
  const { options } = sendingFixture(store);
  const recovery = new EndpointDeliveryRecovery(options), stopped = new EndpointDeliveryRecovery(options);
  const subscription = t.mock.method(store, "onEndpointDeliveryChange");
  await f.arm();
  try {
    const query = assert.rejects(store.listEndpointDeliveries(), (error: any) => error.commitState === "not_started");
    await f.entered;
    t.mock.timers.tick(60_000);
    await query;
    const starting = Promise.all([recovery.start(), recovery.start(), stopped.start()]);
    void starting.catch(() => {});
    await stopped.stop();
    assert.equal(subscription.mock.callCount(), 0);
    await f.release();
    await starting;
    assert.equal(subscription.mock.callCount(), 1);
    assert.deepEqual(await store.listEndpointDeliveries(), []);
  } finally { await f.release(); t.mock.timers.reset(); await recovery.stop(); await stopped.stop(); }
  await store.close();
});

test("late owner reply with a different read revision cannot reopen the obsolete projection", { timeout: 30_000 }, async t => {
  const f = await pauseAcknowledgement(t, "mismatch"), { store } = f;
  await f.arm();
  try {
    const query = assert.rejects(store.listEndpointDeliveries(), AgentRequestStoreUnavailableError);
    await f.entered;
    t.mock.timers.tick(60_000);
    await query;
    const waiting = store.pendingAcknowledgement;
    assert.ok(waiting);
    await f.release();
    await waiting;
    await assert.rejects(store.ready(), /revision mismatch/);
    assert.throws(() => store.list(), AgentRequestStoreUnavailableError);
    await assert.rejects(store.close(), AgentRequestStoreUnavailableError);
  } finally { await f.release(); t.mock.timers.reset(); }
});

test("late owner reply during shutdown joins the original worker before close settles", { timeout: 30_000 }, async t => {
  const f = await pauseAcknowledgement(t, "reply"), { store, child } = f;
  let closed = false;
  child.once("close", () => { closed = true; });
  await f.arm();
  try {
    const closing = assert.rejects(store.close(), AgentRequestStoreUnavailableError);
    await f.entered;
    t.mock.timers.tick(60_000);
    await closing;
    assert.equal(closed, true);
  } finally { await f.release(); t.mock.timers.reset(); }
});

test("late owner reply and close drain an accepted write without accepting a new one", { timeout: 30_000 }, async t => {
  const f = await pauseAcknowledgement(t, "after"), { store, child } = f;
  const created = await store.prepare(preparation());
  await store.commit(created);
  await f.arm();
  try {
    const failed = assert.rejects(store.cancel(created.requestId!), (error: any) => error.commitState === "unknown");
    await f.entered;
    t.mock.timers.tick(60_000);
    await failed;
    const closing = store.close();
    await assert.rejects(store.prepare(preparation()), /closing/);
    await f.release();
    await closing;
    assert.equal(child.exitCode, 0);
    assert.equal(store.get(created.requestId!)?.status, "cancelled");
  } finally { await f.release(); t.mock.timers.reset(); }
});

test("real file owner resolves a renamed instance caller to its original committed receipt after restart", { timeout: 15000 }, async t => {
  const f = await fixture(t);
  const party = (id: string, alias = id) => ({ threadId: id, agentAdapter: "dsh" as const, agentType: "agent",
    endpoint: { kind: "instance" as const, managerInstanceId: "manager", instanceId: id, nodeId: id, agentId: alias,
      provider: "dsh", sessionId: id, authorizationIncarnation: "epoch" } });
  let dispatched = 0, alias = "source";
  const store = f.store();
  const options: EndpointDeliveryOptions = { store, managerInstanceId: "manager", resolveSource: () => party("source", alias), resolveTarget: () => party("target"),
    resolveExecutionOptions: () => ({}), authorize: () => {}, reconcile: async () => undefined,
    dispatch: async delivery => { dispatched++; return { deliveryId: delivery.deliveryId, generation: delivery.generation,
      promptHash: delivery.promptHash, executionOptionsHash: delivery.executionOptionsHash, endpoint: delivery.target, accepted: true, action: "started", transport: "fixture" }; } };
  const request = { action: "send" as const, deliveryId: "stable-caller", sourceThreadId: "source", sourceAgentType: "agent" as const,
    threadId: "target", agentAdapter: "dsh" as const, responsePolicy: "none" as const, prompt: "fixture body",
    messageSource: { type: "agent" as const, agentAdapter: "dsh" as const, sessionId: "source", sessionName: "Source" } };
  const before = await executeEndpointAgentDelivery(request, options); await store.close();
  alias = "renamed-source";
  const restarted = f.store();
  const after = await executeEndpointAgentDelivery(request, { ...options, store: restarted });
  assert.equal((after.data.delivery as { deliveryId: string }).deliveryId, (before.data.delivery as { deliveryId: string }).deliveryId);
  assert.equal(dispatched, 1);
});

test("file owner loads asynchronously, commits before success and remains old-reader compatible", { timeout: 15_000 }, async t => {
  const f = await fixture(t), store = f.store();
  t.after(() => store.close());
  assert.throws(() => store.list(), AgentRequestStoreUnavailableError);
  assert.equal(store.getEndpointDeliveryEvidenceStatus().available, false);
  await store.ready();
  const prepared = await store.prepare(preparation());
  assert.equal(store.get(prepared.requestId!)?.status, "pending_delivery");
  const disk = JSON.parse(await fs.readFile(f.statePath, "utf8"));
  assert.equal(disk.version, 1);
  assert.equal(disk.requests[prepared.requestId!].status, "pending_delivery");
  await store.close();
  const restarted = f.store();
  t.after(() => restarted.close());
  await restarted.ready();
  assert.deepEqual(JSON.parse(JSON.stringify(restarted.get(prepared.requestId!))), JSON.parse(JSON.stringify(store.get(prepared.requestId!))));
});

test("the active file owner migrates under its lock and rollback exports writes made after migration", { timeout: 15_000 }, async t => {
  const f = await fixture(t), store = f.store();
  const { changeAgentRequestStorage } = await import("./sqlitePersistence.js");
  const first = await store.prepare(preparation());
  await store.commit(first);
  const legacy = await fs.readFile(f.statePath);
  const marker = `${f.statePath}.migrate-sqlite`;
  await fs.writeFile(marker, "migrate\n", { flag: "wx" });
  await store.cancel(first.requestId!, "Saved after migration.");
  const pointer = JSON.parse(await fs.readFile(f.statePath, "utf8"));
  assert.equal(pointer.storage, "sqlite");
  assert.deepEqual(await fs.readFile(`${f.statePath}.${pointer.id}.legacy`), legacy);
  const second = await store.prepare(preparation());
  assert.deepEqual(JSON.parse(await fs.readFile(f.statePath, "utf8")), pointer);
  await fs.unlink(marker);
  await store.close();
  const restarted = f.store();
  await restarted.ready();
  assert.equal(restarted.get(first.requestId!)?.status, "cancelled");
  assert.equal(restarted.get(second.requestId!)?.status, "pending_delivery");
  await restarted.close();
  assert.equal(changeAgentRequestStorage(f.statePath, "restore").changed, true);
  const restored = JSON.parse(await fs.readFile(f.statePath, "utf8"));
  assert.equal(restored.version, 1);
  assert.equal(restored.requests[first.requestId!].cancelReason, "Saved after migration.");
  assert.equal(restored.requests[second.requestId!].status, "pending_delivery");
  assert.equal(changeAgentRequestStorage(f.statePath, "restore").changed, false);
});

test("a missing migrated database fails closed instead of treating previous intents as new", { timeout: 15_000 }, async t => {
  const f = await fixture(t), store = f.store();
  const { changeAgentRequestStorage } = await import("./sqlitePersistence.js");
  const request = await store.prepare(preparation());
  await store.close();
  assert.equal(changeAgentRequestStorage(f.statePath, "migrate").changed, true);
  const guard = JSON.parse(await fs.readFile(f.statePath, "utf8"));
  await fs.rename(`${f.statePath}.${guard.id}.sqlite`, `${f.statePath}.${guard.id}.sqlite.fixture-backup`);
  const restarted = f.store();
  await assert.rejects(restarted.ready(), AgentRequestStoreUnavailableError);
  await assert.rejects(restarted.prepare(preparation()), AgentRequestStoreUnavailableError);
  const legacy = JSON.parse(await fs.readFile(`${f.statePath}.${guard.id}.legacy`, "utf8"));
  assert.equal(legacy.requests[request.requestId!].status, "pending_delivery");
});

test("pending durable commit publishes no tentative cancellation fields, events or success", { timeout: 15_000 }, async t => {
  const f = await fixture(t), store = f.store(undefined, { workerURL: await controlledWorker(f.root) });
  t.after(() => store.close());
  const prepared = await store.prepare(preparation());
  await store.commit(prepared);
  await fs.rm(path.join(f.root, "entered"), { force: true });
  await fs.writeFile(path.join(f.root, "hold"), "1");
  let complete = false, events = 0;
  store.onEndpointDeliveryChange(() => { events++; });
  const pending = store.cancel(prepared.requestId!, "Fixture durable cancellation.").finally(() => { complete = true; });
  try {
    await until(() => fs.access(path.join(f.root, "entered")).then(() => true, () => false));
    assert.equal(store.get(prepared.requestId!)?.status, "awaiting_response");
    assert.equal(JSON.parse(await fs.readFile(f.statePath, "utf8")).requests[prepared.requestId!].status, "awaiting_response");
    assert.equal(events, 0); assert.equal(complete, false);
  } finally { await fs.rm(path.join(f.root, "hold"), { force: true }); await pending; }
  assert.equal(events, 1);
  assert.equal(store.get(prepared.requestId!)?.status, "cancelled");
});

test("failed durable cancellation write discards its draft and a later mutation uses committed fields", { timeout: 15_000 }, async t => {
  const f = await fixture(t), store = f.store(undefined, { workerURL: await controlledWorker(f.root) });
  t.after(() => store.close());
  const prepared = await store.prepare(preparation()); await store.commit(prepared);
  const before = store.get(prepared.requestId!), original = await fs.readFile(f.statePath);
  await fs.writeFile(path.join(f.root, "fail"), "1");
  await assert.rejects(store.cancel(prepared.requestId!, "Fixture durable cancellation."), /durable replacement failed/);
  assert.deepEqual(store.get(prepared.requestId!), before);
  assert.deepEqual(await fs.readFile(f.statePath), original);
  await fs.rm(path.join(f.root, "fail"));
  const committed = await store.cancel(prepared.requestId!, "Fixture durable cancellation.");
  assert.equal(committed.status, "cancelled");
});

test("child error during an in-flight write preserves unknown commit state", { timeout: 15_000 }, async t => {
  const f = await fixture(t), store = f.store(undefined, { workerURL: await controlledWorker(f.root) });
  t.after(() => store.close().catch(() => {}));
  const prepared = await store.prepare(preparation()); await store.commit(prepared);
  await fs.rm(path.join(f.root, "entered"), { force: true }); await fs.writeFile(path.join(f.root, "hold"), "1");
  const mutation = store.cancel(prepared.requestId!, "Fixture pending write.");
  await until(() => fs.access(path.join(f.root, "entered")).then(() => true, () => false));
  (store as any).child.emit("error", new Error("fixture child error"));
  await assert.rejects(mutation, (error: any) => error.code === "AGENT_REQUEST_COMMIT_UNKNOWN" && error.commitState === "unknown");
  await assert.rejects(store.ready(), (error: any) => error.commitState === "unknown");
  await assert.rejects(store.cancel(prepared.requestId!), (error: any) => error.commitState === "unknown");
  await assert.rejects(store.close(), AgentRequestStoreUnavailableError);
});

test("worker loss after durable replacement fences the unknown result and close waits real child exit", { timeout: 15_000 }, async t => {
  const f = await fixture(t), store = f.store(undefined, { workerURL: await controlledWorker(f.root) });
  t.after(() => store.close().catch(() => {}));
  const prepared = await store.prepare(preparation()); await store.commit(prepared);
  await fs.writeFile(path.join(f.root, "die"), "1");
  await assert.rejects(store.cancel(prepared.requestId!, "Fixture durable cancellation."), (error: any) => error.code === "AGENT_REQUEST_COMMIT_UNKNOWN" && error.commitState === "unknown");
  assert.equal(JSON.parse(await fs.readFile(f.statePath, "utf8")).requests[prepared.requestId!].status, "cancelled");
  assert.throws(() => store.get(prepared.requestId!), AgentRequestStoreUnavailableError);
  await assert.rejects(store.cancel(prepared.requestId!), AgentRequestStoreUnavailableError);
  await assert.rejects(store.close(), AgentRequestStoreUnavailableError);
});

test("close drains an accepted commit and excludes subsequent mutations", { timeout: 15_000 }, async t => {
  const f = await fixture(t), store = f.store(undefined, { workerURL: await controlledWorker(f.root) });
  t.after(() => store.close());
  const prepared = await store.prepare(preparation()); await store.commit(prepared);
  await fs.rm(path.join(f.root, "entered"), { force: true }); await fs.writeFile(path.join(f.root, "hold"), "1");
  const mutation = store.cancel(prepared.requestId!, "Fixture durable cancellation.");
  await until(() => fs.access(path.join(f.root, "entered")).then(() => true, () => false));
  const queued = store.cancel(prepared.requestId!, "Fixture durable cancellation.");
  const rejectedQueued = assert.rejects(queued, (error: any) => error.statusCode === 503 && error.commitState === "not_started");
  let closed = false;
  const closing = store.close().then(() => { closed = true; });
  try { await rejectedQueued; await delay(30); assert.equal(closed, false); await assert.rejects(store.cancel(prepared.requestId!), /closing/); }
  finally { await fs.rm(path.join(f.root, "hold"), { force: true }); await mutation; await closing; }
  assert.equal(JSON.parse(await fs.readFile(f.statePath, "utf8")).requests[prepared.requestId!].status, "cancelled");
});

test("corrupt file is local unavailable evidence and close still retires its worker", { timeout: 15_000 }, async t => {
  const f = await fixture(t); await fs.writeFile(f.statePath, "{fixture-damaged");
  const store = f.store(); t.after(() => store.close());
  await assert.rejects(store.ready(), AgentRequestStoreUnavailableError);
  assert.throws(() => store.list(), AgentRequestStoreUnavailableError);
  await assert.rejects(store.prepare(preparation()), AgentRequestStoreUnavailableError);
  assert.equal(await fs.readFile(f.statePath, "utf8"), "{fixture-damaged");
});

test("injected memory owner initializes synchronously but all mutations settle asynchronously", async () => {
  let persisted: unknown, fail = false;
  const store = new AgentRequestStore({ read: () => persisted, write: value => { if (fail) throw undefined; persisted = structuredClone(value); } });
  assert.deepEqual(store.list(), []);
  const prepared = await store.prepare(preparation()); await store.commit(prepared);
  fail = true;
  let rejected = false;
  await store.cancel(prepared.requestId!, "Fixture durable cancellation.").then(() => assert.fail("Expected rejection"), error => { rejected = true; assert.equal(error, undefined); });
  assert.equal(rejected, true); assert.equal(store.get(prepared.requestId!)?.status, "awaiting_response");
  await store.close();
});

test("one physical state file has one active writer and a rejected second owner cannot change it", { timeout: 15_000 }, async t => {
  const f = await fixture(t), owner = f.store(), contender = f.store();
  t.after(async () => { await Promise.allSettled([owner.close(), contender.close()]); });
  // Either child may win startup ordering, but exactly one owns the physical file.
  const ready = await Promise.allSettled([owner.ready(), contender.ready()]);
  assert.equal(ready.filter(result => result.status === "fulfilled").length, 1);
  const winner = ready[0]!.status === "fulfilled" ? owner : contender;
  const loser = winner === owner ? contender : owner;
  const prepared = await winner.prepare(preparation());
  await assert.rejects(loser.prepare(preparation()), AgentRequestStoreUnavailableError);
  assert.equal(Object.keys(JSON.parse(await fs.readFile(f.statePath, "utf8")).requests).length, 1);
  assert.equal(winner.get(prepared.requestId!)?.status, "pending_delivery");
  await loser.close();
});

test("known worker initialization failure is local unavailable and actual child close is clean retirement", { timeout: 10_000 }, async t => {
  const f = await fixture(t), store = new AgentRequestStore(f.statePath, undefined,
    { workerURL: pathToFileURL(path.join(f.root, "missing-fixture-worker.mjs")), timeoutMs: 3000 });
  t.after(() => store.close());
  await assert.rejects(store.ready(), AgentRequestStoreUnavailableError);
  await assert.rejects(store.prepare(preparation()), AgentRequestStoreUnavailableError);
  await store.close();
  await assert.rejects(fs.readFile(f.statePath), (error: any) => error.code === "ENOENT");
});

test("throwing or rejected observers cannot roll back a durable result or deadlock a reentrant mutation", { timeout: 15_000 }, async t => {
  const f = await fixture(t), store = f.store();
  const prepared = await store.prepare(preparation());
  const messages: string[] = [];
  t.mock.method(console, "error", (value: string) => { messages.push(value); });
  const removeSink = installDataMutationAuditSink(() => { throw new Error("fixture audit observer failure"); });
  t.after(removeSink);
  store.onEndpointDeliveryChange(() => { throw new Error("fixture synchronous observer failure"); });
  store.onEndpointDeliveryChange(async () => { throw new Error("fixture asynchronous observer failure"); });
  let reentered = false, followup: Promise<unknown> | undefined;
  store.onEndpointDeliveryChange(() => {
    if (!reentered) { reentered = true; followup = store.cancel(prepared.requestId!, "fixture reentrant cancellation"); return followup; }
  });
  const committed = await store.commit(prepared);
  assert.equal(committed.request?.status, "awaiting_response");
  await followup;
  await delay(0);
  assert.equal(store.get(prepared.requestId!)?.status, "cancelled");
  assert.equal(JSON.parse(await fs.readFile(f.statePath, "utf8")).requests[prepared.requestId!].status, "cancelled");
  assert.equal(messages.length, 4);
  await store.close();
});

test("injected persistence acknowledgement loss has the same unknown fence as a file worker", async () => {
  let persisted: any, unknown = false;
  const store = new AgentRequestStore({ read: () => persisted, write: value => {
    persisted = structuredClone(value);
    if (unknown) throw Object.assign(new Error("fixture replacement acknowledgement lost"), { commitState: "unknown" });
  } });
  const prepared = await store.prepare(preparation()); await store.commit(prepared);
  unknown = true;
  await assert.rejects(store.cancel(prepared.requestId!, "Fixture durable cancellation."), (error: any) => error.code === "AGENT_REQUEST_COMMIT_UNKNOWN");
  assert.equal(persisted.requests[prepared.requestId!].status, "cancelled");
  assert.throws(() => store.get(prepared.requestId!), AgentRequestStoreUnavailableError);
  await assert.rejects(store.cancel(prepared.requestId!), AgentRequestStoreUnavailableError);
  await assert.rejects(store.close(), AgentRequestStoreUnavailableError);
});

test("close cancels an uncommitted loading child and joins real close without awaiting its readiness budget", { timeout: 10_000 }, async t => {
  const f = await fixture(t), entry = path.join(f.root, "loading-worker.mjs"), started = path.join(f.root, "started");
  await fs.writeFile(entry, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(started)},'1'); process.on('message',()=>{}); await new Promise(()=>{});`);
  const store = f.store(undefined, { workerURL: pathToFileURL(entry), timeoutMs: 60_000 });
  const rejectedReadiness = assert.rejects(store.ready(), AgentRequestStoreUnavailableError);
  await until(() => fs.access(started).then(() => true, () => false));
  const closing = performance.now(); await store.close();
  assert.ok(performance.now() - closing < 2000, "A read-only initialization must not occupy the mutation drain budget.");
  await rejectedReadiness;
  await assert.rejects(fs.readFile(f.statePath), (error: any) => error.code === "ENOENT");
});

test("an unused file owner closes without starting an initialization child", { timeout: 10_000 }, async t => {
  const f = await fixture(t), store = f.store();
  await store.close();
  await assert.rejects(store.ready(), AgentRequestStoreUnavailableError);
  assert.deepEqual(await fs.readdir(f.root), []);
});

test("queued worker commits preserve each caller audit and all AsyncLocalStorage contexts", { timeout: 15_000 }, async t => {
  const f = await fixture(t), store = f.store(undefined, { workerURL: await controlledWorker(f.root) });
  const first = await store.prepare(preparation()), second = await store.prepare(preparation()), third = await store.prepare(preparation());
  await store.commit(first); await store.commit(second); await store.commit(third);
  await fs.rm(path.join(f.root, "entered"), { force: true }); await fs.writeFile(path.join(f.root, "hold"), "1");
  const local = new AsyncLocalStorage<string>();
  const audits: Array<{ target: string; actor?: string; requestId?: string; local?: string }> = [];
  const remove = installDataMutationAuditSink(record => {
    if (record.group === "agent.request") audits.push({ target: record.target.id, actor: record.actor.id, requestId: record.requestId, local: local.getStore() });
  });
  t.after(remove);
  const context = (number: number) => createOperationContext({ source: "http", actor: { kind: "agent", id: `fixture-caller-${number}` }, requestId: `fixture-http-${number}` });
  const active = local.run("fixture-local-one", () => runWithOperationContext(context(1), () => store.cancel(first.requestId!, "Fixture durable cancellation.")));
  await until(() => fs.access(path.join(f.root, "entered")).then(() => true, () => false));
  const queued = local.run("fixture-local-two", () => runWithOperationContext(context(2), () => store.cancel(second.requestId!, "Fixture cancellation.")));
  const withoutContext = store.cancel(third.requestId!, "Fixture durable cancellation.");
  try { assert.equal(audits.length, 0); }
  finally { await fs.rm(path.join(f.root, "hold"), { force: true }); await Promise.all([active, queued, withoutContext]); }
  assert.deepEqual(audits, [
    { target: first.requestId, actor: "fixture-caller-1", requestId: "fixture-http-1", local: "fixture-local-one" },
    { target: second.requestId, actor: "fixture-caller-2", requestId: "fixture-http-2", local: "fixture-local-two" },
    { target: third.requestId, actor: undefined, requestId: undefined, local: undefined }
  ]);
});

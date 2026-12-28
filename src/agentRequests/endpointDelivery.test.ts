import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgentRequestStore, type AgentRequestPersistence } from "./store.js";
import type { AgentRequestEndpoint } from "./endpoint.js";
import { executeEndpointAgentDelivery, EndpointDeliveryRecovery, EndpointVerificationError, sourceScopedAgentDeliveryId, type EndpointDeliveryOptions, type EndpointDeliveryReceipt, type PreparedEndpointDelivery } from "./endpointDelivery.js";
import { executePreparedEndpointDelivery } from "./endpointExecution.js";
import { EndpointTransportReceipts } from "./endpointTransportReceipts.js";
import { endpointExecutionOptionsHash, normalizeEndpointExecutionOptions, resolveEndpointExecutionOptions } from "./executionOptions.js";
import { normalizeAgentRequestEndpoint, agentDeliveryCallerSourceIdentity, sameAgentPartyAddress, sameAgentEndpoint } from "./endpoint.js";
import { agentReplyRequest } from "./replyParameters.js";
import type { AgentThreadRequest } from "../agentThreads.js";
import { verifyLocalDeliveryImages } from "./localDeliveryImages.js";
import { createAgentEndpointDelivery, type AgentEndpointDeliveryContext } from "../manager/agentEndpointDelivery.js";
import { EndpointDeliveryNotSentError } from "./deliveryFailure.js";
import { executeEndpointOnOwner } from "./ownerExecution.js";
import { invokeScopedAgentManagerOperation, withAgentManagerInvocation, type AgentManagerOperationInvoker } from "../agentAdapters/managerInvocation.js";
import { readRabiLinkMessageSource, registerRabiLinkMessageSource } from "../automation/originalChat.js";

test("owner directory failure stays prepared and retries the same frozen request only after recovery", async t => {
  const f = fixture(), root = fs.mkdtempSync(path.join(os.tmpdir(), "endpoint-owner-cwd-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, "late-owner"), request = { ...f.request, deliveryId: "owner-cwd-recovery", cwd };
  let invocations = 0;
  const invokeAgentOperation: AgentManagerOperationInvoker = async <T>() => {
    invocations++;
    return { threadId: party("b").threadId, action: "started", transport: "fixture" } as T;
  };
  const options = { ...f.options, dispatch: async (delivery: PreparedEndpointDelivery, guard: () => void) => {
    await executeEndpointOnOwner(delivery, { invokeAgentOperation }, guard);
    return f.options.dispatch(delivery, guard);
  } };
  const failed = await executeEndpointAgentDelivery(request, options);
  assert.equal(failed.statusCode, 503); assert.equal(invocations, 0); assert.equal(f.dispatched(), 0);
  assert.equal(f.store.listEndpointDeliveryMetadata()[0]!.state, "prepared");
  fs.mkdirSync(cwd);
  const recovered = await executeEndpointAgentDelivery(request, options);
  assert.equal(recovered.statusCode, 200); assert.equal(invocations, 1); assert.equal(f.dispatched(), 1);
  assert.equal(f.store.listEndpointDeliveryMetadata()[0]!.state, "committed");
});

test("a phone delivery keeps its durable no-frame proof across provider publication and sends only once", async t => {
  const f = fixture(), root = fs.mkdtempSync(path.join(os.tmpdir(), "endpoint-owner-publication-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const transport = new EndpointTransportReceipts(root);
  const target = { ...party("b"), endpoint: { ...endpoint("b"), kind: "local" as const,
    instanceId: undefined, nodeId: undefined, agentId: "local:dsh" } };
  const request = { ...f.request, responsePolicy: "none" as const, cwd: root,
    deliveryId: "automation-" + "d".repeat(64), messageSource: { type: "message_adapter" as const,
      messageAdapter: "rabilink", conversationType: "private", conversationId: "fixture-phone",
      messageId: "rabilink-relay-chat-" + "d".repeat(64), senderName: "fixture" } };
  let published = false;
  let sent = 0;
  const invokeAgentOperation: AgentManagerOperationInvoker = async <T>(type: string, operation: string) => {
    assert.equal(type, target.endpoint.provider);
    assert.equal(operation, "endpoint.execute");
    sent++;
    return { threadId: target.threadId, action: "started", transport: "fixture" } as T;
  };
  const options: EndpointDeliveryOptions = { ...f.options, resolveTarget: () => target, resolveSource: () => ({
    threadId: "", agentType: "agent", connection: { kind: "connection", managerInstanceId: "manager", transport: "local", id: "gateway" }
  }), dispatch: async (delivery, guard) => {
    const scope = published ? { invokeAgentOperation } : { getProviders: () => [] };
    const receipt = await withAgentManagerInvocation(scope, () => executePreparedEndpointDelivery(delivery, {
      endpoint: delivery.target, assertAuthorized: guard, readReceipt: value => transport.readReceipt(value),
      writeReceipt: (value, receipt) => transport.writeReceipt(value, receipt),
      readNotSent: value => transport.readNotSentProof(value), writeNotSent: (value, proof) => transport.writeNotSent(value, proof),
      beginAttempt: value => transport.beginAttempt(value),
      send: (value, assertAuthorized) => executeEndpointOnOwner(value, {}, assertAuthorized)
    }));
    assert.ok(receipt);
    return receipt;
  } };
  const failed = await executeEndpointAgentDelivery(request, options);
  assert.equal(failed.statusCode, 503);
  const [original] = f.store.listEndpointDeliveryMetadata();
  assert.ok(original);
  assert.equal(original.state, "prepared");
  assert.equal(sent, 0);
  const reservation = await f.store.readEndpointDelivery(original.deliveryId);
  assert.ok(reservation);
  const proof = await transport.readNotSentProof(reservation);
  assert.equal(proof?.kind, "no-prompt-frame");
  published = true;
  const recovery = new EndpointDeliveryRecovery(options, { mobileChatOnly: true });
  await recovery.onEvent(original.target);
  assert.equal((await executeEndpointAgentDelivery(request, options)).statusCode, 200);
  assert.equal(f.store.getEndpointDelivery(original.deliveryId)?.state, "committed");
  assert.equal(sent, 1);
});

test("local screenshot attachments retain their hashes and receipt across store restoration while remote sources are rejected", async t => {
  const f = fixture(), directory = fs.mkdtempSync(path.join(os.tmpdir(), "local-delivery-images-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const image = path.join(directory, "screenshot.png"), other = path.join(directory, "other.png");
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  fs.writeFileSync(image, png); fs.writeFileSync(other, png);
  const source = { threadId: "", agentType: "agent", connection: { kind: "connection" as const, managerInstanceId: "manager", transport: "local" as const, id: "desktop" } };
  const target = { ...party("b"), workspace: directory, endpoint: { kind: "local" as const, managerInstanceId: "manager", agentId: "local:dsh", provider: "dsh", sessionId: party("b").threadId, authorizationIncarnation: "incarnation-1" } };
  const options = { ...f.options, resolveSource: () => source, resolveTarget: () => target,
    resolveExecutionOptions: (request: AgentThreadRequest) => resolveEndpointExecutionOptions(request, directory, undefined) };
  const request = { ...f.request, sourceThreadId: undefined, messageSource: undefined, responsePolicy: "none" as const,
    agentTargetId: "local:dsh", deliveryId: "screenshot-original", cwd: directory, imagePaths: [image] };
  assert.equal((await executeEndpointAgentDelivery(request, options)).data.ok, true);
  const record = f.store.listEndpointDeliveryMetadata()[0]!;
  const restored = new AgentRequestStore(f.persistence).getEndpointDelivery(record.deliveryId)!;
  assert.deepEqual(verifyLocalDeliveryImages(restored.executionOptions.localImages), [image]);
  await executeEndpointAgentDelivery(request, options);
  assert.equal(f.dispatched(), 1);
  await assert.rejects(executeEndpointAgentDelivery({ ...request, imagePaths: [other] }, options), /different|conflict|original|input/i);
  await assert.rejects(executeEndpointAgentDelivery({ ...request, deliveryId: "remote", imagePaths: ["not-a-local-file"] },
    { ...options, resolveSource: () => ({ ...source, connection: { ...source.connection, transport: "rabilink" as const } }) }), /local desktop caller/);
  fs.writeFileSync(image, Buffer.concat([png, Buffer.from("changed")]));
  assert.throws(() => verifyLocalDeliveryImages(restored.executionOptions.localImages), /changed/);
  assert.equal(f.dispatched(), 1);
});

test("a transport acceptance followed by store close stays unconfirmed when both commit and error tracking reject", async () => {
  const f = fixture();
  const result = await executeEndpointAgentDelivery(f.request, { ...f.options, dispatch: async (delivery, guard) => {
    const receipt = await f.options.dispatch(delivery, guard);
    await f.store.close();
    return receipt;
  } });
  assert.equal(f.dispatched(), 1);
  assert.equal(result.statusCode, 202); assert.equal(result.data.status, "delivery_unconfirmed");
  assert.equal((result.data.delivery as { retryable: boolean }).retryable, false);
  assert.equal(f.store.listEndpointDeliveryMetadata()[0]!.state, "dispatching");
  assert.equal(f.store.list()[0]!.status, "pending_delivery");
});

test("reconciliation of an existing sent attempt cannot become not_started when receipt tracking closes", async () => {
  const f = fixture();
  await executeEndpointAgentDelivery(f.request, { ...f.options, dispatch: async delivery => {
    await f.options.dispatch(delivery, () => {}); throw new Error("Original receipt acknowledgement lost.");
  } });
  const id = f.store.listEndpointDeliveryMetadata()[0]!.deliveryId;
  await assert.rejects((async () => {
    const { reconcileEndpointDelivery } = await import("./endpointDelivery.js");
    await reconcileEndpointDelivery(id, { ...f.options, reconcile: async (delivery, guard) => {
      const receipt = await f.options.reconcile(delivery, guard); await f.store.close(); return receipt;
    } });
  })(), { code: "AGENT_REQUEST_COMMIT_UNKNOWN", commitState: "unknown", retryable: false });
  assert.equal(f.dispatched(), 1); assert.equal(f.store.getEndpointDelivery(id)?.state, "dispatching");
});

test("a sticky tracking failure cannot advertise a no-frame attempt as prepared and retryable", async () => {
  for (const boundary of ["mark", "report"] as const) {
    const f = fixture();
    if (boundary === "report") f.store.noteEndpointDeliveryFailure = async () => { throw new Error("Sticky tracking failure."); };
    const result = await executeEndpointAgentDelivery(f.request, { ...f.options, dispatch: async () => {
      if (boundary === "mark") await f.store.close();
      throw new EndpointDeliveryNotSentError("Positive owner no-frame boundary.");
    } });
    assert.equal(result.statusCode, 202); assert.equal(result.data.status, "delivery_unconfirmed");
    assert.equal((result.data.delivery as { retryable: boolean }).retryable, false);
    assert.equal(f.dispatched(), 0);
    assert.equal(f.store.list()[0]!.status, "pending_delivery");
  }
});

test("cancellation while dispatch reservation commits cannot cross the delivery boundary", async () => {
  const f = fixture();
  let reserved!: () => void, release!: () => void;
  const dispatched = new Promise<void>(resolve => { reserved = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const originalMark = f.store.markEndpointDispatching.bind(f.store);
  f.store.markEndpointDispatching = async id => {
    const attemptId = await originalMark(id);
    reserved(); await gate;
    return attemptId;
  };
  const sending = executeEndpointAgentDelivery(f.request, f.options);
  await dispatched;
  const request = f.store.list()[0]!;
  await f.store.cancel(request.id);
  release();
  const result = await sending;
  assert.equal(result.statusCode, 202);
  assert.equal(f.dispatched(), 0);
  assert.equal(f.store.get(request.id)?.status, "cancelled");
  assert.equal(f.store.listEndpointDeliveryMetadata()[0]?.state, "cancelled");
});

test("concurrent retries share the full asynchronous preparation and reject a conflicting intent", async () => {
  const f = fixture();
  let entered!: () => void, release!: () => void, preparations = 0;
  const enteredPreparation = new Promise<void>(resolve => { entered = resolve; });
  const preparationGate = new Promise<void>(resolve => { release = resolve; });
  const originalPrepare = f.store.prepare.bind(f.store);
  f.store.prepare = async input => {
    preparations++; entered(); await preparationGate;
    return originalPrepare(input);
  };
  const request = { ...f.request, deliveryId: "async-preparation-intent" };
  const first = executeEndpointAgentDelivery(request, f.options);
  await enteredPreparation;
  const second = executeEndpointAgentDelivery(request, f.options);
  await assert.rejects(executeEndpointAgentDelivery({ ...request, prompt: "A conflicting complete payload." }, f.options), { code: "AGENT_DELIVERY_ID_CONFLICT" });
  assert.equal(preparations, 1); assert.equal(f.dispatched(), 0);
  release();
  const results = await Promise.all([first, second]);
  assert.ok(results.every(result => result.statusCode === 200));
  assert.equal(preparations, 1); assert.equal(f.dispatched(), 1);
  assert.equal(results[0]!.data.delivery && (results[0]!.data.delivery as { deliveryId: string }).deliveryId,
    results[1]!.data.delivery && (results[1]!.data.delivery as { deliveryId: string }).deliveryId);
});

test("endpoint recovery stop joins the already entered delivery before its store owner can close", async () => {
  const f = fixture();
  await executeEndpointAgentDelivery({ ...f.request, deliveryId: "recovery-stop-owner" }, { ...f.options,
    refreshEndpoints: async (_identity, phase) => { if (phase === "dispatch") throw new Error("Receiver temporarily unavailable."); } });
  const metadata = f.store.listEndpointDeliveryMetadata()[0]!;
  let entered!: () => void, release!: () => void, stopped = false;
  const sent = new Promise<void>(resolve => { entered = resolve; });
  const dispatchGate = new Promise<void>(resolve => { release = resolve; });
  const recovery = new EndpointDeliveryRecovery({ ...f.options, dispatch: async (delivery, guard) => {
    entered(); await dispatchGate; return f.options.dispatch(delivery, guard);
  } });
  await recovery.start();
  const active = recovery.recover(metadata.deliveryId);
  await sent;
  const stop = recovery.stop().then(() => { stopped = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(stopped, false);
  assert.equal(await recovery.recover("a-new-delivery-after-stop"), false);
  release(); assert.equal(await active, true); await stop;
  assert.equal(stopped, true);
  assert.equal(f.store.getEndpointDelivery(metadata.deliveryId)?.state, "committed");
});

test("a reconnect during an active stale receipt read coalesces into one fresh original-ID reconciliation", async t => {
  const f = fixture();
  let accepted!: EndpointDeliveryReceipt;
  await executeEndpointAgentDelivery(f.request, { ...f.options, dispatch: async (delivery, guard) => {
    accepted = await f.options.dispatch(delivery, guard);
    f.receipts.delete(delivery.deliveryId);
    throw new Error("Original owner acknowledgement lost");
  } });
  const original = f.store.listEndpointDeliveryMetadata()[0]!;
  let entered!: () => void, release!: () => void, reconciles = 0;
  const reading = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const recovery = new EndpointDeliveryRecovery({ ...f.options, reconcile: async delivery => {
    reconciles++;
    const snapshot = f.receipts.get(delivery.deliveryId);
    if (reconciles === 1) { entered(); await gate; }
    return snapshot;
  } });
  t.after(() => recovery.stop()); await recovery.start();
  const active = recovery.recover(original.deliveryId); await reading;
  let joinedSettled = false;
  const joined = recovery.recover(original.deliveryId).then(value => { joinedSettled = true; return value; });
  f.receipts.set(original.deliveryId, accepted);
  const events = Array.from({ length: 20 }, () => recovery.onEvent(original.target));
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(joinedSettled, false);
    assert.equal(reconciles, 1, "concurrent callers wait on the same receipt read");
  } finally { release(); }
  assert.deepEqual(await Promise.all([active, joined]), [true, true]);
  await Promise.all(events);
  assert.equal(reconciles, 2); assert.equal(f.dispatched(), 1);
  assert.equal(f.store.getEndpointDelivery(original.deliveryId)?.state, "committed");
});

test("one failed receipt owner does not block a different target or loop on its own store failure event", async t => {
  const f = fixture();
  for (const id of ["b", "c"]) await executeEndpointAgentDelivery({ ...f.request, threadId: party(id).threadId,
    deliveryId: `isolated-${id}`, responsePolicy: "none" }, { ...f.options, resolveTarget: () => party(id), dispatch: async (delivery, guard) => {
    await f.options.dispatch(delivery, guard); throw new Error("Original response lost");
  } });
  let calls = 0, active = 0, maximumActive = 0;
  const recovery = new EndpointDeliveryRecovery({ ...f.options, reconcile: async (delivery, guard) => {
    calls++; active++; maximumActive = Math.max(maximumActive, active);
    try {
      if (delivery.target.sessionId === party("b").threadId) throw new Error("Only this owner is unavailable");
      return await f.options.reconcile(delivery, guard);
    } finally { active--; }
  } }, { maximumBatchSize: 1 });
  t.after(() => recovery.stop()); await recovery.start(); await recovery.onEvent();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(calls, 2); assert.equal(maximumActive, 1); assert.equal(f.dispatched(), 2);
  const records = f.store.listEndpointDeliveryMetadata();
  assert.equal(records.find(value => value.target.sessionId === party("b").threadId)?.state, "dispatching");
  assert.equal(records.find(value => value.target.sessionId === party("c").threadId)?.state, "committed");
});

test("a continuously signalled unknown target yields its slot so another target can commit", async t => {
  const f = fixture();
  for (const id of ["b", "c"]) await executeEndpointAgentDelivery({ ...f.request, threadId: party(id).threadId,
    deliveryId: `hot-${id}`, responsePolicy: "none" }, { ...f.options, resolveTarget: () => party(id), dispatch: async (delivery, guard) => {
    await f.options.dispatch(delivery, guard); throw new Error("Original response lost");
  } });
  let hotReads = 0, active = 0, maximumActive = 0;
  const recovery = new EndpointDeliveryRecovery({ ...f.options, reconcile: async (delivery, guard) => {
    active++; maximumActive = Math.max(maximumActive, active);
    try {
      if (delivery.target.sessionId === party("b").threadId) {
        hotReads++;
        void recovery.onEvent(delivery.target);
        await new Promise<void>(resolve => setImmediate(resolve));
        return undefined;
      }
      return await f.options.reconcile(delivery, guard);
    } finally { active--; }
  } }, { maximumBatchSize: 1 });
  t.after(() => recovery.stop()); await recovery.start();
  await recovery.onEvent();
  assert.equal(f.store.listEndpointDeliveryMetadata().find(value => value.target.sessionId === party("c").threadId)?.state, "committed");
  assert.ok(hotReads >= 2 && hotReads <= 4, "the hot target releases its flight after one coalesced follow-up");
  assert.equal(maximumActive, 1); assert.equal(f.dispatched(), 2);
  await recovery.stop();
  const stoppedReads = hotReads;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(hotReads, stoppedReads, "stop cancels event-driven requeues as well as joining entered reads");
});

test("stop joins an active receipt read and discards its coalesced event without another read or send", async () => {
  const f = fixture();
  await executeEndpointAgentDelivery(f.request, { ...f.options, dispatch: async () => { throw new Error("Unknown owner acceptance"); } });
  const original = f.store.listEndpointDeliveryMetadata()[0]!;
  let entered!: () => void, release!: () => void, reconciles = 0, stopped = false;
  const reading = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const recovery = new EndpointDeliveryRecovery({ ...f.options, reconcile: async () => { reconciles++; entered(); await gate; return undefined; } });
  await recovery.start();
  const active = recovery.recover(original.deliveryId); await reading;
  let joinedSettled = false;
  const joined = recovery.recover(original.deliveryId).then(value => { joinedSettled = true; return value; });
  const event = recovery.onEvent(original.target);
  await new Promise<void>(resolve => setImmediate(resolve));
  const stop = recovery.stop().then(() => { stopped = true; });
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(stopped, false);
    assert.equal(joinedSettled, false);
    assert.equal(reconciles, 1);
  } finally { release(); }
  assert.deepEqual(await Promise.all([active, joined]), [false, false]);
  await Promise.all([event, stop]);
  assert.equal(stopped, true); assert.equal(reconciles, 1); assert.equal(f.dispatched(), 0);
  await recovery.onEvent(original.target);
  assert.equal(await recovery.recover(original.deliveryId), false); assert.equal(reconciles, 1);
});

test("prepared local reservations resume on their persisted deadline without Desktop events, with bounded concurrency and stoppable ownership", async t => {
  const f = fixture();
  const target = { ...party("b"), endpoint: { kind: "local", managerInstanceId: "manager", agentId: "receiver", provider: "dsh", sessionId: party("b").threadId, authorizationIncarnation: "incarnation-1" } as AgentRequestEndpoint };
  const offline = { ...f.options, resolveTarget: () => target, refreshEndpoints: async (_identities: unknown, phase?: string) => {
    if (phase !== "prepare") throw new EndpointVerificationError("target", new Error("fixture Desktop offline"));
  } };
  for (let n = 0; n < 5; n++) await executeEndpointAgentDelivery({ ...f.request, deliveryId: `timer-${n}`, responsePolicy: "none" }, offline);
  await executeEndpointAgentDelivery({ ...f.request, deliveryId: "unknown-timer", responsePolicy: "none" },
    { ...f.options, resolveTarget: () => target, dispatch: async () => { throw new Error("already wrote; result unknown"); } });
  const initial = (await f.store.listEndpointDeliveries());
  const data = f.persistence.value as { deliveries: Record<string, PreparedEndpointDelivery> };
  for (const delivery of Object.values(data.deliveries)) delivery.nextAttemptAt = new Date(Date.now() + 100).toISOString();
  const store = new AgentRequestStore(f.persistence);
  let concurrency = 0, maxConcurrency = 0, dispatches = 0, reconciles = 0;
  const options = { ...f.options, store, resolveTarget: () => target, reconcile: async () => { reconciles++; return undefined; }, dispatch: async (delivery: PreparedEndpointDelivery, guard: () => void) => {
    concurrency++; dispatches++; maxConcurrency = Math.max(maxConcurrency, concurrency);
    await new Promise(resolve => setTimeout(resolve, 35));
    try { return await f.options.dispatch(delivery, guard); } finally { concurrency--; }
  } };
  // Selection must not touch the old full-body list path.
  store.listEndpointDeliveries = () => { throw new Error("full prompt list forbidden for scheduling"); };
  const recovery = new EndpointDeliveryRecovery(options, { minimumDelayMs: 10, maximumBatchSize: 2 });
  t.after(() => recovery.stop()); await recovery.start(); recovery.start();
  await new Promise(resolve => setTimeout(resolve, 35)); assert.equal(dispatches, 0);
  const deadline = Date.now() + 1500;
  while (store.listEndpointDeliveryMetadata().some(d => d.callerDeliveryId !== "unknown-timer" && d.state !== "committed") && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(dispatches, 5); assert.ok(maxConcurrency <= 2);
  assert.equal(reconciles, 0); assert.equal(store.listEndpointDeliveryMetadata().filter(d => d.state === "dispatching").length, 1);
  assert.deepEqual(store.listEndpointDeliveryMetadata().map(d => d.deliveryId), initial.map(d => d.deliveryId));
  await recovery.stop();
  await executeEndpointAgentDelivery({ ...f.request, deliveryId: "after-stop", responsePolicy: "none" }, { ...offline, store });
  await new Promise(resolve => setTimeout(resolve, 60)); assert.equal(dispatches, 5);
});

test("unrelated ledger activity cannot postpone an already scheduled retry", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: new Date("2026-01-01T00:00:00Z") });
  const f = fixture();
  await executeEndpointAgentDelivery({ ...f.request, deliveryId: "due-first", responsePolicy: "none" }, {
    ...f.options, refreshEndpoints: async (_identities, phase) => { if (phase !== "prepare") throw new Error("offline"); }
  });
  const [original] = f.store.listEndpointDeliveryMetadata();
  const due = Date.parse(original!.nextAttemptAt!);
  assert.ok(due > Date.now() + 100);
  const recovery = new EndpointDeliveryRecovery(f.options, { minimumDelayMs: 100 });
  t.after(() => recovery.stop());
  await recovery.start();
  t.mock.timers.tick(due - Date.now() - 50);
  const other = await f.store.prepare({
    source: party("a"), target: party("other"), responsePolicy: "required", responseInstruction: "Unrelated request."
  });
  t.mock.timers.tick(25);
  await f.store.abort(other);
  assert.equal(f.dispatched(), 0);
  t.mock.timers.tick(25);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.dispatched(), 1);
  assert.equal(f.store.getEndpointDelivery(original!.deliveryId)?.state, "committed");
  t.mock.timers.tick(1_000);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.dispatched(), 1);
});

test("a scheduled wake checks the current delivery backoff before dispatch", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: new Date("2026-01-01T00:00:00Z") });
  const f = fixture();
  await executeEndpointAgentDelivery({ ...f.request, deliveryId: "due-later", responsePolicy: "none" }, {
    ...f.options, refreshEndpoints: async (_identities, phase) => { if (phase !== "prepare") throw new Error("offline"); }
  });
  const [original] = f.store.listEndpointDeliveryMetadata();
  const recovery = new EndpointDeliveryRecovery(f.options, { minimumDelayMs: 100 });
  t.after(() => recovery.stop());
  await recovery.start();
  await f.store.noteEndpointDeliveryFailure(original!.deliveryId, new Error("still offline"));
  const current = f.store.getEndpointDelivery(original!.deliveryId)!;
  assert.ok(Date.parse(current.nextAttemptAt!) > Date.parse(original!.nextAttemptAt!));
  t.mock.timers.tick(Date.parse(original!.nextAttemptAt!) - Date.now());
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.dispatched(), 0);
  t.mock.timers.tick(Date.parse(current.nextAttemptAt!) - Date.now() + 100);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.dispatched(), 1);
});

test("freezing the earliest retry preserves the deadline of the next prepared delivery", async t => {
  const start = Date.parse("2026-01-01T00:00:00Z");
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: start });
  const f = fixture();
  for (const deliveryId of ["freeze-first", "due-second"]) {
    const result = await executeEndpointAgentDelivery({ ...f.request, deliveryId }, {
      ...f.options, refreshEndpoints: async (_identities, phase) => { if (phase === "dispatch") throw new Error("offline"); }
    });
    assert.equal(result.statusCode, 503);
  }
  const data = f.persistence.value as { deliveries: Record<string, PreparedEndpointDelivery> };
  for (const delivery of Object.values(data.deliveries)) {
    delivery.nextAttemptAt = new Date(start + (delivery.callerDeliveryId === "freeze-first" ? 5_000 : 5_200)).toISOString();
  }
  const store = new AgentRequestStore(f.persistence);
  const recovery = new EndpointDeliveryRecovery({ ...f.options, store }, { minimumDelayMs: 1_000 });
  t.after(() => recovery.stop());
  await recovery.start();
  const first = store.listEndpointDeliveryMetadata().find(d => d.callerDeliveryId === "freeze-first")!;
  const second = store.listEndpointDeliveryMetadata().find(d => d.callerDeliveryId === "due-second")!;
  t.mock.timers.tick(1_000);
  const request = store.list().find(r => r.deliveryId === first.deliveryId)!;
  assert.ok(await store.freezeUnsentEndpointDelivery({
    callerDeliveryId: first.callerDeliveryId!, deliveryId: first.deliveryId, requestId: request.id,
    sourceThreadId: request.source.threadId, targetThreadId: first.target.sessionId, targetProvider: first.target.provider,
  }));
  t.mock.timers.tick(4_000);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.dispatched(), 0);
  t.mock.timers.tick(200);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.dispatched(), 1);
  assert.equal(store.getEndpointDelivery(first.deliveryId)?.state, "frozen");
  assert.equal(store.getEndpointDelivery(second.deliveryId)?.state, "committed");
});

test("failed persistence never notifies recovery, observer errors are isolated and failure backoff survives restart", async () => {
  const f = fixture(); let changes = 0;
  const unsubscribe = f.store.onEndpointDeliveryChange(() => { changes++; });
  f.persistence.fail = true;
  await assert.rejects(executeEndpointAgentDelivery({ ...f.request, responsePolicy: "none" }, f.options), /disk unavailable/);
  await Promise.resolve(); assert.equal(changes, 0);
  f.persistence.fail = false;
  f.store.onEndpointDeliveryChange(() => { throw new Error("observer must not invalidate committed state"); });
  const offline = { ...f.options, refreshEndpoints: async (_identities: unknown, phase?: string) => { if (phase !== "prepare") throw new Error("offline"); } };
  const sent = await executeEndpointAgentDelivery({ ...f.request, responsePolicy: "none" }, offline);
  assert.equal(sent.statusCode, 503); await Promise.resolve(); assert.ok(changes > 0);
  const original = (await f.store.readEndpointDelivery(((await f.store.listEndpointDeliveries())[0])!.deliveryId))!;
  const restarted = new AgentRequestStore(f.persistence);
  assert.equal(restarted.getEndpointDelivery(original.deliveryId)?.nextAttemptAt, original.nextAttemptAt);
  assert.ok(Date.parse(original.nextAttemptAt!) > Date.parse(original.updatedAt!));
  await restarted.noteEndpointDeliveryFailure(original.deliveryId, new Error("still offline"));
  const next = restarted.getEndpointDelivery(original.deliveryId)!;
  assert.equal(next.retryCount, 2); assert.ok(Date.parse(next.nextAttemptAt!) - Date.parse(next.updatedAt!) >= 2_000);
  unsubscribe();
});

test("generic progress events respect prepared backoff while exact target recovery and HTTP share one dispatch", async () => {
  const f = fixture(); let available = false, preflightChecks = 0;
  const request = { ...f.request, deliveryId: "generic-event-backoff", responsePolicy: "none" as const };
  const options = { ...f.options, refreshEndpoints: async (_identities: unknown, phase?: string) => {
    if (phase !== "prepare") { preflightChecks++; if (!available) throw new Error("owner offline"); }
  } };
  await executeEndpointAgentDelivery(request, options);
  const original = (await f.store.readEndpointDelivery(((await f.store.listEndpointDeliveries())[0])!.deliveryId))!; const deadline = original.nextAttemptAt;
  const recovery = new EndpointDeliveryRecovery(options, { maximumBatchSize: 2 });
  await Promise.all(Array.from({ length: 30 }, () => recovery.onEvent()));
  assert.equal(preflightChecks, 1); assert.equal(f.store.getEndpointDelivery(original.deliveryId)?.nextAttemptAt, deadline);
  available = true;
  await Promise.all([recovery.onEvent(original.target), executeEndpointAgentDelivery(request, options), recovery.onEvent(original.target)]);
  assert.equal(f.dispatched(), 1); assert.equal(f.store.getEndpointDelivery(original.deliveryId)?.state, "committed");
});

class Memory implements AgentRequestPersistence {
  value: unknown;
  fail = false;
  read() { return this.value; }
  write(value: unknown) { if (this.fail) throw new Error("disk unavailable"); this.value = structuredClone(value); }
}
const endpoint = (id: string): AgentRequestEndpoint => ({ kind: "instance", managerInstanceId: "manager", instanceId: `instance-${id}`,
  nodeId: `node-${id}`, agentId: `agent-${id}`, provider: "dsh", sessionId: `opaque-${id}-${"x".repeat(700)}`, authorizationIncarnation: "incarnation-1" });
const party = (id: string) => ({ threadId: endpoint(id).sessionId, agentAdapter: "dsh" as const, agentType: "agent", workspace: "workspace", endpoint: endpoint(id) });
function fixture() {
  const persistence = new Memory();
  const store = new AgentRequestStore(persistence);
  let dispatched = 0;
  const receipts = new Map<string, EndpointDeliveryReceipt>();
  const options: EndpointDeliveryOptions = { store, managerInstanceId: "manager", resolveSource: () => party("a"), resolveTarget: () => party("b"), resolveExecutionOptions: request => ({ cwd: request.cwd ?? "workspace" }), authorize: () => {},
    dispatch: async delivery => { dispatched++; const receipt: EndpointDeliveryReceipt = { deliveryId: delivery.deliveryId, generation: delivery.generation,
      promptHash: delivery.promptHash, executionOptionsHash: delivery.executionOptionsHash, endpoint: delivery.target, accepted: true, action: "started", transport: "http" }; receipts.set(delivery.deliveryId, receipt); return receipt; },
    reconcile: async delivery => receipts.get(delivery.deliveryId) };
  const request = { action: "send" as const, sourceThreadId: party("a").threadId, sourceAgentType: "agent" as const, threadId: party("b").threadId,
    agentAdapter: "dsh" as const, responsePolicy: "required" as const, responseInstruction: "Return evidence", prompt: "Execute scoped task",
    messageSource: { type: "agent" as const, agentAdapter: "dsh" as const, sessionName: "source", sessionId: party("a").threadId } };
  return { persistence, store, options, request, receipts, dispatched: () => dispatched };
}

test("new envelopes show the previous confirmed delivery from this source to this target", async t => {
  const f = fixture();
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-11T02:25:49Z") });
  let now = new Date("2026-12-11T02:25:49Z");
  const store = new AgentRequestStore(f.persistence, () => now);
  const options = { ...f.options, store };
  const send = (deliveryId: string, source = "a", target = "b", overrides: Partial<EndpointDeliveryOptions> = {}) =>
    executeEndpointAgentDelivery({ ...f.request, deliveryId, sourceThreadId: party(source).threadId, threadId: party(target).threadId,
      messageSource: { ...f.request.messageSource, sessionId: party(source).threadId } },
    { ...options, resolveSource: () => party(source), resolveTarget: () => party(target), ...overrides });
  const promptFor = async (id: string, owner = store) =>
    (await owner.readEndpointDelivery(sourceScopedAgentDeliveryId(endpoint("a"), id)))!.prompt;

  assert.equal((await send("first")).statusCode, 200);
  const firstPrompt = await promptFor("first");
  assert.match(firstPrompt, /- 投递时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}（UTC[^）]*）/);
  assert.doesNotMatch(firstPrompt, /上次投递时间/);

  now = new Date("2026-12-11T02:26:00Z");
  await send("different-source", "c");
  await send("different-target", "a", "d");
  const unconfirmed = await send("unconfirmed", "a", "b", { dispatch: async () => { throw new Error("Receipt unavailable"); } });
  assert.equal(unconfirmed.statusCode, 202);
  assert.doesNotMatch(await promptFor("different-target"), /上次投递时间/);
  const otherSourceId = sourceScopedAgentDeliveryId(endpoint("c"), "different-source");
  assert.doesNotMatch((await store.readEndpointDelivery(otherSourceId))!.prompt, /上次投递时间/);

  const reopened = new AgentRequestStore(f.persistence, () => now);
  assert.equal(reopened.previousEndpointDeliveryAt(endpoint("a"), endpoint("b")), "2026-12-11T02:25:49.000Z");
  t.mock.timers.setTime(Date.parse("2026-12-11T02:31:21Z"));
  now = new Date();
  assert.equal((await send("second-confirmed", "a", "b", { store: reopened })).statusCode, 200);
  const secondPrompt = await promptFor("second-confirmed", reopened);
  assert.match(secondPrompt, /- 投递时间：[^\n]+\n- 上次投递时间：[^\n]*:\d{2}:49（UTC[^）]*） \| 过去了 5分32秒\n/);
  t.mock.timers.tick(60_000);
  await send("second-confirmed", "a", "b", { store: reopened });
  assert.equal(await promptFor("second-confirmed", reopened), secondPrompt);
  await send("first", "a", "b", { store: reopened });
  assert.equal(await promptFor("first", reopened), firstPrompt);
  assert.equal(reopened.previousEndpointDeliveryAt(endpoint("a"), endpoint("b")), now.toISOString());
  const afterManagerRestart = (id: string) => ({ ...endpoint(id), managerInstanceId: "replacement-manager", authorizationIncarnation: "replacement-incarnation" });
  assert.equal(reopened.previousEndpointDeliveryAt(afterManagerRestart("a"), afterManagerRestart("b")), now.toISOString());
  assert.equal(reopened.previousEndpointDeliveryAt({ ...endpoint("a"), ownerDeviceId: "another-device" }, endpoint("b")), undefined);
});

test('WebChat uploads keep exact bytes, original target and an idempotent connection receipt', async t => {
  const { storeWebChatAttachments } = await import('../manager/agentWebChatAttachments.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'webchat-endpoint-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const f = fixture(), source = { threadId: '', agentType: 'agent', connection: { kind: 'connection' as const, managerInstanceId: 'manager', transport: 'local' as const, id: 'desktop' } };
  const threadId = 'existing-task-' + 'x'.repeat(500);
  const target = { ...party('b'), threadId, endpoint: { ...endpoint('b'), kind: 'local' as const, instanceId: undefined, nodeId: undefined, agentId: 'local:dsh', sessionId: threadId } };
  const bytes = Buffer.from([0, 38, 255]);
  const request: AgentThreadRequest = { action: 'send', agentAdapter: 'dsh', threadId: target.threadId, prompt: 'Read the attached file.',
    deliveryId: 'webchat-test', createIfMissing: false, responsePolicy: 'none',
    messageSource: { type: 'message_adapter', messageAdapter: 'WebChat', conversationType: 'agent_session', conversationId: target.threadId, messageId: 'webchat-test', senderName: 'WebChat 用户' },
    webChatAttachments: [{ name: '../fixture.bin', contentBase64: bytes.toString('base64') }] };
  const options: EndpointDeliveryOptions = { ...f.options, resolveSource: () => source, resolveTarget: () => target,
    storeWebChatAttachments: attachments => storeWebChatAttachments(root, attachments),
    dispatch: async (delivery, guard) => {
      assert.equal(delivery.target.sessionId, target.threadId);
      assert.match(delivery.prompt, /处理端|WebChat/);
      assert.match(delivery.prompt, /Read the attached file\./);
      const match = /· `([^`]+)`/.exec(delivery.prompt)!;
      assert.ok(path.relative(root, match[1]!).startsWith('message-'));
      assert.deepEqual(fs.readFileSync(match[1]!), bytes);
      return f.options.dispatch(delivery, guard);
    } };
  const first = await executeEndpointAgentDelivery(request, options);
  const again = await executeEndpointAgentDelivery(request, options);
  assert.equal(first.data.status, 'delivered');
  assert.deepEqual(again.data.delivery, first.data.delivery);
  assert.equal(f.dispatched(), 1);
  assert.equal(fs.readdirSync(root).length, 1);
  assert.equal(f.store.list().length, 0);
  await assert.rejects(executeEndpointAgentDelivery({ ...request, webChatAttachments: [{ name: '../fixture.bin', contentBase64: 'YQ==' }] }, options), /conflict/i);
  await assert.rejects(executeEndpointAgentDelivery({ ...request, webChatAttachments: [{ name: 'bad', contentBase64: 'invalid!' }] }, options), /附件编码/);
  await assert.rejects(executeEndpointAgentDelivery({ ...request, deliveryId: 'unreachable-attachment' }, {
    ...options, resolveExecutionOptions: () => ({ cwd: 'workspace', dshBaseUrl: 'http://example.test' })
  }), /本机 Agent/);
  assert.equal(fs.readdirSync(root).length, 1);
});

test("connection sources keep real node namespaces and frozen receipts across restart without creating a source task", async () => {
  const f = fixture();
  const connection = (id: string) => ({ threadId: "", agentType: "agent", connection: { kind: "connection" as const, managerInstanceId: "manager", transport: "lan-agent" as const, id } });
  const request = { ...f.request, deliveryId: "same-caller", responsePolicy: "none" as const };
  const first = await executeEndpointAgentDelivery(request, { ...f.options, resolveSource: () => connection("node-a") });
  const second = await executeEndpointAgentDelivery(request, { ...f.options, resolveSource: () => connection("node-b") });
  const id = (first.data.delivery as { deliveryId: string }).deliveryId;
  assert.notEqual(id, (second.data.delivery as { deliveryId: string }).deliveryId);
  const restarted = new AgentRequestStore(f.persistence);
  const retry = await executeEndpointAgentDelivery(request, { ...f.options, store: restarted, resolveSource: () => ({ ...connection("node-a"),
    connection: { ...connection("node-a").connection, authorizationIncarnation: "reconnected", ledgerOwnerDeviceId: "pc-a" } }) });
  assert.equal((retry.data.delivery as { deliveryId: string }).deliveryId, id); assert.equal(f.dispatched(), 2);
  const stored = restarted.getEndpointDelivery(id)!;
  assert.equal(stored.source.kind, "connection"); assert.equal(stored.preparation.source.threadId, "");
  assert.equal(stored.preparation.source.endpoint, undefined); assert.equal(stored.preparation.source.agentAdapter, undefined);
  await assert.rejects(executeEndpointAgentDelivery({ ...request, prompt: "different" }, { ...f.options, store: restarted, resolveSource: () => connection("node-a") }), /conflict/i);
});

test("connection required replies record actual senders on the original request without target resolution or native dispatch", async () => {
  const f = fixture(), source = { threadId: "", agentType: "agent", connection: { kind: "connection" as const, managerInstanceId: "manager", transport: "local" as const, id: "host-a", ledgerOwnerDeviceId: "pc-a" } };
  await executeEndpointAgentDelivery(f.request, { ...f.options, resolveSource: () => source });
  const original = f.store.list()[0]!, parameters = agentReplyRequest({ source, target: party("b"), requestId: original.id });
  assert.equal(parameters.threadId, undefined); assert.equal(parameters.instanceBinding, undefined); assert.equal(parameters.ledgerOwnerDeviceId, "pc-a");
  const options = { ...f.options, resolveSource: () => party("delegate"), resolveTarget: () => { throw new Error("No task destination exists"); } };
  const reply: AgentThreadRequest = { action: "send", inReplyToRequestId: original.id, deliveryId: "result-one", result: "done", nextAction: "read" };
  for (const responsePolicy of ["required", "bogus"]) await assert.rejects(executeEndpointAgentDelivery({ ...reply, responsePolicy } as AgentThreadRequest, options), /record-only/i);
  const recorded = await executeEndpointAgentDelivery(reply, options);
  assert.equal(recorded.data.status, "response_recorded"); assert.equal(f.dispatched(), 1);
  assert.equal(f.store.get(original.id)?.response?.by.threadId, party("delegate").threadId);
  const restarted = new AgentRequestStore(f.persistence);
  assert.equal((await executeEndpointAgentDelivery(reply, { ...options, store: restarted })).data.status, "response_recorded");
  await assert.rejects(executeEndpointAgentDelivery({ ...reply, result: "changed" }, { ...options, store: restarted }), /conflict/i);
  assert.equal(restarted.list().length, 1); assert.equal((await restarted.listEndpointDeliveries()).length, 1);
});

test("record-only responses cannot reuse another request or native reservation and leave pending slots intact", async () => {
  const f = fixture(), source = { threadId: "", agentType: "agent", connection: { kind: "connection" as const, managerInstanceId: "manager", transport: "local" as const, id: "host" } };
  const prepare = async () => { const p = await f.store.prepare({ source, target: party("b"), responsePolicy: "required", responseInstruction: "answer" }); await f.store.commit(p); return p; };
  const a = await prepare(), b = await prepare();
  await f.store.recordConnectionResponse(a.requestId!, party("delegate"), "same-response", "done", "read");
  await assert.rejects(f.store.recordConnectionResponse(b.requestId!, party("delegate"), "same-response", "done", "read"), /reserved/i);
  await assert.rejects(f.store.recordConnectionResponse(b.requestId!, party("delegate"), a.deliveryId, "done", "read"), /reserved/i);
  assert.equal(f.store.get(b.requestId!)?.status, "awaiting_response");
  const restarted = new AgentRequestStore(f.persistence);
  assert.equal(restarted.get(a.requestId!)?.response?.deliveryId, "same-response");
  await restarted.cancel(b.requestId!);
  await assert.rejects(restarted.recordConnectionResponse(b.requestId!, party("delegate"), "new-response", "done", "read"), /state|cancel/i);
});

test("remote to remote request and authenticated formal reply survive restart with full opaque IDs", async () => {
  const f = fixture();
  await executeEndpointAgentDelivery(f.request, f.options);
  const original = f.store.list()[0];
  assert.equal(original.status, "awaiting_response");
  assert.equal(original.source.threadId, party("a").threadId);
  const store = new AgentRequestStore(f.persistence);
  const options = { ...f.options, store, resolveSource: () => party("b"), resolveTarget: () => party("a") };
  await executeEndpointAgentDelivery({ ...f.request, sourceThreadId: party("b").threadId, threadId: party("a").threadId,
    messageSource: { ...f.request.messageSource, sessionId: party("b").threadId }, inReplyToRequestId: original.id, result: "verified", nextAction: "continue", responsePolicy: "none" }, options);
  assert.equal(store.get(original.id)?.status, "responded");
  assert.equal(store.get(original.id)?.response?.by.endpoint?.nodeId, endpoint("b").nodeId);
});

test("stable caller deliveryId returns one original delivery across retries, concurrency and restart", async () => {
  const f = fixture();
  const request = { ...f.request, deliveryId: "caller-operation" };
  const concurrent = await Promise.all([executeEndpointAgentDelivery(request, f.options), executeEndpointAgentDelivery(request, f.options)]);
  assert.equal(f.dispatched(), 1);
  const deliveryId = (concurrent[0].data.delivery as { deliveryId: string }).deliveryId;
  assert.equal((concurrent[1].data.delivery as { deliveryId: string }).deliveryId, deliveryId);
  const store = new AgentRequestStore(f.persistence);
  const resumed = await executeEndpointAgentDelivery(request, { ...f.options, store, resolveExecutionOptions: () => { throw new Error("retry must use frozen options"); } });
  assert.equal(resumed.statusCode, 200);
  assert.equal((resumed.data.delivery as { deliveryId: string }).deliveryId, deliveryId);
  assert.equal(store.list().length, 1);
  assert.equal(f.dispatched(), 1);
  assert.equal(store.getEndpointDelivery(deliveryId)?.callerDeliveryId, request.deliveryId);
});

test("instance alias changes retain the original caller intent across restart and reject a changed payload", async () => {
  const f = fixture(), request = { ...f.request, deliveryId: "same-alias-intent" };
  const first = await executeEndpointAgentDelivery(request, f.options);
  const alias = (id: string) => ({ ...party(id), endpoint: { ...endpoint(id), agentId: `new-alias-${id}` } });
  const options = { ...f.options, store: new AgentRequestStore(f.persistence), resolveSource: () => alias("a"), resolveTarget: () => alias("b") };
  const next = await executeEndpointAgentDelivery(request, options);
  assert.equal((next.data.delivery as any).deliveryId, (first.data.delivery as any).deliveryId);
  assert.equal(f.dispatched(), 1);
  await assert.rejects(executeEndpointAgentDelivery({ ...request, prompt: "different intent" }, options), /conflicts/);
  assert.equal(f.dispatched(), 1);
});

test("historical alias-dependent keys and hashes reconcile their exact original receipt without rewriting identity", async () => {
  const f = fixture(), request = { ...f.request, deliveryId: "legacy-alias-intent" };
  const first = await executeEndpointAgentDelivery(request, f.options);
  const currentId = (first.data.delivery as any).deliveryId;
  const raw = f.persistence.value as any, delivery = raw.deliveries[currentId];
  // Captured from the prior implementation with this exact public fixture request.
  const legacyId = "agent-7f10f4bc18d48d9818169ea06c99c0652b85bd3788297fd16ec87015d506d804";
  const legacyHash = "0e76ab18a5679df2d5a611522326c02164df24161c3081f7bf85e270627b9285";
  delete raw.deliveries[currentId];
  delivery.deliveryId = delivery.preparation.deliveryId = delivery.receipt.deliveryId = legacyId;
  delivery.requestHash = legacyHash; raw.deliveries[legacyId] = delivery;
  raw.requests[delivery.preparation.requestId].deliveryId = legacyId;
  const alias = (id: string) => ({ ...party(id), endpoint: { ...endpoint(id), agentId: `renamed-${id}` } });
  const store = new AgentRequestStore(f.persistence);
  const next = await executeEndpointAgentDelivery(request, { ...f.options, store, resolveSource: () => alias("a"), resolveTarget: () => alias("b") });
  assert.equal((next.data.delivery as any).deliveryId, legacyId);
  assert.equal(f.dispatched(), 1); assert.equal(store.list().length, 1);
  assert.equal((f.persistence.value as any).deliveries[legacyId].requestHash, legacyHash);
});

test("ambiguous or damaged historical caller evidence blocks only that intent instead of creating another delivery", async () => {
  for (const damaged of [false, true]) {
    const f = fixture(), request = { ...f.request, deliveryId: "ambiguous-alias-intent" };
    await executeEndpointAgentDelivery(request, f.options);
    const raw = f.persistence.value as any, original = Object.values(raw.deliveries)[0] as any;
    const duplicate = structuredClone(original);
    duplicate.deliveryId = duplicate.preparation.deliveryId = duplicate.receipt.deliveryId = "historical-alias-reservation";
    duplicate.source.agentId = duplicate.preparation.source.endpoint.agentId = "historical-alias";
    if (damaged) duplicate.prompt = null;
    raw.deliveries[duplicate.deliveryId] = duplicate;
    const store = new AgentRequestStore(f.persistence), options = { ...f.options, store };
    await assert.rejects(executeEndpointAgentDelivery(request, options), /ambiguous or damaged/);
    assert.equal(f.dispatched(), 1);
    await executeEndpointAgentDelivery({ ...request, deliveryId: "independent-caller-intent" }, options);
    assert.equal(f.dispatched(), 2);
    assert.ok((f.persistence.value as any).deliveries[duplicate.deliveryId]);
  }
});

test("an old alias request reservation without its delivery body still forbids replay under a new alias", async () => {
  const f = fixture(), request = { ...f.request, deliveryId: "legacy-alias-intent" };
  await f.store.prepare({ source: party("a"), target: party("b"), responsePolicy: "required", responseInstruction: "Return evidence",
    deliveryId: "agent-7f10f4bc18d48d9818169ea06c99c0652b85bd3788297fd16ec87015d506d804" });
  const source = { ...party("a"), endpoint: { ...endpoint("a"), agentId: "renamed-source" } };
  await assert.rejects(executeEndpointAgentDelivery(request, { ...f.options, store: new AgentRequestStore(f.persistence), resolveSource: () => source }), /ambiguous or damaged/);
  assert.equal(f.dispatched(), 0);
});

test("unknown new send acknowledgement only reconciles its original reservation", async () => {
  const f = fixture();
  const request = { ...f.request, deliveryId: "lost-ack", responsePolicy: "none" as const };
  const options = { ...f.options, dispatch: async (delivery: Parameters<EndpointDeliveryOptions["dispatch"]>[0], guard: () => void) => {
    await f.options.dispatch(delivery, guard); throw new Error("lost acknowledgement");
  } };
  assert.equal((await executeEndpointAgentDelivery(request, options)).statusCode, 202);
  const result = await executeEndpointAgentDelivery(request, { ...options, store: new AgentRequestStore(f.persistence) });
  assert.equal(result.statusCode, 200);
  assert.equal(f.dispatched(), 1);
});

test("same caller key rejects changed content, target and execution while source descriptions may drift before another dispatch", async () => {
  const f = fixture();
  const request = { ...f.request, deliveryId: "immutable-operation" };
  await executeEndpointAgentDelivery(request, f.options);
  for (const changed of [{ prompt: "different" }, { responsePolicy: "none" as const }, { cwd: "different" }, { model: "different" },
    { reasoningEffort: "high" as const }, { contextBlocks: ["different"] }]) {
    await assert.rejects(() => executeEndpointAgentDelivery({ ...request, ...changed }, f.options), { code: "AGENT_DELIVERY_ID_CONFLICT", field: "deliveryId" });
  }
  await assert.rejects(() => executeEndpointAgentDelivery({ ...request, threadId: party("c").threadId }, { ...f.options, resolveTarget: () => party("c") }),
    { code: "AGENT_DELIVERY_ID_CONFLICT" });
  const resumed = await executeEndpointAgentDelivery({ ...request, sourceAgentType: "plan_agent" }, { ...f.options, resolveSource: () => ({ ...party("a"),
    agentType: "plan_agent", threadName: "updated source description", endpoint: { ...endpoint("a"), authorizationIncarnation: "rebound" } }) });
  assert.equal(resumed.statusCode, 200);
  assert.equal(f.store.list()[0]!.source.agentType, "agent");
  assert.equal(f.store.list()[0]!.source.endpoint?.authorizationIncarnation, "incarnation-1");
  assert.equal(f.dispatched(), 1);
});

test("cached receipt never bypasses current owner qualification and caller keys are scoped to their real source", async () => {
  const f = fixture();
  const request = { ...f.request, deliveryId: "shared-caller-key" };
  await executeEndpointAgentDelivery(request, f.options);
  await assert.rejects(() => executeEndpointAgentDelivery(request, { ...f.options,
    refreshEndpoints: async () => { throw new Error("source revoked"); } }), /source revoked/);
  const other = await executeEndpointAgentDelivery({ ...request, sourceThreadId: party("c").threadId,
    messageSource: { ...request.messageSource, sessionId: party("c").threadId } }, { ...f.options, resolveSource: () => party("c") });
  assert.equal(other.statusCode, 200);
  assert.equal(f.dispatched(), 2);
  assert.equal((await f.store.listEndpointDeliveries()).length, 2);
});

test("orphaned stable reservation cannot create a replacement after restart, while an undispatched prepared snapshot can complete once", async () => {
  const orphan = fixture();
  const callerDeliveryId = "orphan-operation";
  const deliveryId = sourceScopedAgentDeliveryId(endpoint("a"), callerDeliveryId);
  await orphan.store.prepare({ deliveryId, source: party("a"), target: party("b"), responsePolicy: "required", responseInstruction: "Return evidence" });
  await assert.rejects(() => executeEndpointAgentDelivery({ ...orphan.request, deliveryId: callerDeliveryId },
    { ...orphan.options, store: new AgentRequestStore(orphan.persistence) }), { code: "AGENT_DELIVERY_RESERVATION_EXISTS" });
  assert.equal(orphan.dispatched(), 0);

  const prepared = fixture();
  const request = { ...prepared.request, deliveryId: "prepared-operation" };
  const mark = prepared.store.markEndpointDispatching.bind(prepared.store);
  prepared.store.markEndpointDispatching = () => { throw new Error("persist transition unavailable"); };
  await assert.rejects(() => executeEndpointAgentDelivery(request, prepared.options), /persist transition unavailable/);
  assert.equal(prepared.dispatched(), 0);
  prepared.store.markEndpointDispatching = mark;
  const restarted = new AgentRequestStore(prepared.persistence);
  assert.equal((await executeEndpointAgentDelivery(request, { ...prepared.options, store: restarted })).statusCode, 200);
  assert.equal(prepared.dispatched(), 1);
});

test("legacy sends without a caller key retain independent operations", async () => {
  const f = fixture();
  const first = await executeEndpointAgentDelivery(f.request, f.options);
  const second = await executeEndpointAgentDelivery(f.request, f.options);
  assert.notEqual((first.data.delivery as { deliveryId: string }).deliveryId, (second.data.delivery as { deliveryId: string }).deliveryId);
  assert.equal(f.dispatched(), 2);
});

test("stable owner proof ignores object key order and rejects a resolver substituting another target", async () => {
  const f = fixture();
  const request = { ...f.request, deliveryId: "canonical-owner" };
  await executeEndpointAgentDelivery(request, f.options);
  const reordered = Object.fromEntries(Object.entries(endpoint("a")).reverse()) as AgentRequestEndpoint;
  assert.equal((await executeEndpointAgentDelivery(request, { ...f.options, resolveSource: () => ({ ...party("a"), endpoint: reordered }) })).statusCode, 200);
  await assert.rejects(() => executeEndpointAgentDelivery(request, { ...f.options, resolveTarget: () => party("c") }), { field: "threadId" });
  assert.equal(f.dispatched(), 1);
});

test("a still-unknown caller retry and a cancelled cached request never dispatch again", async () => {
  const unknown = fixture();
  let sends = 0;
  const options = { ...unknown.options, dispatch: async () => { sends++; throw new Error("unknown without receipt"); } };
  const request = { ...unknown.request, deliveryId: "unknown-operation" };
  assert.equal((await executeEndpointAgentDelivery(request, options)).statusCode, 202);
  assert.equal((await executeEndpointAgentDelivery(request, { ...options, store: new AgentRequestStore(unknown.persistence) })).statusCode, 202);
  assert.equal(sends, 1);
  await unknown.store.cancel(unknown.store.list()[0].id);
  await assert.rejects(() => executeEndpointAgentDelivery(request, options), /cancelled/);
  assert.equal(sends, 1);
});

test("trusted caller execution snapshot keeps managed default drift out of the key while explicit model changes conflict", async () => {
  const f = fixture();
  const target = { ...party("b"), agentAdapter: "codex" as const, endpoint: { ...endpoint("b"), provider: "codex" } };
  const request = { ...f.request, agentAdapter: "codex" as const, deliveryId: "default-model-operation", model: "managed-model-original" };
  const options: EndpointDeliveryOptions = { ...f.options, resolveTarget: () => target, callerExecutionOptions: {},
    resolveExecutionOptions: value => ({ cwd: "workspace", model: value.model }) };
  await executeEndpointAgentDelivery(request, options);
  const retry = await executeEndpointAgentDelivery({ ...request, model: "managed-model-new" }, { ...options,
    resolveExecutionOptions: () => { throw new Error("defaults must not be resolved again"); } });
  assert.equal(retry.statusCode, 200);
  assert.equal((await f.store.listEndpointDeliveries())[0].executionOptions.model, "managed-model-original");
  await assert.rejects(() => executeEndpointAgentDelivery({ ...request, model: "explicit-new-model" },
    { ...options, callerExecutionOptions: { model: "explicit-new-model" } }), { code: "AGENT_DELIVERY_ID_CONFLICT" });
  // A similarly named body property never supplies the strong internal options snapshot.
  await assert.rejects(() => executeEndpointAgentDelivery({ ...request, model: "explicit-new-model", callerExecutionOptions: {} } as typeof request,
    { ...options, callerExecutionOptions: undefined }), { code: "AGENT_DELIVERY_ID_CONFLICT" });
  assert.equal(f.dispatched(), 1);
});

test("malformed persisted evidence for an untracked send retains its original replay prohibition", async () => {
  const f = fixture();
  const request = { ...f.request, deliveryId: "untracked-evidence", responsePolicy: "none" as const };
  await executeEndpointAgentDelivery(request, f.options);
  const delivery = (await f.store.readEndpointDelivery(((await f.store.listEndpointDeliveries())[0])!.deliveryId))!;
  const persisted = structuredClone(f.persistence.value) as { deliveries: Record<string, typeof delivery> };
  persisted.deliveries[delivery.deliveryId].promptHash = "malformed";
  f.persistence.value = persisted;
  const restarted = new AgentRequestStore(f.persistence);
  assert.equal((await restarted.listEndpointDeliveries()).length, 0);
  await assert.rejects(() => executeEndpointAgentDelivery(request, { ...f.options, store: restarted }), { code: "AGENT_DELIVERY_RESERVATION_EXISTS" });
  // An unrelated legitimate write must not erase the rejected original ID on the next restart.
  await restarted.prepare({ source: party("c"), target: party("b"), responsePolicy: "required", responseInstruction: "Return evidence" });
  await assert.rejects(() => executeEndpointAgentDelivery(request, { ...f.options, store: new AgentRequestStore(f.persistence) }),
    { code: "AGENT_DELIVERY_RESERVATION_EXISTS" });
  assert.equal(f.dispatched(), 1);
});

test("primary persona and plan roles receive formal service replies on the original role and complete endpoint", async () => {
  for (const originalRole of ["primary_persona", "plan_agent"] as const) {
    const f = fixture();
    const source = { ...party("a"), agentAdapter: "codex" as const, agentType: originalRole,
      endpoint: { kind: "local" as const, managerInstanceId: "manager", agentId: "local:codex", provider: "codex", sessionId: party("a").threadId, authorizationIncarnation: "source-epoch" } };
    const service = { agentAdapter: "grokBot" as const, agentType: "agent", threadId: "opaque-cloud-session", threadName: "Native service",
      endpoint: { kind: "service" as const, managerInstanceId: "manager", agentId: "native-bot", provider: "grokBot", sessionId: "opaque-cloud-session", authorizationIncarnation: "native-account-epoch" } };
    const outbound = { ...f.request, agentAdapter: "grokBot" as const, threadId: service.threadId, sourceAgentType: originalRole,
      messageSource: { ...f.request.messageSource, agentAdapter: "codex" as const } };
    await executeEndpointAgentDelivery(outbound, { ...f.options, resolveSource: () => source, resolveTarget: () => service, resolveExecutionOptions: () => ({}) });
    const original = f.store.list()[0];
    const reply = { ...f.request, ...agentReplyRequest({ source: original.source, target: original.target, requestId: original.id }),
      action: "send" as const, agentAdapter: "codex" as const, sourceThreadId: service.threadId, sourceAgentType: "agent" as const,
      threadId: source.threadId, inReplyToRequestId: original.id, responsePolicy: "none" as const, result: "Verified", nextAction: "Continue",
      messageSource: { type: "agent" as const, agentAdapter: "grokBot" as const, sessionId: service.threadId, sessionName: service.threadName } };
    const options = { ...f.options, resolveSource: () => service, resolveTarget: () => ({ ...source, agentType: "agent" }) };
    const foreign = { ...source, threadId: "foreign-owner", endpoint: { ...source.endpoint, sessionId: "foreign-owner" } };
    await assert.rejects(() => executeEndpointAgentDelivery({ ...reply, threadId: foreign.threadId },
      { ...options, resolveTarget: () => foreign }), /original request target address|original source task/);
    const accepted = await executeEndpointAgentDelivery({ ...reply, sourceAgentType: "plan_agent" },
      { ...options, resolveSource: () => ({ ...service, agentType: "plan_agent" }) });
    assert.equal(f.store.get(original.id)?.response?.by.agentType, "plan_agent");
    assert.equal(accepted.statusCode, 200);
    assert.equal(f.store.get(original.id)?.status, "responded");
    const delivery = (await f.store.readEndpointDelivery(((await f.store.listEndpointDeliveries()).at(-1)!)!.deliveryId))!;
    assert.equal(delivery.preparation.target.agentType, originalRole);
    assert.deepEqual(delivery.target, original.source.endpoint);
    assert.deepEqual(delivery.source, original.target.endpoint);
  }
});

test("unknown reply is reserved durably and event recovery does not redispatch", async () => {
  const f = fixture();
  await executeEndpointAgentDelivery(f.request, f.options);
  const original = f.store.list()[0];
  const options: EndpointDeliveryOptions = { ...f.options, resolveSource: () => party("b"), resolveTarget: () => party("a"), dispatch: async (delivery: Parameters<EndpointDeliveryOptions["dispatch"]>[0]) => {
    const receipt = await f.options.dispatch(delivery, () => {}); throw new Error("receipt lost");
  }, reconcile: async () => undefined as EndpointDeliveryReceipt | undefined };
  const reply = { ...f.request, sourceThreadId: party("b").threadId, threadId: party("a").threadId,
    messageSource: { ...f.request.messageSource, sessionId: party("b").threadId }, inReplyToRequestId: original.id, result: "verified", nextAction: "continue", responsePolicy: "none" as const };
  assert.equal((await executeEndpointAgentDelivery(reply, options)).statusCode, 202);
  options.store = new AgentRequestStore(f.persistence);
  assert.equal((await executeEndpointAgentDelivery(reply, options)).statusCode, 202);
  assert.equal(f.dispatched(), 2);
  options.reconcile = f.options.reconcile;
  const recovery = new EndpointDeliveryRecovery(options);
  await Promise.all([recovery.onEvent(), recovery.onEvent()]);
  assert.equal(options.store.get(original.id)?.status, "responded");
  assert.equal(f.dispatched(), 2);
});

test("connected senders may reply on behalf of another Agent while cancellation keeps the original reservation", async () => {
  const f = fixture();
  await executeEndpointAgentDelivery({ ...f.request, sourceThreadId: "obsolete-description" }, f.options);
  const original = f.store.list()[0]!;
  const actualSender = { ...party("c"), agentType: "connected_delegate" };
  const reply = await executeEndpointAgentDelivery({ ...f.request, sourceThreadId: actualSender.threadId, threadId: party("a").threadId,
    inReplyToRequestId: original.id, result: "Verified by delegate", nextAction: "Continue", responsePolicy: "none" },
    { ...f.options, resolveSource: () => actualSender, resolveTarget: () => party("a") });
  assert.equal(reply.statusCode, 200);
  assert.deepEqual(f.store.get(original.id)?.response?.by, { ...actualSender, threadName: undefined });
  assert.equal(f.dispatched(), 2);
  const cancelling = fixture();
  await executeEndpointAgentDelivery(cancelling.request, cancelling.options);
  const pending = cancelling.store.list()[0]!;
  await cancelling.store.cancel(pending.id);
  assert.throws(() => cancelling.store.assertEndpointDeliveryActive(pending.deliveryId), /cancel/);
});

test("prepare persistence failure rolls back reply reservation and new record", async () => {
  const f = fixture(); await executeEndpointAgentDelivery(f.request, f.options);
  const original = f.store.list()[0]; f.persistence.fail = true;
  await assert.rejects(async () => (await f.store.prepare({ source: party("b"), target: party("a"), responsePolicy: "required", responseInstruction: "reply",
    inReplyToRequestId: original.id, result: "ok", nextAction: "continue" })), /disk unavailable/);
  assert.equal(f.store.list().length, 1);
  assert.equal(f.store.get(original.id)?.pendingResponseDeliveryId, undefined);
});

test("transport crash/timeout is durable unknown and never automatically replayed", async () => {
  const f = fixture(); await executeEndpointAgentDelivery(f.request, f.options);
  const delivery = (await f.store.readEndpointDelivery(((await f.store.listEndpointDeliveries())[0])!.deliveryId))!;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "endpoint-receipts-"));
  const ledger = new EndpointTransportReceipts(directory);
  let sends = 0;
  const context = { endpoint: delivery.target, assertAuthorized: () => {}, readReceipt: (d: typeof delivery) => ledger.readReceipt(d),
    beginAttempt: (d: typeof delivery) => ledger.beginAttempt(d), writeReceipt: (d: typeof delivery, r: EndpointDeliveryReceipt) => ledger.writeReceipt(d, r),
    send: async () => { sends++; throw new Error("unknown transport result"); } };
  await assert.rejects(executePreparedEndpointDelivery(delivery, context), /unknown transport/);
  assert.equal(await executePreparedEndpointDelivery(delivery, context), undefined);
  assert.equal(await executePreparedEndpointDelivery(delivery, context, true), undefined);
  assert.equal(sends, 1);
});

test("mismatched receipt never commits and failed commit retains recoverable reservation", async () => {
  const f = fixture();
  const options = { ...f.options, dispatch: async (delivery: Parameters<EndpointDeliveryOptions["dispatch"]>[0]) => ({
    ...(await f.options.dispatch(delivery, () => {})), generation: "forged-generation" }) };
  assert.equal((await executeEndpointAgentDelivery(f.request, options)).statusCode, 202);
  const original = f.store.list()[0];
  assert.equal(original.status, "pending_delivery");
  const recovery = new EndpointDeliveryRecovery(f.options);
  f.persistence.fail = true;
  assert.equal(await recovery.recover(original.deliveryId).catch(() => false), false);
  assert.equal(f.store.get(original.id)?.status, "pending_delivery");
  assert.equal(f.store.getEndpointDelivery(original.deliveryId)?.state, "dispatching");
  f.persistence.fail = false;
  assert.equal(await recovery.recover(original.deliveryId), true);
  assert.equal(f.dispatched(), 1);
});

test("recovery can persist exact owner receipt without replay when transport ledger was lost", async () => {
  const f = fixture(); await executeEndpointAgentDelivery(f.request, f.options);
  const delivery = (await f.store.readEndpointDelivery(((await f.store.listEndpointDeliveries())[0])!.deliveryId))!;
  const ledger = new EndpointTransportReceipts(fs.mkdtempSync(path.join(os.tmpdir(), "endpoint-recovered-")));
  let sends = 0;
  const context = { endpoint: delivery.target, assertAuthorized: () => {}, readReceipt: (d: typeof delivery) => ledger.readReceipt(d),
    beginAttempt: (d: typeof delivery) => ledger.beginAttempt(d), writeReceipt: (d: typeof delivery, r: EndpointDeliveryReceipt) => ledger.writeReceipt(d, r),
    recoverReceipt: async () => f.receipts.get(delivery.deliveryId),
    send: async () => { sends++; throw new Error("must not send"); } };
  assert.equal((await executePreparedEndpointDelivery(delivery, context, true))?.deliveryId, delivery.deliveryId);
  assert.equal((await ledger.readReceipt(delivery))?.generation, delivery.generation);
  assert.equal(sends, 0);
});

test("formal reply recovers original lost acknowledgement from exact endpoint evidence before preparing reply", async () => {
  const f = fixture();
  const options = { ...f.options, dispatch: async (delivery: Parameters<EndpointDeliveryOptions["dispatch"]>[0]) => {
    await f.options.dispatch(delivery, () => {}); throw new Error("lost acknowledgement"); } };
  assert.equal((await executeEndpointAgentDelivery(f.request, options)).statusCode, 202);
  const original = f.store.list()[0];
  assert.equal(original.status, "pending_delivery");
  await executeEndpointAgentDelivery({ ...f.request, sourceThreadId: party("b").threadId, threadId: party("a").threadId,
    messageSource: { ...f.request.messageSource, sessionId: party("b").threadId }, inReplyToRequestId: original.id,
    result: "verified", nextAction: "continue", responsePolicy: "none" }, { ...f.options, resolveSource: () => party("b"), resolveTarget: () => party("a") });
  assert.equal(f.store.get(original.id)?.status, "responded");
  assert.equal(f.dispatched(), 2);
});

test("abort cannot release a dispatched endpoint reservation", async () => {
  const f = fixture(); await executeEndpointAgentDelivery(f.request, f.options);
  const delivery = (await f.store.readEndpointDelivery(((await f.store.listEndpointDeliveries())[0])!.deliveryId))!;
  await assert.rejects(async () => (await f.store.abort(delivery.preparation)), /cannot release/);
  assert.equal(f.store.get(delivery.preparation.requestId!)?.status, "awaiting_response");
});

test("failed cancellation restores request and endpoint state", async () => {
  const f = fixture(); await executeEndpointAgentDelivery(f.request, f.options);
  const record = f.store.list()[0]; f.persistence.fail = true;
  await assert.rejects(async () => (await f.store.cancel(record.id)), /disk unavailable/);
  assert.equal(f.store.get(record.id)?.status, "awaiting_response");
  assert.equal(f.store.getEndpointDelivery(record.deliveryId)?.state, "committed");
});

test("execution options canonicalize and explicit model never inherits unrelated reasoning defaults", () => {
  const request = { action: "send" as const, agentAdapter: "codex" as const };
  assert.deepEqual(resolveEndpointExecutionOptions(request, "owner", { model: "route-model", reasoningEffort: "high" }),
    { cwd: "owner", model: "route-model", reasoningEffort: "high" });
  assert.deepEqual(resolveEndpointExecutionOptions({ ...request, cwd: "execution", model: "explicit-model" }, "owner",
    { model: "route-model", reasoningEffort: "high" }), { cwd: "execution", model: "explicit-model" });
  assert.deepEqual(resolveEndpointExecutionOptions(request, "owner", undefined), { cwd: "owner" });
  assert.equal(endpointExecutionOptionsHash({ model: "model", cwd: "workspace" }),
    endpointExecutionOptionsHash({ cwd: "workspace", model: "model" }));
  assert.throws(() => normalizeEndpointExecutionOptions({ cwd: "workspace", unknown: true }), /Unsupported/);
  assert.throws(() => resolveEndpointExecutionOptions({ ...request, agentAdapter: "dsh", model: "model" }, "owner", undefined), /cannot apply/);
  assert.throws(() => resolveEndpointExecutionOptions({ ...request, reasoningEffort: "high" }, "owner", undefined), /requires/);
});

test("options tampering is rejected before transport IO and malformed persisted evidence cannot recover", async () => {
  const f = fixture(); await executeEndpointAgentDelivery(f.request, f.options);
  const delivery = (await f.store.readEndpointDelivery(((await f.store.listEndpointDeliveries())[0])!.deliveryId))!;
  let io = 0;
  await assert.rejects(executePreparedEndpointDelivery({ ...delivery, executionOptions: { cwd: "different" } }, {
    endpoint: delivery.target, assertAuthorized: () => {}, readReceipt: async () => { io++; return undefined; },
    beginAttempt: async () => { io++; return true; }, writeReceipt: async () => { io++; },
    send: async () => { io++; return { threadId: delivery.target.sessionId, action: "started", transport: "http" }; }
  }), /hash mismatch/);
  assert.equal(io, 0);
  const persisted = structuredClone(f.persistence.value) as { deliveries: Record<string, typeof delivery> };
  persisted.deliveries[delivery.deliveryId].executionOptions.cwd = "different";
  f.persistence.value = persisted;
  assert.equal((await new AgentRequestStore(f.persistence).listEndpointDeliveries()).length, 0);
});

test("restart recovery retains frozen defaults, ignores changed resolvers and never resends", async () => {
  const f = fixture();
  const frozen = { cwd: "execution", model: "original-model", reasoningEffort: "high" as const };
  f.options.resolveExecutionOptions = () => frozen;
  f.options.dispatch = async () => { throw new Error("receipt lost"); };
  const result = await executeEndpointAgentDelivery(f.request, f.options);
  assert.equal(result.statusCode, 202);
  frozen.model = "changed-model";
  const store = new AgentRequestStore(f.persistence);
  const delivery = (await store.readEndpointDelivery(((await store.listEndpointDeliveries())[0])!.deliveryId))!;
  assert.deepEqual(delivery.executionOptions, { cwd: "execution", model: "original-model", reasoningEffort: "high" });
  let sends = 0, resolutions = 0, reconciliations = 0;
  const recovery = new EndpointDeliveryRecovery({ ...f.options, store,
    resolveExecutionOptions: () => { resolutions++; return { cwd: "changed" }; },
    dispatch: async () => { sends++; throw new Error("must not replay"); },
    reconcile: async saved => { reconciliations++; assert.deepEqual(saved.executionOptions, delivery.executionOptions);
      return { deliveryId: saved.deliveryId, generation: saved.generation, promptHash: saved.promptHash,
        executionOptionsHash: saved.executionOptionsHash, endpoint: saved.target, accepted: true, action: "recovered", transport: "http" }; }
  });
  await recovery.onEvent();
  assert.equal(store.getEndpointDelivery(delivery.deliveryId)?.state, "committed");
  assert.equal(reconciliations, 1); assert.equal(sends, 0); assert.equal(resolutions, 0);
});

test("receipt options hash mismatch stays unconfirmed and transport ledger rejects changed options", async () => {
  const f = fixture();
  const dispatch = f.options.dispatch;
  f.options.dispatch = async (delivery, guard) => ({ ...await dispatch(delivery, guard), executionOptionsHash: "wrong" });
  assert.equal((await executeEndpointAgentDelivery(f.request, f.options)).statusCode, 202);
  const delivery = (await f.store.readEndpointDelivery(((await f.store.listEndpointDeliveries())[0])!.deliveryId))!;
  assert.equal(delivery.state, "dispatching");
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "endpoint-options-"));
  try {
    const ledger = new EndpointTransportReceipts(directory);
    assert.equal(await ledger.beginAttempt(delivery), true);
    const changed = { ...delivery, executionOptions: { cwd: "different" }, executionOptionsHash: endpointExecutionOptionsHash({ cwd: "different" }) };
    await assert.rejects(ledger.beginAttempt(changed), /identity|match/i);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test("authority revoked after async receipt IO prevents send", async () => {
  const f = fixture(); await executeEndpointAgentDelivery(f.request, f.options);
  const delivery = (await f.store.readEndpointDelivery(((await f.store.listEndpointDeliveries())[0])!.deliveryId))!;
  let authorized = true, sends = 0;
  await assert.rejects(executePreparedEndpointDelivery(delivery, { endpoint: delivery.target,
    assertAuthorized: () => { if (!authorized) throw new Error("revoked"); }, readReceipt: async () => { authorized = false; return undefined; },
    beginAttempt: async () => true, writeReceipt: async () => {}, send: async () => { sends++; return { threadId: delivery.target.sessionId, action: "started", transport: "http" }; } }), /revoked/);
  assert.equal(sends, 0);
});

test("revocation during reservation records durable no-frame evidence before returning", async t => {
  const f = fixture();
  await executeEndpointAgentDelivery(f.request, f.options);
  const delivery = (await f.store.readEndpointDelivery(((await f.store.listEndpointDeliveries())[0])!.deliveryId))!;
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "endpoint-revoked-before-frame-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const ledger = new EndpointTransportReceipts(directory);
  let authorized = true;
  await assert.rejects(executePreparedEndpointDelivery(delivery, {
    endpoint: delivery.target,
    assertAuthorized: () => { if (!authorized) throw new Error("revoked"); },
    readReceipt: value => ledger.readReceipt(value),
    beginAttempt: async value => { const reserved = await ledger.beginAttempt(value); authorized = false; return reserved; },
    readNotSent: value => ledger.readNotSentProof(value),
    writeNotSent: (value, proof) => ledger.writeNotSent(value, proof),
    writeReceipt: async () => assert.fail("unexpected receipt"),
    send: async () => assert.fail("unexpected native send")
  }), error => error instanceof EndpointDeliveryNotSentError
    && error.proof?.dispatchAttemptId === delivery.dispatchAttemptId);
  assert.equal((await ledger.readNotSentProof(delivery))?.kind, "no-prompt-frame");
});

test("device source has no workspace requirement and formal replies preserve its exact owner", async () => {
  const f = fixture();
  const deviceEndpoint: AgentRequestEndpoint = { kind: "device", managerInstanceId: "manager", instanceId: "manager", agentId: "glasses", provider: "deviceAgent", sessionId: "device-session", authorizationIncarnation: "device-epoch" };
  const deviceParty = { endpoint: deviceEndpoint, threadId: deviceEndpoint.sessionId, agentAdapter: "deviceAgent" as const, agentType: "agent" };
  assert.deepEqual(normalizeAgentRequestEndpoint(deviceEndpoint), deviceEndpoint);
  assert.throws(() => normalizeAgentRequestEndpoint({ ...deviceEndpoint, nodeId: "forged" }), /device endpoint/);
  f.options.resolveSource = () => deviceParty;
  const source = { type: "agent" as const, agentAdapter: "deviceAgent" as const, sessionName: "Glasses", sessionId: deviceEndpoint.sessionId };
  await executeEndpointAgentDelivery({ ...f.request, sourceThreadId: deviceEndpoint.sessionId, messageSource: source }, f.options);
  const original = f.store.list()[0];
  assert.equal(original.source.workspace, undefined);
  const reply = agentReplyRequest({ source: original.source, target: original.target, requestId: original.id });
  assert.deepEqual(reply.instanceBinding, { instanceId: "manager", agentId: "glasses" });
  assert.equal(reply.agentAdapter, "deviceAgent");
  const options: EndpointDeliveryOptions = { ...f.options, resolveSource: () => party("b"), resolveTarget: () => deviceParty, resolveExecutionOptions: () => ({}) };
  await executeEndpointAgentDelivery({ ...f.request, agentAdapter: "deviceAgent", sourceThreadId: party("b").threadId, threadId: deviceEndpoint.sessionId,
    messageSource: f.request.messageSource.type === "agent" ? { ...f.request.messageSource, sessionId: party("b").threadId } : f.request.messageSource,
    inReplyToRequestId: original.id, result: "Verified", nextAction: "Continue", responsePolicy: "none" }, options);
  assert.equal(f.store.get(original.id)?.status, "responded");
  assert.deepEqual((await f.store.listEndpointDeliveries()).at(-1)?.executionOptions, {});
});

test("device execution snapshots omit PC cwd while PC execution still requires its owner context", () => {
  assert.deepEqual(resolveEndpointExecutionOptions({ action: "send", agentAdapter: "deviceAgent" }, undefined, undefined), {});
  assert.throws(() => resolveEndpointExecutionOptions({ action: "send", agentAdapter: "deviceAgent", model: "PC model" }, undefined, undefined), /own runtime/);
  assert.throws(() => resolveEndpointExecutionOptions({ action: "send", agentAdapter: "codex" }, undefined, undefined), /actual owner/);
  assert.deepEqual(normalizeEndpointExecutionOptions({}), {});
});

test("formal endpoint replies keep original Agent types without treating directory metadata as identity", async () => {
  const f = fixture();
  await executeEndpointAgentDelivery(f.request, f.options);
  const original = f.store.list()[0];
  const reply = { ...f.request, sourceThreadId: party("b").threadId, threadId: party("a").threadId,
    messageSource: { ...f.request.messageSource, sessionId: party("b").threadId }, inReplyToRequestId: original.id,
    result: "Verified", nextAction: "Continue", responsePolicy: "none" as const };
  const changedDirectories = { ...f.options, resolveSource: () => ({ ...party("b"), workspace: "updated-owner-directory" }),
    resolveTarget: () => ({ ...party("a"), workspace: undefined }) };
  const result = await executeEndpointAgentDelivery({ ...reply, sourceAgentType: "plan_agent" }, {
    ...changedDirectories, resolveSource: () => ({ ...party("b"), workspace: "updated-owner-directory", agentType: "plan_agent" })
  });
  assert.equal(result.statusCode, 200);
  assert.equal(f.store.get(original.id)?.status, "responded");
  assert.equal(f.store.get(original.id)?.response?.by.agentType, "plan_agent");
});

test("fresh endpoint proofs reject revocation before preparation and after owner IO without replacing original identity", async () => {
  const before = fixture();
  before.options.refreshEndpoints = async identities => {
    assert.equal(Object.isFrozen(identities.source), true);
    assert.equal(identities.source.authorizationIncarnation, "incarnation-1");
    throw new Error("source proof revoked");
  };
  await assert.rejects(() => executeEndpointAgentDelivery(before.request, before.options), /source proof revoked/);
  assert.equal(before.store.list().length, 0);
  assert.equal(before.dispatched(), 0);

  const after = fixture();
  let refreshes = 0;
  after.options.refreshEndpoints = async () => { if (++refreshes === 3) throw new Error("target proof revoked after IO"); };
  const result = await executeEndpointAgentDelivery(after.request, after.options);
  assert.equal(result.statusCode, 202);
  assert.equal(after.dispatched(), 1);
  const original = (await after.store.readEndpointDelivery(((await after.store.listEndpointDeliveries())[0])!.deliveryId))!;
  assert.equal(original.state, "dispatching");
  const restarted = new AgentRequestStore(after.persistence);
  const options = { ...after.options, store: restarted, refreshEndpoints: async () => { throw new Error("original incarnation revoked"); } };
  await assert.rejects(() => new EndpointDeliveryRecovery(options).recover(original.deliveryId), /original incarnation revoked/);
  assert.equal(restarted.getEndpointDelivery(original.deliveryId)?.state, "dispatching");
  assert.equal(after.dispatched(), 1);
});

test("source unloading after target lookup does not impose another admission check", async () => {
  const f = fixture();
  const roles: string[] = [];
  f.options.authorize = (_endpoint, role) => {
    roles.push(role || "missing");
    if (role === "source") throw new Error("Source owner must not be queried");
  };
  f.options.resolveTarget = async () => { await Promise.resolve(); return party("b"); };
  const result = await executeEndpointAgentDelivery({ ...f.request, sourceThreadId: undefined, sourceAgentType: undefined,
    messageSource: undefined }, f.options);
  assert.equal(result.statusCode, 200);
  assert.equal(f.dispatched(), 1);
  assert.equal(roles.includes("target"), true);
  assert.equal(roles.includes("source"), false);
  assert.equal(roles.includes("missing"), false);
});

test("pre-send verification failure leaves the delivery prepared and the same deliveryId really sends on retry", async () => {
  const f = fixture();
  let refreshes = 0;
  let failing = true;
  f.options.refreshEndpoints = async () => { if (++refreshes === 2 && failing) throw new EndpointVerificationError("target", new Error("Target transport is unavailable")); };
  const request = { ...f.request, deliveryId: "caller-verify-first" };
  const first = await executeEndpointAgentDelivery(request, f.options);
  assert.equal(first.statusCode, 503);
  assert.equal(f.dispatched(), 0);
  const error = first.data.error as { stage: string; retryable: boolean; message: string };
  assert.equal(error.stage, "target_verification");
  assert.equal(error.retryable, true);
  assert.equal((first.data.delivery as { status: string; retryable: boolean }).retryable, true);
  const original = (await f.store.readEndpointDelivery(((await f.store.listEndpointDeliveries())[0])!.deliveryId))!;
  assert.equal(original.state, "prepared");
  failing = false;
  const retried = await executeEndpointAgentDelivery(request, f.options);
  assert.equal(retried.statusCode, 200);
  assert.equal(f.dispatched(), 1);
  assert.equal((retried.data.delivery as { deliveryId: string }).deliveryId, original.deliveryId);
  assert.equal(f.store.getEndpointDelivery(original.deliveryId)?.state, "committed");
});

test("target authorization failure before send reports target_verification", async () => {
  const f = fixture();
  let calls = 0;
  f.options.authorize = (_endpoint, role) => { if (role === "target" && ++calls === 3) throw new Error("target owner unloaded"); };
  const outcome = await executeEndpointAgentDelivery({ ...f.request, deliveryId: "caller-target" }, f.options);
  assert.equal(f.dispatched(), 0);
  assert.equal((outcome.data.error as { stage: string }).stage, "target_verification");
  assert.equal((await f.store.listEndpointDeliveries())[0].state, "prepared");
});

test("a proven unsent WorkBuddy steer does not retry automatically against a later turn", async () => {
  const f = fixture();
  f.options.resolveExecutionOptions = () => ({ cwd: "C:/plan", workbuddyDeliveryMode: "steer" });
  f.options.dispatch = async delivery => {
    assert.ok(f.store.getEndpointDelivery(delivery.deliveryId)?.blockedReason);
    throw new EndpointDeliveryNotSentError("WorkBuddy has no active turn");
  };
  const request = { ...f.request, deliveryId: "workbuddy-steer-inactive", workbuddyDeliveryMode: "steer" } as const;
  const outcome = await executeEndpointAgentDelivery(request, f.options);
  assert.equal(outcome.statusCode, 503);
  const [original] = await f.store.listEndpointDeliveries();
  assert.equal(original.state, "prepared");
  assert.equal(original.blockedReason, "WorkBuddy has no active turn");
  assert.equal((outcome.data.delivery as { retryable: boolean }).retryable, false);
  const newerTurn = await executeEndpointAgentDelivery(request, { ...f.options, dispatch: async () => assert.fail("must not steer a later turn") });
  assert.equal(newerTurn.statusCode, 409);
  assert.equal(newerTurn.data.errorCode, "WORKBUDDY_STEER_INTENT_EXPIRED");
  assert.equal((newerTurn.data.delivery as { deliveryId: string }).deliveryId, original.deliveryId);
});

test("a WorkBuddy steer reserved before a crash cannot dispatch on recovery or submit with the original key", async () => {
  const f = fixture();
  const request = { ...f.request, deliveryId: "workbuddy-steer-pre-entry", workbuddyDeliveryMode: "steer" } as const;
  f.options.resolveExecutionOptions = () => ({ cwd: "C:/plan", workbuddyDeliveryMode: "steer" });
  f.store.markEndpointDispatching = async () => { throw new Error("Fixture stopped before the transport attempt"); };
  await assert.rejects(executeEndpointAgentDelivery(request, f.options), /before the transport attempt/);
  const store = new AgentRequestStore(f.persistence);
  const [original] = await store.listEndpointDeliveries();
  assert.equal(original.state, "prepared");
  const current = { ...f.options, store, dispatch: async () => assert.fail("must not steer a later turn after restart") };
  const recovery = new EndpointDeliveryRecovery(current);
  try { await recovery.onEvent(original.target); } finally { await recovery.stop(); }
  const retry = await executeEndpointAgentDelivery(request, current);
  assert.equal(retry.statusCode, 409);
  assert.equal(retry.data.errorCode, "WORKBUDDY_STEER_INTENT_EXPIRED");
  assert.equal((retry.data.delivery as { deliveryId: string }).deliveryId, original.deliveryId);
  assert.equal((await store.listEndpointDeliveries()).length, 1);
});

test("an unmodified generated remote reply template resolves the original provider through the real Manager resolver", async () => {
  for (const provider of ["codex", "dsh"] as const) {
    const source = { ...party("a"), agentAdapter: provider, endpoint: { ...endpoint("a"), provider, instanceId: "node-a" } };
    const reply = agentReplyRequest({ source, target: party("b"), requestId: "original-request" }) as AgentThreadRequest;
    const context = {
      store: new AgentRequestStore(new Memory()), registry: { localInstanceId: "manager", getInstanceAgent: () => ({ provider, name: "Original owner" }) },
      authority: { getNodeAuthorization: () => ({ incarnation: "lease" }) }, config: { getLanAgentDeliveryPolicy: () => ({ enabled: true, incarnation: "policy" }) },
      receiptDirectory: "unused-fixture-receipts", localOptions: () => ({}), readLocal: async () => { throw new Error("must not substitute a local task"); }
    } as unknown as AgentEndpointDeliveryContext;
    const target = await createAgentEndpointDelivery(context).options().resolveTarget(reply);
    assert.equal(reply.agentAdapter, provider);
    assert.equal(target.endpoint?.provider, provider);
    assert.equal(target.endpoint?.nodeId, source.endpoint.nodeId);
    assert.equal(target.threadId, source.threadId);
  }
});

test("prepared formal replies preserve their ID and payload across concurrency, restart and completed retries", async () => {
  const f = fixture(); await executeEndpointAgentDelivery(f.request, f.options);
  const original = f.store.list()[0];
  const reply = { ...agentReplyRequest({ source: original.source, target: original.target, requestId: original.id }),
    result: "Exact evidence", nextAction: "Continue original task", prompt: "Additional details" } as AgentThreadRequest;
  let refreshes = 0;
  const options: EndpointDeliveryOptions = { ...f.options, resolveSource: () => party("b"), resolveTarget: () => party("a"),
    refreshEndpoints: async () => { if (++refreshes === 2) throw new EndpointVerificationError("source", new Error("transient qualification failure")); } };
  assert.equal((await executeEndpointAgentDelivery(reply, options)).statusCode, 503);
  const deliveryId = f.store.get(original.id)!.pendingResponseDeliveryId!;
  const frozen = (await f.store.readEndpointDelivery(deliveryId))!;
  assert.equal(frozen.state, "prepared");
  assert.equal(frozen.lastError?.message, "transient qualification failure");
  assert.equal(frozen.blockedReason, undefined);
  assert.match(frozen.requestHash!, /^[a-f0-9]{64}$/);
  for (const changed of [{ prompt: "Different details" }, { result: "Different result" }, { nextAction: "Different action" },
    { responsePolicy: "required" as const, responseInstruction: "Return again" }, { contextBlocks: ["New context"] }, { model: "different-model" }]) {
    await assert.rejects(() => executeEndpointAgentDelivery({ ...reply, ...changed }, options), { code: "AGENT_DELIVERY_ID_CONFLICT" });
  }
  assert.equal(f.dispatched(), 1);
  const restarted = new AgentRequestStore(f.persistence);
  const restored = { ...options, store: restarted, resolveExecutionOptions: () => { throw new Error("retry must retain frozen options"); } };
  const outcomes = await Promise.all([executeEndpointAgentDelivery(reply, restored), executeEndpointAgentDelivery(reply, restored)]);
  assert.ok(outcomes.every(value => value.statusCode === 200));
  assert.equal(restarted.get(original.id)?.status, "responded");
  assert.equal(f.dispatched(), 2);
  assert.equal((await restarted.readEndpointDelivery(deliveryId))?.prompt, frozen.prompt);
  assert.equal(restarted.getEndpointDelivery(deliveryId)?.generation, frozen.generation);
  assert.equal((await executeEndpointAgentDelivery(reply, restored)).statusCode, 200);
  await assert.rejects(() => executeEndpointAgentDelivery({ ...reply, result: "Changed completed result" }, restored), { code: "AGENT_DELIVERY_ID_CONFLICT" });
  assert.equal(f.dispatched(), 2);
});

test("legacy prepared replies can prove their frozen payload without a semantic hash or current template metadata", async () => {
  const f = fixture(); await executeEndpointAgentDelivery(f.request, f.options);
  const original = f.store.list()[0];
  const reply = { ...agentReplyRequest({ source: original.source, target: original.target, requestId: original.id }), result: "Verified", nextAction: "Continue",
    responsePolicy: "required", responseInstruction: "Return follow-up evidence", prompt: "Legacy evidence", contextBlocks: ["Original context"] } as AgentThreadRequest;
  let refreshes = 0;
  const options: EndpointDeliveryOptions = { ...f.options, resolveSource: () => party("b"), resolveTarget: () => party("a"),
    refreshEndpoints: async () => { if (++refreshes === 2) throw new EndpointVerificationError("target", new Error("owner unavailable")); } };
  assert.equal((await executeEndpointAgentDelivery(reply, options)).statusCode, 503);
  const deliveryId = f.store.get(original.id)!.pendingResponseDeliveryId!;
  assert.equal(f.store.getEndpointDelivery(deliveryId)?.lastError?.message, "owner unavailable");
  const persisted = f.persistence.value as { deliveries: Record<string, PreparedEndpointDelivery> };
  const legacy = persisted.deliveries[deliveryId];
  delete legacy.requestHash;
  const boundary = legacy.prompt.indexOf("\n\n## 消息内容\n");
  assert.ok(boundary >= 0);
  const oldHeader = legacy.prompt.slice(0, boundary)
    .replace(/^- 会话：(.+) \| (.+)$/m, "- 会话：$1\n- 会话 ID：$2")
    .split("\n").slice(1).map(line => line.replace(/^- /, ""));
  legacy.prompt = ["[消息源]", ...oldHeader].join("\n") + "\n\n[消息内容]\n" + legacy.prompt.slice(boundary + "\n\n## 消息内容\n".length);
  const footerAt = legacy.prompt.lastIndexOf("[回传参数]\n");
  const parameters = JSON.parse(legacy.prompt.slice(footerAt + "[回传参数]\n".length));
  delete parameters.request.agentAdapter;
  legacy.prompt = legacy.prompt.slice(0, footerAt) + "[回传参数]\n" + JSON.stringify(parameters, null, 2);
  legacy.promptHash = (await import("./store.js")).agentDeliveryPromptHash(legacy.prompt);
  const frozenPrompt = legacy.prompt;
  const store = new AgentRequestStore(f.persistence);
  const restored = { ...options, store, resolveExecutionOptions: () => { throw new Error("legacy retry must retain its execution snapshot"); } };
  await assert.rejects(() => executeEndpointAgentDelivery({ ...reply, result: "Changed legacy result" }, restored), { code: "AGENT_DELIVERY_ID_CONFLICT" });
  assert.equal((await executeEndpointAgentDelivery(reply, restored)).statusCode, 200);
  assert.equal((await store.readEndpointDelivery(deliveryId))?.prompt, frozenPrompt);
  assert.equal(store.get(original.id)?.status, "responded");
  assert.equal(f.dispatched(), 2);
});

test("formal reply retries reconcile dispatching evidence without resending or replacing a changed payload", async () => {
  const f = fixture(); await executeEndpointAgentDelivery(f.request, f.options);
  const original = f.store.list()[0];
  const reply = { ...agentReplyRequest({ source: original.source, target: original.target, requestId: original.id }), result: "Verified", nextAction: "Continue", prompt: "Exact reply" } as AgentThreadRequest;
  let reconciliations = 0;
  const options: EndpointDeliveryOptions = { ...f.options, resolveSource: () => party("b"), resolveTarget: () => party("a"),
    dispatch: async delivery => { await f.options.dispatch(delivery, () => {}); throw new Error("acceptance ACK lost"); },
    reconcile: async () => { reconciliations++; return undefined; } };
  assert.equal((await executeEndpointAgentDelivery(reply, options)).statusCode, 202);
  const deliveryId = f.store.get(original.id)!.pendingResponseDeliveryId!;
  assert.equal(f.store.getEndpointDelivery(deliveryId)?.lastError?.message, "acceptance ACK lost");
  options.store = new AgentRequestStore(f.persistence);
  assert.equal((await executeEndpointAgentDelivery(reply, options)).statusCode, 202);
  assert.equal(options.store.getEndpointDelivery(deliveryId)?.state, "dispatching");
  assert.equal(f.dispatched(), 2);
  assert.equal(reconciliations, 1);
  await assert.rejects(() => executeEndpointAgentDelivery({ ...reply, prompt: "Different" }, options), { code: "AGENT_DELIVERY_ID_CONFLICT" });
  assert.equal(reconciliations, 1);
  options.reconcile = f.options.reconcile;
  assert.equal((await executeEndpointAgentDelivery(reply, options)).statusCode, 200);
  assert.equal(f.dispatched(), 2);
  assert.equal(options.store.get(original.id)?.status, "responded");
});

test("exact target reconnect events resume prepared snapshots once and never revive cancelled replies", async () => {
  for (const cancelled of [false, true]) {
    const f = fixture(); await executeEndpointAgentDelivery(f.request, f.options);
    const original = f.store.list()[0];
    const reply = { ...agentReplyRequest({ source: original.source, target: original.target, requestId: original.id }), result: "Verified", nextAction: "Continue", prompt: "Exact reply" } as AgentThreadRequest;
    let refreshes = 0;
    const options: EndpointDeliveryOptions = { ...f.options, resolveSource: () => party("b"), resolveTarget: () => party("a"),
      refreshEndpoints: async () => { if (++refreshes === 2) throw new EndpointVerificationError("source", new Error("temporarily unloaded")); } };
    assert.equal((await executeEndpointAgentDelivery(reply, options)).statusCode, 503);
    const deliveryId = f.store.get(original.id)!.pendingResponseDeliveryId!;
    if (cancelled) await f.store.cancel(original.id, "fixture cancellation");
    const store = new AgentRequestStore(f.persistence);
    const recovery = new EndpointDeliveryRecovery({ ...options, store });
    const target = store.getEndpointDelivery(deliveryId)!.target;
    await Promise.all([recovery.onEvent(target), recovery.onEvent(target)]);
    assert.equal(f.dispatched(), cancelled ? 1 : 2);
    assert.equal(store.getEndpointDelivery(deliveryId)?.state, cancelled ? "cancelled" : "committed");
    if (cancelled) await assert.rejects(() => recovery.recover(deliveryId), /cancelled/);
  }
});

test("a failed attempt-error persistence propagates while retaining the original prepared reservation", async () => {
  const f = fixture();
  let refreshes = 0;
  f.options.refreshEndpoints = async () => {
    if (++refreshes === 2) { f.persistence.fail = true; throw new EndpointVerificationError("source", new Error("preflight unavailable")); }
  };
  await assert.rejects(() => executeEndpointAgentDelivery({ ...f.request, deliveryId: "error-persistence" }, f.options), /disk unavailable/);
  assert.equal(f.dispatched(), 0);
  const delivery = (await f.store.readEndpointDelivery(((await f.store.listEndpointDeliveries())[0])!.deliveryId))!;
  assert.equal(delivery.state, "prepared");
  assert.equal(delivery.lastError, undefined);
  f.persistence.fail = false;
  const restarted = new AgentRequestStore(f.persistence);
  const recovery = new EndpointDeliveryRecovery({ ...f.options, store: restarted });
  assert.equal(await recovery.recover(delivery.deliveryId), true);
  assert.equal(f.dispatched(), 1);
});

test("only positive no-frame proof restores a dispatch reservation to prepared for automatic same-ID recovery", async () => {
  for (const provenUnsent of [true, false]) {
    const f = fixture(); let unavailable = true;
    const options: EndpointDeliveryOptions = { ...f.options, dispatch: async (delivery, guard) => {
      if (unavailable) {
        const failure = new Error("connection lost between preflight and dispatch");
        throw provenUnsent ? new EndpointDeliveryNotSentError(failure) : failure;
      }
      return f.options.dispatch(delivery, guard);
    } };
    const first = await executeEndpointAgentDelivery({ ...f.request, deliveryId: "original-operation" }, options);
    const original = (await f.store.readEndpointDelivery(((await f.store.listEndpointDeliveries())[0])!.deliveryId))!;
    assert.equal(first.statusCode, provenUnsent ? 503 : 202);
    assert.equal(original.state, provenUnsent ? "prepared" : "dispatching");
    assert.equal((first.data.error as { stage: string }).stage, provenUnsent ? "target_verification" : "target_delivery");
    unavailable = false;
    const store = new AgentRequestStore(f.persistence);
    await new EndpointDeliveryRecovery({ ...options, store }).onEvent(original.target);
    assert.equal(f.dispatched(), provenUnsent ? 1 : 0);
    assert.equal(store.getEndpointDelivery(original.deliveryId)?.state, provenUnsent ? "committed" : "dispatching");
  }
});

test("mobile recovery drains all prepared phone deliveries and leaves other reservations alone", async t => {
  const f = fixture();
  const source = { threadId: "", agentType: "agent", connection: {
    kind: "connection" as const, managerInstanceId: "manager", transport: "local" as const, id: "gateway"
  } };
  const target = { ...party("b"), endpoint: { ...endpoint("b"), kind: "local" as const,
    instanceId: undefined, nodeId: undefined, agentId: "local:dsh" } };
  const backgroundInvoker: AgentManagerOperationInvoker = async <T>(_type: string, _operation: string, _payload: unknown, invocation?: import("@rabiroute/plugin-sdk").AgentAdapterInvocation) => {
    invocation?.signal?.throwIfAborted();
    return undefined as T;
  };
  const options: EndpointDeliveryOptions = { ...f.options, resolveSource: () => source, resolveTarget: () => target,
    dispatch: (delivery, guard) => withAgentManagerInvocation({ invokeAgentOperation: backgroundInvoker }, async () => {
      await invokeScopedAgentManagerOperation("dsh", "execute", {});
      return f.options.dispatch(delivery, guard);
    }) };
  const offline = { ...options, dispatch: async () => { throw new EndpointDeliveryNotSentError("Desktop not ready"); } };
  const requests = ["a", "b", "c"].map(hex => ({ ...f.request, responsePolicy: "none" as const,
    deliveryId: "automation-" + hex.repeat(64), messageSource: { type: "message_adapter" as const,
      messageAdapter: hex === "c" ? "napcat" : "rabilink", conversationType: "private", conversationId: "fixture",
      messageId: "rabilink-relay-chat-" + hex.repeat(64), senderName: "fixture" } }));
  const recovery = new EndpointDeliveryRecovery(options, { mobileChatOnly: true, minimumDelayMs: 10 });
  t.after(() => recovery.stop());
  await recovery.start();
  for (const request of requests) {
    const requestLifetime = new AbortController();
    try {
      const response = await withAgentManagerInvocation({ requestSignal: requestLifetime.signal }, () => executeEndpointAgentDelivery(request, offline));
      assert.equal(response.statusCode, 503);
    } finally {
      requestLifetime.abort(new Error("Original HTTP request ended"));
    }
  }
  for (let check = 0; check < 30 && f.dispatched() < 2; check++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(f.dispatched(), 2);
  for (const entry of f.store.listEndpointDeliveryMetadata()) {
    assert.equal(entry.state, entry.recoverMobileChat ? "committed" : "prepared");
  }
});

test("a phone delivery renders the accepted Gateway source and a retry keeps the original receipt", async t => {
  const f = fixture();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-verified-mobile-source-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = { ...party("b"), endpoint: { ...endpoint("b"), kind: "local" as const,
    instanceId: undefined, nodeId: undefined, agentId: "local:dsh" } };
  const origin = { type: "message_adapter" as const, messageAdapter: "rabilink", conversationType: "private",
    conversationName: "Mobile fixture", conversationId: "phone-session-123", senderName: "Fixture phone",
    senderId: "phone-123", messageId: "rabilink-relay-chat-" + "a".repeat(64) };
  const options: EndpointDeliveryOptions = { ...f.options, resolveTarget: () => target,
    resolveSource: () => ({ threadId: "", agentType: "agent", connection: {
      kind: "connection", managerInstanceId: "manager", transport: "local", id: "gateway"
    } }),
    readMobileSource: (key, destination, prompt, messageId) => readRabiLinkMessageSource(root, key,
      { agentType: destination.provider, sessionId: destination.sessionId }, prompt, messageId) };
  const request = { ...f.request, responsePolicy: "none" as const, prompt: "Original phone body",
    deliveryId: "automation-" + "a".repeat(64), messageSource: { ...origin, senderName: "Unverified claim" } };
  registerRabiLinkMessageSource(root, request.deliveryId, origin,
    { agentType: target.endpoint.provider, sessionId: target.endpoint.sessionId }, request.prompt);
  const accepted = await executeEndpointAgentDelivery(request, options);
  assert.equal(accepted.statusCode, 200);
  const original = f.store.listEndpointDeliveryMetadata()[0]!;
  const promise = (await f.store.readEndpointDelivery(original.deliveryId))!.prompt;
  assert.match(promise, /消息端：RabiLink/);
  assert.match(promise, /会话：Mobile fixture \| phone-session-123/);
  assert.match(promise, /发送者名称：Fixture phone/);
  assert.doesNotMatch(promise, /未知|Unverified claim/);
  assert.equal((await executeEndpointAgentDelivery(request, options)).statusCode, 200);
  assert.equal(f.dispatched(), 1);
  assert.equal(readRabiLinkMessageSource(root, request.deliveryId,
    { agentType: target.endpoint.provider, sessionId: target.endpoint.sessionId }, "Different payload", origin.messageId), undefined);
});

test("receipt-only reconciliation cannot requeue an unknown attempt after an owner no-frame report", async t => {
  const f = fixture();
  const unknown = { ...f.options, dispatch: async () => { throw new Error("Owner acknowledgement lost"); } };
  await executeEndpointAgentDelivery(f.request, unknown);
  const original = f.store.listEndpointDeliveryMetadata()[0]!;
  const { reconcileEndpointDelivery } = await import("./endpointDelivery.js");
  const options = { ...f.options, reconcile: async () => { throw new EndpointDeliveryNotSentError("Owner recorded no prompt frame"); } };
  const recovery = new EndpointDeliveryRecovery(options, { minimumDelayMs: 10 });
  t.after(() => recovery.stop());
  await recovery.start();
  await assert.rejects(reconcileEndpointDelivery(original.deliveryId, options, { receiptOnly: true }));
  assert.equal(f.store.getEndpointDelivery(original.deliveryId)?.state, "dispatching");
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(f.dispatched(), 0);
  assert.equal(f.store.getEndpointDelivery(original.deliveryId)?.state, "dispatching");
});


type PreparationCancellationBoundary = "resolver" | "caller-read" | "prepare-ack" | "bind-ack";
async function verifyPreparationCancellationBoundary(boundary: PreparationCancellationBoundary) {
  const f = fixture(), controller = new AbortController();
  const reason = new DOMException("Fixture request cancelled", "AbortError");
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  let writes = 0, reads = 0, prepares = 0, binds = 0, aborts = 0, bindAcknowledged = false;
  const write = f.persistence.write.bind(f.persistence);
  f.persistence.write = value => { writes++; write(value); };
  const pause = async () => { enter(); await gate; };
  f.options.authorize = () => controller.signal.throwIfAborted();
  f.options.assertRequestCurrent = () => controller.signal.throwIfAborted();
  f.options.resolveTarget = async () => { if (boundary === "resolver") await pause(); return party("b"); };
  const read = f.store.readCallerEndpointDelivery.bind(f.store);
  f.store.readCallerEndpointDelivery = async (...args) => {
    const value = await read(...args);
    if (++reads === 2 && boundary === "caller-read") await pause();
    return value;
  };
  const prepare = f.store.prepare.bind(f.store);
  f.store.prepare = async (...args) => {
    prepares++;
    const value = await prepare(...args);
    if (boundary === "prepare-ack") await pause();
    return value;
  };
  const bind = f.store.bindEndpointDelivery.bind(f.store);
  f.store.bindEndpointDelivery = async (...args) => {
    binds++;
    await bind(...args);
    if (boundary === "bind-ack") await pause();
    bindAcknowledged = true;
  };
  const abort = f.store.abort.bind(f.store);
  f.store.abort = async (...args) => {
    aborts++;
    if (boundary === "bind-ack") assert.equal(bindAcknowledged, true, "Join the original bind acknowledgement before aborting");
    return abort(...args);
  };
  const request = { ...f.request, deliveryId: "same-cancelled-fixture-caller", responsePolicy: boundary === "prepare-ack" ? "required" as const : "none" as const };
  let failure: unknown;
  const pending = executeEndpointAgentDelivery(request, f.options).catch(error => { failure = error; });
  try {
    await entered;
    controller.abort(reason);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(aborts, 0, "Cancellation must not race the in-flight owner result");
    release();
    await pending;
    assert.ok(failure instanceof Error);
    assert.match(failure.message, /Fixture request cancelled/);
    assert.equal(f.dispatched(), 0);
    assert.deepEqual(f.store.listEndpointDeliveryMetadata(), []);
    assert.deepEqual(f.store.list(), []);
    if (boundary === "resolver" || boundary === "caller-read") {
      assert.equal(prepares, 0); assert.equal(binds, 0); assert.equal(aborts, 0); assert.equal(writes, 0);
    } else if (boundary === "prepare-ack") {
      assert.equal(prepares, 1); assert.equal(binds, 0); assert.equal(aborts, 1); assert.equal(writes, 2);
    } else {
      assert.equal(prepares, 1); assert.equal(binds, 1); assert.equal(aborts, 1); assert.equal(writes, 2);
    }
  } finally { release(); await pending; await f.store.close(); }
}

for (const boundary of ["resolver", "caller-read", "prepare-ack", "bind-ack"] as const) {
  test(`cancellation fence preserves original transaction at ${boundary}`, async () => {
    await verifyPreparationCancellationBoundary(boundary);
  });
}

test("cancellation fence cannot release an already dispatching original reservation", async () => {
  const f = fixture(), dispatch = f.options.dispatch;
  try {
    const response = await executeEndpointAgentDelivery({ ...f.request, deliveryId: "same-dispatching-fixture-caller" }, {
      ...f.options,
      dispatch: async (delivery, guard) => { await dispatch(delivery, guard); throw new Error("Fixture lost acknowledgement"); }
    });
    assert.equal(response.statusCode, 202);
    assert.equal(f.dispatched(), 1);
    const metadata = f.store.listEndpointDeliveryMetadata()[0]!;
    assert.equal(metadata.state, "dispatching");
    const original = await f.store.readEndpointDelivery(metadata.deliveryId);
    assert.ok(original);
    await assert.rejects(f.store.abort(original.preparation), /Dispatched endpoint delivery cannot release its durable reservation/);
    assert.equal(f.store.getEndpointDelivery(original.deliveryId)?.state, "dispatching");
    assert.equal(f.dispatched(), 1);
  } finally { await f.store.close(); }
});

test("preparation fence reuses the original request authority without additional endpoint checks", async () => {
  const f = fixture(), controller = new AbortController();
  const reason = new DOMException("Original request cancelled", "AbortError");
  const requestAuthority = () => controller.signal.throwIfAborted();
  const context = { store: f.store, registry: { localInstanceId: "manager", getInstanceAgent: () => undefined },
    authority: { getNodeAuthorization: () => undefined }, config: { getLanAgentDeliveryPolicy: () => ({ enabled: true, incarnation: "fixture" }) },
    receiptDirectory: "unused-fixture-receipts", localOptions: () => ({}), readLocal: async () => { throw new Error("No task lookup expected"); }
  } as unknown as AgentEndpointDeliveryContext;
  try {
    const options = createAgentEndpointDelivery(context).options(undefined, requestAuthority);
    assert.equal(options.assertRequestCurrent, requestAuthority);
    controller.abort(reason);
    assert.throws(() => options.assertRequestCurrent!(), error => error === reason);
  } finally { await f.store.close(); }
});


test("connected source metadata needs no Manager match, directory, name or caller identity repetition", async () => {
  const f = fixture();
  const source = { ...party("a"), workspace: undefined, threadName: undefined, agentType: "custom_connected_agent",
    endpoint: { ...endpoint("a"), managerInstanceId: "original-source-manager" } };
  const delivered = await executeEndpointAgentDelivery({ ...f.request, deliveryId: "metadata-only-source",
    sourceThreadId: undefined, sourceAgentType: undefined,
    messageSource: { type: "agent", agentAdapter: "codex", sessionId: "outdated-metadata", sessionName: "outdated-name" } }, {
    ...f.options, resolveSource: () => source,
    authorize: (_endpoint, role) => { assert.equal(role, "target"); }
  });
  assert.equal(delivered.statusCode, 200);
  const stored = await f.store.readEndpointDelivery(f.store.listEndpointDeliveryMetadata()[0]!.deliveryId);
  assert.equal(stored?.source.managerInstanceId, "original-source-manager");
  assert.equal(stored?.preparation.source.workspace, undefined);
  assert.match(stored!.prompt, /custom_connected_agent/);
  assert.match(stored!.prompt, /处理端：dsh/);
  assert.doesNotMatch(stored!.prompt, /outdated-metadata|outdated-name/);
  assert.equal(f.dispatched(), 1);
});

test("public reconciliation uses only its original ID and never resolves the current sender or sends again", async () => {
  const f = fixture();
  const first = await executeEndpointAgentDelivery({ ...f.request, deliveryId: "original-only-reconcile" }, {
    ...f.options, dispatch: async (delivery, guard) => {
      await f.options.dispatch(delivery, guard); throw new Error("Original receipt response lost");
    }
  });
  assert.equal(first.statusCode, 202);
  const originalId = f.store.listEndpointDeliveryMetadata()[0]!.deliveryId;
  const options: EndpointDeliveryOptions = { ...f.options,
    resolveSource: () => { throw new Error("Reconciliation must not resolve a sender"); },
    resolveTarget: () => { throw new Error("Reconciliation must use the saved target"); },
    dispatch: async () => { throw new Error("Reconciliation must not resend"); },
    authorize: (_endpoint, role) => { assert.equal(role, "target"); }
  };
  const reconciled = await executeEndpointAgentDelivery({ action: "reconcile_delivery", deliveryId: originalId }, options);
  assert.equal(reconciled.statusCode, 200);
  assert.equal((reconciled.data.delivery as { deliveryId: string }).deliveryId, originalId);
  assert.equal(f.dispatched(), 1);
  await assert.rejects(executeEndpointAgentDelivery({ action: "reconcile_delivery" }, options), /original delivery ID/);
});

test("committed reconciliation returns the original receipt while the owner is offline", async () => {
  const f = fixture();
  const sent = await executeEndpointAgentDelivery(f.request, f.options);
  const deliveryId = (sent.data.delivery as { deliveryId: string }).deliveryId;
  const request = { action: "reconcile_delivery", deliveryId } as const;
  const options = { ...f.options,
    refreshEndpoints: async () => assert.fail("committed delivery must not refresh the owner"),
    reconcile: async () => assert.fail("committed delivery must not contact the transport")
  };
  assert.equal((await executeEndpointAgentDelivery(request, options)).statusCode, 200);
  await assert.rejects(executeEndpointAgentDelivery(request, { ...options,
    authorize: () => { throw new Error("current authority revoked"); }
  }), /current authority revoked/);
  assert.equal(f.dispatched(), 1);
});


test("reply address epoch tolerance does not weaken the exact native receipt tuple", async () => {
  const f = fixture();
  const response = await executeEndpointAgentDelivery(f.request, { ...f.options, dispatch: async (delivery, guard) => {
    const receipt = await f.options.dispatch(delivery, guard);
    return { ...receipt, endpoint: { ...receipt.endpoint, authorizationIncarnation: "source-attribution-is-not-target-proof" } };
  } });
  assert.equal(response.statusCode, 202);
  assert.equal(f.store.listEndpointDeliveryMetadata()[0]!.state, "dispatching");
  assert.equal(f.dispatched(), 1);
});


test("missing source names and non-string cwd metadata cannot reject an independently valid target", async () => {
  const f = fixture();
  const source = { ...party("a"), threadName: undefined, workspace: { unavailable: true } as unknown as string };
  const response = await executeEndpointAgentDelivery({ ...f.request, sourceThreadId: undefined, sourceAgentType: undefined,
    messageSource: undefined }, { ...f.options, resolveSource: () => source });
  assert.equal(response.statusCode, 200);
  assert.equal(f.store.list()[0]!.source.workspace, undefined);
  assert.equal(f.dispatched(), 1);
});


test("a historical Peer instance source resumes its original lost-response delivery after becoming a local Peer address", async () => {
  const f = fixture();
  const oldEndpoint: AgentRequestEndpoint = { kind: "instance", managerInstanceId: "manager", ownerDeviceId: "pc-b", ledgerOwnerDeviceId: "pc-a",
    instanceId: "pc-b-local-instance", nodeId: "pc-b-local-instance", agentId: "old-provider-alias", provider: "dsh", sessionId: "peer-session", authorizationIncarnation: "old-peer-scope" };
  const oldSource = { endpoint: oldEndpoint, threadId: oldEndpoint.sessionId, agentAdapter: "dsh" as const, agentType: "agent" };
  const request = { ...f.request, deliveryId: "old-peer-caller-key" };
  const initial = await executeEndpointAgentDelivery(request, { ...f.options, resolveSource: () => oldSource,
    dispatch: async (delivery, guard) => { await f.options.dispatch(delivery, guard); throw new Error("Original Peer response lost"); } });
  assert.equal(initial.statusCode, 202);
  const original = f.store.listEndpointDeliveryMetadata()[0]!;
  const newEndpoint: AgentRequestEndpoint = { kind: "local", managerInstanceId: "manager", ownerDeviceId: "pc-b", ledgerOwnerDeviceId: "pc-a",
    agentId: "local:dsh", provider: "dsh", sessionId: oldEndpoint.sessionId, authorizationIncarnation: "new-source-description" };
  const newSource = { ...oldSource, endpoint: newEndpoint };
  assert.equal(agentDeliveryCallerSourceIdentity(oldEndpoint), agentDeliveryCallerSourceIdentity(newEndpoint));
  const restarted = new AgentRequestStore(f.persistence);
  const options = { ...f.options, store: restarted, resolveSource: () => newSource };
  const confirmed = await executeEndpointAgentDelivery(request, options);
  assert.equal(confirmed.statusCode, 200);
  assert.equal((confirmed.data.delivery as { deliveryId: string }).deliveryId, original.deliveryId);
  assert.equal(f.dispatched(), 1);
  assert.equal(restarted.listEndpointDeliveryMetadata().length, 1);
  assert.equal(restarted.getEndpointDelivery(original.deliveryId)?.source.kind, "instance", "Historical facts and the actual ID are not rewritten");
  await assert.rejects(executeEndpointAgentDelivery({ ...request, prompt: "Changed payload" }, options), { code: "AGENT_DELIVERY_ID_CONFLICT" });
  assert.equal(f.dispatched(), 1);
});

test("new local Peer caller keys include their remote PC while same-PC local keys keep the old formula", () => {
  const source: AgentRequestEndpoint = { kind: "local", managerInstanceId: "manager", ownerDeviceId: "pc-b", ledgerOwnerDeviceId: "pc-a",
    agentId: "local:dsh", provider: "dsh", sessionId: "same-opaque-session", authorizationIncarnation: "attribution" };
  assert.notEqual(sourceScopedAgentDeliveryId(source, "same-key"), sourceScopedAgentDeliveryId({ ...source, ownerDeviceId: "pc-c" }, "same-key"));
  const local = { ...source, ownerDeviceId: "pc-a" };
  assert.equal(sourceScopedAgentDeliveryId(local, "same-key"), sourceScopedAgentDeliveryId({ ...local, ownerDeviceId: undefined, ledgerOwnerDeviceId: undefined }, "same-key"));
});


test("a pre-normalization local Peer caller reservation without a body cannot create a replacement", async () => {
  const f = fixture();
  const source: AgentRequestEndpoint = { kind: "local", managerInstanceId: "manager", ownerDeviceId: "pc-b", ledgerOwnerDeviceId: "pc-a",
    agentId: "local:dsh", provider: "dsh", sessionId: "peer-session", authorizationIncarnation: "metadata" };
  const party = { endpoint: source, threadId: source.sessionId, agentAdapter: "dsh" as const, agentType: "agent" };
  const callerId = "historical-local-peer-caller";
  const originalId = sourceScopedAgentDeliveryId(source, callerId, true);
  await f.store.prepare({ source: party, target: await f.options.resolveTarget(f.request),
    responsePolicy: "required", responseInstruction: "Return evidence", deliveryId: originalId });
  await assert.rejects(executeEndpointAgentDelivery({ ...f.request, deliveryId: callerId }, {
    ...f.options, store: new AgentRequestStore(f.persistence), resolveSource: () => party
  }), { code: "AGENT_DELIVERY_RESERVATION_EXISTS" });
  assert.equal(f.dispatched(), 0);
});


test("a device reply keeps its physical device/session address across owner-host hints without weakening native receipts", () => {
  const source: AgentRequestEndpoint = { kind: "device", managerInstanceId: "ledger-a", instanceId: "old-owner-hint-a",
    agentId: "device-d", provider: "deviceAgent", sessionId: "device-session", authorizationIncarnation: "source-attribution" };
  const actualTarget: AgentRequestEndpoint = { ...source, instanceId: "actual-native-owner-b", authorizationIncarnation: "real-owner-b-epoch" };
  const party = (endpoint: AgentRequestEndpoint) => ({ endpoint, threadId: endpoint.sessionId, agentAdapter: "deviceAgent" as const, agentType: "agent" });
  assert.equal(sameAgentPartyAddress(party(source), party(actualTarget)), true);
  assert.equal(sameAgentEndpoint(source, actualTarget), false, "Prepared target and receipt equality still includes the real owner host and epoch");
  assert.equal(sameAgentPartyAddress(party(source), party({ ...actualTarget, agentId: "another-device" })), false);
  assert.equal(sameAgentPartyAddress(party(source), party({ ...actualTarget, sessionId: "another-session" })), false);
});


test("a connected endpoint send defaults an omitted response policy to none and retains explicit invalid-policy errors", async () => {
  const f = fixture();
  const delivered = await executeEndpointAgentDelivery({ ...f.request, deliveryId: "default-policy-intent", responsePolicy: undefined }, f.options);
  assert.equal(delivered.statusCode, 200);
  const retry = await executeEndpointAgentDelivery({ ...f.request, deliveryId: "default-policy-intent", responsePolicy: "none" }, f.options);
  assert.ok(typeof retry.data.delivery === "object" && retry.data.delivery !== null && "deliveryId" in retry.data.delivery);
  assert.ok(typeof delivered.data.delivery === "object" && delivered.data.delivery !== null && "deliveryId" in delivered.data.delivery);
  assert.equal(retry.data.delivery.deliveryId, delivered.data.delivery.deliveryId);
  assert.equal(f.dispatched(), 1);
  assert.equal(f.store.list().length, 0);
  const delivery = f.store.listEndpointDeliveryMetadata()[0]!;
  assert.equal((await f.store.readEndpointDelivery(delivery.deliveryId))?.preparation.responsePolicy, "none");
  assert.equal(f.dispatched(), 1);
  await assert.rejects(executeEndpointAgentDelivery({ ...f.request, deliveryId: "invalid-policy", responsePolicy: "unsupported" as "none" }, f.options), /responsePolicy must be required or none/);
  await assert.rejects(executeEndpointAgentDelivery({ ...f.request, deliveryId: "null-policy", responsePolicy: null as unknown as "none" }, f.options), /responsePolicy must be required or none/);
  assert.equal(f.dispatched(), 1);
});

test("cancelling an unconfirmed delegate reply cancels its original linked request and preserves accepted evidence", async () => {
  const f = fixture();
  await executeEndpointAgentDelivery(f.request, f.options);
  const original = f.store.list()[0]!;
  const accepted = await f.store.readEndpointDelivery(original.deliveryId);
  const sender = { ...party("c"), agentType: "connected_delegate" };
  const reply = await executeEndpointAgentDelivery({ ...f.request, deliveryId: "delegate-cancel",
    threadId: party("a").threadId, sourceThreadId: sender.threadId, inReplyToRequestId: original.id,
    result: "Delegate result", nextAction: "Continue", responsePolicy: "none" }, {
    ...f.options, resolveSource: () => sender, resolveTarget: () => party("a"), dispatch: async (delivery, guard) => {
      await f.options.dispatch(delivery, guard); throw new Error("Original delegate receipt acknowledgement lost");
    }
  });
  assert.equal(reply.statusCode, 202);
  const id = f.store.get(original.id)!.pendingResponseDeliveryId!;
  assert.ok(id);
  assert.equal((await f.store.readEndpointDelivery(id))?.preparation.source.threadId, sender.threadId);
  await f.store.cancelEndpointDelivery(id);
  assert.equal(f.store.get(original.id)?.status, "cancelled");
  assert.equal(f.store.get(original.id)?.pendingResponseDeliveryId, undefined);
  assert.equal((await f.store.readEndpointDelivery(id))?.state, "cancelled");
  assert.equal(f.store.hasEndpointDeliveryReservation(id), true);
  assert.deepEqual(await f.store.readEndpointDelivery(original.deliveryId), accepted);
  const restarted = new AgentRequestStore(f.persistence);
  assert.equal(restarted.get(original.id)?.status, "cancelled");
  assert.equal((await restarted.readEndpointDelivery(id))?.state, "cancelled");
  await assert.rejects(restarted.commitEndpointReceipt(id, f.receipts.get(id)!), /cancelled/);
  assert.equal(f.dispatched(), 2);
});

test("a queued record-only response rechecks its actual connection fence before persistence", async () => {
  const f = fixture();
  const source = { threadId: "", agentType: "agent", connection: { kind: "connection" as const,
    managerInstanceId: "manager", transport: "lan-agent" as const, id: "actual-node" } };
  await executeEndpointAgentDelivery(f.request, { ...f.options, resolveSource: () => source });
  const original = f.store.list()[0]!, before = f.store.get(original.id);
  let entered!: () => void, release!: () => void;
  const enteredRead = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const ready = f.store.ready.bind(f.store);
  let block = true, admitted = true;
  f.store.ready = async () => { if (block) { block = false; entered(); await gate; } await ready(); };
  const priorRead = f.store.readEndpointDelivery(original.deliveryId);
  await enteredRead;
  const revoked = new Error("Actual admitted connection revoked while queued");
  const queued = f.store.recordConnectionResponse(original.id, party("delegate"), "queued-response", "done", "read",
    () => { if (!admitted) throw revoked; });
  const rejected = assert.rejects(queued, error => error === revoked);
  admitted = false;
  release();
  await Promise.all([priorRead, rejected]);
  assert.deepEqual(f.store.get(original.id), before);
  assert.equal(f.store.get(original.id)?.status, "awaiting_response");
  assert.equal(f.store.get(original.id)?.pendingResponseDeliveryId, undefined);
  assert.equal(f.store.hasEndpointDeliveryReservation("queued-response"), false);
  assert.equal(f.dispatched(), 1);
});

test("a persisted record-only reply reports lost post-write authority as uncertain and reads back the original response", async () => {
  const f = fixture();
  const source = { threadId: "", agentType: "agent", connection: { kind: "connection" as const,
    managerInstanceId: "manager", transport: "lan-agent" as const, id: "requesting-node" } };
  await executeEndpointAgentDelivery(f.request, { ...f.options, resolveSource: () => source });
  const original = f.store.list()[0]!;
  const reply: AgentThreadRequest = { action: "send", inReplyToRequestId: original.id, deliveryId: "post-write-response",
    result: "done", nextAction: "read", responsePolicy: "none" };
  let admitted = true;
  const revoked = new Error("Actual connection revoked after response commit");
  const record = f.store.recordConnectionResponse.bind(f.store);
  f.store.recordConnectionResponse = async (...args) => {
    const saved = await record(...args); admitted = false; return saved;
  };
  const options = { ...f.options, resolveSource: () => party("delegate"),
    resolveTarget: () => { throw new Error("Record-only response cannot resolve a native target"); },
    assertRequestCurrent: () => { if (!admitted) throw revoked; } };
  await assert.rejects(executeEndpointAgentDelivery(reply, options), error => error === revoked && (error as Error & { uncertain?: boolean }).uncertain === true);
  const saved = f.store.get(original.id)!;
  assert.equal(saved.status, "responded"); assert.equal(saved.response?.result, "done");
  assert.equal(saved.response?.by.threadId, party("delegate").threadId);
  assert.equal(f.dispatched(), 1);
  const restarted = new AgentRequestStore(f.persistence);
  const retry = await executeEndpointAgentDelivery(reply, { ...options, store: restarted, assertRequestCurrent: () => {} });
  assert.equal(retry.data.status, "response_recorded");
  assert.equal(restarted.get(original.id)?.response?.deliveryId, saved.response?.deliveryId);
  assert.equal(f.dispatched(), 1);
});

test("freezing a proven unsent request wins over a concurrent prepared retry and survives owner recovery", async () => {
  const f = fixture();
  const requestBody = { ...f.request, deliveryId: "freeze-original" };
  const first = await executeEndpointAgentDelivery(requestBody, {
    ...f.options,
    refreshEndpoints: (_endpoints, phase) => {
      if (phase === "dispatch") throw new Error("no connected transport");
      return Promise.resolve();
    },
  });
  assert.equal(first.statusCode, 503);
  const delivery = f.store.listEndpointDeliveryMetadata()[0]!;
  const previous = f.store.list()[0]!;
  const input = {
    callerDeliveryId: delivery.callerDeliveryId!, deliveryId: delivery.deliveryId, requestId: previous.id,
    sourceThreadId: previous.source.threadId, targetThreadId: delivery.target.sessionId, targetProvider: delivery.target.provider,
  };
  assert.equal(await f.store.freezeUnsentEndpointDelivery({ ...input, sourceThreadId: "wrong-owner" }), undefined);
  let release!: () => void, notify!: () => void;
  const entered = new Promise<void>(resolve => { notify = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const retry = executeEndpointAgentDelivery(requestBody, {
    ...f.options,
    async refreshEndpoints(_endpoints, phase) { if (phase === "dispatch") { notify(); await gate; } },
  });
  await entered;
  const sealed = await f.store.freezeUnsentEndpointDelivery(input);
  release();
  await retry;
  assert.equal(sealed?.requestId, previous.id);
  assert.equal(f.dispatched(), 0);
  assert.deepEqual(f.store.get(previous.id), previous);
  const recovered = new AgentRequestStore(f.persistence);
  assert.equal(recovered.getEndpointDelivery(delivery.deliveryId)?.state, "frozen");
  assert.deepEqual(await recovered.freezeUnsentEndpointDelivery(input), sealed);
  await assert.rejects(() => recovered.markEndpointDispatching(delivery.deliveryId), /frozen/);
  await assert.rejects(() => executeEndpointAgentDelivery(requestBody, { ...f.options, store: recovered }), /frozen/);
  assert.equal(f.dispatched(), 0);
});

test("unconfirmed sends and prepared rows without exact no-frame proof cannot freeze", async () => {
  for (const resetWithoutProof of [false, true]) {
    const f = fixture();
    const requestBody = { ...f.request, deliveryId: "freeze-unknown" };
    const result = await executeEndpointAgentDelivery(requestBody, {
      ...f.options,
      async dispatch() { throw new Error("transport receipt unavailable"); },
    });
    assert.equal(result.statusCode, 202);
    const delivery = f.store.listEndpointDeliveryMetadata()[0]!;
    const request = f.store.list()[0]!;
    if (resetWithoutProof) await f.store.markEndpointNotSent(delivery.deliveryId);
    const proof = await f.store.freezeUnsentEndpointDelivery({
      callerDeliveryId: delivery.callerDeliveryId!, deliveryId: delivery.deliveryId, requestId: request.id,
      sourceThreadId: request.source.threadId, targetThreadId: delivery.target.sessionId, targetProvider: delivery.target.provider,
    });
    assert.equal(proof, undefined);
    assert.equal(f.store.get(request.id)?.status, "pending_delivery");
  }
});

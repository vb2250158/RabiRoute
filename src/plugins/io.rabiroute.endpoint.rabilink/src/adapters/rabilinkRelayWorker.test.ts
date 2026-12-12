import { readRoleChat } from "../../../../roleChatLedger.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  acquireRabiLinkRelayWorker,
  handleWearableHealthRelayTask,
  rabiLinkRelayPayloadFromTask,
  rabiLinkRelayTaskDisposition,
  rabiLinkRelayTaskNeedsReviewWake,
  rabiLinkRelayWorkerSnapshotForTests,
  setRabiLinkRelayWorkerTestOverrides
} from "./rabilinkRelayWorker.js";
import { config } from "../../../../config.js";
import { resolvePipeline } from "../../../../pipelines.js";
import type { ForwardRecord, ForwardRouteKind, ForwardTemplateValues } from "../../../../routing/types.js";
import type { WebhookAdapterProfile } from "../../../../adapters/webhookAdapter.js";

const relayProfile: WebhookAdapterProfile = {
  type: "rabilink",
  label: "RabiLink test",
  source: "rabilink",
  path: "/rabilink",
  port: 8789,
  acceptedTypes: ["rabilink"],
  routeKind: "rabilink",
  missingTextMessage: "missing"
};

const sharedOnlyProfile: WebhookAdapterProfile = {
  ...relayProfile,
  type: "webhook",
  label: "Shared lifecycle only",
  source: "webhook",
  routeKind: "voice_transcript"
};

function configureRelay(t: TestContext, enabled: boolean): void {
  const original = {
    rabiLinkRelayEnabled: config.rabiLinkRelayEnabled,
    rabiLinkRelayUrl: config.rabiLinkRelayUrl,
    rabiLinkRelayDeviceId: config.rabiLinkRelayDeviceId
  };
  Object.assign(config, {
    rabiLinkRelayEnabled: enabled,
    rabiLinkRelayUrl: enabled ? "https://relay.test" : "",
    rabiLinkRelayDeviceId: "worker-test"
  });
  t.after(() => Object.assign(config, original));
}

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Timed out waiting for Relay worker test state.");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
}

test("disabled Relay configuration returns an idempotent empty lease", async (t) => {
  configureRelay(t, false);
  const statusPatches: Array<Record<string, unknown>> = [];
  const restore = setRabiLinkRelayWorkerTestOverrides({
    patchStatus: (_profile, patch) => { statusPatches.push(patch); }
  });
  t.after(restore);

  const lease = await acquireRabiLinkRelayWorker(sharedOnlyProfile, "/unused");
  assert.equal(lease.workerKey, "disabled:worker-test");
  assert.deepEqual(rabiLinkRelayWorkerSnapshotForTests(), []);
  const firstRelease = lease.release();
  const secondRelease = lease.release();
  await Promise.all([firstRelease, secondRelease]);
  assert.deepEqual(statusPatches, [{
    relayWorker: "disabled",
    message: "RabiLink Relay worker is disabled."
  }]);
});

test("the first enabled Relay lease must use the rabilink profile", async (t) => {
  configureRelay(t, true);
  const restore = setRabiLinkRelayWorkerTestOverrides({
    patchStatus: () => undefined
  });
  t.after(restore);

  await assert.rejects(
    acquireRabiLinkRelayWorker(sharedOnlyProfile, "/webhook"),
    /first RabiLink Relay worker lease must use the rabilink profile/
  );
  assert.deepEqual(rabiLinkRelayWorkerSnapshotForTests(), []);
});

test("Relay worker leases share one loop and the last release aborts all work", async (t) => {
  configureRelay(t, true);
  const eventCallbacks: Array<(eventType: string) => void> = [];
  const consumeSignals: AbortSignal[] = [];
  const claimSignals: AbortSignal[] = [];
  const handledProfiles: WebhookAdapterProfile[] = [];
  const handledSignals: AbortSignal[] = [];
  const statusPatches: Array<Record<string, unknown>> = [];
  let claimCount = 0;
  let reviewerStarts = 0;
  const restore = setRabiLinkRelayWorkerTestOverrides({
    consumeEvents: async (signal, onEvent) => {
      consumeSignals.push(signal);
      eventCallbacks.push(onEvent);
      await waitForAbort(signal);
    },
    claimTask: async (signal) => {
      claimSignals.push(signal);
      claimCount += 1;
      return claimCount === 1 ? { id: "task-one" } : null;
    },
    handleTask: async (profile, _webhookPath, _task, signal) => {
      handledProfiles.push(profile);
      handledSignals.push(signal);
    },
    patchStatus: (_profile, patch) => { statusPatches.push(patch); },
    appendLog: () => undefined,
    startReviewer: () => { reviewerStarts += 1; }
  });
  t.after(restore);

  const firstLease = await acquireRabiLinkRelayWorker(relayProfile, "/rabilink");
  const sharedLease = await acquireRabiLinkRelayWorker(sharedOnlyProfile, "/webhook");
  assert.equal(firstLease.workerKey, sharedLease.workerKey);
  assert.equal(consumeSignals.length, 1);
  assert.equal(reviewerStarts, 1);
  assert.deepEqual(rabiLinkRelayWorkerSnapshotForTests(), [{
    workerKey: firstLease.workerKey,
    leaseCount: 2,
    aborted: false,
    profileType: "rabilink"
  }]);

  eventCallbacks[0]("ready");
  await waitFor(() => handledProfiles.length === 1 && claimCount >= 2);
  assert.equal(handledProfiles[0], relayProfile);
  assert.equal(claimSignals[0], consumeSignals[0]);
  assert.equal(handledSignals[0], consumeSignals[0]);

  await sharedLease.release();
  assert.equal(consumeSignals[0].aborted, false);
  assert.equal(rabiLinkRelayWorkerSnapshotForTests()[0].leaseCount, 1);

  const firstRelease = firstLease.release();
  const repeatedRelease = firstLease.release();
  assert.equal(firstRelease, repeatedRelease);
  await Promise.all([firstRelease, repeatedRelease]);
  assert.equal(consumeSignals[0].aborted, true);
  assert.deepEqual(rabiLinkRelayWorkerSnapshotForTests(), []);

  const statusCountAfterStop = statusPatches.length;
  const claimCountAfterStop = claimCount;
  eventCallbacks[0]("task_available");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(statusPatches.length, statusCountAfterStop);
  assert.equal(claimCount, claimCountAfterStop);

  const replacementLease = await acquireRabiLinkRelayWorker(relayProfile, "/rabilink");
  assert.equal(replacementLease.workerKey, firstLease.workerKey);
  assert.equal(consumeSignals.length, 2);
  assert.equal(reviewerStarts, 2);
  await replacementLease.release();
  assert.deepEqual(rabiLinkRelayWorkerSnapshotForTests(), []);
});

test("Relay reconnect uses one cancellable loop and passes its signal to retry waits", async (t) => {
  configureRelay(t, true);
  const consumeSignals: AbortSignal[] = [];
  const delaySignals: AbortSignal[] = [];
  let consumeCalls = 0;
  const restore = setRabiLinkRelayWorkerTestOverrides({
    consumeEvents: async (signal) => {
      consumeSignals.push(signal);
      consumeCalls += 1;
      if (consumeCalls === 1) throw new Error("stream closed");
      await waitForAbort(signal);
    },
    delay: async (_ms, signal) => {
      delaySignals.push(signal);
    },
    patchStatus: () => undefined,
    appendLog: () => undefined,
    startReviewer: () => undefined
  });
  t.after(restore);

  const lease = await acquireRabiLinkRelayWorker(relayProfile, "/rabilink");
  await waitFor(() => consumeCalls === 2);
  assert.equal(delaySignals.length, 1);
  assert.equal(delaySignals[0], consumeSignals[0]);
  assert.equal(consumeSignals[1], consumeSignals[0]);

  await lease.release();
  assert.equal(consumeSignals[0].aborted, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(consumeCalls, 2);
});

test("retiring a Relay worker waits for an accepted task's original finish request", async (t) => {
  configureRelay(t, true);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabilink-accepted-retirement-"));
  const originalConfig = { dataDir: config.dataDir, memoryDataDir: config.memoryDataDir, primaryAgentAdapter: config.primaryAgentAdapter };
  Object.assign(config, { dataDir, memoryDataDir: dataDir, primaryAgentAdapter: "dsh" });
  const originalFetch = globalThis.fetch;
  t.after(() => {
    Object.assign(config, originalConfig);
    globalThis.fetch = originalFetch;
    fs.rmSync(dataDir, { force: true, recursive: true });
  });

  let onEvent!: (eventType: string) => void;
  let subscription!: AbortSignal;
  let completeFinish!: () => void;
  const finish = new Promise<void>(resolve => { completeFinish = resolve; });
  const finishAttempts: Array<{ url: string; signal: AbortSignal; body: { accepted?: boolean } }> = [];
  let claims = 0;
  const restore = setRabiLinkRelayWorkerTestOverrides({
    consumeEvents: async (signal, callback) => {
      subscription = signal;
      onEvent = callback;
      await waitForAbort(signal);
    },
    claimTask: async () => {
      claims += 1;
      return { id: "accepted-original", inputFormat: "opaque-v1", raw: { type: "rabilink.review_request", text: "fixture review" } };
    },
    patchStatus: () => undefined,
    startReviewer: () => undefined
  });
  t.after(restore);
  globalThis.fetch = async (input, init) => {
    finishAttempts.push({ url: String(input), signal: init!.signal!, body: JSON.parse(String(init!.body)) });
    await finish;
    if (init?.signal?.aborted) throw init.signal.reason;
    return new Response("{}", { status: 200 });
  };

  const lease = await acquireRabiLinkRelayWorker(relayProfile, "/rabilink");
  try {
    onEvent("ready");
    await waitFor(() => finishAttempts.length === 1);
    let retired = false;
    const retiring = lease.release().then(() => { retired = true; });
    assert.equal(subscription.aborted, true);
    assert.equal(finishAttempts[0].signal.aborted, false);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(retired, false);
    completeFinish();
    await retiring;
    assert.equal(claims, 1);
    assert.equal(finishAttempts.length, 1);
    assert.match(finishAttempts[0].url, /\/worker\/tasks\/accepted-original\/finish$/);
    assert.equal(finishAttempts[0].body.accepted, true);
  } finally {
    completeFinish();
    await lease.release();
  }
});

test("a phone chat whose persona context fails settles as unconfirmed", async t => {
  configureRelay(t, true);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabilink-phone-receipt-"));
  const originalConfig = { dataDir: config.dataDir, memoryDataDir: config.memoryDataDir, routeProfiles: config.routeProfiles };
  Object.assign(config, { dataDir, memoryDataDir: dataDir, routeProfiles: [{
    id: "fixture-role", name: "Fixture role", enabled: true, agentRoleId: "Fixture",
    agentRoleFile: "persona.md", rolesDir: path.join(dataDir, "roles"), dataDir,
    recentMessageLimit: 10, resolvedPipeline: resolvePipeline("qq_chat"),
    routeVariables: {}, notificationRules: []
  }] });
  t.after(() => {
    Object.assign(config, originalConfig);
    fs.rmSync(dataDir, { force: true, recursive: true });
  });
  const projectionEnv = { GATEWAY_MANAGER_URL: "http://127.0.0.1:12345", GATEWAY_ID: "fixture-role",
    PERSONA_MESSAGING_CAPABILITY: "fixture-capability" };
  const originalEnv = Object.keys(projectionEnv).map(key => [key, process.env[key]] as const);
  Object.assign(process.env, projectionEnv);
  t.after(() => {
    for (const [key, value] of originalEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  let onEvent!: (eventType: string) => void;
  let claims = 0;
  let drainError = "";
  const restore = setRabiLinkRelayWorkerTestOverrides({
    consumeEvents: async (signal, callback) => { onEvent = callback; await waitForAbort(signal); },
    claimTask: async () => claims++ === 0
      ? { id: "failed-persona-projection", ingressPath: "/api/rabilink/devices/input", inputFormat: "opaque-v1",
          raw: { type: "rabilink.message", deliveryMode: "direct", routeProfileId: "fixture-role",
            sourceDeviceKind: "phone", sourceDeviceId: "fixture-phone", clientMessageId: "fixture-message", text: "fixture chat" } }
      : null,
    patchStatus: () => undefined,
    appendLog: (_type, entry) => {
      if (entry.event === "relay_event_drain_failed") drainError = entry.message ?? "";
    },
    startReviewer: () => undefined
  });
  t.after(restore);
  const requests: string[] = [];
  let completion: Record<string, unknown> | undefined;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const pathname = new URL(String(input)).pathname;
    requests.push(pathname);
    if (pathname === "/api/roles/Fixture/role-chat/changed") {
      assert.deepEqual(JSON.parse(String(init?.body)), { id: "phone-failed-persona-projection" });
    }
    if (pathname === "/api/internal/role-context/resolve") throw new Error("Role context request timed out.");
    if (pathname.endsWith("/finish")) completion = JSON.parse(String(init?.body));
    return Response.json({});
  });
  const lease = await acquireRabiLinkRelayWorker(relayProfile, "/rabilink");
  try {
    onEvent("ready");
    await waitFor(() => completion !== undefined || Boolean(drainError));
    const wake = "/api/roles/Fixture/role-chat/changed";
    assert.equal(requests.filter(pathname => pathname === wake).length, 1);
    const { messages } = readRoleChat(path.join(dataDir, "roles", "Fixture"));
    assert.deepEqual(messages.map(({ id, clientMessageId, text }) => ({ id, clientMessageId, text })), [
      { id: "phone-failed-persona-projection", clientMessageId: "fixture-message", text: "fixture chat" }
    ]);
    assert.deepEqual(requests.filter(pathname => pathname !== wake && !pathname.startsWith("/api/desktop-pet/")), [
      "/worker/tasks/failed-persona-projection/host-received",
      "/api/internal/role-context/resolve",
      "/worker/tasks/failed-persona-projection/finish"
    ], drainError);
    assert.equal(completion?.status, "done");
    assert.equal(completion?.chatDeliveryStatus, "delivery_unconfirmed");
  } finally {
    await lease.release();
  }
});

test("a reclaimed phone chat reconciles only the original uncertain receipt", async t => {
  configureRelay(t, true);
  const oldManager = process.env.GATEWAY_MANAGER_URL;
  process.env.GATEWAY_MANAGER_URL = "http://127.0.0.1:12345";
  t.after(() => {
    if (oldManager === undefined) delete process.env.GATEWAY_MANAGER_URL;
    else process.env.GATEWAY_MANAGER_URL = oldManager;
  });
  const receiptId = "agent-" + "a".repeat(64);
  const taskId = "fixture-reclaimed-phone-chat";
  let onEvent!: (eventType: string) => void;
  let claims = 0;
  let reconciliations = 0;
  let completion: Record<string, unknown> | undefined;
  const restore = setRabiLinkRelayWorkerTestOverrides({
    consumeEvents: async (signal, callback) => { onEvent = callback; await waitForAbort(signal); },
    claimTask: async () => claims++ === 0 ? { id: taskId, chatReceiptId: receiptId, chatDeliveryStatus: "desktop_unavailable" } : null,
    patchStatus: () => undefined,
    appendLog: () => undefined,
    startReviewer: () => undefined
  });
  t.after(restore);
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const pathname = new URL(String(input)).pathname;
    if (pathname === `/api/agent/deliveries/${receiptId}`) {
      assert.equal(init?.method, undefined);
      return Response.json({ data: { deliveryId: receiptId, state: "awaiting_confirmation" } });
    }
    if (pathname === `/api/agent/deliveries/${receiptId}/reconcile`) {
      assert.equal(init?.method, "POST");
      assert.equal(init.body, "{}");
      reconciliations++;
      return Response.json({ data: { deliveryId: receiptId, state: "received", receipt: { deliveryId: receiptId, accepted: true } } });
    }
    assert.equal(pathname, `/worker/tasks/${taskId}/finish`);
    completion = JSON.parse(String(init?.body));
    return Response.json({});
  });
  const lease = await acquireRabiLinkRelayWorker(relayProfile, "/rabilink");
  try {
    onEvent("ready");
    await waitFor(() => completion !== undefined);
    assert.equal(completion?.chatDeliveryStatus, "delivered");
    assert.equal(completion?.chatReceiptId, undefined);
    assert.equal(reconciliations, 1);
  } finally {
    await lease.release();
  }
});

test("RabiLink observations are record-only while explicit messages remain direct", () => {
  assert.equal(rabiLinkRelayTaskDisposition({
    type: "rabilink.observation",
    deliveryMode: "observe",
    text: "ambient transcript"
  }), "record_only");
  assert.equal(rabiLinkRelayTaskDisposition({
    type: "rabilink",
    deliveryMode: "observe",
    text: "record this without delivering it"
  }), "record_only");
  assert.equal(rabiLinkRelayTaskDisposition({
    type: "rabilink",
    text: "explicit direct input"
  }), "direct");
});

test("only review-owned RabiLink events wake the conversation reviewer", () => {
  assert.equal(rabiLinkRelayTaskNeedsReviewWake("record_only"), true);
  assert.equal(rabiLinkRelayTaskNeedsReviewWake("review_request"), true);
  assert.equal(rabiLinkRelayTaskNeedsReviewWake("direct"), false);
});

test("authenticated Relay tasks derive the sender account from the stable device instead of trusting claimed identity keys", () => {
  const payload = rabiLinkRelayPayloadFromTask({
    sourceDeviceId: "phone-one",
    sourceDeviceName: "Phone",
    identityNamespace: "forged:namespace",
    senderStableId: "another-user",
    sourceHostId: "speech-host",
    voiceprintId: "voice-one",
    segments: [{ speakerClusterId: "voice-two" }],
    text: "message"
  }, "relay-task-one");

  assert.equal(payload.identityNamespace, "relay:rabilink");
  assert.equal(payload.senderStableId, "phone-one");
  assert.equal(payload.sourceHostId, "speech-host");
  assert.equal(payload.voiceprintId, "voice-one");
  assert.deepEqual(payload.segments, [{ speakerClusterId: "voice-two" }]);
});

test("RabiLink touchpad review requests wake the reviewer without becoming direct input", () => {
  assert.equal(rabiLinkRelayTaskDisposition({
    type: "rabilink.review_request",
    deliveryMode: "observe",
    reviewRequested: true
  }), "review_request");
  assert.equal(rabiLinkRelayTaskDisposition({
    type: "rabilink.observation",
    deliveryMode: "observe",
    reviewRequested: true
  }), "review_request");
});

test("wearable heart-rate thresholds create one Agent delivery and deduplicate retries", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rabilink-worker-health-"));
  const deliveries: Array<{ kind: ForwardRouteKind; record: ForwardRecord; extra: ForwardTemplateValues }> = [];
  const recordedAt = new Date().toISOString();
  const task = {
    id: "relay-health-task-1",
    clientMessageId: "health-message-1",
    type: "wearable.health",
    processingPolicy: "agent",
    deliveryMode: "observe",
    sourceDeviceId: "watch-test",
    sourceDeviceName: "Test Watch",
    sourceDeviceKind: "watch",
    transport: "phone-companion",
    capturedAt: Date.now(),
    health: {
      policy: { heartRateHighBpm: 120, heartRateAlertCooldownMinutes: 15 },
      samples: [{
        id: "heart-rate-135",
        metric: "heart_rate",
        recordedAt,
        value: 135,
        unit: "bpm"
      }]
    }
  };
  const options = {
    enabled: true,
    memoryDataDir: directory,
    agentRoleId: "YeYu",
    managerPort: 8790,
    appendLog: () => undefined,
    forward: (kind: ForwardRouteKind, record: ForwardRecord, extra: ForwardTemplateValues = {}) => {
      deliveries.push({ kind, record, extra });
    }
  };
  try {
    assert.equal(handleWearableHealthRelayTask(task, task.id, options), true);
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].kind, "wearable_health_alert");
    assert.equal("adapterType" in deliveries[0].record ? deliveries[0].record.adapterType : undefined, "wearable");
    assert.match(String(deliveries[0].record.rawMessage), /135 bpm/);
    assert.equal(deliveries[0].extra.inputAdapter, "wearable");
    assert.equal(deliveries[0].extra.heartRateBpm, 135);
    assert.throws(() => handleWearableHealthRelayTask({ ...task, processingPolicy: undefined }, 'missing-policy', options), /policy/);
    const recordOnly = { ...task, id: 'record-only', clientMessageId: 'record-only', processingPolicy: 'transcribe',
      health: { ...task.health, samples: [{ ...task.health.samples[0], id: 'record-only-heart', value: 150 }] } };
    assert.equal(handleWearableHealthRelayTask(recordOnly, recordOnly.id, options), true);
    assert.equal(deliveries.length, 1, 'transcribe stores health without Agent delivery');

    assert.equal(handleWearableHealthRelayTask(task, task.id, options), true);
    assert.equal(deliveries.length, 1);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("wearable sleep-state changes are recorded and delivered to the Agent", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "rabilink-worker-sleep-"));
  const deliveries: Array<{ kind: ForwardRouteKind; record: ForwardRecord; extra: ForwardTemplateValues }> = [];
  const options = {
    enabled: true,
    memoryDataDir: directory,
    agentRoleId: "YeYu",
    managerPort: 8790,
    appendLog: () => undefined,
    forward: (kind: ForwardRouteKind, record: ForwardRecord, extra: ForwardTemplateValues = {}) => {
      deliveries.push({ kind, record, extra });
    }
  };
  const baseTask = {
    type: "wearable.health",
    processingPolicy: "agent",
    deliveryMode: "observe",
    sourceDeviceId: "watch-sleep-test",
    sourceDeviceName: "Sleep Test Watch",
    sourceDeviceKind: "watch",
    transport: "phone-companion",
    health: {
      policy: { sleepStateAlertEnabled: true, sleepStateStaleAfterMinutes: 180 },
      samples: [] as Array<Record<string, unknown>>
    }
  };
  const awakeAt = new Date(Date.now() - 60_000).toISOString();
  const sleepingAt = new Date().toISOString();
  try {
    const awakeTask = {
      ...baseTask,
      id: "relay-sleep-task-awake",
      clientMessageId: "sleep-message-awake",
      capturedAt: Date.parse(awakeAt),
      health: {
        ...baseTask.health,
        samples: [{ id: "sleep-state-awake", metric: "sleep_state", recordedAt: awakeAt, sleepState: "awake" }]
      }
    };
    assert.equal(handleWearableHealthRelayTask(awakeTask, awakeTask.id, options), true);
    assert.equal(deliveries.length, 0);

    const sleepingTask = {
      ...baseTask,
      id: "relay-sleep-task-sleeping",
      clientMessageId: "sleep-message-sleeping",
      capturedAt: Date.parse(sleepingAt),
      health: {
        ...baseTask.health,
        samples: [{ id: "sleep-state-sleeping", metric: "sleep_state", recordedAt: sleepingAt, sleepState: "sleeping" }]
      }
    };
    assert.equal(handleWearableHealthRelayTask(sleepingTask, sleepingTask.id, options), true);
    assert.equal(deliveries.length, 1);
    assert.equal(deliveries[0].kind, "wearable_health_alert");
    assert.equal("adapterType" in deliveries[0].record ? deliveries[0].record.adapterType : undefined, "wearable");
    assert.match(String(deliveries[0].record.rawMessage), /进入睡眠/);
    assert.equal(deliveries[0].extra.inputAdapter, "wearable");
    assert.equal(deliveries[0].extra.sleepState, "sleeping");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

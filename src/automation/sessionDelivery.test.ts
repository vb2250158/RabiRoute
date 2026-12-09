import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { deliverSessionOnce, pendingSessionReceiptId, resolvePrimarySessionOnce, sendAutomationSession } from "./sessionDelivery.js";
import type { AgentSessionDestination, AgentDsBotDestination } from "../shared/agentDeliveryTarget.js";
const target: AgentSessionDestination = { kind: "session", agentAdapter: "codex", agentTargetId: "local:codex", sessionId: "task-one", sessionName: "Same name", workspace: "/workspace" };
const envelope = { messageSource: { type: "system" as const, eventType: "test", eventName: "Test", eventId: "event" }, messageContent: "message" };
const receipt = (id: string) => ({ delivery: { status: "delivered", deliveryId: id, targetThreadId: target.sessionId } });

test("a reclaimed primary message keeps the first reserved destination after the configuration changes", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "primary-session-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, "primary.json");
  assert.deepEqual(await resolvePrimarySessionOnce(state, async () => target), target);
  assert.deepEqual(await resolvePrimarySessionOnce(state, async () => {
    throw new Error("An existing message must not resolve a replacement.");
  }), target);
});

test("concurrent and repeated delivery uses one send and persists its receipt", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "session-delivery-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, "intent.json"); let sends = 0;
  const request = async (payload: Record<string, unknown>) => { sends++; assert.equal(payload.agentTargetId, "local:codex"); await Promise.resolve(); return receipt("delivery-one"); };
  await Promise.all([1, 2].map(() => deliverSessionOnce(state, target, envelope, "delivery-one", request)));
  await deliverSessionOnce(state, target, envelope, "delivery-one", request);
  assert.equal(sends, 1);
  await assert.rejects(deliverSessionOnce(state, { ...target, sessionId: "other" }, envelope, "delivery-one", request), /refusing to redirect/);
});

test("a lost receipt is recovered on retry without resending", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "session-delivery-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, "intent.json"); const calls: unknown[] = [];
  await assert.rejects(deliverSessionOnce(state, target, envelope, "delivery-one", async payload => { calls.push(payload.action); throw new Error("timeout"); }), /timeout/);
  await deliverSessionOnce(state, target, envelope, "delivery-one", async payload => {
    calls.push(payload.action); return { threadId: target.sessionId, delivery: { deliveryId: "delivery-one", state: "accepted" } };
  }, { requireStoredState: true });
  assert.deepEqual(calls, ["send", "reconcile_delivery", "read"]);
});

test("batch recovery sends once only after the original retryable state is established", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "session-delivery-batch-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, "intent.json");
  const calls: Record<string, unknown>[] = [];
  const request = async (payload: Record<string, unknown>) => {
    calls.push(payload);
    return receipt("delivery-one");
  };
  const recover = () => deliverSessionOnce(state, target, envelope, "delivery-one", request, { requireStoredState: true });
  await assert.rejects(recover, /Original delivery state is unavailable/);
  assert.equal(calls.length, 0);
  fs.writeFileSync(state, JSON.stringify({ deliveryId: "delivery-one", target, status: "retryable" }));
  await Promise.all([recover(), recover()]);
  await recover();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].action, "send");
  assert.equal(calls[0].deliveryId, "delivery-one");
  assert.equal(calls[0].threadId, target.sessionId);
});

test("phone delivery retries a proven pre-dispatch failure with the same key and target", async () => {
  const sends: Record<string, unknown>[] = [];
  const id = "agent-" + "b".repeat(64);
  let repairs = 0;
  await sendAutomationSession(target, envelope, "original-message", async payload => {
    sends.push(payload);
    if (sends.length === 1) throw Object.assign(new Error("Desktop starting"), { response: {
      threadId: target.sessionId, delivery: { status: "prepared", retryable: true, targetThreadId: target.sessionId, deliveryId: id },
      communication: { deliveryId: id },
      error: { commitState: "not_started" }
    } });
    return receipt("original-message");
  }, { recoverySignal: new AbortController().signal, recoverLocalDesktop: async () => { repairs++; } });
  assert.equal(repairs, 1);
  assert.equal(sends.length, 2);
  assert.deepEqual(sends[1], sends[0]);
});

test("phone delivery reconciles an ambiguous failure without another send", async () => {
  const actions: unknown[] = [];
  await assert.rejects(sendAutomationSession(target, envelope, "original-message", async payload => {
    actions.push(payload.action);
    throw new Error("connection closed after dispatch");
  }, { recoverySignal: new AbortController().signal }), /connection closed/);
  assert.deepEqual(actions, ["send", "reconcile_delivery"]);
});

test("an accepted transport with an uncertain result exposes only its exact receipt for late confirmation", async () => {
  const id = "agent-" + "c".repeat(64);
  const result = { threadId: target.sessionId, delivery: { status: "unconfirmed", deliveryId: id, targetThreadId: target.sessionId },
    communication: { deliveryId: id } };
  const actions: unknown[] = [];
  await assert.rejects(sendAutomationSession(target, envelope, "original-message", async payload => {
    actions.push(payload.action);
    if (payload.action === "send") return result;
    assert.equal(payload.deliveryId, id);
    throw new Error("Not yet confirmed");
  }, { recoverySignal: new AbortController().signal }), error => pendingSessionReceiptId(error) === id);
  assert.deepEqual(actions, ["send", "reconcile_delivery"]);
  assert.equal(pendingSessionReceiptId({ response: { ...result, threadId: "different" } }), undefined);
});

test("remote calls omit local target identity and wrong-session receipts fail", async () => {
  const remote = { ...target, agentTargetId: "remote:node:agent" };
  await sendAutomationSession(remote, envelope, "delivery-one", async payload => {
    assert.equal(payload.agentTargetId, undefined); return receipt("delivery-one");
  }, { remote: true });
  await assert.rejects(sendAutomationSession(target, envelope, "delivery-one", async () => ({ delivery: { ...receipt("delivery-one").delivery, targetThreadId: "other" } })), /no confirmed receipt/);
});

test("unified Manager receipts recover using the actual ID after a restart", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "scoped-session-delivery-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, "intent.json"), actualId = "agent-" + "b".repeat(64), calls: unknown[] = [];
  const remote = { ...target, agentTargetId: "remote:node:agent", instanceBinding: { instanceId: "node", agentId: "agent" } };
  await assert.rejects(deliverSessionOnce(state, remote, envelope, "caller", async payload => {
    calls.push(payload.action);
    if (payload.action !== "send") { assert.equal(payload.deliveryId, actualId); throw new Error("waiting"); }
    return { threadId: remote.sessionId, delivery: { status: "unconfirmed", deliveryId: actualId, targetThreadId: remote.sessionId }, communication: { deliveryId: actualId } };
  }, { remote: true }), /no confirmed receipt/);
  await deliverSessionOnce(state, remote, envelope, "caller", async payload => {
    calls.push(payload.action);
    assert.equal(payload.deliveryId, actualId);
    return { ...receipt(actualId), delivery: { ...receipt(actualId).delivery, status: "accepted" } };
  }, { remote: true });
  assert.deepEqual(calls, ["send", "reconcile_delivery", "reconcile_delivery"]);
});

test("DSH direct, steer and queue send into the same selected session", async () => {
  const dsh: AgentSessionDestination = { ...target, agentAdapter: "dsh", agentTargetId: "local:dsh" };
  const modes = [undefined, "steer", "queue"] as const;
  for (const mode of modes) {
    await sendAutomationSession({ ...dsh, ...(mode ? { dshDeliveryMode: mode } : {}) }, envelope, "dsh-message", async payload => {
      assert.equal(payload.action, "send");
      assert.equal(payload.threadId, dsh.sessionId);
      assert.equal(payload.createIfMissing, false);
      assert.equal(payload.dshDeliveryMode, mode);
      return receipt("dsh-message");
    });
  }
});

test("Codex, DSH and WorkBuddy timing reaches each native transport without changing the session", async () => {
  const modes = {
    codex: { direct: {}, queue: { codexDeliveryMode: "queue" } },
    dsh: { direct: { dshDeliveryMode: "steer" }, queue: { dshDeliveryMode: "queue" } },
    workbuddy: { direct: { workbuddyDeliveryMode: "direct" }, queue: {} }
  } as const;
  for (const agentAdapter of ["codex", "dsh", "workbuddy"] as const) {
    for (const sendTiming of ["direct", "queue"] as const) {
      const session: AgentSessionDestination = { ...target, agentAdapter, sendTiming, agentTargetId: "local:" + agentAdapter };
      await sendAutomationSession(session, envelope, "automation-send", async payload => {
        assert.equal(payload.threadId, session.sessionId);
        assert.equal(payload.createIfMissing, false);
        const sentModes = Object.fromEntries(Object.entries(payload).filter(([key]) => key.endsWith("DeliveryMode")));
        assert.deepEqual(sentModes, modes[agentAdapter][sendTiming]);
        return receipt("automation-send");
      });
    }
  }
});

test("Grok direct delivery freezes the group and identity without PC execution options", async () => {
  const group: AgentSessionDestination = { ...target, agentAdapter: "grokBot", agentTargetId: "local:grokBot",
    deliveryType: "group", sendMode: "identity", senderAgentId: "example-bot", senderAgentName: "Example" };
  await sendAutomationSession(group, { ...envelope, messageContent: "Example(123) : hello" }, "group-delivery", async payload => {
    assert.equal(payload.cwd, undefined);
    assert.equal(payload.model, undefined);
    assert.equal(payload.prompt, "Example(123) : hello");
    assert.deepEqual(payload.grokBotDelivery, { deliveryType: "group", sendMode: "identity", senderAgentId: "example-bot" });
    return receipt("group-delivery");
  }, { model: "local-only" });
});

const botTarget: AgentDsBotDestination = { kind: "ds_bot", agentAdapter: "dsh", agentTargetId: "local:dsh", botScopeId: "scope-one", botId: "bot-one", botName: "Bot", dshBaseUrl: "http://127.0.0.1:1234" };
const botReceipt = (deliveryId: string, sessionId = "current-part") => ({ dsBot: { schemaVersion: 1, state: "accepted", botScopeId: "scope-one", botId: "bot-one", deliveryId, sessionId, requestId: deliveryId } });

test("DSBot delivery uses stable native destination with no ordinary Session prompt", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ds-bot-delivery-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, "original.json"), calls: Record<string, unknown>[] = [];
  const request = async (payload: Record<string, unknown>) => {
    calls.push(payload); assert.equal(payload.action, "ds_bot_deliver"); assert.equal(payload.threadId, undefined); assert.equal(payload.dshBaseUrl, "http://127.0.0.1:1234");
    assert.deepEqual(payload.dsBot, { botScopeId: "scope-one", botId: "bot-one" });
    return botReceipt("stable-tick");
  };
  await deliverSessionOnce(state, botTarget, envelope, "stable-tick", request);
  await deliverSessionOnce(state, botTarget, envelope, "stable-tick", request);
  assert.equal(calls.length, 1);
  await assert.rejects(deliverSessionOnce(state, botTarget, { ...envelope, messageContent: "changed task" }, "stable-tick", request), /refusing to redirect/);
  await assert.rejects(deliverSessionOnce(state, { ...botTarget, botScopeId: "copied-profile" }, envelope, "stable-tick", request), /refusing to redirect/);
});

test("DSBot unknown receipt never resends and reconciliation retains original message", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ds-bot-unknown-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, "original.json"), actions: unknown[] = [];
  const request = async (payload: Record<string, unknown>) => { actions.push(payload.action); throw new Error("uncertain transport"); };
  await assert.rejects(deliverSessionOnce(state, botTarget, envelope, "unknown", request), /uncertain/);
  await assert.rejects(deliverSessionOnce(state, botTarget, envelope, "unknown", request), /uncertain/);
  assert.deepEqual(actions, ["ds_bot_deliver", "ds_bot_reconcile", "ds_bot_reconcile"]);
  await deliverSessionOnce(state, botTarget, envelope, "unknown", async payload => { assert.equal(payload.action, "ds_bot_reconcile"); assert.equal(payload.prompt, envelope.messageContent); return botReceipt("unknown", "rebuilt-part"); });
});

test("remote DSBot transport never supplies a local target and wrong native receipts fail", async () => {
  const remoteTarget = { ...botTarget, agentTargetId: "peer:device:instance:dsh", dshBaseUrl: undefined, instanceBinding: { ownerDeviceId: "device", instanceId: "instance", agentId: "dsh" } };
  await sendAutomationSession(remoteTarget, envelope, "remote", async payload => { assert.equal(payload.agentTargetId, undefined); assert.equal(payload.dshBaseUrl, undefined); return botReceipt("remote"); }, { remote: true });
  await assert.rejects(sendAutomationSession(botTarget, envelope, "wrong", async () => ({ dsBot: { ...botReceipt("wrong").dsBot, botId: "another" } })), /no confirmed/);
});

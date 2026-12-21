import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StatementSync } from "node:sqlite";
import test from "node:test";
import type { AgentSendRequest, AgentSendResult } from "../agentSend.js";
import {
  agentSendReceiptPath,
  agentSendReceiptResponse,
  executeIdempotentAgentSend,
  findAgentSendTraces,
  readAgentSendReceipt
} from "./agentSendIdempotency.js";

test("receipt readback distinguishes expired execution without mutating or sending", t => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "send-readback-expired-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const dir = path.join(rootDir, "data", "agent-send-idempotency");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, createHash("sha256").update("expired-send").digest("hex") + ".json");
  const receipt = { version: 1, deliveryId: "expired-send", requestDigest: "a".repeat(64), state: "sending",
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), executionId: "example-execution",
    ownerHost: "example-other-host", ownerPid: 1, leaseExpiresAt: new Date(0).toISOString() };
  const bytes = JSON.stringify(receipt);
  fs.writeFileSync(file, bytes);
  const response = agentSendReceiptResponse(rootDir, receipt.deliveryId);
  assert.equal(response.statusCode, 409);
  assert.equal(response.body.idempotency.state, "uncertain");
  assert.equal(fs.readFileSync(file, "utf8"), bytes);
  const activeBytes = JSON.stringify({ ...receipt, leaseExpiresAt: new Date(Date.now() + 60_000).toISOString() });
  fs.writeFileSync(file, activeBytes);
  const activeResponse = agentSendReceiptResponse(rootDir, receipt.deliveryId);
  assert.equal(activeResponse.statusCode, 202);
  assert.equal(activeResponse.body.idempotency.state, "in_progress");
  assert.equal(fs.readFileSync(file, "utf8"), activeBytes);
});

test("agent send idempotency stores one result for one explicit send request", async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-agent-send-idempotency-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const request: AgentSendRequest = {
    deliveryId: "delivery-explicit-1",
    sender: { agentType: "codex", sessionId: "thread-explicit-1" },
    routeId: "route-main",
    channel: "napcat",
    params: { target: "group", groupId: "456", replyToMessageId: "" },
    payload: { type: "text", text: "hello" }
  };
  let count = 0;
  const deliver = async (): Promise<AgentSendResult> => {
    count += 1;
    return {
      ok: true,
      status: "sent",
      channel: "napcat",
      routeId: "route-main",
      target: { groupId: "456" },
      sentMessageId: "qq-1"
    };
  };

  const first = await executeIdempotentAgentSend(request, { rootDir, deliver });
  const duplicate = await executeIdempotentAgentSend(request, { rootDir, deliver });
  const conflict = await executeIdempotentAgentSend({
    ...request,
    sender: { agentType: "codex", sessionId: "thread-explicit-2" }
  }, { rootDir, deliver });
  assert.equal(first.statusCode, 202);
  assert.equal(duplicate.body.idempotency.duplicate, true);
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.body.idempotency.state, "conflict");
  assert.equal(count, 1);
  assert.equal(readAgentSendReceipt(rootDir, "delivery-explicit-1")?.result?.channel, "napcat");
  assert.equal(agentSendReceiptResponse(rootDir, "delivery-explicit-1").body.sentMessageId, "qq-1");
  assert.deepEqual(agentSendReceiptResponse(rootDir, "delivery-explicit-1").body.sender, {
    agentType: "codex",
    sessionId: "thread-explicit-1"
  });
  assert.deepEqual((await findAgentSendTraces(rootDir, {
    channel: "napcat",
    sentMessageId: "qq-1"
  })).map(item => ({ deliveryId: item.deliveryId, sender: item.result.sender })), [{
    deliveryId: "delivery-explicit-1",
    sender: { agentType: "codex", sessionId: "thread-explicit-1" }
  }]);
});

test("agent send receipt reports an absent delivery as missing", () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-agent-send-missing-"));
  try {
    const response = agentSendReceiptResponse(rootDir, "delivery-missing-1");
    assert.equal(response.statusCode, 404);
    assert.equal(response.body.idempotency.state, "missing");
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test("agent send retries once only after authoritative missing recovery", async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-agent-send-recovery-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  let sends = 0;
  const response = await executeIdempotentAgentSend({
    deliveryId: "delivery-recover-missing-1",
    sender: { agentType: "plan_agent", sessionId: "thread-recover-1" },
    routeId: "route-main",
    channel: "napcat",
    params: { target: "group", groupId: "456", replyToMessageId: "" },
    payload: { type: "text", text: "same payload" }
  }, {
    rootDir,
    deliver: async () => {
      sends += 1;
      if (sends === 1) throw new Error("Manager connection closed before receipt commit");
      return { ok: true, status: "sent", channel: "napcat", sentMessageId: "qq-recovered-1" };
    },
    recover: async () => ({ state: "retry" })
  });

  assert.equal(response.body.status, "sent");
  assert.equal(response.body.sentMessageId, "qq-recovered-1");
  assert.equal(sends, 2);
});

test("agent send keeps uncertain recovery terminal without replay", async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-agent-send-uncertain-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  let sends = 0;
  const response = await executeIdempotentAgentSend({
    deliveryId: "delivery-recover-uncertain-1",
    sender: { agentType: "plan_agent", sessionId: "thread-recover-2" },
    routeId: "route-main",
    channel: "napcat",
    params: { target: "group", groupId: "456", replyToMessageId: "" },
    payload: { type: "text", text: "same payload" }
  }, {
    rootDir,
    deliver: async () => {
      sends += 1;
      throw new Error("Manager connection closed after request dispatch");
    },
    recover: async () => ({ state: "uncertain", reason: "Outbox request exists without a terminal result." })
  });

  assert.equal(response.body.idempotency.state, "uncertain");
  assert.equal(sends, 1);
});

test("invalid send requests are rejected before an idempotency reservation is written", async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-agent-send-invalid-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const request: AgentSendRequest = {
    deliveryId: "delivery-invalid-1",
    sender: { agentType: "codex", sessionId: "thread-invalid-1" },
    routeId: "route-main",
    channel: "napcat",
    params: { target: "group" },
    payload: { type: "text", text: "hello" }
  };

  await assert.rejects(
    executeIdempotentAgentSend(request, {
      rootDir,
      deliver: async () => ({ ok: true, status: "sent", channel: "napcat" })
    }),
    /params\.groupId/
  );
  assert.equal(readAgentSendReceipt(rootDir, "delivery-invalid-1"), null);
});

test("message processing sends with different delivery ids coalesce identical concurrent content", async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-agent-send-content-dedupe-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const baseRequest: Omit<AgentSendRequest, "deliveryId" | "sender"> = {
    routeId: "route-main",
    channel: "napcat",
    params: { target: "group", groupId: "456", replyToMessageId: "source-message-1" },
    payload: { type: "text", text: "same progress update" }
  };
  let started!: () => void;
  const firstStarted = new Promise<void>(resolve => { started = resolve; });
  let releaseFirst!: () => void;
  const firstCanFinish = new Promise<void>(resolve => {
    releaseFirst = resolve;
  });
  let deliverCount = 0;
  const deliver = async (): Promise<AgentSendResult> => {
    deliverCount += 1;
    if (deliverCount === 1) {
      started();
      await firstCanFinish;
    }
    return {
      ok: true,
      status: "sent",
      channel: "napcat",
      routeId: "route-main",
      target: { target: "group", groupId: "456" },
      sentMessageId: `qq-${deliverCount}`
    };
  };

  const firstPromise = executeIdempotentAgentSend({
    ...baseRequest,
    deliveryId: "content-delivery-1",
    sender: { agentType: "message_processing", sessionId: "message-thread-1" }
  }, { rootDir, deliver });
  await firstStarted;
  const participants = [2, 3, 4].map(i => executeIdempotentAgentSend({
    ...baseRequest,
    deliveryId: `content-delivery-${i}`,
    sender: { agentType: "message_processing", sessionId: `message-thread-${i}` }
  }, { rootDir, deliver }));
  releaseFirst();

  const [first, ...others] = await Promise.all([firstPromise, ...participants]);
  assert.equal(deliverCount, 1);
  assert.equal(first.body.sentMessageId, "qq-1");
  for (const [i, other] of others.entries()) {
    assert.equal(other.statusCode, 202);
    assert.equal(other.body.sentMessageId, "qq-1");
    assert.equal(other.body.idempotency.duplicate, true);
    const receipt = readAgentSendReceipt(rootDir, `content-delivery-${i + 2}`);
    assert.equal(receipt?.result?.sentMessageId, "qq-1");
    assert.equal(receipt?.result?.sender?.sessionId, `message-thread-${i + 2}`);
  }
  assert.equal((await findAgentSendTraces(rootDir, { channel: "napcat", sentMessageId: "qq-1" })).length, 4);
  const late = await executeIdempotentAgentSend({ ...baseRequest, deliveryId: "later",
    sender: { agentType: "message_processing", sessionId: "message-thread-late" } }, { rootDir, deliver });
  assert.equal(late.statusCode, 409);
  assert.equal(deliverCount, 1);
});

test("concurrent message processing cannot resend an uncertain quoted delivery", async t => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-send-uncertain-quote-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  let calls = 0;
  const send = (deliveryId: string) => executeIdempotentAgentSend({
    deliveryId, sender: { agentType: "message_processing", sessionId: deliveryId },
    routeId: "route", channel: "napcat", params: { target: "group", groupId: "456", replyToMessageId: "source" },
    payload: { type: "text", text: "reply" }
  }, { rootDir, deliver: async () => { calls++; throw new Error("delivery timed out"); } });
  const [first, other] = await Promise.all([send("first"), send("other")]);
  assert.equal(first.body.idempotency.state, "uncertain");
  assert.equal(calls, 1);
  assert.equal(other.statusCode, 409);
  assert.equal(other.body.originalDeliveryId, "first");
  assert.equal(readAgentSendReceipt(rootDir, "other"), null);
});

test("a committed send remains indexed when authority is revoked before disclosure", async t => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-send-committed-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const request: AgentSendRequest = {
    deliveryId: "first", sender: { agentType: "codex", sessionId: "test" }, routeId: "route",
    channel: "napcat", params: { target: "group", groupId: "456", replyToMessageId: "source" },
    payload: { type: "text", text: "reply" }
  };
  const denial = new Error("revoked after commit");
  const requestAuthority = () => { if (readAgentSendReceipt(rootDir, "first")?.state === "completed") throw denial; };
  let calls = 0;
  const deliver = async (): Promise<AgentSendResult> => ({ ok: true, status: "sent", sentMessageId: "qq-" + ++calls });
  await assert.rejects(executeIdempotentAgentSend(request, { rootDir, deliver, requestAuthority }), error => error === denial);
  assert.equal(agentSendReceiptResponse(rootDir, "first").statusCode, 202);
  const traces = await findAgentSendTraces(rootDir, { channel: "napcat", sentMessageId: "qq-1" });
  assert.deepEqual(traces.map(row => row.deliveryId), ["first"]);
  const next = await executeIdempotentAgentSend({ ...request, deliveryId: "second" }, { rootDir, deliver });
  assert.equal(next.statusCode, 409);
  assert.equal(next.body.originalDeliveryId, "first");
  assert.equal(calls, 1);
});

test("index write failure preserves the committed send and rebuilds before another quoted reply", async t => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-send-index-retry-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  let failed = false;
  const run = StatementSync.prototype.run;
  t.mock.method(StatementSync.prototype, "run", function (this: StatementSync, ...args: Parameters<typeof run>) {
    if (!failed && this.sourceSQL.startsWith("INSERT OR REPLACE INTO receipts")) {
      failed = true;
      throw new Error("isolated index failure");
    }
    return Reflect.apply(run, this, args);
  });
  let calls = 0;
  const send = (deliveryId: string) => executeIdempotentAgentSend({
    deliveryId, sender: { agentType: "codex", sessionId: "test" },
    routeId: "route", channel: "napcat", params: { target: "group", groupId: "456", replyToMessageId: "source" },
    payload: { type: "text", text: "reply" }
  }, { rootDir, deliver: async () => ({ ok: true, status: "sent", sentMessageId: "qq-" + ++calls }) });
  assert.equal((await send("first")).statusCode, 202);
  assert.equal(failed, true);
  assert.equal(agentSendReceiptResponse(rootDir, "first").statusCode, 202);
  const next = await send("second");
  assert.equal(next.statusCode, 409);
  assert.equal(next.body.originalDeliveryId, "first");
  assert.equal(calls, 1);
});

test("message processing content dedupe keeps different quoted source messages separate", async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-agent-send-reply-dedupe-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  let deliverCount = 0;
  const send = (deliveryId: string, replyToMessageId: string) => executeIdempotentAgentSend({
    deliveryId,
    sender: { agentType: "message_processing", sessionId: `thread-${deliveryId}` },
    routeId: "route-main",
    channel: "napcat",
    params: { target: "group", groupId: "456", replyToMessageId },
    payload: { type: "text", text: "same clarification" }
  }, {
    rootDir,
    deliver: async () => ({
      ok: true,
      status: "sent",
      channel: "napcat",
      sentMessageId: `qq-${++deliverCount}`
    })
  });

  await send("reply-delivery-1", "source-message-1");
  await send("reply-delivery-2", "source-message-2");
  assert.equal(deliverCount, 2);
});

test("recent replies to the same quoted group message require an explicit follow-up", async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-agent-send-reply-target-dedupe-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  let deliverCount = 0;
  const deliver = async (): Promise<AgentSendResult> => ({
    ok: true,
    status: "sent",
    channel: "napcat",
    sentMessageId: `qq-${++deliverCount}`
  });

  const first = await executeIdempotentAgentSend({
    deliveryId: "reply-target-delivery-1",
    sender: { agentType: "message_processing", sessionId: "message-thread-1" },
    routeId: "route-main",
    channel: "napcat",
    params: { target: "group", groupId: "456", replyToMessageId: "source-message-1" },
    payload: { type: "text", text: "first correction" }
  }, { rootDir, deliver });
  const accidentalSecond = await executeIdempotentAgentSend({
    deliveryId: "reply-target-delivery-2",
    sender: { agentType: "primary_persona", sessionId: "primary-thread-1" },
    routeId: "route-main",
    channel: "napcat",
    params: { target: "group", groupId: "456", replyToMessageId: "source-message-1" },
    payload: { type: "text", text: "different wording for the same correction" }
  }, { rootDir, deliver });
  const intentionalFollowUp = await executeIdempotentAgentSend({
    deliveryId: "reply-target-delivery-3",
    sender: { agentType: "primary_persona", sessionId: "primary-thread-1" },
    routeId: "route-main",
    channel: "napcat",
    params: {
      target: "group",
      groupId: "456",
      replyToMessageId: "source-message-1",
      allowAdditionalReply: true
    },
    payload: { type: "text", text: "new evidence that intentionally follows the first reply" }
  }, { rootDir, deliver });

  assert.equal(first.statusCode, 202);
  assert.equal(accidentalSecond.statusCode, 409);
  assert.equal(accidentalSecond.body.idempotency.state, "conflict");
  assert.match(String(accidentalSecond.body.reason), /already received a recent reply/i);
  assert.equal(intentionalFollowUp.statusCode, 202);
  assert.equal(deliverCount, 2);
});

test("a recent persisted reply still blocks a paraphrase after Manager restart", async (t) => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-agent-send-reply-restart-dedupe-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const receiptDir = path.join(rootDir, "data", "agent-send-idempotency");
  fs.mkdirSync(receiptDir, { recursive: true });
  fs.writeFileSync(path.join(receiptDir, "persisted-reply.json"), JSON.stringify({
    version: 1,
    deliveryId: "reply-before-restart",
    requestDigest: "persisted-test-digest",
    state: "completed",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    result: {
      ok: true,
      status: "sent",
      channel: "napcat",
      routeId: "route-main",
      target: {
        target: "group",
        groupId: "456",
        replyToMessageId: "source-before-restart"
      },
      sentMessageId: "qq-before-restart"
    }
  }), "utf8");
  let deliverCount = 0;

  const response = await executeIdempotentAgentSend({
    deliveryId: "reply-after-restart",
    sender: { agentType: "primary_persona", sessionId: "primary-after-restart" },
    routeId: "route-main",
    channel: "napcat",
    params: { target: "group", groupId: "456", replyToMessageId: "source-before-restart" },
    payload: { type: "text", text: "the same answer with different wording" }
  }, {
    rootDir,
    deliver: async () => {
      deliverCount += 1;
      return { ok: true, status: "sent", channel: "napcat" };
    }
  });

  assert.equal(response.statusCode, 409);
  assert.match(String(response.body.reason), /already received a recent reply/i);
  assert.equal(deliverCount, 0);
});

test("QQ exact-ID replay wins over recent quotes in both a warm and a rebuilt index", async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "agent-send-replay-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const warm = path.join(base, "warm"), cold = path.join(base, "cold");
  const original: AgentSendRequest = {
    deliveryId: "reply-A", sender: { agentType: "codex", sessionId: "original" }, routeId: "main",
    channel: "napcat", params: { target: "group", groupId: "456", replyToMessageId: "source" },
    payload: { type: "text", text: "answer" }
  };
  let calls = 0;
  const deliver = async (): Promise<AgentSendResult> => ({ ok: true, status: "sent", sentMessageId: "qq-" + ++calls });
  assert.equal((await executeIdempotentAgentSend(original, { rootDir: warm, deliver })).statusCode, 202);
  const copy = agentSendReceiptPath(cold, "reply-A");
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.copyFileSync(agentSendReceiptPath(warm, "reply-A"), copy);
  for (const rootDir of [warm, cold]) {
    const send = (request: AgentSendRequest) => executeIdempotentAgentSend(request, { rootDir, deliver });
    const repeated = await send({ ...original, deliveryId: "reply-B" });
    assert.equal(repeated.statusCode, 409);
    assert.equal(repeated.body.idempotency.state, "conflict");
    assert.equal(repeated.body.originalDeliveryId, "reply-A");
    assert.equal(agentSendReceiptResponse(rootDir, repeated.body.originalDeliveryId!).body.sentMessageId, "qq-1");
    assert.equal(readAgentSendReceipt(rootDir, "reply-B"), null);
    const changed = await send({ ...original, sender: { agentType: "codex", sessionId: "other" } });
    assert.equal(changed.statusCode, 409);
    assert.equal(changed.body.idempotency.state, "conflict");
    const exact = await send(original);
    assert.equal(exact.statusCode, 202);
    assert.equal(exact.body.idempotency.duplicate, true);
    assert.deepEqual(exact.body.sender, original.sender);
    assert.equal(exact.body.sentMessageId, "qq-1");
    assert.equal((await findAgentSendTraces(rootDir, { channel: "napcat", sentMessageId: "qq-1" })).length, 1);
  }
  assert.equal(calls, 1);
});

test("concurrent ordinary QQ replies for the same source send once, unrelated quotes continue", async t => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-send-concurrent-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const sent: string[] = [];
  const send = (deliveryId: string, replyToMessageId: string) => executeIdempotentAgentSend({
    deliveryId, sender: { agentType: "codex", sessionId: deliveryId }, routeId: "main",
    channel: "napcat", params: { target: "group", groupId: "456", replyToMessageId },
    payload: { type: "text", text: "reply " + deliveryId }
  }, { rootDir, deliver: async () => {
    sent.push(deliveryId);
    if (deliveryId === "first") await barrier;
    return { ok: true, status: "sent", sentMessageId: deliveryId + "-qq" };
  } });
  const first = send("first", "source");
  const repeat = send("second", "source");
  try { assert.equal((await send("third", "other")).statusCode, 202); }
  finally { release(); }
  assert.equal((await first).statusCode, 202);
  const conflict = await repeat;
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.body.originalDeliveryId, "first");
  assert.deepEqual(sent.sort(), ["first", "third"]);
});

test("receipt index shares one asynchronous scan, keeps newest 100 and rereads only relevant files", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-send-index-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.dirname(agentSendReceiptPath(root, "fixture"));
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, "corrupt.json"), "invalid");
  for (let i = 0; i < 256; i++) {
    const updatedAt = new Date(1_700_000_000_000 + i).toISOString();
    fs.writeFileSync(path.join(directory, i + ".json"), JSON.stringify({
      deliveryId: "d-" + i, state: "completed", createdAt: updatedAt, updatedAt,
      result: { channel: "napcat", routeId: i % 2 ? "odd" : "even", sentMessageId: i === 0 ? "single" : "common" }
    }));
  }
  const originalRead = fs.promises.readFile;
  let reads = 0;
  t.mock.method(fs.promises, "readFile", (...args: Parameters<typeof originalRead>) => {
    if (String(args[0]).startsWith(directory)) reads++;
    return originalRead(...args);
  });
  const find = (sentMessageId: string, routeId?: string) => findAgentSendTraces(root, { channel: "napcat", sentMessageId, routeId });
  let yielded = false;
  setImmediate(() => { yielded = true; });
  const [one, other] = await Promise.all([find("single"), find("absent")]);
  assert.equal(yielded, true);
  assert.deepEqual(other, []);
  assert.equal(one[0].deliveryId, "d-0");
  assert.equal(reads, 258);
  reads = 0;
  assert.equal((await find("single", "even"))[0].deliveryId, "d-0");
  assert.equal(reads, 1);
  assert.deepEqual(await find("single", "odd"), []);
  assert.equal(reads, 1);
  const latest = await find("common");
  assert.equal(latest.length, 100);
  assert.equal(latest[0].deliveryId, "d-255");
  assert.equal(latest[99].deliveryId, "d-156");
  fs.writeFileSync(path.join(directory, "254.json"), "damaged");
  const filtered = await find("common", "even");
  assert.equal(filtered.length, 100);
  assert.equal(filtered[0].deliveryId, "d-252");
  assert.equal(filtered[99].deliveryId, "d-54");
});

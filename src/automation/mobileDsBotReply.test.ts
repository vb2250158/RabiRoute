import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { MobileDsBotTurns, prepareMobileDsBotReply, readMobileDsBotReplyCompletion, recordMobileDsBotAdmission,
  recordMobileDsBotCompletion, type MobileDsBotReply } from "./mobileDsBotReply.js";

const sessionId = "session-00000000-0000-4000-8000-000000000001";
const otherSessionId = "session-00000000-0000-4000-8000-000000000002";
const deliveryId = `automation-${"1".repeat(64)}`;

function fixture(t: TestContext): { root: string; input: MobileDsBotReply } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-mobile-dsbot-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    root,
    input: {
      deliveryId,
      replyDeliveryId: `reply-${deliveryId}`,
      source: { type: "message_adapter", messageAdapter: "rabilink", conversationType: "rabilink",
        conversationId: "device-phone-one", senderId: "rabi-phone-old_phone", routeId: "night",
        messageId: `rabilink-relay-chat-${"2".repeat(64)}` },
      target: { kind: "ds_bot", agentAdapter: "dsh", agentTargetId: "local:dsh", botScopeId: "scope",
        botId: "configured-bot", botName: "Night", dshBaseUrl: "http://127.0.0.1:4321" },
      lastReadMessageIndex: "read-original"
    }
  };
}

test("native admission preserves an immutable original phone and never adopts legacy replay", t => {
  const { root, input } = fixture(t);
  const data = { dsBot: { schemaVersion: 1, state: "accepted", sessionId, deliveryId,
    requestId: deliveryId, botScopeId: input.target.botScopeId, botId: input.target.botId } };
  prepareMobileDsBotReply(root, input, true);
  assert.equal(recordMobileDsBotAdmission(root, deliveryId, input.target.dshBaseUrl, data), undefined);
  prepareMobileDsBotReply(root, input, false);
  prepareMobileDsBotReply(root, { ...input, lastReadMessageIndex: "read-later" }, true);
  assert.throws(() => prepareMobileDsBotReply(root, { ...input, source: { ...input.source, senderId: "rabi-phone-other" } }, false), /changed/);
  assert.equal(recordMobileDsBotAdmission(root, deliveryId, "http://127.0.0.1:6789", data), undefined);
  assert.equal(recordMobileDsBotAdmission(root, deliveryId, input.target.dshBaseUrl,
    { dsBot: { ...data.dsBot, requestId: "a different request" } }), undefined);
  const admitted = recordMobileDsBotAdmission(root, deliveryId, input.target.dshBaseUrl, data);
  assert.equal(admitted?.reply.lastReadMessageIndex, "read-original");
  assert.equal(admitted?.sessionId, sessionId);
  assert.throws(() => recordMobileDsBotAdmission(root, deliveryId, input.target.dshBaseUrl,
    { dsBot: { ...data.dsBot, sessionId: otherSessionId } }), /session changed/);
});

test("a native terminal arriving before admission is delivered only after exact receipt matches", t => {
  const { root, input } = fixture(t);
  prepareMobileDsBotReply(root, input, false);
  assert.equal(recordMobileDsBotCompletion(root, deliveryId, otherSessionId, "different session", () => true), undefined);
  assert.equal(recordMobileDsBotCompletion(root, deliveryId, sessionId, "wrong Route", () => false), undefined);
  assert.equal(recordMobileDsBotCompletion(root, deliveryId, sessionId, "original answer", () => true), undefined);
  const data = { dsBot: { schemaVersion: 1, state: "accepted", sessionId, deliveryId,
    requestId: deliveryId, botScopeId: input.target.botScopeId, botId: input.target.botId } };
  const admitted = recordMobileDsBotAdmission(root, deliveryId, input.target.dshBaseUrl, data)!;
  assert.equal(readMobileDsBotReplyCompletion(root, admitted)?.text, "original answer");
  assert.equal(recordMobileDsBotCompletion(root, deliveryId, sessionId, "duplicate end", () => true)?.text, "original answer");
});

function observe() {
  const changes: string[][] = [];
  const tracker = new MobileDsBotTurns({
    started: turn => changes.push(["working", turn]),
    stopped: (turn, delivery, text) => changes.push(["idle", turn, delivery ?? "", text ?? ""])
  });
  let seq = 0;
  const feed = (type: string, data: unknown, surfaceOp?: "append") =>
    tracker.observe({ type, data, surfaceOp, seq: ++seq });
  return { changes, feed };
}

function answer(turn: number, text: string) {
  return { turn, message: { content: [{ type: "reasoning", text: "private reasoning" }, { type: "text", text }] } };
}

test("only the committed assistant text at native turn/end returns to the original phone", () => {
  const { changes, feed } = observe();
  feed("turn/start", { turn: 63 });
  feed("user/message", { source: { kind: "user", rpcId: deliveryId } }, "append");
  feed("assistant/message", answer(63, "preliminary"), "append");
  feed("user/message", { source: { kind: "dsh-rabiroute-agent" } }, "append");
  feed("assistant/message", answer(63, "final"), "append");
  assert.deepEqual(changes, [["working", "63"]]);
  feed("turn/end", { turn: 63, reason: { kind: "completed" } });
  assert.deepEqual(changes, [["working", "63"], ["idle", "63", deliveryId, "final"]]);
});

for (const reason of ["completed", "aborted", "error"]) {
  test(`native ${reason} with ${reason === "completed" ? "a later desktop steer" : "no Stop hook"} clears activity without sending`, () => {
    const { changes, feed } = observe();
    feed("turn/start", { turn: 4 });
    feed("user/message", { source: { kind: "user", rpcId: deliveryId } }, "append");
    if (reason === "completed") feed("user/message", { source: { kind: "user", rpcId: "desktop-steer" } }, "append");
    feed("assistant/message", answer(4, "mixed or interrupted"), "append");
    feed("turn/end", { turn: 4, reason: { kind: reason } });
    assert.deepEqual(changes, [["working", "4"], ["idle", "4", "", ""]]);
  });
}

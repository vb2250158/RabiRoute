import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { conversationKey, parseDirectMessage, sendBusinessText, sourceConversation, verifyBusinessIdentity, verifySignature } from "./protocol.js";

const identity = { appId: "partner_123", businessId: "_business" };
const direct = { client_key: identity.appId, event: "im_receive_msg", user_openid: identity.businessId, create_time: 1797193530 };
const content = {
  from_user: { id: "visitor-id", role: "personal_account" }, to_user: { id: identity.businessId, role: "business_account" },
  conversation_id: "conversation+/id=", message_id: "msg-1", timestamp: 1797193530999, type: "text",
  text: { body: "你好，企业号" }
};

test("Business webhook signature uses timestamp and exact byte payload", () => {
  const raw = Buffer.from(JSON.stringify({ ...direct, content: JSON.stringify(content) }), "utf8");
  const time = 1797193530;
  const signed = createHmac("sha256", "fixture-secret").update(time + ".").update(raw).digest("hex");
  const signature = `t=${time},s=${signed}`;
  assert.equal(verifySignature(raw, signature, "fixture-secret", time * 1000), true);
  assert.equal(verifySignature(raw, signature, "fixture-secret", (time + 301) * 1000), false);
  assert.equal(verifySignature(Buffer.concat([raw, Buffer.from(" ")]), signature, "fixture-secret", time * 1000), false);
  assert.equal(verifySignature(raw, signature + ",s=" + signed, "fixture-secret", time * 1000), false);
});

test("document-shaped inbound fixture accepts only verified app, account and incoming body", () => {
  const envelope = { ...direct, content: JSON.stringify(content) };
  assert.deepEqual(parseDirectMessage(envelope, identity), {
    id: "msg-1", senderId: "visitor-id", conversationId: "conversation+/id=",
    text: "你好，企业号", time: 1797193530, kind: "text"
  });
  for (const event of [
    { ...envelope, event: "im_receive_msg_eu" },
    { ...envelope, event: "im_send_msg" },
    { ...envelope, client_key: "another_app" },
    { ...envelope, user_openid: "another_business" },
    { ...envelope, content: JSON.stringify({ ...content, to_user: { id: "another_business", role: "business_account" } }) },
    { ...envelope, content: JSON.stringify({ ...content, type: "text", text: { body: "" } }) },
    { ...envelope, content: {} }
  ]) assert.equal(parseDirectMessage(event, identity), undefined);
});

test("conversation keys preserve opaque platform IDs and reject noncanonical re-encoding", () => {
  const key = conversationKey(identity.businessId, content.conversation_id);
  assert.deepEqual(sourceConversation(key), { businessId: identity.businessId, conversationId: content.conversation_id });
  assert.equal(sourceConversation(key + "="), undefined);
  assert.equal(sourceConversation("ttb:bad:separator:extra"), undefined);
});

test("business authorization and reply use the same scoped account with real native receipt requirements", async () => {
  const request: typeof globalThis.fetch = async (url, input) => {
    assert.equal(String(url), "https://business-api.tiktok.com/open_api/v1.3/business/message/conversation/list/?business_id=_business");
    assert.equal(new Headers(input?.headers).get("access-token"), "fixture-token");
    return Response.json({ code: 0, data: { conversations: [] } });
  };
  await verifyBusinessIdentity("fixture-token", identity.businessId, { fetch: request });
  await assert.rejects(verifyBusinessIdentity("fixture-token", identity.businessId, {
    fetch: async () => Response.json({ code: 40001 })
  }), /40001/);
  const credential = { ...identity, accessToken: "fixture-token" };
  const answer: typeof globalThis.fetch = async (url, input) => {
    assert.equal(String(url), "https://business-api.tiktok.com/open_api/v1.3/business/message/send/");
    assert.deepEqual(JSON.parse(String(input?.body)), {
      business_id: identity.businessId, recipient_type: "CONVERSATION", recipient: content.conversation_id,
      message_type: "TEXT", text: { body: "reply" }
    });
    return Response.json({ code: 0, data: { message: { message_id: "message-out" } } });
  };
  assert.equal(await sendBusinessText(credential, content.conversation_id, "reply", { fetch: answer }), "message-out");
  let attempts = 0;
  await assert.rejects(sendBusinessText(credential, content.conversation_id, "reply", {
    fetch: async () => { attempts++; throw new Error("network disconnected"); }
  }), /待确认/);
  assert.equal(attempts, 1);
  await assert.rejects(sendBusinessText(credential, content.conversation_id, "reply", {
    fetch: async () => Response.json({ code: 0, data: {} })
  }), /真实消息 ID/);
});

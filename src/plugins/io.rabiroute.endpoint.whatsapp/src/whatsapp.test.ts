import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import type { MessageEndpointVariantSendInput } from "@rabiroute/plugin-sdk";
import {
  assertWhatsappEndpoint,
  createWhatsappDedupe,
  isSelfWhatsappMessage,
  normalizeWhatsappError,
  parseWhatsappPayload,
  sendWhatsappMessage,
  setWhatsappFetch,
  textFromWhatsappMessage,
  verifyWhatsappChallenge,
  verifyWhatsappSignature,
  type WhatsappEndpoint
} from "./whatsapp.js";
import { sendWhatsappTextVariant, whatsappTextVariant } from "./whatsappVariant.js";

function signatureFor(body: string, secret = "test-app-secret"): string {
  return `sha256=${createHmac("sha256", secret).update(Buffer.from(body, "utf8")).digest("hex")}`;
}

test("assertWhatsappEndpoint names the missing credential field", () => {
  assert.throws(() => assertWhatsappEndpoint({}), /whatsappPhoneNumberId/);
  assert.throws(() => assertWhatsappEndpoint({ phoneNumberId: "123" }), /whatsappAccessToken/);
  assert.doesNotThrow(() => assertWhatsappEndpoint({ phoneNumberId: "123", accessToken: "token" }));
});

test("textFromWhatsappMessage normalizes text, media placeholders and reply buttons", () => {
  assert.equal(textFromWhatsappMessage({ type: "text", text: { body: "你好" } }), "你好");
  assert.equal(textFromWhatsappMessage({ type: "image", image: { id: "media-1" } }), "[image]");
  assert.equal(textFromWhatsappMessage({ type: "audio", audio: { id: "media-2" } }), "[voice]");
  assert.equal(textFromWhatsappMessage({ type: "video" }), "[video]");
  assert.equal(textFromWhatsappMessage({ type: "document" }), "[file]");
  assert.equal(textFromWhatsappMessage({ type: "sticker" }), "[sticker]");
  assert.equal(textFromWhatsappMessage({ type: "location", location: { latitude: 1 } }), "[location]");
  assert.equal(textFromWhatsappMessage({ type: "button", button: { text: "确认", payload: "yes" } }), "确认");
  assert.equal(textFromWhatsappMessage({ type: "interactive", interactive: { button_reply: { title: "改天" } } }), "改天");
  assert.equal(textFromWhatsappMessage({ type: "interactive", interactive: { list_reply: { title: "第一项" } } }), "第一项");
  assert.equal(textFromWhatsappMessage({ type: "unknown_kind" }), "[unknown_kind]");
  assert.equal(textFromWhatsappMessage({}), "");
  assert.equal(textFromWhatsappMessage(undefined), "");
});

test("normalizeWhatsappError keeps Error, string and coded object diagnostics", () => {
  assert.equal(normalizeWhatsappError(new Error("boom")), "boom");
  assert.equal(normalizeWhatsappError("plain failure"), "plain failure");
  assert.equal(normalizeWhatsappError({ code: 131026, message: "Receiver is not available" }), "131026: Receiver is not available");
  assert.equal(normalizeWhatsappError({ error: { code: 190, message: "Invalid OAuth access token." } }), "190: Invalid OAuth access token.");
  assert.equal(normalizeWhatsappError(42), "42");
});

test("parseWhatsappPayload maps private messages, contacts and statuses", () => {
  const payload = {
    object: "whatsapp_business_account",
    entry: [{
      id: "waba-1",
      changes: [{
        field: "messages",
        value: {
          messaging_product: "whatsapp",
          metadata: { display_phone_number: "15550001111", phone_number_id: "1001" },
          contacts: [{ profile: { name: "小明" }, wa_id: "8613800000000" }],
          messages: [{
            from: "8613800000000",
            id: "wamid.TEXT",
            timestamp: "1710000000",
            type: "text",
            text: { body: "在吗" }
          }, {
            from: "8613800000000",
            id: "wamid.IMAGE",
            timestamp: "1710000001",
            type: "image",
            image: { id: "media-9" }
          }],
          statuses: [{ id: "wamid.TEXT", status: "read" }]
        }
      }]
    }]
  };
  const parsed = parseWhatsappPayload(payload);
  assert.equal(parsed.ignoredStatuses, 1);
  assert.equal(parsed.ignoredMessages, 0);
  assert.equal(parsed.messages.length, 2);
  const [first, second] = parsed.messages;
  assert.deepEqual(
    {
      messageId: first.messageId,
      from: first.from,
      timestamp: first.timestamp,
      messageType: first.messageType,
      text: first.text,
      senderName: first.senderName,
      phoneNumberId: first.phoneNumberId,
      conversationId: first.conversationId
    },
    {
      messageId: "wamid.TEXT",
      from: "8613800000000",
      timestamp: 1710000000,
      messageType: "text",
      text: "在吗",
      senderName: "小明",
      phoneNumberId: "1001",
      conversationId: "wa:8613800000000"
    }
  );
  assert.equal(second.text, "[image]");
  assert.equal(first.groupId, undefined);
});

test("parseWhatsappPayload uses group key and reply context when present", () => {
  const parsed = parseWhatsappPayload({
    entry: [{ changes: [{ value: {
      metadata: { phone_number_id: "1001" },
      contacts: [{ profile: { name: "群成员" } }],
      messages: [{
        from: "8613800000000",
        id: "wamid.GROUP",
        timestamp: "1710000002",
        type: "text",
        text: { body: "收到" },
        context: { id: "wamid.QUOTED", group_id: "120363000000000000" }
      }]
    } }] }]
  });
  assert.equal(parsed.messages.length, 1);
  assert.equal(parsed.messages[0].conversationId, "group:120363000000000000");
  assert.equal(parsed.messages[0].groupId, "120363000000000000");
  assert.equal(parsed.messages[0].repliedMessageId, "wamid.QUOTED");
});

test("parseWhatsappPayload ignores malformed entries and empty payloads", () => {
  const parsed = parseWhatsappPayload({
    entry: [
      { changes: [{ value: { messages: [{ type: "text", text: { body: "缺少 id" } }] } }] },
      { changes: [] },
      null
    ]
  });
  assert.equal(parsed.messages.length, 0);
  assert.equal(parsed.ignoredMessages, 1);
  assert.deepEqual(parseWhatsappPayload(undefined), { messages: [], ignoredStatuses: 0, ignoredMessages: 0 });
  assert.deepEqual(parseWhatsappPayload({}), { messages: [], ignoredStatuses: 0, ignoredMessages: 0 });
});

test("verifyWhatsappSignature accepts only the matching HMAC of the raw body", () => {
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
  const header = signatureFor(body);
  assert.equal(verifyWhatsappSignature(Buffer.from(body, "utf8"), header, "test-app-secret"), true);
  assert.equal(verifyWhatsappSignature(body, header.toUpperCase().replace("SHA256=", "sha256="), "test-app-secret"), true);
  assert.equal(verifyWhatsappSignature(body, header, "another-secret"), false);
  assert.equal(verifyWhatsappSignature(`${body} `, header, "test-app-secret"), false);
  assert.equal(verifyWhatsappSignature(body, "sha256=deadbeef", "test-app-secret"), false);
  assert.equal(verifyWhatsappSignature(body, undefined, "test-app-secret"), false);
  assert.equal(verifyWhatsappSignature(body, header, ""), false);
});

test("verifyWhatsappChallenge requires subscribe mode and the configured token", () => {
  assert.deepEqual(
    verifyWhatsappChallenge({ mode: "subscribe", token: "verify-me", challenge: "12345" }, "verify-me"),
    { ok: true, challenge: "12345" }
  );
  assert.deepEqual(verifyWhatsappChallenge({ mode: "subscribe", token: "wrong", challenge: "1" }, "verify-me"), { ok: false });
  assert.deepEqual(verifyWhatsappChallenge({ mode: "subscribe", token: "", challenge: "1" }, ""), { ok: false });
  assert.deepEqual(verifyWhatsappChallenge({ mode: "unsubscribe", token: "verify-me", challenge: "1" }, "verify-me"), { ok: false });
  assert.deepEqual(verifyWhatsappChallenge({ mode: "subscribe", token: "verify-me" }, "verify-me"), { ok: false });
});

test("isSelfWhatsappMessage treats the business number as the endpoint itself", () => {
  assert.equal(isSelfWhatsappMessage("1001", "1001"), true);
  assert.equal(isSelfWhatsappMessage("8613800000000", "1001"), false);
  assert.equal(isSelfWhatsappMessage("", "1001"), false);
});

test("createWhatsappDedupe admits each platform message id once and bounds memory", () => {
  const dedupe = createWhatsappDedupe(2);
  assert.equal(dedupe.admit("wamid.A"), true);
  assert.equal(dedupe.admit("wamid.A"), false);
  assert.equal(dedupe.admit("wamid.B"), true);
  assert.equal(dedupe.admit("wamid.C"), true);
  assert.equal(dedupe.size(), 2);
  // 最旧的 A 被淘汰，重投递时重新入站；上限保证长期运行不会无界增长。
  assert.equal(dedupe.admit("wamid.A"), true);
  assert.equal(dedupe.admit(""), false);
});

test("sendWhatsappMessage posts the fixed Cloud API text envelope", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  setWhatsappFetch((async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify({ messaging_product: "whatsapp", messages: [{ id: "wamid.OUT" }] }), { status: 200 });
  }) as typeof globalThis.fetch);
  try {
    const result = await sendWhatsappMessage(
      { phoneNumberId: "1001", accessToken: "eaab-token", graphBaseUrl: "https://graph.facebook.com/v21.0/" },
      { to: "8613800000000", text: "你好" }
    );
    assert.equal(result.messageId, "wamid.OUT");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://graph.facebook.com/v21.0/1001/messages");
    assert.equal(calls[0].init.method, "POST");
    const headers = new Headers(calls[0].init.headers);
    assert.equal(headers.get("authorization"), "Bearer eaab-token");
    assert.equal(headers.get("content-type"), "application/json");
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
      messaging_product: "whatsapp",
      to: "8613800000000",
      type: "text",
      text: { body: "你好" }
    });
  } finally {
    setWhatsappFetch(undefined);
  }
});

test("sendWhatsappMessage fails closed on rejection, empty text and missing message id", async () => {
  setWhatsappFetch((async () => new Response(JSON.stringify({ error: { code: 131026, message: "Receiver is not available" } }), { status: 400 })) as typeof globalThis.fetch);
  try {
    await assert.rejects(
      () => sendWhatsappMessage({ phoneNumberId: "1001", accessToken: "token" }, { to: "8613800000000", text: "hi" }),
      /HTTP 400.*Receiver is not available/
    );
    await assert.rejects(
      () => sendWhatsappMessage({ phoneNumberId: "1001", accessToken: "token" }, { to: "8613800000000", text: "   " }),
      /message text/i
    );
    await assert.rejects(
      () => sendWhatsappMessage({ phoneNumberId: "", accessToken: "" }, { to: "8613800000000", text: "hi" }),
      /whatsappPhoneNumberId/
    );
  } finally {
    setWhatsappFetch(undefined);
  }

  setWhatsappFetch((async () => new Response(JSON.stringify({ messages: [] }), { status: 200 })) as typeof globalThis.fetch);
  try {
    await assert.rejects(
      () => sendWhatsappMessage({ phoneNumberId: "1001", accessToken: "token" }, { to: "8613800000000", text: "hi" }),
      /no message id/i
    );
  } finally {
    setWhatsappFetch(undefined);
  }
});

function variantInput(overrides: { target?: Record<string, unknown>; data?: Record<string, unknown> } = {}): MessageEndpointVariantSendInput {
  return {
    deliveryId: "delivery-1",
    gatewayId: "gateway-1",
    routeId: "route-1",
    sourceDataDirs: [],
    target: { target: "private", conversationId: "wa:8613800000000" },
    data: { text: "你好" },
    ...overrides
  };
}

test("sendWhatsappTextVariant rejects a missing conversation id or text before sending", async () => {
  let calls = 0;
  const send = async () => { calls += 1; return { messageId: "wamid.UNUSED" }; };
  await assert.rejects(
    () => sendWhatsappTextVariant(variantInput({ target: { target: "private" } }), { send }),
    /conversation id/i
  );
  await assert.rejects(
    () => sendWhatsappTextVariant(variantInput({ data: { text: "   " } }), { send }),
    /message text/i
  );
  assert.equal(calls, 0);
});

test("sendWhatsappTextVariant sends the declared text form and returns the platform message id", async () => {
  const endpoint: WhatsappEndpoint = { phoneNumberId: "1001", accessToken: "eaab-token", graphBaseUrl: "https://graph.facebook.com/v21.0" };
  const sent: Array<{ endpoint: WhatsappEndpoint; params: { to: string; text: string } }> = [];
  const result = await sendWhatsappTextVariant(variantInput(), {
    endpoint,
    send: async (target, params) => { sent.push({ endpoint: target, params }); return { messageId: "wamid.OUT" }; }
  });
  assert.equal(result.messageId, "wamid.OUT");
  assert.equal(result.conversationKey, "wa:8613800000000");
  assert.deepEqual(sent[0].endpoint, endpoint);
  // wa: 前缀只是本端会话键，Cloud API 的 to 必须是裸号码。
  assert.deepEqual(sent[0].params, { to: "8613800000000", text: "你好" });
  assert.equal(whatsappTextVariant.type, "whatsapp.text");
  assert.equal(whatsappTextVariant.operation, "sendWhatsappTextVariant");
  assert.equal(whatsappTextVariant.readText({ text: "你好" }), "你好");
});

test("sendWhatsappTextVariant refuses group conversation keys for Cloud API text", async () => {
  await assert.rejects(
    () => sendWhatsappTextVariant(
      variantInput({ target: { target: "group", conversationId: "group:120363000000000000" } }),
      { send: async () => ({ messageId: "wamid.UNUSED" }) }
    ),
    /group id/i
  );
});

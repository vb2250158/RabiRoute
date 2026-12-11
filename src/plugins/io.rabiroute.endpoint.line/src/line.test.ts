import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import type { MessageEndpointVariantSendInput } from "@rabiroute/plugin-sdk";
import {
  assertLineEndpoint,
  createLineDedupe,
  isSelfLineMessage,
  normalizeLineError,
  parseLineEvents,
  sendLineMessage,
  sessionKeyFromLineSource,
  setLineFetch,
  textFromLineMessage,
  verifyLineSignature,
  type LineEndpoint
} from "./line.js";
import {
  lineTextVariant,
  recipientFromLineConversation,
  sendLineTextVariant
} from "./lineVariant.js";

function signatureFor(body: string, secret = "test-channel-secret"): string {
  return createHmac("sha256", secret).update(Buffer.from(body, "utf8")).digest("base64");
}

test("assertLineEndpoint names the missing credential field", () => {
  assert.throws(() => assertLineEndpoint({}), /lineChannelAccessToken/);
  assert.throws(() => assertLineEndpoint({ channelAccessToken: "token" }), /lineChannelSecret/);
  assert.throws(() => assertLineEndpoint({ channelAccessToken: "  ", channelSecret: "secret" }), /lineChannelAccessToken/);
  assert.doesNotThrow(() => assertLineEndpoint({ channelAccessToken: "token", channelSecret: "secret" }));
});

test("textFromLineMessage normalizes text, media placeholders and structured messages", () => {
  assert.equal(textFromLineMessage({ type: "text", id: "1", text: "你好" }), "你好");
  assert.equal(textFromLineMessage({ type: "image", id: "2" }), "[image]");
  assert.equal(textFromLineMessage({ type: "audio", id: "3" }), "[voice]");
  assert.equal(textFromLineMessage({ type: "video" }), "[video]");
  assert.equal(textFromLineMessage({ type: "file", fileName: "报告.pdf" }), "[file] 报告.pdf");
  assert.equal(textFromLineMessage({ type: "file" }), "[file]");
  assert.equal(textFromLineMessage({ type: "sticker", packageId: "1", stickerId: "2" }), "[sticker]");
  assert.equal(textFromLineMessage({ type: "location", title: "东京站" }), "[location] 东京站");
  assert.equal(textFromLineMessage({ type: "location" }), "[location]");
  assert.equal(textFromLineMessage({ type: "unknown_kind" }), "[unknown_kind]");
  assert.equal(textFromLineMessage({ type: "text" }), "");
  assert.equal(textFromLineMessage({}), "");
  assert.equal(textFromLineMessage(undefined), "");
});

test("sessionKeyFromLineSource maps user, group and room sources", () => {
  assert.equal(sessionKeyFromLineSource({ type: "user", userId: "U1" }), "dm:U1");
  assert.equal(sessionKeyFromLineSource({ type: "group", groupId: "C1", userId: "U1" }), "group:C1");
  assert.equal(sessionKeyFromLineSource({ type: "room", roomId: "R1", userId: "U1" }), "room:R1");
  // 缺少 ID 或来源类型未知时无法稳定定位会话。
  assert.equal(sessionKeyFromLineSource({ type: "group" }), "");
  assert.equal(sessionKeyFromLineSource({ type: "user" }), "");
  assert.equal(sessionKeyFromLineSource({ type: "channel" }), "");
  assert.equal(sessionKeyFromLineSource(undefined), "");
});

test("verifyLineSignature accepts only the matching base64 HMAC of the raw body", () => {
  const body = JSON.stringify({ destination: "U0", events: [] });
  const header = signatureFor(body);
  assert.equal(verifyLineSignature(Buffer.from(body, "utf8"), header, "test-channel-secret"), true);
  assert.equal(verifyLineSignature(body, header, "test-channel-secret"), true);
  assert.equal(verifyLineSignature(body, header, "another-secret"), false);
  assert.equal(verifyLineSignature(`${body} `, header, "test-channel-secret"), false);
  assert.equal(verifyLineSignature(body, undefined, "test-channel-secret"), false);
  assert.equal(verifyLineSignature(body, "", "test-channel-secret"), false);
  assert.equal(verifyLineSignature(body, header, ""), false);
  // 形状不符的头部在解码前就被拒绝，不会进入常量时间比较。
  assert.equal(verifyLineSignature(body, "deadbeef", "test-channel-secret"), false);
  assert.equal(verifyLineSignature(body, header.replace(/=+$/, ""), "test-channel-secret"), false);
  // 十六进制口径的签名不是 LINE 的协议形状。
  assert.equal(verifyLineSignature(body, Buffer.from(header, "base64").toString("hex"), "test-channel-secret"), false);
});

test("parseLineEvents keeps message events, reply tokens and session keys", () => {
  const payload = {
    destination: "Ubot000000000000000000000000000",
    events: [
      {
        type: "message",
        mode: "active",
        timestamp: 1710000000000,
        webhookEventId: "01H",
        replyToken: "reply-token-1",
        source: { type: "user", userId: "U111" },
        message: { type: "text", id: "111", text: "在吗" }
      },
      {
        type: "message",
        timestamp: 1710000001,
        replyToken: "reply-token-2",
        source: { type: "group", groupId: "C222", userId: "U333" },
        message: { type: "image", id: "222" }
      },
      {
        type: "message",
        timestamp: 1710000002,
        source: { type: "room", roomId: "R444", userId: "U555" },
        message: { type: "audio", id: "333" }
      },
      { type: "follow", timestamp: 1710000003, source: { type: "user", userId: "U111" } },
      { type: "unfollow", timestamp: 1710000004, source: { type: "user", userId: "U111" } }
    ]
  };
  const parsed = parseLineEvents(payload, "", 1710000005000);
  assert.equal(parsed.ignoredEvents, 2);
  assert.equal(parsed.ignoredMessages, 0);
  assert.equal(parsed.messages.length, 3);
  const [direct, group, room] = parsed.messages;
  assert.deepEqual(
    {
      messageId: direct.messageId,
      destination: direct.destination,
      timestamp: direct.timestamp,
      messageType: direct.messageType,
      text: direct.text,
      sessionKey: direct.sessionKey,
      sourceType: direct.sourceType,
      userId: direct.userId,
      replyToken: direct.replyToken,
      webhookEventId: direct.webhookEventId,
      isSelf: direct.isSelf
    },
    {
      messageId: "111",
      destination: "Ubot000000000000000000000000000",
      timestamp: 1710000000,
      messageType: "text",
      text: "在吗",
      sessionKey: "dm:U111",
      sourceType: "user",
      userId: "U111",
      replyToken: "reply-token-1",
      webhookEventId: "01H",
      isSelf: false
    }
  );
  // replyToken 只随 raw 保留，方便排障时复现一次性回复。
  assert.equal(direct.raw.replyToken, "reply-token-1");
  assert.equal(group.sessionKey, "group:C222");
  assert.equal(group.groupId, "C222");
  assert.equal(group.userId, "U333");
  assert.equal(group.text, "[image]");
  assert.equal(room.sessionKey, "room:R444");
  assert.equal(room.roomId, "R444");
  assert.equal(room.text, "[voice]");
  assert.equal(room.userId, "U555");
});

test("parseLineEvents marks the bot's own userId as self and defaults the timestamp", () => {
  const parsed = parseLineEvents({
    destination: "Ubot",
    events: [{
      type: "message",
      source: { type: "user", userId: "Ubot" },
      message: { type: "text", id: "900", text: "自己发的" }
    }]
  }, "Ubot", 1710000009000);
  assert.equal(parsed.messages.length, 1);
  assert.equal(parsed.messages[0].isSelf, true);
  assert.equal(parsed.messages[0].timestamp, 1710000009);
});

test("parseLineEvents ignores malformed events and empty payloads", () => {
  const parsed = parseLineEvents({
    events: [
      { type: "message", source: { type: "user", userId: "U1" }, message: { type: "text", text: "缺少 id" } },
      { type: "message", source: {}, message: { type: "text", id: "1", text: "缺少来源" } },
      { type: "message", message: { type: "text", id: "2", text: "缺少 source" } },
      null
    ]
  });
  assert.equal(parsed.messages.length, 0);
  assert.equal(parsed.ignoredMessages, 3);
  assert.equal(parsed.ignoredEvents, 1);
  assert.deepEqual(parseLineEvents(undefined), { messages: [], ignoredEvents: 0, ignoredMessages: 0 });
  assert.deepEqual(parseLineEvents({}), { messages: [], ignoredEvents: 0, ignoredMessages: 0 });
});

test("normalizeLineError keeps Error, string and coded object diagnostics", () => {
  assert.equal(normalizeLineError(new Error("boom")), "boom");
  assert.equal(normalizeLineError(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })), "ETIMEDOUT: timeout");
  assert.equal(normalizeLineError("plain failure"), "plain failure");
  assert.equal(normalizeLineError({ message: "The request body has 1 error(s)" }), "The request body has 1 error(s)");
  assert.equal(
    normalizeLineError({ status: 400, message: "Bad Request", details: [{ message: "messages[0].text is empty" }] }),
    "400: Bad Request"
  );
  assert.equal(normalizeLineError({ details: [{ message: "messages[0].text is empty" }] }), "messages[0].text is empty");
  assert.equal(normalizeLineError(42), "42");
});

test("isSelfLineMessage treats the configured bot userId as the endpoint itself", () => {
  assert.equal(isSelfLineMessage("Ubot", "Ubot"), true);
  assert.equal(isSelfLineMessage("U111", "Ubot"), false);
  assert.equal(isSelfLineMessage("", "Ubot"), false);
  assert.equal(isSelfLineMessage("U111", ""), false);
});

test("createLineDedupe admits each platform message id once and bounds memory", () => {
  const dedupe = createLineDedupe(2);
  assert.equal(dedupe.admit("111"), true);
  assert.equal(dedupe.admit("111"), false);
  assert.equal(dedupe.admit("222"), true);
  assert.equal(dedupe.admit("333"), true);
  assert.equal(dedupe.size(), 2);
  // 最旧的 111 被淘汰，重投递时重新入站；上限保证长期运行不会无界增长。
  assert.equal(dedupe.admit("111"), true);
  assert.equal(dedupe.admit(""), false);
  dedupe.clear();
  assert.equal(dedupe.size(), 0);
});

test("sendLineMessage posts the fixed push text envelope", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  setLineFetch((async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response("{}", { status: 200 });
  }) as typeof globalThis.fetch);
  try {
    const result = await sendLineMessage(
      { channelAccessToken: "channel-token", channelSecret: "channel-secret", apiBaseUrl: "https://api.line.me/" },
      { to: "U111", text: "你好" }
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://api.line.me/v2/bot/message/push");
    assert.equal(calls[0].init.method, "POST");
    const headers = new Headers(calls[0].init.headers);
    assert.equal(headers.get("authorization"), "Bearer channel-token");
    assert.equal(headers.get("content-type"), "application/json");
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
      to: "U111",
      messages: [{ type: "text", text: "你好" }]
    });
    assert.equal(result.generatedMessageId, true);
    assert.match(result.messageId, /^line-[0-9a-f-]{36}$/);
  } finally {
    setLineFetch(undefined);
  }
});

test("sendLineMessage prefers a platform message id when a proxy returns one", async () => {
  setLineFetch((async () => new Response(JSON.stringify({ messageId: "platform-123" }), { status: 200 })) as typeof globalThis.fetch);
  try {
    const result = await sendLineMessage({ channelAccessToken: "t", channelSecret: "s" }, { to: "U111", text: "hi" });
    assert.equal(result.messageId, "platform-123");
    assert.equal(result.generatedMessageId, false);
  } finally {
    setLineFetch(undefined);
  }
});

test("sendLineMessage fails closed on rejection, empty input and missing credentials", async () => {
  setLineFetch((async () => new Response(JSON.stringify({ message: "The request body has 1 error(s)" }), { status: 400 })) as typeof globalThis.fetch);
  try {
    await assert.rejects(
      () => sendLineMessage({ channelAccessToken: "t", channelSecret: "s" }, { to: "U111", text: "hi" }),
      /HTTP 400.*request body/
    );
    await assert.rejects(
      () => sendLineMessage({ channelAccessToken: "t", channelSecret: "s" }, { to: "U111", text: "   " }),
      /message text/i
    );
    await assert.rejects(
      () => sendLineMessage({ channelAccessToken: "t", channelSecret: "s" }, { to: "  ", text: "hi" }),
      /recipient/i
    );
    await assert.rejects(
      () => sendLineMessage({ channelAccessToken: "", channelSecret: "" }, { to: "U111", text: "hi" }),
      /lineChannelAccessToken/
    );
  } finally {
    setLineFetch(undefined);
  }

  setLineFetch((async () => {
    throw Object.assign(new Error("network down"), { code: "ECONNRESET" });
  }) as typeof globalThis.fetch);
  try {
    await assert.rejects(
      () => sendLineMessage({ channelAccessToken: "t", channelSecret: "s" }, { to: "U111", text: "hi" }),
      /send request failed: ECONNRESET: network down/
    );
  } finally {
    setLineFetch(undefined);
  }
});

test("recipientFromLineConversation strips only the local session prefix", () => {
  assert.equal(recipientFromLineConversation("dm:U111"), "U111");
  assert.equal(recipientFromLineConversation("group:C222"), "C222");
  assert.equal(recipientFromLineConversation("room:R333"), "R333");
  assert.equal(recipientFromLineConversation("U444"), "U444");
  assert.throws(() => recipientFromLineConversation("dm:"), /conversation id/i);
  assert.throws(() => recipientFromLineConversation(""), /conversation id/i);
});

function variantInput(overrides: { target?: Record<string, unknown>; data?: Record<string, unknown> } = {}): MessageEndpointVariantSendInput {
  return {
    deliveryId: "delivery-1",
    gatewayId: "gateway-1",
    routeId: "route-1",
    sourceDataDirs: [],
    target: { target: "private", conversationId: "dm:U111" },
    data: { text: "你好" },
    ...overrides
  };
}

test("sendLineTextVariant rejects a missing conversation id or text before sending", async () => {
  let calls = 0;
  const send = async () => { calls += 1; return { messageId: "line-unused", generatedMessageId: true }; };
  await assert.rejects(
    () => sendLineTextVariant(variantInput({ target: { target: "private" } }), { send }),
    /conversation id/i
  );
  await assert.rejects(
    () => sendLineTextVariant(variantInput({ data: { text: "   " } }), { send }),
    /message text/i
  );
  assert.equal(calls, 0);
});

test("sendLineTextVariant sends the declared text form and returns the delivery id", async () => {
  const endpoint: LineEndpoint = { channelAccessToken: "channel-token", channelSecret: "channel-secret" };
  const sent: Array<{ endpoint: LineEndpoint; params: { to: string; text: string } }> = [];
  const result = await sendLineTextVariant(
    variantInput({ target: { target: "group", conversationId: "group:C222" } }),
    {
      endpoint,
      send: async (target, params) => { sent.push({ endpoint: target, params }); return { messageId: "line-generated", generatedMessageId: true }; }
    }
  );
  assert.equal(result.messageId, "line-generated");
  assert.equal(result.conversationKey, "group:C222");
  assert.deepEqual(sent[0].endpoint, endpoint);
  // 前缀只是本端会话键，push 的 to 必须是裸 ID。
  assert.deepEqual(sent[0].params, { to: "C222", text: "你好" });
  assert.equal(lineTextVariant.type, "line.text");
  assert.equal(lineTextVariant.operation, "sendLineTextVariant");
  assert.equal(lineTextVariant.readText({ text: "你好" }), "你好");
});

test("sendLineTextVariant refuses an empty message id from the transport", async () => {
  await assert.rejects(
    () => sendLineTextVariant(variantInput(), {
      endpoint: { channelAccessToken: "t", channelSecret: "s" },
      send: async () => ({ messageId: "", generatedMessageId: true })
    }),
    /no message ID/i
  );
});

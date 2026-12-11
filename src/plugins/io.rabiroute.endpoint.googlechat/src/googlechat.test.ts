import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import test from "node:test";
import {
  assertGoogleChatEndpoint,
  base64UrlEncode,
  buildGoogleServiceAccountJwt,
  createGoogleChatDedupe,
  disposeGoogleChatClients,
  GOOGLECHAT_BOT_SCOPE,
  GOOGLECHAT_DEFAULT_API_BASE_URL,
  GOOGLECHAT_TOKEN_URI,
  normalizeGoogleChatError,
  parseGoogleChatEvent,
  parseGoogleChatServiceAccount,
  sendGoogleChatMessage,
  sessionKeyFromGoogleChat,
  setGoogleChatFetch,
  stripGoogleChatMentions,
  textFromGoogleChatMessage,
  verifyGoogleChatCallbackAuth
} from "./googlechat.js";
import { googlechatTextVariant, sendGooglechatTextVariant } from "./googlechatVariant.js";

type VariantInput = Parameters<typeof sendGooglechatTextVariant>[0];

function variantInput(overrides: Partial<{ target: Record<string, unknown>; data: Record<string, unknown> }> = {}): VariantInput {
  return {
    deliveryId: "delivery-1",
    gatewayId: "gateway-1",
    routeId: "route-1",
    target: { target: "private", conversationId: "spaces/AAAA" },
    data: { text: "你好" },
    sourceDataDirs: [],
    ...overrides
  } as unknown as VariantInput;
}

// 单测不联网：这里生成一次性 RSA 密钥对，用于自签自验与假 fetch。
const keyPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privateKeyPem = keyPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const serviceAccountJson = JSON.stringify({
  type: "service_account",
  project_id: "demo-project",
  client_email: "rabi-bot@demo-project.iam.gserviceaccount.com",
  private_key: privateKeyPem
});

function decodeSegment(segment: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as Record<string, unknown>;
}

function messageEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: "MESSAGE",
    token: "verify-token",
    space: { name: "spaces/AAAA", type: "ROOM", displayName: "研发群" },
    message: {
      name: "spaces/AAAA/messages/msg-1",
      sender: { name: "users/1001", displayName: "小明", type: "HUMAN" },
      createTime: "2024-05-01T00:00:00.000000Z",
      text: "<users/9999> 在吗",
      thread: { name: "spaces/AAAA/threads/thread-1" },
      quotedMessageMetadata: { name: "spaces/AAAA/messages/msg-0" },
      attachment: [{ contentType: "image/png", name: "screenshot.png" }]
    },
    ...overrides
  };
}

test("base64UrlEncode uses the URL-safe alphabet without padding", () => {
  assert.equal(base64UrlEncode("hello"), "aGVsbG8");
  assert.equal(base64UrlEncode(""), "");
  // 0xfb 0xff 编码后包含 + 与 /，必须替换成 - 与 _。
  const encoded = base64UrlEncode(Buffer.from([0xfb, 0xff, 0xbf]));
  assert.equal(/[+/=]/.test(encoded), false);
  assert.equal(encoded, "-_-_");
});

test("assertGoogleChatEndpoint names the missing credential field", () => {
  assert.throws(() => assertGoogleChatEndpoint({}), /googlechatServiceAccountJson/);
  assert.throws(() => assertGoogleChatEndpoint({ serviceAccountJson: "   " }), /googlechatServiceAccountJson/);
  assert.throws(() => assertGoogleChatEndpoint({ serviceAccountJson: "not-json" }), /googlechatServiceAccountJson/);
  assert.doesNotThrow(() => assertGoogleChatEndpoint({ serviceAccountJson }));
  // 宿主也可能把路由字段原名投影进来。
  assert.doesNotThrow(() => assertGoogleChatEndpoint({ googlechatServiceAccountJson: serviceAccountJson }));
});

test("parseGoogleChatServiceAccount reports field problems without echoing the key", () => {
  const account = parseGoogleChatServiceAccount(serviceAccountJson);
  assert.equal(account.clientEmail, "rabi-bot@demo-project.iam.gserviceaccount.com");
  assert.match(account.privateKey, /BEGIN PRIVATE KEY/);
  assert.equal(account.projectId, "demo-project");

  assert.throws(() => parseGoogleChatServiceAccount(""), /为空.*googlechatServiceAccountJson/);
  assert.throws(() => parseGoogleChatServiceAccount("{oops"), /不是合法 JSON/);
  assert.throws(() => parseGoogleChatServiceAccount(JSON.stringify({ private_key: "k" })), /client_email/);
  assert.throws(() => parseGoogleChatServiceAccount(JSON.stringify({ client_email: "a@b" })), /private_key/);

  // 双转义的换行要还原成真实换行，否则 PEM 无法解析。
  const doubleEscaped = parseGoogleChatServiceAccount('{"client_email":"a@b.iam.gserviceaccount.com","private_key":"line1\\\\nline2"}');
  assert.equal(doubleEscaped.privateKey, "line1\nline2");
});

test("buildGoogleServiceAccountJwt signs RS256 with the documented claims", () => {
  const jwt = buildGoogleServiceAccountJwt(
    { iss: "rabi-bot@demo-project.iam.gserviceaccount.com" },
    privateKeyPem,
    new Date("2024-05-01T00:00:00Z")
  );
  const parts = jwt.split(".");
  assert.equal(parts.length, 3);
  assert.deepEqual(decodeSegment(parts[0]), { alg: "RS256", typ: "JWT" });
  const claims = decodeSegment(parts[1]);
  assert.equal(claims.iss, "rabi-bot@demo-project.iam.gserviceaccount.com");
  assert.equal(claims.scope, GOOGLECHAT_BOT_SCOPE);
  assert.equal(claims.aud, GOOGLECHAT_TOKEN_URI);
  // 2024-05-01T00:00:00Z = 1714521600，默认有效期一小时。
  assert.equal(claims.iat, 1714521600);
  assert.equal(claims.exp, 1714525200);

  const verifier = createVerify("RSA-SHA256");
  verifier.update(`${parts[0]}.${parts[1]}`, "utf8");
  assert.equal(verifier.verify(keyPair.publicKey, Buffer.from(parts[2], "base64url")), true);

  // 篡改签发内容后签名必须不再成立。
  const tampered = createVerify("RSA-SHA256");
  tampered.update(`${parts[0]}.${parts[1]}x`, "utf8");
  assert.equal(tampered.verify(keyPair.publicKey, Buffer.from(parts[2], "base64url")), false);

  // 显式 claim 覆盖默认值，且失败时不回显私钥。
  const custom = buildGoogleServiceAccountJwt(
    { iss: "bot@example.com", exp: 100, iat: 1 },
    privateKeyPem,
    new Date("2024-05-01T00:00:00Z")
  );
  assert.deepEqual(decodeSegment(custom.split(".")[1]).exp, 100);
  assert.throws(() => buildGoogleServiceAccountJwt({ iss: "bot@example.com" }, "not-a-key"), /签名失败/);
  assert.throws(() => buildGoogleServiceAccountJwt({ iss: "" }, privateKeyPem), /iss/);
});

test("stripGoogleChatMentions replaces user resources and keeps other text", () => {
  assert.equal(stripGoogleChatMentions("<users/123456> 你好"), "@用户 你好");
  assert.equal(stripGoogleChatMentions("hi <users/all>"), "hi @用户");
  assert.equal(stripGoogleChatMentions("没有提及"), "没有提及");
  assert.equal(stripGoogleChatMentions(""), "");
  assert.equal(stripGoogleChatMentions(undefined as unknown as string), "");
});

test("textFromGoogleChatMessage normalizes text, attachments and empty messages", () => {
  assert.equal(textFromGoogleChatMessage({ text: "<users/1> 收到" }), "@用户 收到");
  assert.equal(
    textFromGoogleChatMessage({ text: "看图", attachment: [{ contentType: "image/png" }] }),
    "看图 [image]"
  );
  assert.equal(textFromGoogleChatMessage({ attachment: [{ contentType: "application/pdf" }] }), "[file]");
  assert.equal(textFromGoogleChatMessage({ attachment: [{ contentType: "image/jpeg" }, { contentType: "text/csv" }] }), "[image] [file]");
  assert.equal(textFromGoogleChatMessage({ text: "   " }), "");
  assert.equal(textFromGoogleChatMessage({}), "");
  assert.equal(textFromGoogleChatMessage(undefined), "");
});

test("sessionKeyFromGoogleChat prefixes the space and appends the thread", () => {
  assert.equal(sessionKeyFromGoogleChat("spaces/AAAA"), "space:spaces/AAAA");
  assert.equal(
    sessionKeyFromGoogleChat("spaces/AAAA", "spaces/AAAA/threads/t1"),
    "space:spaces/AAAA#spaces/AAAA/threads/t1"
  );
  assert.equal(sessionKeyFromGoogleChat(" spaces/AAAA ", " "), "space:spaces/AAAA");
  assert.equal(sessionKeyFromGoogleChat(""), "");
});

test("parseGoogleChatEvent normalizes a MESSAGE event", () => {
  const parsed = parseGoogleChatEvent(messageEvent());
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const message = parsed.message;
  assert.deepEqual(
    {
      messageId: message.messageId,
      spaceName: message.spaceName,
      spaceType: message.spaceType,
      spaceDisplayName: message.spaceDisplayName,
      threadName: message.threadName,
      senderStableId: message.senderStableId,
      senderName: message.senderName,
      senderType: message.senderType,
      text: message.text,
      messageType: message.messageType,
      conversationId: message.conversationId,
      timestamp: message.timestamp,
      repliedMessageId: message.repliedMessageId,
      isBot: message.isBot
    },
    {
      messageId: "spaces/AAAA/messages/msg-1",
      spaceName: "spaces/AAAA",
      spaceType: "ROOM",
      spaceDisplayName: "研发群",
      threadName: "spaces/AAAA/threads/thread-1",
      senderStableId: "users/1001",
      senderName: "小明",
      senderType: "HUMAN",
      text: "@用户 在吗 [image]",
      messageType: "MESSAGE",
      conversationId: "space:spaces/AAAA#spaces/AAAA/threads/thread-1",
      timestamp: 1714521600,
      repliedMessageId: "spaces/AAAA/messages/msg-0",
      isBot: false
    }
  );
  // 排障摘要不能带 token。
  assert.equal(JSON.stringify(message.raw).includes("verify-token"), false);
});

test("parseGoogleChatEvent falls back to space name and current time", () => {
  const parsed = parseGoogleChatEvent({
    type: "MESSAGE",
    message: {
      name: "spaces/BBBB/messages/msg-2",
      sender: { name: "users/2002" },
      text: "无 space 对象"
    }
  }, new Date("2024-06-01T00:00:00Z"));
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.equal(parsed.message.spaceName, "spaces/BBBB");
  assert.equal(parsed.message.conversationId, "space:spaces/BBBB");
  assert.equal(parsed.message.timestamp, 1717200000);
  assert.equal(parsed.message.senderName, undefined);
});

test("parseGoogleChatEvent drops bots, non-message events and malformed payloads", () => {
  const bot = parseGoogleChatEvent({
    type: "MESSAGE",
    space: { name: "spaces/AAAA" },
    message: { name: "spaces/AAAA/messages/m1", sender: { name: "users/bot", type: "BOT" }, text: "hi" }
  });
  assert.deepEqual(bot.ok === false ? { reason: bot.reason, detail: bot.detail } : bot, { reason: "bot", detail: "users/bot" });

  const card = parseGoogleChatEvent({ type: "CARD_CLICKED", space: { name: "spaces/AAAA" } });
  assert.equal(card.ok, false);
  if (card.ok) return;
  assert.equal(card.reason, "not-message");

  assert.equal(parseGoogleChatEvent({ type: "MESSAGE" }).ok, false);
  assert.equal(parseGoogleChatEvent({ type: "MESSAGE", message: { sender: { name: "users/1" } } }).ok, false);
  const missingSender = parseGoogleChatEvent({
    type: "MESSAGE",
    space: { name: "spaces/AAAA" },
    message: { name: "spaces/AAAA/messages/m3" }
  });
  assert.equal(missingSender.ok, false);
  if (!missingSender.ok) assert.equal(missingSender.reason, "malformed");
  assert.equal(parseGoogleChatEvent(undefined).ok, false);
});

test("verifyGoogleChatCallbackAuth requires a bearer and checks the optional token", () => {
  assert.deepEqual(
    verifyGoogleChatCallbackAuth({ authorization: undefined }),
    { ok: false, status: 401, reason: "missing-bearer" }
  );
  assert.deepEqual(
    verifyGoogleChatCallbackAuth({ authorization: "Basic abc" }),
    { ok: false, status: 401, reason: "missing-bearer" }
  );
  // 未配置 verification token：放行，但明确标记未校验签名。
  assert.deepEqual(
    verifyGoogleChatCallbackAuth({ authorization: "Bearer ya29.t", verificationToken: "", eventToken: "" }),
    { ok: true, signatureVerified: false, verificationTokenConfigured: false }
  );
  assert.deepEqual(
    verifyGoogleChatCallbackAuth({ authorization: ["Bearer ya29.t"], verificationToken: "verify-token", eventToken: "verify-token" }),
    { ok: true, signatureVerified: true, verificationTokenConfigured: true }
  );
  assert.deepEqual(
    verifyGoogleChatCallbackAuth({ authorization: "Bearer ya29.t", verificationToken: "verify-token", eventToken: "other" }),
    { ok: false, status: 401, reason: "verification-token-mismatch" }
  );
  assert.deepEqual(
    verifyGoogleChatCallbackAuth({ authorization: "Bearer ya29.t", verificationToken: "verify-token" }),
    { ok: false, status: 401, reason: "verification-token-mismatch" }
  );
});

test("normalizeGoogleChatError keeps Error, string and coded object diagnostics", () => {
  assert.equal(normalizeGoogleChatError(new Error("boom")), "boom");
  assert.equal(normalizeGoogleChatError("plain failure"), "plain failure");
  assert.equal(normalizeGoogleChatError({ code: 403, message: "Permission denied" }), "403: Permission denied");
  assert.equal(normalizeGoogleChatError({ error: { code: 401, message: "Invalid credentials" } }), "401: Invalid credentials");
  assert.equal(normalizeGoogleChatError({ error: "invalid_grant", error_description: "Invalid JWT" }), "Invalid JWT");
  assert.equal(normalizeGoogleChatError(42), "42");
});

test("createGoogleChatDedupe admits each message resource once and bounds memory", () => {
  const dedupe = createGoogleChatDedupe(2);
  assert.equal(dedupe.admit("spaces/A/messages/1"), true);
  assert.equal(dedupe.admit("spaces/A/messages/1"), false);
  assert.equal(dedupe.admit("spaces/A/messages/2"), true);
  assert.equal(dedupe.admit("spaces/A/messages/3"), true);
  assert.equal(dedupe.size(), 2);
  // 最旧的一条被淘汰，重投递时重新入站；上限保证长期运行不会无界增长。
  assert.equal(dedupe.admit("spaces/A/messages/1"), true);
  assert.equal(dedupe.admit(""), false);
  dedupe.clear();
  assert.equal(dedupe.size(), 0);
});

test("sendGoogleChatMessage exchanges a JWT for a token, caches it and posts {text}", async () => {
  disposeGoogleChatClients();
  const calls: Array<{ url: string; init: RequestInit }> = [];
  setGoogleChatFetch((async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    if (String(url) === GOOGLECHAT_TOKEN_URI) {
      return new Response(JSON.stringify({ access_token: "ya29.cached", expires_in: 3600, token_type: "Bearer" }), { status: 200 });
    }
    return new Response(JSON.stringify({ name: "spaces/AAAA/messages/out-1" }), { status: 200 });
  }) as typeof globalThis.fetch);
  try {
    const result = await sendGoogleChatMessage(
      { serviceAccountJson, apiBaseUrl: `${GOOGLECHAT_DEFAULT_API_BASE_URL}/` },
      { spaceName: "spaces/AAAA", text: "你好" }
    );
    assert.equal(result.messageId, "spaces/AAAA/messages/out-1");
    assert.equal(calls.length, 2);

    const [tokenCall, sendCall] = calls;
    assert.equal(tokenCall.url, GOOGLECHAT_TOKEN_URI);
    assert.equal(tokenCall.init.method, "POST");
    assert.equal(new Headers(tokenCall.init.headers).get("content-type"), "application/x-www-form-urlencoded");
    const form = new URLSearchParams(String(tokenCall.init.body));
    assert.equal(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
    assert.equal(form.get("assertion")!.split(".").length, 3);

    assert.equal(sendCall.url, "https://chat.googleapis.com/v1/spaces/AAAA/messages");
    assert.equal(sendCall.init.method, "POST");
    assert.equal(new Headers(sendCall.init.headers).get("authorization"), "Bearer ya29.cached");
    assert.equal(new Headers(sendCall.init.headers).get("content-type"), "application/json");
    assert.deepEqual(JSON.parse(String(sendCall.init.body)), { text: "你好" });

    // 第二次发送命中缓存：只有消息请求，不再换 token。
    const second = await sendGoogleChatMessage({ serviceAccountJson }, { spaceName: "AAAA", text: "再一条" });
    assert.equal(second.messageId, "spaces/AAAA/messages/out-1");
    assert.equal(calls.length, 3);
    assert.equal(calls[2].url, "https://chat.googleapis.com/v1/spaces/AAAA/messages");
  } finally {
    setGoogleChatFetch(undefined);
    disposeGoogleChatClients();
  }
});

test("sendGoogleChatMessage fails closed on token rejection, send rejection and empty text", async () => {
  disposeGoogleChatClients();
  setGoogleChatFetch((async (url: string | URL | Request) => String(url) === GOOGLECHAT_TOKEN_URI
    ? new Response(JSON.stringify({ error: "invalid_grant", error_description: "Invalid JWT Signature." }), { status: 400 })
    : new Response("{}", { status: 200 })) as typeof globalThis.fetch);
  try {
    await assert.rejects(
      () => sendGoogleChatMessage({ serviceAccountJson }, { spaceName: "spaces/AAAA", text: "hi" }),
      /换取访问令牌失败：HTTP 400 Invalid JWT Signature/
    );
  } finally {
    setGoogleChatFetch(undefined);
    disposeGoogleChatClients();
  }

  setGoogleChatFetch((async (url: string | URL | Request) => String(url) === GOOGLECHAT_TOKEN_URI
    ? new Response(JSON.stringify({ access_token: "ya29.t", expires_in: 3600 }), { status: 200 })
    : new Response(JSON.stringify({ error: { code: 403, message: "Permission denied" } }), { status: 403 })) as typeof globalThis.fetch);
  try {
    await assert.rejects(
      () => sendGoogleChatMessage({ serviceAccountJson }, { spaceName: "spaces/AAAA", text: "hi" }),
      /HTTP 403.*Permission denied/
    );
    await assert.rejects(
      () => sendGoogleChatMessage({ serviceAccountJson }, { spaceName: "spaces/AAAA", text: "   " }),
      /message text/i
    );
    await assert.rejects(
      () => sendGoogleChatMessage({ serviceAccountJson }, { spaceName: "  ", text: "hi" }),
      /space name/i
    );
    await assert.rejects(
      () => sendGoogleChatMessage({}, { spaceName: "spaces/AAAA", text: "hi" }),
      /googlechatServiceAccountJson/
    );
  } finally {
    setGoogleChatFetch(undefined);
    disposeGoogleChatClients();
  }

  // 响应缺少消息资源名时不能当作发送成功。
  setGoogleChatFetch((async (url: string | URL | Request) => String(url) === GOOGLECHAT_TOKEN_URI
    ? new Response(JSON.stringify({ access_token: "ya29.t", expires_in: 3600 }), { status: 200 })
    : new Response(JSON.stringify({}), { status: 200 })) as typeof globalThis.fetch);
  try {
    await assert.rejects(
      () => sendGoogleChatMessage({ serviceAccountJson }, { spaceName: "spaces/AAAA", text: "hi" }),
      /no message name/i
    );
  } finally {
    setGoogleChatFetch(undefined);
    disposeGoogleChatClients();
  }
});

test("sendGooglechatTextVariant rejects a missing conversation id or text before sending", async () => {
  let calls = 0;
  const send = async () => {
    calls += 1;
    return { messageId: "spaces/AAAA/messages/never" };
  };
  await assert.rejects(
    () => sendGooglechatTextVariant(variantInput({ target: { target: "private" } }), { send }),
    /conversation id/
  );
  await assert.rejects(
    () => sendGooglechatTextVariant(variantInput({ target: { conversationId: "   " } }), { send }),
    /conversation id/
  );
  await assert.rejects(
    () => sendGooglechatTextVariant(variantInput({ data: { text: "   " } }), { send }),
    /message text/
  );
  await assert.rejects(
    () => sendGooglechatTextVariant(variantInput({ data: {} }), { send }),
    /message text/
  );
  // 参数不合格时一次平台请求都不能发出去。
  assert.equal(calls, 0);
});

test("sendGooglechatTextVariant sends the declared text form and returns the platform message id", async () => {
  const calls: Array<{ endpoint: unknown; params: { spaceName: string; text: string } }> = [];
  const result = await sendGooglechatTextVariant(variantInput(), {
    endpoint: { serviceAccountJson: "{}" },
    send: async (endpoint, params) => {
      calls.push({ endpoint, params });
      return { messageId: "spaces/AAAA/messages/out-9" };
    }
  });
  assert.deepEqual(result, { messageId: "spaces/AAAA/messages/out-9", conversationKey: "spaces/AAAA" });
  assert.equal(calls.length, 1);
  // conversationId 原样作为 space 资源名交给协议层拼 `{apiBaseUrl}/{spaceName}/messages`。
  assert.equal(calls[0].params.spaceName, "spaces/AAAA");
  assert.equal(calls[0].params.text, "你好");

  // 宿主扫描的就是这份声明：type / operation / readText 必须稳定。
  assert.equal(googlechatTextVariant.type, "googlechat.text");
  assert.equal(googlechatTextVariant.operation, "sendGooglechatTextVariant");
  assert.equal(googlechatTextVariant.contractVersion, 1);
  assert.equal(googlechatTextVariant.readText({ text: "你好" }), "你好");
  assert.deepEqual(googlechatTextVariant.paramsSchema.required, ["target", "conversationId"]);
  assert.deepEqual(googlechatTextVariant.dataSchema.required, ["text"]);
});

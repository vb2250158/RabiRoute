import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import type { MessageEndpointVariantSendInput } from "@rabiroute/plugin-sdk";
import {
  assertSmsEndpoint,
  buildSmsSendBody,
  createSmsDedupe,
  isSelfSmsMessage,
  normalizeSmsError,
  parseSmsCallbackBody,
  sendSmsMessage,
  sessionKeyFromSmsNumber,
  setSmsFetch,
  textFromSmsCallback,
  verifyTwilioSignature,
  type SmsEndpoint
} from "./sms.js";
import { sendSmsTextVariant, smsTextVariant } from "./smsVariant.js";

const TEST_TOKEN = "test-auth-token";
const TEST_URL = "https://example.test/sms";

/** Twilio 的签名算法：base64(HMAC-SHA1(token, url + 排序后的 key+value))。 */
function signatureFor(
  url: string,
  params: Record<string, string>,
  authToken = TEST_TOKEN
): string {
  let payload = url;
  for (const key of Object.keys(params).sort()) payload += key + params[key];
  return createHmac("sha1", authToken).update(payload, "utf8").digest("base64");
}

test("assertSmsEndpoint names the missing credential field", () => {
  assert.throws(() => assertSmsEndpoint({}), /smsAccountSid/);
  assert.throws(() => assertSmsEndpoint({ accountSid: "AC123" }), /smsAuthToken/);
  assert.throws(() => assertSmsEndpoint({ accountSid: "AC123", authToken: "token" }), /smsFrom/);
  assert.doesNotThrow(() => assertSmsEndpoint({ accountSid: "AC123", authToken: "token", from: "+15550001111" }));
});

test("textFromSmsCallback keeps text, appends media placeholders and tolerates empty bodies", () => {
  assert.equal(textFromSmsCallback({ Body: "你好" }), "你好");
  assert.equal(textFromSmsCallback({ Body: "看图", NumMedia: "1", "MediaUrl0": "https://media/1" }), "看图 [file]");
  assert.equal(
    textFromSmsCallback({ NumMedia: "2", "MediaContentType0": "image/jpeg", "MediaUrl0": "https://media/0", "MediaContentType1": "application/pdf", "MediaUrl1": "https://media/1" }),
    "[image] [file]"
  );
  assert.equal(
    textFromSmsCallback({ NumMedia: "3", "MediaContentType0": "video/mp4", "MediaContentType1": "audio/ogg", "MediaContentType2": "image/png" }),
    "[video] [voice] [image]"
  );
  // NumMedia 撒谎但没有媒体字段时不追加空占位。
  assert.equal(textFromSmsCallback({ Body: "只有文字", NumMedia: "2" }), "只有文字");
  assert.equal(textFromSmsCallback({}), "");
  assert.equal(textFromSmsCallback({ Body: "   ", NumMedia: "-1" }), "");
  // 超过 Twilio 的 10 个媒体上限时忽略多余索引，避免异常回调放大内存占用。
  const manyMedia: Record<string, string> = { NumMedia: "12" };
  for (let index = 0; index < 12; index += 1) manyMedia[`MediaContentType${index}`] = "image/jpeg";
  assert.equal(textFromSmsCallback(manyMedia).split(" ").length, 10);
});

test("parseSmsCallbackBody decodes the urlencoded form and keeps the first duplicate key", () => {
  const params = parseSmsCallbackBody(
    Buffer.from("Body=%E4%BD%A0%E5%A5%BD+%26+bye&From=%2B15550001111&Body=ignored&MessageSid=SM1", "utf8")
  );
  assert.equal(params.Body, "你好 & bye");
  assert.equal(params.From, "+15550001111");
  assert.equal(params.MessageSid, "SM1");
  assert.deepEqual(parseSmsCallbackBody(""), {});
});

test("normalizeSmsError keeps Error, string and coded object diagnostics", () => {
  assert.equal(normalizeSmsError(new Error("boom")), "boom");
  assert.equal(normalizeSmsError("plain failure"), "plain failure");
  assert.equal(normalizeSmsError({ code: 21211, message: "Invalid 'To' Phone Number" }), "21211: Invalid 'To' Phone Number");
  assert.equal(normalizeSmsError({ message: "gateway down" }), "gateway down");
  assert.equal(normalizeSmsError(42), "42");
});

test("verifyTwilioSignature accepts only the HMAC of the public url and sorted params", () => {
  const params = { Body: "你好", From: "+15550001111", To: "+8613800000000", MessageSid: "SM1" };
  const signature = signatureFor(TEST_URL, params);

  assert.equal(verifyTwilioSignature(TEST_URL, params, signature, TEST_TOKEN), true);
  // 参数插入顺序不影响结果：签名按 key 排序后拼接。
  const reordered = { MessageSid: "SM1", To: "+8613800000000", Body: "你好", From: "+15550001111" };
  assert.equal(verifyTwilioSignature(TEST_URL, reordered, signature, TEST_TOKEN), true);
  // URLSearchParams 输入走同一口径。
  assert.equal(verifyTwilioSignature(TEST_URL, new URLSearchParams(reordered), signature, TEST_TOKEN), true);

  assert.equal(verifyTwilioSignature(TEST_URL, { ...params, Body: "改过" }, signature, TEST_TOKEN), false);
  assert.equal(verifyTwilioSignature(TEST_URL, params, signatureFor(TEST_URL, params, "other-token"), TEST_TOKEN), false);
  assert.equal(verifyTwilioSignature("https://example.test/other", params, signature, TEST_TOKEN), false);
  assert.equal(verifyTwilioSignature(TEST_URL, params, undefined, TEST_TOKEN), false);
  assert.equal(verifyTwilioSignature(TEST_URL, params, signature, ""), false);
  assert.equal(verifyTwilioSignature("", params, signature, TEST_TOKEN), false);
  assert.equal(verifyTwilioSignature(TEST_URL, params, "not-base64-garbage", TEST_TOKEN), false);
});

test("sessionKeyFromSmsNumber uses the sms:<number> key and rejects an empty number", () => {
  assert.equal(sessionKeyFromSmsNumber("+15550001111"), "sms:+15550001111");
  assert.equal(sessionKeyFromSmsNumber("  +8613800000000  "), "sms:+8613800000000");
  assert.throws(() => sessionKeyFromSmsNumber("   "), /number/i);
});

test("buildSmsSendBody encodes the three Twilio form fields in a stable order", () => {
  const body = buildSmsSendBody({ from: "+15550001111", to: "+8613800000000", text: "你好 & bye" });
  assert.equal(body, "From=%2B15550001111&To=%2B8613800000000&Body=%E4%BD%A0%E5%A5%BD+%26+bye");
  const decoded = new URLSearchParams(body);
  assert.equal(decoded.get("From"), "+15550001111");
  assert.equal(decoded.get("To"), "+8613800000000");
  assert.equal(decoded.get("Body"), "你好 & bye");
  assert.throws(() => buildSmsSendBody({ from: "", to: "+8613800000000", text: "hi" }), /From/);
  assert.throws(() => buildSmsSendBody({ from: "+15550001111", to: " ", text: "hi" }), /To/);
  assert.throws(() => buildSmsSendBody({ from: "+15550001111", to: "+8613800000000", text: "   " }), /Body/);
});

test("isSelfSmsMessage treats the configured sender number as the endpoint itself", () => {
  assert.equal(isSelfSmsMessage("+15550001111", "+15550001111"), true);
  assert.equal(isSelfSmsMessage("+8613800000000", "+15550001111"), false);
  assert.equal(isSelfSmsMessage("", "+15550001111"), false);
});

test("createSmsDedupe admits each MessageSid once and bounds memory", () => {
  const dedupe = createSmsDedupe(2);
  assert.equal(dedupe.admit("SM1"), true);
  assert.equal(dedupe.admit("SM1"), false);
  assert.equal(dedupe.admit("SM2"), true);
  assert.equal(dedupe.admit("SM3"), true);
  assert.equal(dedupe.size(), 2);
  // 最旧的 SM1 被淘汰，重投递时重新入站；上限保证长期运行不会无界增长。
  assert.equal(dedupe.admit("SM1"), true);
  assert.equal(dedupe.admit(""), false);
});

test("sendSmsMessage posts Basic-auth form data to the Twilio Messages endpoint", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  setSmsFetch((async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify({ sid: "SM_OUT_1", status: "queued" }), { status: 201 });
  }) as typeof globalThis.fetch);
  try {
    const result = await sendSmsMessage(
      { accountSid: "AC123", authToken: "secret-token", from: "+15550001111", apiBaseUrl: "https://api.twilio.com/" },
      { to: "+8613800000000", text: "你好" }
    );
    assert.equal(result.messageId, "SM_OUT_1");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://api.twilio.com/2010-04-01/Accounts/AC123/Messages.json");
    assert.equal(calls[0].init.method, "POST");
    const headers = new Headers(calls[0].init.headers);
    assert.equal(headers.get("content-type"), "application/x-www-form-urlencoded");
    assert.equal(headers.get("authorization"), `Basic ${Buffer.from("AC123:secret-token", "utf8").toString("base64")}`);
    const form = new URLSearchParams(String(calls[0].init.body));
    assert.deepEqual([form.get("From"), form.get("To"), form.get("Body")], ["+15550001111", "+8613800000000", "你好"]);
  } finally {
    setSmsFetch(undefined);
  }
});

test("sendSmsMessage honors a custom API base url and encodes the account sid", async () => {
  const urls: string[] = [];
  setSmsFetch((async (url: string | URL | Request) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ sid: "SM_OUT_2" }), { status: 201 });
  }) as typeof globalThis.fetch);
  try {
    await sendSmsMessage(
      { accountSid: "AC/123", authToken: "token", from: "+15550001111", apiBaseUrl: "https://sms-gateway.test/base/" },
      { to: "+8613800000000", text: "hi" }
    );
    assert.equal(urls[0], "https://sms-gateway.test/base/2010-04-01/Accounts/AC%2F123/Messages.json");
  } finally {
    setSmsFetch(undefined);
  }
});

test("sendSmsMessage fails closed on rejection, empty text and missing sid", async () => {
  setSmsFetch((async () => new Response(
    JSON.stringify({ code: 21211, message: "Invalid 'To' Phone Number", status: 400 }),
    { status: 400 }
  )) as typeof globalThis.fetch);
  try {
    await assert.rejects(
      () => sendSmsMessage({ accountSid: "AC123", authToken: "token", from: "+15550001111" }, { to: "+8613", text: "hi" }),
      /HTTP 400.*Invalid 'To' Phone Number/
    );
    await assert.rejects(
      () => sendSmsMessage({ accountSid: "AC123", authToken: "token", from: "+15550001111" }, { to: "+8613", text: "   " }),
      /message text/i
    );
    await assert.rejects(
      () => sendSmsMessage({ accountSid: "AC123", authToken: "token", from: "+15550001111" }, { to: "", text: "hi" }),
      /recipient/i
    );
    await assert.rejects(
      () => sendSmsMessage({ accountSid: "", authToken: "", from: "" }, { to: "+8613", text: "hi" }),
      /smsAccountSid/
    );
  } finally {
    setSmsFetch(undefined);
  }

  setSmsFetch((async () => new Response(JSON.stringify({ status: "queued" }), { status: 201 })) as typeof globalThis.fetch);
  try {
    await assert.rejects(
      () => sendSmsMessage({ accountSid: "AC123", authToken: "token", from: "+15550001111" }, { to: "+8613", text: "hi" }),
      /no message sid/i
    );
  } finally {
    setSmsFetch(undefined);
  }
});

function variantInput(overrides: { target?: Record<string, unknown>; data?: Record<string, unknown> } = {}): MessageEndpointVariantSendInput {
  return {
    deliveryId: "delivery-1",
    gatewayId: "gateway-1",
    routeId: "route-1",
    sourceDataDirs: [],
    target: { target: "private", conversationId: "sms:+8613800000000" },
    data: { text: "你好" },
    ...overrides
  };
}

test("sendSmsTextVariant rejects a missing conversation id or text before sending", async () => {
  let calls = 0;
  const send = async () => { calls += 1; return { messageId: "SM_UNUSED" }; };
  await assert.rejects(
    () => sendSmsTextVariant(variantInput({ target: { target: "private" } }), { send }),
    /conversation id/i
  );
  await assert.rejects(
    () => sendSmsTextVariant(variantInput({ data: { text: "   " } }), { send }),
    /message text/i
  );
  assert.equal(calls, 0);
});

test("sendSmsTextVariant sends the declared text form and returns the gateway sid", async () => {
  const endpoint: SmsEndpoint = { accountSid: "AC123", authToken: "secret-token", from: "+15550001111" };
  const sent: Array<{ endpoint: SmsEndpoint; params: { to: string; text: string } }> = [];
  const result = await sendSmsTextVariant(variantInput(), {
    endpoint,
    send: async (target, params) => { sent.push({ endpoint: target, params }); return { messageId: "SM_OUT" }; }
  });
  assert.equal(result.messageId, "SM_OUT");
  assert.equal(result.conversationKey, "sms:+8613800000000");
  assert.deepEqual(sent[0].endpoint, endpoint);
  // sms: 前缀只是本端会话键，网关的 To 必须是裸号码。
  assert.deepEqual(sent[0].params, { to: "+8613800000000", text: "你好" });
  assert.equal(smsTextVariant.type, "sms.text");
  assert.equal(smsTextVariant.operation, "sendSmsTextVariant");
  assert.equal(smsTextVariant.readText({ text: "你好" }), "你好");
});

test("sendSmsTextVariant accepts a bare number and rejects a send without a sid", async () => {
  const endpoint: SmsEndpoint = { accountSid: "AC123", authToken: "secret-token", from: "+15550001111" };
  const sent: Array<{ to: string }> = [];
  const result = await sendSmsTextVariant(variantInput({ target: { target: "private", conversationId: "+8613800000000" } }), {
    endpoint,
    send: async (_target, params) => { sent.push({ to: params.to }); return { messageId: "SM_OUT_3" }; }
  });
  assert.equal(result.conversationKey, "+8613800000000");
  assert.deepEqual(sent, [{ to: "+8613800000000" }]);

  await assert.rejects(
    () => sendSmsTextVariant(variantInput(), { endpoint, send: async () => ({}) }),
    /no message ID/i
  );
});

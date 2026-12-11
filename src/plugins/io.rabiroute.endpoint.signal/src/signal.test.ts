import assert from "node:assert/strict";
import test from "node:test";
import type { MessageEndpointVariantSendInput } from "@rabiroute/plugin-sdk";
import {
  SignalApiError,
  assertSignalEndpoint,
  buildSignalSendBody,
  createSignalDedupe,
  disposeSignalClients,
  envelopesFromSignalReceive,
  isFatalSignalError,
  isSelfSignalEnvelope,
  normalizeSignalBaseUrl,
  normalizeSignalError,
  normalizeSignalNumber,
  normalizeSignalReceiveTimeoutSeconds,
  receiveSignalEnvelopes,
  repliedMessageIdFromSignalEnvelope,
  segmentsFromSignalEnvelope,
  sendSignalMessage,
  sessionKeyFromSignalEnvelope,
  signalAttachmentRecords,
  signalDedupeKey,
  signalEnvelopeTime,
  signalMessageId,
  signalMessageKind,
  signalReceiveUrl,
  signalRecipientFromConversationId,
  signalSendUrl,
  textFromSignalEnvelope,
  textFromSignalEvent,
  type SignalEndpoint,
  type SignalFetch,
  type SignalFetchResponse
} from "./signal.js";
import { sendSignalTextVariant, signalEndpointFromConfig, signalTextVariant } from "./signalVariant.js";

const endpoint: SignalEndpoint = { baseUrl: "http://127.0.0.1:8080", number: "+49111111111" };

function jsonResponse(payload: unknown, status = 200): SignalFetchResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

function recordingFetch(responses: readonly SignalFetchResponse[]): {
  calls: Array<{ url: string; init?: RequestInit }>;
  fetchImpl: SignalFetch;
} {
  const queue = [...responses];
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl: SignalFetch = async (url, init) => {
    calls.push({ url, init });
    const next = queue.shift();
    if (!next) throw new Error("测试未准备该次请求的响应。");
    return next;
  };
  return { calls, fetchImpl };
}

/** 一条最普通的入站消息；各用例只覆盖自己关心的字段。 */
function envelope(patch: Record<string, unknown> = {}, data: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    source: "+49111111111",
    sourceNumber: "+49111111111",
    sourceName: "李雷",
    timestamp: 1700000000123,
    dataMessage: { timestamp: 1700000000123, message: "你好", ...data },
    ...patch
  };
}

function variantInput(patch: { target?: Record<string, unknown>; data?: Record<string, unknown> } = {}): MessageEndpointVariantSendInput {
  return {
    deliveryId: "delivery-1",
    gatewayId: "gateway-1",
    routeId: "route-1",
    target: { target: "private", conversationId: "dm:+49222222222", ...patch.target },
    data: { text: "你好", ...patch.data },
    sourceDataDirs: []
  };
}

test("缺少号码时 assertSignalEndpoint 抛出带字段名的错误", () => {
  assert.throws(() => assertSignalEndpoint({}), /signalNumber/);
  assert.throws(() => assertSignalEndpoint({ baseUrl: "http://127.0.0.1:8080" }), /signalNumber/);
  assert.throws(() => assertSignalEndpoint({ number: "   " }), /signalNumber/);
  assert.doesNotThrow(() => assertSignalEndpoint({ baseUrl: "http://127.0.0.1:8080", number: "+49111111111" }));
});

test("服务地址与号码按平台约定归一", () => {
  assert.equal(normalizeSignalBaseUrl(), "http://127.0.0.1:8080");
  assert.equal(normalizeSignalBaseUrl(""), "http://127.0.0.1:8080");
  assert.equal(normalizeSignalBaseUrl("   "), "http://127.0.0.1:8080");
  // 本地 signal-cli 默认是 http，用户只写 host:port 时补协议并去掉尾部斜杠。
  assert.equal(normalizeSignalBaseUrl("127.0.0.1:8080/"), "http://127.0.0.1:8080");
  assert.equal(normalizeSignalBaseUrl(" https://signal.example.com// "), "https://signal.example.com");
  assert.equal(normalizeSignalNumber(" +49 111 111 111 "), "+49111111111");
  assert.equal(normalizeSignalNumber(undefined), "");
});

test("receive 超时落在一到两分钟之内", () => {
  assert.equal(normalizeSignalReceiveTimeoutSeconds(undefined), 30);
  assert.equal(normalizeSignalReceiveTimeoutSeconds(0), 30);
  assert.equal(normalizeSignalReceiveTimeoutSeconds(-5), 30);
  assert.equal(normalizeSignalReceiveTimeoutSeconds(12), 12);
  assert.equal(normalizeSignalReceiveTimeoutSeconds(5000), 120);
});

test("文本入站归一保留正文", () => {
  assert.equal(textFromSignalEnvelope(envelope({}, { message: " 你好 " })), "你好");
  assert.equal(textFromSignalEnvelope(envelope({}, { message: "" })), "");
  assert.equal(textFromSignalEvent(envelope({}, { message: "别名" })), "别名");
});

test("附件按 contentType 归一为占位，正文与占位同时保留", () => {
  assert.equal(textFromSignalEnvelope(envelope({}, { message: "", attachments: [{ contentType: "image/jpeg" }] })), "[image]");
  assert.equal(textFromSignalEnvelope(envelope({}, { message: "看这个", attachments: [{ contentType: "image/png" }] })), "看这个 [image]");
  assert.equal(textFromSignalEnvelope(envelope({}, { message: "", attachments: [{ contentType: "audio/aac" }] })), "[voice]");
  assert.equal(textFromSignalEnvelope(envelope({}, { message: "", attachments: [{ contentType: "video/mp4" }] })), "[video]");
  assert.equal(textFromSignalEnvelope(envelope({}, { message: "", attachments: [{ contentType: "application/pdf" }] })), "[file]");
  // 没有 contentType 时按文件处理，不能因为字段缺失丢掉整条消息。
  assert.equal(textFromSignalEnvelope(envelope({}, { message: "", attachments: [{}] })), "[file]");
  assert.equal(
    textFromSignalEnvelope(envelope({}, { message: "", attachments: [{ contentType: "image/jpeg" }, { contentType: "audio/aac" }] })),
    "[image] [voice]"
  );
});

test("没有 dataMessage 的 envelope 归一为空正文", () => {
  assert.equal(textFromSignalEnvelope(undefined), "");
  assert.equal(textFromSignalEnvelope(null), "");
  assert.equal(textFromSignalEnvelope({ source: "+49111", timestamp: 1 }), "");
  assert.equal(textFromSignalEnvelope({ dataMessage: {} }), "");
  assert.equal(textFromSignalEnvelope({ dataMessage: { message: "   " } }), "");
});

test("消息类型按附件优先，其次正文", () => {
  assert.equal(signalMessageKind(envelope({}, { message: "你好" })), "text");
  assert.equal(signalMessageKind(envelope({}, { message: "", attachments: [{ contentType: "image/jpeg" }] })), "image");
  assert.equal(signalMessageKind(envelope({}, { message: "", attachments: [{ contentType: "audio/ogg" }] })), "voice");
  assert.equal(signalMessageKind(envelope({}, { message: "", attachments: [{ contentType: "video/quicktime" }] })), "video");
  assert.equal(signalMessageKind(envelope({}, { message: "", attachments: [{ contentType: "text/plain" }] })), "file");
  assert.equal(signalMessageKind({ source: "+49111" }), "unknown");
});

test("分段保留正文与附件元数据", () => {
  assert.deepEqual(segmentsFromSignalEnvelope(envelope({}, { message: "你好" })), [{ type: "text", data: { text: "你好" } }]);
  assert.deepEqual(
    segmentsFromSignalEnvelope(envelope({}, { message: "", attachments: [{ contentType: "image/png", id: "a1" }] })),
    [{ type: "image", data: { contentType: "image/png", id: "a1" } }]
  );
  assert.deepEqual(segmentsFromSignalEnvelope({ source: "+49111" }), []);
});

test("附件元数据不下载，只登记可核对字段", () => {
  const records = signalAttachmentRecords(envelope({}, {
    message: "",
    attachments: [
      { contentType: "image/jpeg", filename: "a.jpg", id: "att-1", size: 100 },
      { contentType: "audio/aac" }
    ]
  }));
  assert.deepEqual(records, [
    { id: "att-1", kind: "image", name: "a.jpg", mimeType: "image/jpeg", size: 100, status: "unavailable" },
    { id: "signal-attachment-2", kind: "audio", name: "signal-attachment-2", mimeType: "audio/aac", status: "unavailable" }
  ]);
});

test("会话键：群用 group，私聊用 dm 加对方号码", () => {
  assert.equal(sessionKeyFromSignalEnvelope(envelope({}, { groupInfo: { groupId: "abc123=" } }), endpoint.number), "group:abc123=");
  assert.equal(sessionKeyFromSignalEnvelope(envelope({ source: "+49222222222" }), endpoint.number), "dm:+49222222222");
  // 群里即使有 groupInfo，发送者也不影响会话键。
  assert.equal(
    sessionKeyFromSignalEnvelope(envelope({ source: "+49222222222" }, { groupInfo: { groupId: "grp=" } }), endpoint.number),
    "group:grp="
  );
  // 旧版信号只给 sourceNumber 时仍能定位会话。
  assert.equal(sessionKeyFromSignalEnvelope({ sourceNumber: "+49333333333" }, endpoint.number), "dm:+49333333333");
  // source 完全缺失时退回本机号码，保留「发给自己」的会话。
  assert.equal(sessionKeyFromSignalEnvelope({}, endpoint.number), "dm:+49111111111");
  assert.equal(sessionKeyFromSignalEnvelope({}, ""), "");
});

test("自身消息按 source 或 sourceNumber 判定", () => {
  assert.equal(isSelfSignalEnvelope(envelope(), endpoint.number), true);
  assert.equal(isSelfSignalEnvelope({ source: "+49111111111" }, endpoint.number), true);
  assert.equal(isSelfSignalEnvelope({ sourceNumber: "+49111111111" }, endpoint.number), true);
  assert.equal(isSelfSignalEnvelope({ source: "+49222222222" }, endpoint.number), false);
  assert.equal(isSelfSignalEnvelope(envelope(), ""), false);
  assert.equal(isSelfSignalEnvelope(undefined, endpoint.number), false);
  // 号码里的空白不影响比较。
  assert.equal(isSelfSignalEnvelope({ source: "+49 111 111 111" }, endpoint.number), true);
});

test("引用回复读取 quote.id", () => {
  assert.equal(repliedMessageIdFromSignalEnvelope(envelope({}, { quote: { id: 1700000000001 } })), "1700000000001");
  assert.equal(repliedMessageIdFromSignalEnvelope(envelope({}, { quote: { id: " abc " } })), "abc");
  assert.equal(repliedMessageIdFromSignalEnvelope(envelope({}, { quote: { id: "   " } })), undefined);
  assert.equal(repliedMessageIdFromSignalEnvelope(envelope({}, { quote: {} })), undefined);
  assert.equal(repliedMessageIdFromSignalEnvelope(envelope()), undefined);
});

test("错误归一覆盖 Error、字符串与带 code 的对象", () => {
  const coded = Object.assign(new Error("boom"), { code: 400 });
  assert.equal(normalizeSignalError(coded), "400: boom");
  assert.equal(normalizeSignalError(new Error("boom")), "boom");
  assert.equal(normalizeSignalError("网络中断"), "网络中断");
  assert.equal(normalizeSignalError({ code: 500, message: "internal" }), "500: internal");
  assert.equal(normalizeSignalError({ error: "Invalid number" }), "Invalid number");
  assert.equal(normalizeSignalError(undefined), "");
  assert.equal(normalizeSignalError(new SignalApiError("HTTP 404", 404)), "404: HTTP 404");
});

test("号码或路径错误视为不可重试", () => {
  assert.equal(isFatalSignalError({ code: 400 }), true);
  assert.equal(isFatalSignalError({ code: 401 }), true);
  assert.equal(isFatalSignalError({ code: 404 }), true);
  assert.equal(isFatalSignalError({ code: 500 }), false);
  assert.equal(isFatalSignalError(new Error("ECONNREFUSED")), false);
});

test("消息 ID 与时间取时间戳，缺失时给出兜底", () => {
  assert.equal(signalMessageId(envelope()), "1700000000123");
  // 只给 dataMessage.timestamp 的旧格式也能取到。
  assert.equal(signalMessageId({ source: "+49111", dataMessage: { timestamp: 1700000000456 } }), "1700000000456");
  assert.equal(signalMessageId({ source: "+49111" }), "");
  assert.equal(signalEnvelopeTime(envelope()), 1700000000);
  assert.equal(signalEnvelopeTime({ source: "+49111" }, 42), 42);
});

test("去重键由时间戳与发送者组成，容量满后丢最旧", () => {
  assert.equal(signalDedupeKey(envelope()), "1700000000123:+49111111111");
  assert.notEqual(
    signalDedupeKey(envelope({ source: "+49111111111" })),
    signalDedupeKey(envelope({ source: "+49222222222" }))
  );
  assert.equal(signalDedupeKey({ source: "+49111" }), undefined);
  assert.equal(signalDedupeKey(envelope({ timestamp: undefined })), "1700000000123:+49111111111");

  const dedupe = createSignalDedupe(2);
  assert.equal(dedupe.admit("a"), true);
  assert.equal(dedupe.admit("a"), false);
  assert.equal(dedupe.admit("b"), true);
  assert.equal(dedupe.admit("c"), true);
  assert.equal(dedupe.size(), 2);
  assert.equal(dedupe.admit(undefined), true);
  // a 已被挤出窗口，重新出现时允许入站。
  assert.equal(dedupe.admit("a"), true);
});

test("receive 请求地址带 timeout，返回 envelope 数组", async () => {
  const { calls, fetchImpl } = recordingFetch([
    jsonResponse([{ envelope: envelope() }, { envelope: { source: "+49111", timestamp: 2 } }])
  ]);
  const envelopes = await receiveSignalEnvelopes(endpoint, { timeoutSeconds: 7, fetchImpl });
  assert.equal(calls[0]?.url, "http://127.0.0.1:8080/v1/receive/%2B49111111111?timeout=7");
  assert.equal(calls[0]?.init?.method, "GET");
  assert.equal(envelopes.length, 2);
  assert.equal(envelopes[0]?.sourceName, "李雷");
  assert.equal(signalReceiveUrl(endpoint), "http://127.0.0.1:8080/v1/receive/%2B49111111111?timeout=30");
});

test("receive 兼容直接返回 envelope 的旧格式，忽略无关条目", () => {
  const parsed = envelopesFromSignalReceive([
    { envelope: { source: "+49111", timestamp: 1 } },
    { source: "+49222", timestamp: 2, dataMessage: { message: "hi" } },
    { unexpected: true },
    null
  ]);
  assert.equal(parsed.length, 2);
  assert.deepEqual(envelopesFromSignalReceive({ not: "an array" }), []);
});

test("receive 的 HTTP 错误带状态码", async () => {
  const { fetchImpl } = recordingFetch([jsonResponse({ error: "Invalid number" }, 404)]);
  await assert.rejects(
    () => receiveSignalEnvelopes(endpoint, { fetchImpl }),
    (error: unknown) => error instanceof SignalApiError
      && error.code === 404
      && /Signal 接收失败：HTTP 404 Invalid number/.test(error.message)
  );
});

test("发送请求体是 signal-cli 的 v2/send 形状", async () => {
  assert.deepEqual(buildSignalSendBody(endpoint, { recipient: "+49222222222", text: "在吗" }), {
    message: "在吗",
    number: "+49111111111",
    recipients: ["+49222222222"]
  });
  assert.throws(() => buildSignalSendBody(endpoint, { recipient: "  ", text: "在吗" }), /收件人/);
  assert.throws(() => buildSignalSendBody(endpoint, { recipient: "+49222", text: "  " }), /消息正文/);
  assert.throws(() => buildSignalSendBody({ number: "" }, { recipient: "+49222", text: "在吗" }), /signalNumber/);

  const { calls, fetchImpl } = recordingFetch([jsonResponse({ timestamp: 1700000000999 })]);
  const result = await sendSignalMessage(endpoint, { recipient: "+49222222222", text: "在吗" }, { fetchImpl });
  assert.equal(calls[0]?.url, "http://127.0.0.1:8080/v2/send");
  assert.equal(calls[0]?.init?.method, "POST");
  assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), {
    message: "在吗",
    number: "+49111111111",
    recipients: ["+49222222222"]
  });
  assert.equal(result.messageId, "1700000000999");
  assert.equal(result.timestamp, 1700000000999);
  assert.equal(result.recipient, "+49222222222");
  assert.equal(signalSendUrl(endpoint), "http://127.0.0.1:8080/v2/send");
});

test("发送失败时抛带状态码的错误，缺 timestamp 时不编造消息 ID", async () => {
  const { fetchImpl } = recordingFetch([jsonResponse({ error: "Invalid recipient" }, 400)]);
  await assert.rejects(
    () => sendSignalMessage(endpoint, { recipient: "+49222222222", text: "在吗" }, { fetchImpl }),
    (error: unknown) => error instanceof SignalApiError
      && error.code === 400
      && /Signal 发送失败：HTTP 400 Invalid recipient/.test(error.message)
  );

  const missing = recordingFetch([jsonResponse({})]);
  const result = await sendSignalMessage(endpoint, { recipient: "+49222222222", text: "在吗" }, { fetchImpl: missing.fetchImpl });
  assert.equal(result.messageId, undefined);
  assert.equal(result.timestamp, undefined);
  // 没有在途请求时释放是空操作。
  assert.doesNotThrow(() => disposeSignalClients());
});

test("会话 ID 换成 signal-cli 收件人写法", () => {
  assert.equal(signalRecipientFromConversationId("dm:+49222222222"), "+49222222222");
  assert.equal(signalRecipientFromConversationId("private:+49222222222"), "+49222222222");
  // 群组必须加 group. 前缀，signal-cli 才按群投递。
  assert.equal(signalRecipientFromConversationId("group:abc123="), "group.abc123=");
  assert.equal(signalRecipientFromConversationId("group:   "), "");
  assert.equal(signalRecipientFromConversationId("+49222222222"), "+49222222222");
  assert.equal(signalRecipientFromConversationId(""), "");
  assert.equal(signalRecipientFromConversationId(undefined), "");
});

test("signal.text 变体缺参时抛明确错误且不发请求", async () => {
  let sends = 0;
  const send = async (): Promise<{ messageId: string; recipient: string }> => {
    sends += 1;
    return { messageId: "1", recipient: "+49222" };
  };

  await assert.rejects(
    sendSignalTextVariant(variantInput({ target: { conversationId: "   " } }), { endpoint: () => endpoint, send }),
    /conversationId/
  );
  await assert.rejects(
    sendSignalTextVariant(variantInput({ data: { text: "   " } }), { endpoint: () => endpoint, send }),
    /消息正文/
  );
  assert.equal(sends, 0);
});

test("signal.text 变体把会话 ID 换成收件人并返回消息 ID", async () => {
  const sent: Array<{ recipient: string; text: string }> = [];
  const result = await sendSignalTextVariant(variantInput(), {
    endpoint: () => endpoint,
    send: async (_endpoint, params) => {
      sent.push(params);
      return { messageId: "1700000000123", recipient: params.recipient };
    }
  });

  assert.deepEqual(result, { messageId: "1700000000123", conversationKey: "dm:+49222222222" });
  assert.deepEqual(sent, [{ recipient: "+49222222222", text: "你好" }]);

  const groupResult = await sendSignalTextVariant(variantInput({ target: { target: "group", conversationId: "group:abc=" } }), {
    endpoint: () => endpoint,
    send: async (_endpoint, params) => ({ messageId: "9", recipient: params.recipient })
  });
  assert.equal(groupResult.messageId, "9");

  await assert.rejects(
    sendSignalTextVariant(variantInput(), {
      endpoint: () => endpoint,
      send: async (_endpoint, params) => ({ recipient: params.recipient })
    }),
    /未返回消息 ID/
  );
});

test("signal.text 变体声明宿主需要的合同", () => {
  assert.equal(signalTextVariant.type, "signal.text");
  assert.equal(signalTextVariant.operation, "sendSignalTextVariant");
  assert.equal(signalTextVariant.contractVersion, 1);
  assert.equal(signalTextVariant.readText({ text: "  保留空白  " }), "  保留空白  ");
  assert.deepEqual(signalTextVariant.paramsSchema.required, ["target", "conversationId"]);
  assert.deepEqual(signalTextVariant.dataSchema.required, ["text"]);
  assert.equal(signalTextVariant.paramsSchema.additionalProperties, false);
  assert.equal(signalTextVariant.dataSchema.additionalProperties, false);
});

test("入站与主动发送共用同一份配置归一", () => {
  assert.deepEqual(
    signalEndpointFromConfig({ signalBaseUrl: "127.0.0.1:8080/", signalNumber: " +49 111 111 111 " }),
    { baseUrl: "http://127.0.0.1:8080", number: "+49111111111" }
  );
  assert.deepEqual(signalEndpointFromConfig({}), { baseUrl: "http://127.0.0.1:8080", number: "" });
});

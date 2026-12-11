import assert from "node:assert/strict";
import test from "node:test";
import type { MessageEndpointVariantSendInput } from "@rabiroute/plugin-sdk";
import {
  assertZulipEndpoint,
  buildZulipSendBody,
  createZulipDeduplicator,
  disposeZulipClients,
  fetchZulipEvents,
  isFatalZulipError,
  isSelfZulipMessage,
  normalizeZulipError,
  normalizeZulipSiteUrl,
  redactZulipText,
  registerZulipQueue,
  resetZulipFetch,
  sendZulipMessage,
  sessionKeyFromZulipMessage,
  setZulipFetch,
  shouldRebuildZulipQueue,
  stripZulipMarkdown,
  textFromZulipEvent,
  textFromZulipMessage,
  zulipEventsFromPayload,
  zulipIdentityNamespace,
  zulipMessageFromEvent,
  type ZulipEndpoint,
  type ZulipFetch,
  type ZulipFetchResponse
} from "./zulip.js";
import { sendZulipTextVariant, zulipEndpointFromConfig, zulipInstanceIdFromConfig, zulipTextVariant } from "./zulipVariant.js";

function endpoint(patch: Partial<ZulipEndpoint> = {}): ZulipEndpoint {
  return {
    siteUrl: "https://chat.example.com",
    botEmail: "bot@example.com",
    apiKey: ["test", "api", "key"].join("-"),
    defaultTopic: "RabiRoute",
    ...patch
  };
}

function okResponse(payload: unknown): ZulipFetchResponse {
  return { ok: true, status: 200, json: async () => payload };
}

function errorResponse(status: number, payload: unknown): ZulipFetchResponse {
  return { ok: false, status, json: async () => payload };
}

type RecordedCall = { url: string; init?: RequestInit };

function recordingFetch(calls: RecordedCall[], respond: (call: RecordedCall) => ZulipFetchResponse | Promise<ZulipFetchResponse>): ZulipFetch {
  return async (url, init) => {
    const call = { url, init };
    calls.push(call);
    return respond(call);
  };
}

function streamMessage(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 101,
    sender_id: 7,
    sender_email: "alice@example.com",
    sender_full_name: "Alice",
    type: "stream",
    display_recipient: "general",
    stream_id: 5,
    subject: "运维",
    content: "**你好**",
    timestamp: 1700000000,
    ...patch
  };
}

function messageEvent(message: Record<string, unknown>): Record<string, unknown> {
  return { id: 900, type: "message", message };
}

test("Zulip endpoint validation names every missing field", () => {
  assert.throws(() => assertZulipEndpoint({}), /zulipSiteUrl/);
  assert.throws(() => assertZulipEndpoint({ siteUrl: "https://chat.example.com" }), /zulipBotEmail/);
  assert.throws(
    () => assertZulipEndpoint({ siteUrl: "https://chat.example.com", botEmail: "bot@example.com" }),
    /zulipApiKey/
  );
  assert.throws(() => assertZulipEndpoint({ siteUrl: "   ", botEmail: "bot@example.com", apiKey: "k" }), /zulipSiteUrl/);
  assert.doesNotThrow(() => assertZulipEndpoint(endpoint()));
});

test("Zulip site URL normalization adds a protocol and drops /api/v1", () => {
  assert.equal(normalizeZulipSiteUrl("chat.example.com"), "https://chat.example.com");
  assert.equal(normalizeZulipSiteUrl("  https://chat.example.com///  "), "https://chat.example.com");
  assert.equal(normalizeZulipSiteUrl("https://chat.example.com/api/v1/"), "https://chat.example.com");
  assert.equal(normalizeZulipSiteUrl("http://localhost:9991/"), "http://localhost:9991");
  assert.equal(normalizeZulipSiteUrl(""), "");
  assert.equal(normalizeZulipSiteUrl(undefined), "");
});

test("Zulip identity namespace is scoped to the realm host", () => {
  assert.equal(zulipIdentityNamespace("chat.example.com"), "realm:chat.example.com");
  assert.equal(zulipIdentityNamespace("https://chat.example.com:8443/api/v1"), "realm:chat.example.com:8443");
  assert.equal(zulipIdentityNamespace(""), undefined);
});

test("stripZulipMarkdown removes emphasis, code and mentions", () => {
  assert.equal(stripZulipMarkdown("**加粗**"), "加粗");
  assert.equal(stripZulipMarkdown("*斜体*"), "斜体");
  assert.equal(stripZulipMarkdown("`inline`"), "inline");
  assert.equal(stripZulipMarkdown("```js\nconst a = 1 ** 2;\n```"), "const a = 1 ** 2;");
  assert.equal(stripZulipMarkdown("@**张三** 看一下"), "@张三 看一下");
  assert.equal(stripZulipMarkdown("@_**李四**_ 一下"), "@李四 一下");
  assert.equal(stripZulipMarkdown("普通正文"), "普通正文");
  assert.equal(stripZulipMarkdown(""), "");
  assert.equal(stripZulipMarkdown(undefined), "");
});

test("textFromZulipMessage normalizes text, attachments and empty messages", () => {
  assert.equal(textFromZulipMessage(streamMessage({ content: "  你好  " })), "你好");
  assert.equal(textFromZulipMessage(streamMessage({ content: "看这张 [photo.png](/user_uploads/2/ab/photo.png)" })), "看这张 [image]");
  assert.equal(textFromZulipMessage(streamMessage({ content: "[report.pdf](/user_uploads/9/x/report.pdf)" })), "[file]");
  assert.equal(textFromZulipMessage(streamMessage({ content: "[clip.mp4](/user_uploads/1/v/clip.mp4)" })), "[video]");
  assert.equal(textFromZulipMessage(streamMessage({ content: "[voice.m4a](/user_uploads/1/a/voice.m4a)" })), "[voice]");
  assert.equal(textFromZulipMessage(streamMessage({ content: "" })), "");
  assert.equal(textFromZulipMessage(streamMessage({ content: 42 })), "");
  assert.equal(textFromZulipMessage(null), "");
});

test("Zulip events only expose message payloads", () => {
  assert.equal(textFromZulipEvent(messageEvent(streamMessage({ content: "**hi**" }))), "hi");
  assert.equal(textFromZulipEvent({ type: "heartbeat" }), "");
  assert.equal(textFromZulipEvent({ type: "message" }), "");
  assert.equal(textFromZulipEvent({ type: "subscription", message: { content: "ignored" } }), "");
  assert.equal(textFromZulipEvent(undefined), "");
  assert.equal(zulipMessageFromEvent({ type: "message", message: { id: 1 } })?.["id"], 1);
});

test("Zulip session keys separate stream ids from direct recipients", () => {
  assert.equal(sessionKeyFromZulipMessage(streamMessage()), "stream:5");
  assert.equal(sessionKeyFromZulipMessage(streamMessage({ stream_id: undefined })), "stream:general");
  assert.equal(sessionKeyFromZulipMessage(streamMessage({ stream_id: undefined, display_recipient: undefined })), "");

  const direct = (recipients: unknown) => ({ id: 1, type: "private", display_recipient: recipients });
  assert.equal(
    sessionKeyFromZulipMessage(direct([{ id: 9, email: "bob@example.com" }, { id: 3, email: "bot@example.com" }]), { selfEmail: "bot@example.com" }),
    "dm:9"
  );
  assert.equal(
    sessionKeyFromZulipMessage(direct([{ id: 9 }, { id: 4 }, { id: 3 }]), { selfUserId: 3 }),
    "dm:4,9"
  );
  // 给自己发私信时没有「对方」，退回全部收件人，避免会话键为空。
  assert.equal(sessionKeyFromZulipMessage(direct([{ id: 3 }]), { selfUserId: 3 }), "dm:3");
  assert.equal(sessionKeyFromZulipMessage(direct([])), "");
  assert.equal(sessionKeyFromZulipMessage({ id: 1, type: "unknown" }), "");
  assert.equal(sessionKeyFromZulipMessage(null), "");
});

test("Zulip self detection matches the bot email and user id", () => {
  assert.equal(isSelfZulipMessage(streamMessage({ sender_email: "BOT@example.com" }), "bot@example.com"), true);
  assert.equal(isSelfZulipMessage(streamMessage({ sender_email: "alice@example.com", sender_id: 3 }), "bot@example.com", 3), true);
  assert.equal(isSelfZulipMessage(streamMessage({ sender_email: "alice@example.com", sender_id: 7 }), "bot@example.com", 3), false);
  assert.equal(isSelfZulipMessage(null, "bot@example.com"), false);
});

test("Zulip error normalization keeps platform codes", () => {
  assert.equal(normalizeZulipError(new Error("boom")), "boom");
  assert.equal(normalizeZulipError(Object.assign(new Error("socket closed"), { code: "ECONNRESET" })), "ECONNRESET: socket closed");
  assert.equal(normalizeZulipError("plain failure"), "plain failure");
  assert.equal(normalizeZulipError({ result: "error", code: "BAD_EVENT_QUEUE_ID", msg: "Bad event queue ID" }), "BAD_EVENT_QUEUE_ID: Bad event queue ID");
  assert.equal(normalizeZulipError({ msg: "only message" }), "only message");
  assert.equal(normalizeZulipError({ code: "INVALID_API_KEY" }), "INVALID_API_KEY");
  assert.equal(normalizeZulipError(undefined), "");
  assert.equal(redactZulipText("failed with test-api-key", "test-api-key"), "failed with <api-key>");
});

test("Zulip deduplicator admits each message id once and stays bounded", () => {
  const dedupe = createZulipDeduplicator(3);
  assert.equal(dedupe.admit("101"), true);
  assert.equal(dedupe.admit("101"), false);
  assert.equal(dedupe.admit(""), false);
  assert.equal(dedupe.admit("102"), true);
  assert.equal(dedupe.admit("103"), true);
  assert.equal(dedupe.size, 3);
  assert.equal(dedupe.admit("104"), true);
  assert.equal(dedupe.size, 3);
  // 最旧的键先被淘汰，重新出现时还可入站一次。
  assert.equal(dedupe.has("101"), false);
  assert.equal(dedupe.admit("101"), true);

  const production = createZulipDeduplicator();
  for (let index = 0; index < 501; index += 1) production.admit(String(index));
  assert.equal(production.size, 500);
});

test("Zulip event payloads report success, errors and the highest event id", () => {
  const ok = zulipEventsFromPayload({
    result: "success",
    msg: "",
    events: [messageEvent(streamMessage()), { id: 902, type: "message", message: streamMessage({ id: 102 }) }]
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.events.length, 2);
  assert.equal(ok.lastEventId, 902);

  const empty = zulipEventsFromPayload({ result: "success", events: [] });
  assert.equal(empty.ok, true);
  assert.equal(empty.lastEventId, -1);

  const failed = zulipEventsFromPayload({ result: "error", code: "BAD_EVENT_QUEUE_ID", msg: "Bad event queue ID" });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, "BAD_EVENT_QUEUE_ID");
  assert.equal(failed.detail, "BAD_EVENT_QUEUE_ID: Bad event queue ID");

  const unreadable = zulipEventsFromPayload(undefined);
  assert.equal(unreadable.ok, false);
  assert.equal(unreadable.events.length, 0);
});

test("Zulip queue registration posts event_types and reads the queue cursor", async (t) => {
  const calls: RecordedCall[] = [];
  setZulipFetch(recordingFetch(calls, () => okResponse({ result: "success", msg: "", queue_id: "q-1", last_event_id: -1, user_id: 3 })));
  t.after(() => resetZulipFetch());

  const queue = await registerZulipQueue(endpoint({ siteUrl: "chat.example.com/" }));
  assert.equal(queue.queueId, "q-1");
  assert.equal(queue.lastEventId, -1);
  assert.equal(queue.userId, "3");
  assert.equal(calls[0]?.url, "https://chat.example.com/api/v1/register");
  assert.equal(calls[0]?.init?.method, "POST");
  const headers = calls[0]?.init?.headers as Record<string, string>;
  assert.equal(headers.authorization, `Basic ${Buffer.from("bot@example.com:test-api-key").toString("base64")}`);
  assert.equal(headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), { event_types: ["message"] });

  setZulipFetch(recordingFetch(calls, () => errorResponse(401, { result: "error", code: "INVALID_API_KEY", msg: "Invalid API key" })));
  await assert.rejects(registerZulipQueue(endpoint()), error => {
    assert.match((error as Error).message, /Zulip 注册事件队列失败：HTTP 401 INVALID_API_KEY: Invalid API key/);
    assert.equal(isFatalZulipError(error), true);
    return true;
  });
  await assert.rejects(registerZulipQueue(endpoint({ apiKey: "" })), /zulipApiKey/);
});

test("Zulip event polling follows the cursor and flags an expired queue", async (t) => {
  const calls: RecordedCall[] = [];
  setZulipFetch(recordingFetch(calls, () => okResponse({ result: "success", msg: "", events: [messageEvent(streamMessage())] })));
  t.after(() => resetZulipFetch());

  const batch = await fetchZulipEvents(endpoint(), { queueId: "q-1", lastEventId: -1 });
  assert.equal(batch.ok, true);
  assert.equal(batch.events.length, 1);
  assert.equal(calls[0]?.init?.method, "GET");
  assert.match(String(calls[0]?.url), /^https:\/\/chat\.example\.com\/api\/v1\/events\?/);
  assert.match(String(calls[0]?.url), /queue_id=q-1/);
  assert.match(String(calls[0]?.url), /last_event_id=-1/);
  // 省略 dont_block 就是长轮询，避免用 1 秒一次的短轮询打满接口。
  assert.doesNotMatch(String(calls[0]?.url), /dont_block/);

  await fetchZulipEvents(endpoint(), { queueId: "q-1", lastEventId: 12, dontBlock: true });
  assert.match(String(calls[1]?.url), /last_event_id=12/);
  assert.match(String(calls[1]?.url), /dont_block=true/);

  setZulipFetch(recordingFetch(calls, () => errorResponse(400, { result: "error", code: "BAD_EVENT_QUEUE_ID", msg: "Bad event queue ID" })));
  await assert.rejects(fetchZulipEvents(endpoint(), { queueId: "q-1" }), error => {
    assert.match((error as Error).message, /BAD_EVENT_QUEUE_ID/);
    assert.equal(shouldRebuildZulipQueue(error), true);
    assert.equal(isFatalZulipError(error), false);
    return true;
  });
  await assert.rejects(fetchZulipEvents(endpoint(), { queueId: "  " }), /queue_id/);
});

test("Zulip send body builds stream and direct form payloads", () => {
  const stream = buildZulipSendBody({ conversationId: "stream:5", text: "你好" });
  assert.equal(stream.get("type"), "stream");
  assert.equal(stream.get("to"), "5");
  assert.equal(stream.get("topic"), "RabiRoute");
  assert.equal(stream.get("content"), "你好");

  const withTopic = buildZulipSendBody({ conversationId: "stream:general", text: "hi", topic: "运维" });
  assert.equal(withTopic.get("to"), "general");
  assert.equal(withTopic.get("topic"), "运维");

  const direct = buildZulipSendBody({ conversationId: "dm:9", text: "hi" });
  assert.equal(direct.get("type"), "direct");
  assert.equal(direct.get("to"), "9");
  assert.equal(direct.get("topic"), null);

  // 多人私聊在表单编码里必须是 JSON 数组。
  assert.equal(buildZulipSendBody({ conversationId: "dm:4,9", text: "hi" }).get("to"), "[4,9]");

  assert.throws(() => buildZulipSendBody({ conversationId: "", text: "hi" }), /conversationId/);
  assert.throws(() => buildZulipSendBody({ conversationId: "stream:5", text: "   " }), /消息正文/);
  assert.throws(() => buildZulipSendBody({ conversationId: "dm:", text: "hi" }), /私聊对象/);
  assert.throws(() => buildZulipSendBody({ conversationId: "abc", text: "hi" }), /无法识别/);
});

test("Zulip send posts a form body and returns the message id", async (t) => {
  const calls: RecordedCall[] = [];
  setZulipFetch(recordingFetch(calls, () => okResponse({ result: "success", msg: "", id: 321 })));
  t.after(() => resetZulipFetch());

  const result = await sendZulipMessage(endpoint(), { conversationId: "stream:5", text: "你好" });
  assert.equal(result.messageId, "321");
  assert.equal(calls[0]?.url, "https://chat.example.com/api/v1/messages");
  assert.equal(calls[0]?.init?.method, "POST");
  const headers = calls[0]?.init?.headers as Record<string, string>;
  assert.equal(headers["content-type"], "application/x-www-form-urlencoded");
  assert.equal(headers.authorization, `Basic ${Buffer.from("bot@example.com:test-api-key").toString("base64")}`);
  const form = new URLSearchParams(String(calls[0]?.init?.body));
  assert.deepEqual([...form.entries()], [
    ["type", "stream"],
    ["to", "5"],
    ["topic", "RabiRoute"],
    ["content", "你好"]
  ]);

  // Route 上配置的默认话题优先于内置默认值。
  await sendZulipMessage(endpoint({ defaultTopic: "告警" }), { conversationId: "stream:6", text: "hi" });
  assert.equal(new URLSearchParams(String(calls[1]?.init?.body)).get("topic"), "告警");
});

test("Zulip send reports platform failures as Chinese errors", async (t) => {
  const calls: RecordedCall[] = [];
  setZulipFetch(recordingFetch(calls, () => errorResponse(400, { result: "error", code: "STREAM_DOES_NOT_EXIST", msg: "Channel not found" })));
  t.after(() => resetZulipFetch());

  await assert.rejects(
    sendZulipMessage(endpoint(), { conversationId: "stream:5", text: "hi" }),
    /Zulip 发送失败：HTTP 400 STREAM_DOES_NOT_EXIST: Channel not found/
  );
  await assert.rejects(sendZulipMessage(endpoint({ apiKey: "" }), { conversationId: "stream:5", text: "hi" }), /zulipApiKey/);
  await assert.rejects(sendZulipMessage(endpoint(), { conversationId: "", text: "hi" }), /conversationId/);
});

test("Zulip disposal aborts in-flight sends", async (t) => {
  setZulipFetch((_url, init) => new Promise<ZulipFetchResponse>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  }));
  t.after(() => {
    resetZulipFetch();
    disposeZulipClients();
  });

  const sending = sendZulipMessage(endpoint(), { conversationId: "stream:5", text: "hi" });
  disposeZulipClients();
  await assert.rejects(sending, /Zulip 发送已取消/);
  // 重复释放保持无害。
  assert.doesNotThrow(() => disposeZulipClients());
});

function variantInput(patch: { target?: Record<string, unknown>; data?: Record<string, unknown> } = {}): MessageEndpointVariantSendInput {
  return {
    deliveryId: "delivery-1",
    gatewayId: "gateway-1",
    routeId: "route-1",
    target: { target: "group", conversationId: "stream:5", ...patch.target },
    data: { text: "你好", ...patch.data },
    sourceDataDirs: []
  };
}

test("zulip.text variant rejects a missing conversation id or text", async () => {
  let sends = 0;
  const send = async (): Promise<{ messageId: string }> => {
    sends += 1;
    return { messageId: "1" };
  };

  await assert.rejects(
    sendZulipTextVariant(variantInput({ target: { conversationId: "   " } }), { endpoint, send }),
    /conversationId/
  );
  await assert.rejects(
    sendZulipTextVariant(variantInput({ data: { text: "   " } }), { endpoint, send }),
    /消息正文/
  );
  assert.equal(sends, 0);
});

test("zulip.text variant sends through the shared sender and returns its message id", async () => {
  const sent: Array<{ conversationId: string; text: string }> = [];
  const result = await sendZulipTextVariant(variantInput(), {
    endpoint,
    send: async (_endpoint, params) => {
      sent.push(params);
      return { messageId: "321" };
    }
  });

  assert.deepEqual(result, { messageId: "321", conversationKey: "stream:5" });
  assert.deepEqual(sent, [{ conversationId: "stream:5", text: "你好" }]);

  await assert.rejects(
    sendZulipTextVariant(variantInput(), { endpoint, send: async () => ({}) }),
    /未返回消息 ID/
  );
});

test("zulip.text variant declares the host-facing contract", () => {
  assert.equal(zulipTextVariant.type, "zulip.text");
  assert.equal(zulipTextVariant.operation, "sendZulipTextVariant");
  assert.equal(zulipTextVariant.contractVersion, 1);
  assert.equal(zulipTextVariant.readText({ text: "  保留空白  " }), "  保留空白  ");
  assert.deepEqual(zulipTextVariant.paramsSchema.required, ["target", "conversationId"]);
  assert.deepEqual(zulipTextVariant.dataSchema.required, ["text"]);
  // 宿主在发布前会冻结 Agent 元数据，多出来的字段必须被拒绝。
  assert.equal(zulipTextVariant.paramsSchema.additionalProperties, false);
  assert.equal(zulipTextVariant.dataSchema.additionalProperties, false);
});

test("the adapter and the variant share one config normalization", () => {
  assert.deepEqual(
    zulipEndpointFromConfig({
      zulipSiteUrl: "chat.example.com/api/v1/",
      zulipBotEmail: "  bot@example.com  ",
      zulipApiKey: "  test-api-key  ",
      zulipDefaultTopic: "  告警  "
    }),
    {
      siteUrl: "https://chat.example.com",
      botEmail: "bot@example.com",
      apiKey: ["test", "api", "key"].join("-"),
      defaultTopic: "告警"
    }
  );
  assert.equal(zulipEndpointFromConfig({ zulipDefaultTopic: "" }).defaultTopic, "RabiRoute");
  assert.equal(zulipInstanceIdFromConfig({ instanceId: " pc-1 " }), "pc-1");
  assert.equal(zulipInstanceIdFromConfig({ id: "route-1" }), "route-1");
  assert.equal(zulipInstanceIdFromConfig({ zulipBotEmail: " bot@example.com " }), "bot@example.com");
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  assertTelegramEndpoint,
  buildTelegramSendBody,
  createTelegramTextVariantSender,
  createTelegramUpdateDedupe,
  disposeTelegramClients,
  fetchTelegramBotIdentity,
  fetchTelegramUpdates,
  isFatalTelegramError,
  largestTelegramPhoto,
  normalizeTelegramApiBaseUrl,
  normalizeTelegramError,
  normalizeTelegramPollTimeoutSeconds,
  redactTelegramText,
  replyToMessageIdFromTelegramEvent,
  segmentsFromTelegramEvent,
  sendTelegramMessage,
  telegramApiUrl,
  telegramConversationId,
  telegramDedupeKey,
  telegramIdentityNamespace,
  telegramMessageType,
  telegramSenderName,
  textFromTelegramEvent,
  type TelegramFetch,
  type TelegramFetchResponse
} from "./telegram.js";

function jsonResponse(payload: unknown, status = 200, statusText = "OK"): TelegramFetchResponse {
  return { ok: status >= 200 && status < 300, status, statusText, json: async () => payload };
}

function recordingFetch(responses: readonly TelegramFetchResponse[]): {
  calls: Array<{ url: string; init?: RequestInit }>;
  fetchImpl: TelegramFetch;
} {
  const queue = [...responses];
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl: TelegramFetch = async (url, init) => {
    calls.push({ url, init });
    const next = queue.shift();
    if (!next) throw new Error("测试未准备该次请求的响应。");
    return next;
  };
  return { calls, fetchImpl };
}

function sentBody(init: RequestInit | undefined): Record<string, unknown> {
  return JSON.parse(String(init?.body)) as Record<string, unknown>;
}

const endpoint = { token: "123456:synthetic-token", apiBaseUrl: "https://api.telegram.org" };

test("缺少令牌时 assertTelegramEndpoint 抛出带字段名的错误", () => {
  assert.throws(() => assertTelegramEndpoint({}), /telegramBotToken/);
  assert.throws(() => assertTelegramEndpoint({ token: "   " }), /telegramBotToken/);
  assert.doesNotThrow(() => assertTelegramEndpoint({ token: "123:abc" }));
});

test("接口地址与长轮询超时按平台边界归一", () => {
  assert.equal(normalizeTelegramApiBaseUrl(), "https://api.telegram.org");
  assert.equal(normalizeTelegramApiBaseUrl(" https://tg.example.com/ "), "https://tg.example.com");
  assert.equal(normalizeTelegramPollTimeoutSeconds(undefined), 30);
  assert.equal(normalizeTelegramPollTimeoutSeconds(0), 30);
  assert.equal(normalizeTelegramPollTimeoutSeconds(-5), 30);
  assert.equal(normalizeTelegramPollTimeoutSeconds(12), 12);
  assert.equal(normalizeTelegramPollTimeoutSeconds(600), 50);
  assert.equal(telegramApiUrl(endpoint, "getUpdates"), "https://api.telegram.org/bot123456:synthetic-token/getUpdates");
});

test("文本入站归一保留正文", () => {
  assert.equal(textFromTelegramEvent({ update_id: 1, message: { message_id: 2, text: " 你好 " } }), "你好");
});

test("照片取最大尺寸并归一为 [image]", () => {
  const photo = [
    { file_id: "small", width: 90, height: 90, file_size: 1200 },
    { file_id: "large", width: 1280, height: 1280, file_size: 90000 },
    { file_id: "medium", width: 640, height: 640, file_size: 30000 }
  ];
  assert.equal(largestTelegramPhoto(photo)?.file_id, "large");
  assert.equal(textFromTelegramEvent({ update_id: 2, message: { message_id: 3, photo } }), "[image]");
  assert.deepEqual(segmentsFromTelegramEvent({ update_id: 2, message: { message_id: 3, photo } }), [
    { type: "image", data: { file_id: "large", width: 1280, height: 1280, file_size: 90000 } }
  ]);
});

test("图片说明文字与附件占位同时保留", () => {
  const event = { update_id: 3, message: { message_id: 4, caption: "看这个", photo: [{ file_id: "p" }] } };
  assert.equal(textFromTelegramEvent(event), "看这个 [image]");
  assert.equal(telegramMessageType(event.message), "image");
});

test("文件、语音、视频、贴纸和位置都归一为占位", () => {
  const cases: Array<[Record<string, unknown>, string, string]> = [
    [{ document: { file_id: "d" } }, "[file]", "file"],
    [{ voice: { file_id: "v" } }, "[voice]", "voice"],
    [{ audio: { file_id: "a" } }, "[voice]", "voice"],
    [{ video: { file_id: "m" } }, "[video]", "video"],
    [{ sticker: { file_id: "s" } }, "[sticker]", "sticker"],
    [{ location: { latitude: 1, longitude: 2 } }, "[location]", "location"]
  ];
  for (const [message, placeholder, kind] of cases) {
    const event = { update_id: 9, message: { message_id: 9, ...message } };
    assert.equal(textFromTelegramEvent(event), placeholder);
    assert.equal(telegramMessageType(event.message), kind);
  }
});

test("空事件与未知类型返回空正文", () => {
  assert.equal(textFromTelegramEvent(undefined), "");
  assert.equal(textFromTelegramEvent(null), "");
  assert.equal(textFromTelegramEvent({ update_id: 5 }), "");
  assert.equal(textFromTelegramEvent({ update_id: 5, message: { message_id: 6 } }), "");
  assert.deepEqual(segmentsFromTelegramEvent({ update_id: 5 }), []);
});

test("回复引用读取 reply_to_message.message_id", () => {
  const event = {
    update_id: 7,
    message: { message_id: 8, text: "回复", reply_to_message: { message_id: 42 } }
  };
  assert.equal(replyToMessageIdFromTelegramEvent(event), "42");
  assert.equal(replyToMessageIdFromTelegramEvent({ update_id: 7, message: { message_id: 8 } }), undefined);
});

test("会话键区分私聊与群聊，发送人名称按平台字段回退", () => {
  assert.equal(telegramConversationId({ id: 1001, type: "private" }), "private:1001");
  assert.equal(telegramConversationId({ id: -1002, type: "supergroup" }), "group:-1002");
  assert.equal(telegramConversationId({ id: -1003, type: "group" }), "group:-1003");
  assert.equal(telegramConversationId(undefined), "");
  assert.equal(telegramSenderName({ id: 9, first_name: "Ada", last_name: "Lovelace" }), "Ada Lovelace");
  assert.equal(telegramSenderName({ id: 9, username: "ada" }), "ada");
  assert.equal(telegramSenderName({ id: 9 }), "9");
});

test("身份命名空间优先 bot 用户名，其次实例 ID", () => {
  assert.equal(telegramIdentityNamespace({ botUsername: "@rabi_bot", instanceId: "endpoint:telegram:1" }), "bot:rabi_bot");
  assert.equal(telegramIdentityNamespace({ instanceId: "endpoint:telegram:1" }), "instance:endpoint:telegram:1");
  assert.equal(telegramIdentityNamespace({}), undefined);
});

test("去重键由 update_id 与 message_id 组成，重复仅首次准入", () => {
  const dedupe = createTelegramUpdateDedupe(500);
  const event = { update_id: 11, message: { message_id: 12, text: "hi" } };
  const key = telegramDedupeKey(event);
  assert.equal(key, "11:12");
  assert.equal(dedupe.admit(key), true);
  assert.equal(dedupe.admit(key), false);
  assert.equal(dedupe.size(), 1);

  const second = telegramDedupeKey({ update_id: 11, message: { message_id: 13 } });
  assert.notEqual(second, key);
  assert.equal(dedupe.admit(second), true);

  assert.equal(telegramDedupeKey({ update_id: 1 }), undefined);
  assert.equal(telegramDedupeKey({ message: { message_id: 1 } }), undefined);
  assert.equal(dedupe.admit(undefined), true);
});

test("去重表超过上限时淘汰最旧键", () => {
  const dedupe = createTelegramUpdateDedupe(2);
  assert.equal(dedupe.admit("a"), true);
  assert.equal(dedupe.admit("b"), true);
  assert.equal(dedupe.admit("c"), true);
  assert.equal(dedupe.size(), 2);
  assert.equal(dedupe.admit("a"), true, "最旧键被淘汰后可以重新准入");
  assert.equal(dedupe.admit("c"), false);
});

test("错误归一覆盖 Error、字符串和带错误码对象", () => {
  assert.equal(normalizeTelegramError(new Error("boom")), "boom");
  const coded = Object.assign(new Error("Unauthorized"), { code: 401 });
  assert.equal(normalizeTelegramError(coded), "401: Unauthorized");
  assert.equal(normalizeTelegramError("plain failure"), "plain failure");
  assert.equal(normalizeTelegramError({ error_code: 409, description: "Conflict: webhook is active" }), "409: Conflict: webhook is active");
  assert.equal(normalizeTelegramError({ message: "shaped" }), "shaped");
  assert.equal(isFatalTelegramError(coded), true);
  assert.equal(isFatalTelegramError(new Error("fetch failed")), false);
});

test("日志脱敏遮蔽令牌与地址段", () => {
  const token = "123456:synthetic-token";
  const redacted = redactTelegramText(`POST https://api.telegram.org/bot${token}/getUpdates failed with ${token}`, token);
  assert.equal(redacted.includes(token), false);
  assert.equal(redacted.includes("123456:"), false);
  assert.equal(redactTelegramText("bot987654:other-secret/getMe"), "bot<token>/getMe");
});

test("sendMessage 请求体只带 chat_id、text 和可选 parse_mode", () => {
  assert.deepEqual(buildTelegramSendBody({ chatId: "1001", text: "hello" }), { chat_id: "1001", text: "hello" });
  assert.deepEqual(buildTelegramSendBody({ chatId: "1001", text: "hi", parseMode: "MarkdownV2" }), {
    chat_id: "1001",
    text: "hi",
    parse_mode: "MarkdownV2"
  });
  assert.throws(() => buildTelegramSendBody({ chatId: "  ", text: "hi" }), /chat id/);
  assert.throws(() => buildTelegramSendBody({ chatId: "1", text: "   " }), /message text/);
});

test("sendTelegramMessage 使用注入的假 fetch 并返回平台消息 ID", async () => {
  const { calls, fetchImpl } = recordingFetch([jsonResponse({ ok: true, result: { message_id: 777 } })]);
  const result = await sendTelegramMessage(endpoint, { chatId: "-1002", text: "发给群" }, { fetchImpl });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "https://api.telegram.org/bot123456:synthetic-token/sendMessage");
  assert.equal(calls[0]?.init?.method, "POST");
  assert.deepEqual(sentBody(calls[0]?.init), { chat_id: "-1002", text: "发给群" });
  assert.equal(result.messageId, "777");
});

test("sendTelegramMessage 把平台拒绝归一为带错误码的异常", async () => {
  const { fetchImpl } = recordingFetch([
    jsonResponse({ ok: false, error_code: 401, description: "Unauthorized" }, 401, "Unauthorized")
  ]);
  await assert.rejects(
    () => sendTelegramMessage(endpoint, { chatId: "1", text: "hi" }, { fetchImpl }),
    (error: unknown) => {
      assert.equal(normalizeTelegramError(error), "401: Unauthorized");
      assert.equal(isFatalTelegramError(error), true);
      return true;
    }
  );
});

test("sendTelegramMessage 在缺少令牌时不发请求", async () => {
  const { calls, fetchImpl } = recordingFetch([]);
  await assert.rejects(() => sendTelegramMessage({ token: "" }, { chatId: "1", text: "hi" }, { fetchImpl }), /telegramBotToken/);
  assert.equal(calls.length, 0);
});

test("getUpdates 只在有 offset 时携带，超时按设置归一", async () => {
  const first = recordingFetch([jsonResponse({ ok: true, result: [{ update_id: 5 }] })]);
  const updates = await fetchTelegramUpdates({ ...endpoint, pollTimeoutSeconds: 45 }, { fetchImpl: first.fetchImpl });
  assert.deepEqual(updates, [{ update_id: 5 }]);
  assert.deepEqual(sentBody(first.calls[0]?.init), { timeout: 45 });

  const second = recordingFetch([jsonResponse({ ok: true, result: [] })]);
  await fetchTelegramUpdates(endpoint, { offset: 6, timeoutSeconds: 3, fetchImpl: second.fetchImpl });
  assert.deepEqual(sentBody(second.calls[0]?.init), { timeout: 3, offset: 6 });

  const third = recordingFetch([jsonResponse({ ok: true, result: { unexpected: true } })]);
  assert.deepEqual(await fetchTelegramUpdates(endpoint, { fetchImpl: third.fetchImpl }), []);
});

test("getMe 结果缓存，dispose 后重新请求", async () => {
  disposeTelegramClients();
  const { calls, fetchImpl } = recordingFetch([
    jsonResponse({ ok: true, result: { id: 42, username: "rabi_bot", first_name: "Rabi" } }),
    jsonResponse({ ok: true, result: { id: 42, username: "rabi_bot" } })
  ]);
  const identity = { token: "42:cache-token", apiBaseUrl: "https://api.telegram.org" };
  assert.deepEqual(await fetchTelegramBotIdentity(identity, { fetchImpl }), { id: 42, username: "rabi_bot", firstName: "Rabi" });
  assert.deepEqual(await fetchTelegramBotIdentity(identity, { fetchImpl }), { id: 42, username: "rabi_bot", firstName: "Rabi" });
  assert.equal(calls.length, 1);

  disposeTelegramClients();
  await fetchTelegramBotIdentity(identity, { fetchImpl });
  assert.equal(calls.length, 2);
  assert.equal(calls[1]?.url, "https://api.telegram.org/bot42:cache-token/getMe");
  disposeTelegramClients();
});

test("失败的身份请求不会污染缓存", async () => {
  disposeTelegramClients();
  const { calls, fetchImpl } = recordingFetch([
    jsonResponse({ ok: false, error_code: 401, description: "Unauthorized" }, 401),
    jsonResponse({ ok: true, result: { id: 7, username: "retry_bot" } })
  ]);
  const identity = { token: "7:retry-token" };
  await assert.rejects(() => fetchTelegramBotIdentity(identity, { fetchImpl }), /Unauthorized/);
  assert.deepEqual(await fetchTelegramBotIdentity(identity, { fetchImpl }), { id: 7, username: "retry_bot", firstName: undefined });
  assert.equal(calls.length, 2);
  disposeTelegramClients();
});

test("Agent 主动发送缺会话 ID 或正文时抛明确错误", async () => {
  const sends: unknown[] = [];
  const sender = createTelegramTextVariantSender({
    endpoint: () => ({ token: "1:synthetic" }),
    send: async (...args) => {
      sends.push(args);
      return { messageId: "should-not-be-used" };
    }
  });

  await assert.rejects(
    () => sender({ target: { conversationId: "   " }, data: { text: "你好" } }),
    /Missing telegram conversation id/
  );
  await assert.rejects(
    () => sender({ target: { conversationId: "1001" }, data: { text: "   " } }),
    /Missing telegram message text/
  );
  assert.equal(sends.length, 0, "参数不合法时不得发起发送");
});

test("Agent 主动发送用注入的发送函数并返回 messageId", async () => {
  const sent: Array<{ endpoint: unknown; params: unknown }> = [];
  const sender = createTelegramTextVariantSender({
    endpoint: () => ({ token: "1:synthetic", apiBaseUrl: "https://api.telegram.org" }),
    send: async (endpoint, params) => {
      sent.push({ endpoint, params });
      return { messageId: "4242" };
    }
  });

  const result = await sender({ target: { conversationId: "-100200" }, data: { text: "发给群" } });

  assert.deepEqual(result, { messageId: "4242", conversationKey: "-100200" });
  assert.deepEqual(sent, [{
    endpoint: { token: "1:synthetic", apiBaseUrl: "https://api.telegram.org" },
    params: { chatId: "-100200", text: "发给群" }
  }]);
});

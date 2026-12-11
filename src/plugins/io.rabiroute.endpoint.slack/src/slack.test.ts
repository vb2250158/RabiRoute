import assert from "node:assert/strict";
import test from "node:test";
import {
  SLACK_DEFAULT_API_BASE_URL,
  assertSlackEndpoint,
  createSlackDeduper,
  createSlackSocketMode,
  isSlackUserMessage,
  normalizeSlackApiBaseUrl,
  normalizeSlackError,
  openSlackSocketUrl,
  parseSlackEnvelope,
  sendSlackMessage,
  slackAckPayload,
  slackApiError,
  slackApiOk,
  slackApiUrl,
  slackConversationKey,
  slackDisconnectNeedsReconnect,
  slackIdentityNamespace,
  slackMessageKey,
  slackMessageType,
  slackReplyThreadTs,
  textFromSlackEvent,
  type SlackEndpoint,
  type SlackSocketLike
} from "./slack.js";

const endpoint: SlackEndpoint = { botToken: "xoxb-test", appToken: "xapp-test" };

function jsonResponse(payload: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    json: async () => payload
  } as unknown as Response;
}

function fakeFetch(payload: unknown, calls: Array<{ url: string; init?: RequestInit }> = []): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return jsonResponse(payload);
  }) as typeof fetch;
}

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

class FakeSocket implements SlackSocketLike {
  readonly sent: string[] = [];
  readonly listeners = new Map<string, Array<(event: unknown) => void>>();
  closed = false;

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const current = this.listeners.get(type) ?? [];
    current.push(listener);
    this.listeners.set(type, current);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.emit("close", {});
  }

  emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

test("assertSlackEndpoint 对缺失字段抛出带字段名的错误", () => {
  assert.throws(() => assertSlackEndpoint({}), /slackBotToken/);
  assert.throws(() => assertSlackEndpoint({ botToken: "xoxb" }), /slackAppToken/);
  assert.doesNotThrow(() => assertSlackEndpoint({ botToken: "xoxb", appToken: "xapp" }));
});

test("API 地址归一使用 Slack 默认地址并去掉尾斜杠", () => {
  assert.equal(normalizeSlackApiBaseUrl(""), SLACK_DEFAULT_API_BASE_URL);
  assert.equal(normalizeSlackApiBaseUrl("  https://slack.com/api/  "), "https://slack.com/api");
  assert.equal(slackApiUrl({}, "chat.postMessage"), `${SLACK_DEFAULT_API_BASE_URL}/chat.postMessage`);
});

test("parseSlackEnvelope 区分 hello、events_api、disconnect 与未知帧", () => {
  assert.deepEqual(parseSlackEnvelope({ type: "hello", num_connections: 1 }), { kind: "hello" });

  const parsed = parseSlackEnvelope({
    type: "events_api",
    envelope_id: "env-1",
    payload: { team_id: "T1", event: { type: "message", text: "hi", channel: "C1" } }
  });
  assert.equal(parsed.kind, "events_api");
  if (parsed.kind !== "events_api") return;
  assert.equal(parsed.envelope.envelopeId, "env-1");
  assert.equal(parsed.envelope.teamId, "T1");
  assert.equal(parsed.envelope.event.text, "hi");

  assert.deepEqual(parseSlackEnvelope({ type: "disconnect", reason: "refresh_requested" }), { kind: "disconnect", reason: "refresh_requested" });
  assert.deepEqual(parseSlackEnvelope({ type: "weird" }), { kind: "unknown", type: "weird" });
  assert.deepEqual(parseSlackEnvelope(null), { kind: "unknown" });
  // 没有 event 的 events_api 信封无法入站，按未知处理。
  assert.equal(parseSlackEnvelope({ type: "events_api", envelope_id: "env-2", payload: {} }).kind, "unknown");
});

test("disconnect 的 warning 与 refresh_requested 都需要重新取连接地址", () => {
  assert.equal(slackDisconnectNeedsReconnect("warning"), true);
  assert.equal(slackDisconnectNeedsReconnect("refresh_requested"), true);
  assert.equal(slackDisconnectNeedsReconnect(undefined), true);
  assert.equal(slackDisconnectNeedsReconnect("link_disabled"), false);
});

test("ack 负载形状为 envelope_id + 空 payload", () => {
  assert.deepEqual(slackAckPayload("env-9"), { envelope_id: "env-9", payload: {} });
});

test("isSlackUserMessage 丢弃机器人消息与带 subtype 的系统消息", () => {
  assert.equal(isSlackUserMessage({ type: "message", text: "hi", user: "U1" }), true);
  assert.equal(isSlackUserMessage({ type: "message", text: "hi", bot_id: "B1" }), false);
  assert.equal(isSlackUserMessage({ type: "message", text: "hi", subtype: "bot_message" }), false);
  assert.equal(isSlackUserMessage({ type: "message", subtype: "file_share", text: "hi" }), false);
  assert.equal(isSlackUserMessage({ type: "reaction_added" }), false);
  assert.equal(isSlackUserMessage(undefined), false);
});

test("textFromSlackEvent 归一正文、图片与文件占位", () => {
  assert.equal(textFromSlackEvent({ text: "  hello  " }), "hello");
  assert.equal(textFromSlackEvent({ text: "看图", files: [{ mimetype: "image/png" }] }), "看图 [image]");
  assert.equal(textFromSlackEvent({ text: "", files: [{ mimetype: "application/pdf" }] }), "[file]");
  assert.equal(textFromSlackEvent({ text: "", files: [{ mimetype: "image/jpeg" }, { mimetype: "text/plain" }] }), "[image] [file]");
  assert.equal(textFromSlackEvent({}), "");
  assert.equal(textFromSlackEvent(null), "");
});

test("slackMessageType 依据附件类型判定 text / image / file", () => {
  assert.equal(slackMessageType({ text: "hi" }), "text");
  assert.equal(slackMessageType({ text: "", files: [{ mimetype: "image/png" }] }), "image");
  assert.equal(slackMessageType({ files: [{ mimetype: "image/png" }, { mimetype: "application/zip" }] }), "file");
});

test("会话键按私聊、频道与线程区分", () => {
  assert.equal(slackConversationKey({ channel: "D1", channel_type: "im" }), "dm:D1");
  assert.equal(slackConversationKey({ channel: "C1", channel_type: "channel" }), "channel:C1");
  assert.equal(slackConversationKey({ channel: "C1", channel_type: "channel", thread_ts: "111.1" }), "channel:C1#111.1");
  assert.equal(slackConversationKey({ channel: "D1", channel_type: "im", thread_ts: "222.2" }), "dm:D1#222.2");
  assert.equal(slackConversationKey({}), "");
});

test("回复引用只在 thread_ts 与自身 ts 不同时成立", () => {
  assert.equal(slackReplyThreadTs({ ts: "1.1", thread_ts: "1.1" }), undefined);
  assert.equal(slackReplyThreadTs({ ts: "2.2", thread_ts: "1.1" }), "1.1");
  assert.equal(slackReplyThreadTs({ ts: "1.1" }), undefined);
});

test("消息 ID 优先用 client_msg_id，身份命名空间按工作区", () => {
  assert.equal(slackMessageKey({ ts: "1.1", client_msg_id: "cid-1" }), "cid-1");
  assert.equal(slackMessageKey({ ts: "1.1" }), "1.1");
  assert.equal(slackMessageKey({}), "");
  assert.equal(slackIdentityNamespace("T123"), "workspace:T123");
  assert.equal(slackIdentityNamespace(""), undefined);
  assert.equal(slackIdentityNamespace(undefined), undefined);
});

test("slackApiOk 只认 ok:true，错误文本取 error 字段", () => {
  assert.equal(slackApiOk({ ok: true }), true);
  assert.equal(slackApiOk({ ok: false, error: "channel_not_found" }), false);
  assert.equal(slackApiOk(undefined), false);
  assert.equal(slackApiError({ ok: false, error: "channel_not_found" }), "channel_not_found");
  assert.equal(slackApiError({ ok: false }), "unknown_error");
});

test("normalizeSlackError 处理 Error、字符串与带 code 的对象", () => {
  assert.equal(normalizeSlackError(new Error("boom")), "boom");
  const coded = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
  assert.equal(normalizeSlackError(coded), "ECONNRESET: socket hang up");
  assert.equal(normalizeSlackError("plain"), "plain");
  assert.equal(normalizeSlackError({ code: "EAI_AGAIN", message: "dns" }), "EAI_AGAIN: dns");
  assert.equal(normalizeSlackError({ error: "invalid_auth" }), "invalid_auth");
  assert.equal(normalizeSlackError(42), "42");
});

test("去重按消息 ID 生效，容量上限丢最旧", () => {
  const dedupe = createSlackDeduper(2);
  assert.equal(dedupe.admit("a"), true);
  assert.equal(dedupe.admit("a"), false);
  assert.equal(dedupe.admit("b"), true);
  assert.equal(dedupe.size(), 2);
  // 超出容量后 a 被淘汰，重新出现时可再次入站。
  assert.equal(dedupe.admit("c"), true);
  assert.equal(dedupe.size(), 2);
  assert.equal(dedupe.admit("a"), true);
  // 没有稳定 ID 时不拦截，宁可重复也不丢消息。
  assert.equal(dedupe.admit(""), true);
  assert.equal(dedupe.admit(""), true);
  dedupe.clear();
  assert.equal(dedupe.size(), 0);
});

test("openSlackSocketUrl 用 App-Level Token 取 WSS 地址", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const url = await openSlackSocketUrl(endpoint, { fetchImpl: fakeFetch({ ok: true, url: "wss://wss-primary.slack.com/link/?ticket=1" }, calls) });
  assert.equal(url, "wss://wss-primary.slack.com/link/?ticket=1");
  assert.equal(calls[0]?.url, `${SLACK_DEFAULT_API_BASE_URL}/apps.connections.open`);
  const headers = calls[0]?.init?.headers as Record<string, string>;
  assert.equal(headers.authorization, "Bearer xapp-test");
  assert.equal(headers["content-type"], "application/x-www-form-urlencoded");
  // App Token 错误时 surfacing 平台 error 文本。
  await assert.rejects(
    () => openSlackSocketUrl(endpoint, { fetchImpl: fakeFetch({ ok: false, error: "invalid_auth" }) }),
    /invalid_auth/
  );
});

test("sendSlackMessage 构造 chat.postMessage 请求体并识别 ok:false", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const sent = await sendSlackMessage(endpoint, { channel: "C1", text: "hello", threadTs: "1.1" }, {
    fetchImpl: fakeFetch({ ok: true, ts: "9.9", channel: "C1" }, calls)
  });
  assert.equal(sent.messageId, "9.9");
  assert.equal(calls[0]?.url, `${SLACK_DEFAULT_API_BASE_URL}/chat.postMessage`);
  const headers = calls[0]?.init?.headers as Record<string, string>;
  assert.equal(headers.authorization, "Bearer xoxb-test");
  assert.match(String(headers["content-type"]), /application\/json/);
  assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), { channel: "C1", text: "hello", thread_ts: "1.1" });

  await assert.rejects(
    () => sendSlackMessage(endpoint, { channel: "C1", text: "hello" }, { fetchImpl: fakeFetch({ ok: false, error: "not_in_channel" }) }),
    /not_in_channel/
  );
  await assert.rejects(() => sendSlackMessage(endpoint, { channel: "", text: "hello" }), /channel/);
  await assert.rejects(() => sendSlackMessage(endpoint, { channel: "C1", text: "   " }), /正文/);
  await assert.rejects(() => sendSlackMessage({ botToken: "", appToken: "xapp" }, { channel: "C1", text: "x" }), /slackBotToken/);
});

test("Socket Mode 先 ack 后处理，disconnect 后重新取地址重连", async () => {
  let connectionOpens = 0;
  const sockets: FakeSocket[] = [];
  const fetchImpl = (async (url: string | URL | Request) => {
    connectionOpens += 1;
    assert.match(String(url), /apps\.connections\.open$/);
    return jsonResponse({ ok: true, url: `wss://fake/${connectionOpens}` });
  }) as typeof fetch;

  const observed: Array<{ envelopeId: string; ackedFirst: boolean }> = [];
  const session = createSlackSocketMode({
    endpoint,
    fetchImpl,
    reconnectDelayMs: 1,
    maxReconnectDelayMs: 1,
    socketFactory: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    onEvent: envelope => {
      const socket = sockets[sockets.length - 1];
      observed.push({ envelopeId: envelope.envelopeId, ackedFirst: socket.sent.some(item => item.includes(envelope.envelopeId)) });
    }
  });

  // 等首次 apps.connections.open + 建连完成。
  await delay(10);
  assert.equal(connectionOpens, 1);
  assert.equal(sockets.length, 1);
  assert.equal(session.isConnected(), false);

  sockets[0].emit("message", { data: JSON.stringify({ type: "hello", num_connections: 1 }) });
  await session.ready;
  assert.equal(session.isConnected(), true);

  sockets[0].emit("message", {
    data: JSON.stringify({ type: "events_api", envelope_id: "env-1", payload: { team_id: "T1", event: { type: "message", text: "hi", channel: "C1" } } })
  });
  await delay(10);
  assert.deepEqual(observed, [{ envelopeId: "env-1", ackedFirst: true }]);
  assert.deepEqual(JSON.parse(sockets[0].sent[0]), { envelope_id: "env-1", payload: {} });

  // 服务端要求刷新连接：必须重新取地址而不是复用旧 WSS。
  sockets[0].emit("message", { data: JSON.stringify({ type: "disconnect", reason: "refresh_requested" }) });
  await delay(40);
  assert.equal(connectionOpens, 2);
  assert.equal(sockets.length, 2);

  await session.close();
  assert.equal(sockets[1].closed, true);
});

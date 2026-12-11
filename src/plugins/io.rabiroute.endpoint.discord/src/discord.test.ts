import assert from "node:assert/strict";
import test from "node:test";
import {
  DISCORD_INTENTS,
  assertDiscordEndpoint,
  attachmentsFromDiscordEvent,
  createDiscordDedupe,
  discordGatewaySocketUrl,
  discordIdentifyPayload,
  discordReconnectDelayMs,
  discordResumePayload,
  fetchDiscordGateway,
  initialDiscordGatewayState,
  nextGatewayAction,
  normalizeDiscordError,
  normalizeDiscordMessage,
  sendDiscordMessage,
  textFromDiscordEvent,
  type DiscordGatewayAction,
  type DiscordGatewayState
} from "./discord.js";
import { discordTextVariant, sendDiscordTextVariant } from "./discordVariant.js";

function actionKinds(actions: DiscordGatewayAction[]): string[] {
  return actions.map(action => action.kind);
}

test("Discord 端点校验会指出缺失字段", () => {
  assert.throws(() => assertDiscordEndpoint({}), /discordBotToken/);
  assert.throws(() => assertDiscordEndpoint({ token: "   " }), /discordBotToken/);
  assert.throws(() => assertDiscordEndpoint({ token: "bot-token" }), /discordApplicationId/);
  assert.doesNotThrow(() => assertDiscordEndpoint({ token: "bot-token", applicationId: "123" }));
});

test("Discord 正文归一覆盖文本、附件、贴纸与空事件", () => {
  assert.equal(textFromDiscordEvent({ content: "  你好  " }), "你好");
  assert.equal(textFromDiscordEvent({ attachments: [{ id: "a1", filename: "p.png", content_type: "image/png" }] }), "[image]");
  assert.equal(textFromDiscordEvent({ attachments: [{ id: "a2", filename: "v.mp4", content_type: "video/mp4" }] }), "[video]");
  assert.equal(textFromDiscordEvent({ attachments: [{ id: "a3", filename: "d.zip", content_type: "application/zip" }] }), "[file]");
  assert.equal(
    textFromDiscordEvent({
      content: "看这个",
      attachments: [
        { id: "i", filename: "i.png", content_type: "image/png" },
        { id: "m", filename: "m.mp4", content_type: "video/mp4" },
        { id: "f", filename: "f.txt", content_type: "text/plain" }
      ],
      sticker_items: [{ id: "s1", name: "wave" }]
    }),
    "看这个 [image] [video] [file] [sticker]"
  );
  assert.equal(textFromDiscordEvent({ sticker_items: [{ id: "s1" }] }), "[sticker]");
  assert.equal(textFromDiscordEvent({}), "");
  assert.equal(textFromDiscordEvent(null), "");
});

test("Discord 附件按 content_type 分类并保留平台元数据", () => {
  const records = attachmentsFromDiscordEvent({
    id: "m1",
    attachments: [
      { id: "1", filename: "photo.png", content_type: "image/png", size: 42 },
      { id: "2", filename: "clip.mp4", content_type: "video/mp4" },
      { id: "3", filename: "voice.ogg", content_type: "audio/ogg" },
      { id: "4", filename: "no-type.bin" },
      { filename: "missing-id.bin" }
    ]
  });
  assert.deepEqual(records.map(record => record.kind), ["image", "video", "audio", "file"]);
  assert.deepEqual(records[0], {
    id: "1",
    kind: "image",
    name: "photo.png",
    status: "ready",
    mimeType: "image/png",
    size: 42,
    sourceMessageId: "m1"
  });
  assert.equal(records[3].mimeType, undefined);
});

test("Discord 服务器消息归一保留会话键、身份、回复引用", () => {
  const record = normalizeDiscordMessage({
    id: "m1",
    channel_id: "c1",
    guild_id: "g1",
    content: "  hello  ",
    author: { id: "u1", username: "alice", global_name: "Alice", bot: false },
    message_reference: { message_id: "m0" },
    timestamp: "2026-01-01T00:00:00.000Z"
  }, { applicationId: "app-1", botUserId: "bot-1", now: 1_767_225_600 });

  assert.ok(record);
  assert.equal(record.conversationId, "guild:g1#c1");
  assert.equal(record.chatId, "c1");
  assert.equal(record.groupId, "g1");
  assert.equal(record.adapterType, "discord");
  assert.equal(record.endpointType, "discord");
  assert.equal(record.rawMessage, "hello");
  assert.equal(record.messageId, "m1");
  assert.equal(record.senderStableId, "u1");
  assert.equal(record.senderId, "u1");
  assert.equal(record.userId, "u1");
  assert.equal(record.senderName, "Alice");
  assert.equal(record.senderIdentityTrusted, true);
  assert.equal(record.identityNamespace, "bot:app-1");
  assert.equal(record.repliedMessageId, "m0");
  assert.equal(record.messageType, "text");
  assert.equal(record.isSelf, false);
  assert.equal(record.time, 1_767_225_600);
  assert.equal(record.botUserId, "bot-1");
  assert.deepEqual(record.segments, [{ type: "text", data: { content: "hello" } }]);
  assert.equal(record.raw, record.raw);
});

test("Discord 私信没有 guild 时使用 dm 会话键", () => {
  const record = normalizeDiscordMessage({
    id: "m2",
    channel_id: "dm-channel",
    content: "hi",
    author: { id: "u2", username: "bob" }
  }, { applicationId: "app-1", now: 10 });
  assert.ok(record);
  assert.equal(record.conversationId, "dm:dm-channel");
  assert.equal(record.groupId, undefined);
  assert.equal(record.senderName, "bob");
  assert.equal(record.isSelf, false);
  assert.equal(record.messageType, "text");
});

test("Discord 归一识别自身与其它机器人消息", () => {
  const otherBot = normalizeDiscordMessage({
    id: "m3",
    channel_id: "c1",
    guild_id: "g1",
    content: "bot output",
    author: { id: "u9", username: "helper", bot: true }
  }, { applicationId: "app-1", now: 1 });
  assert.equal(otherBot?.isSelf, true);

  const selfByUserId = normalizeDiscordMessage({
    id: "m4",
    channel_id: "c1",
    guild_id: "g1",
    content: "self echo",
    author: { id: "bot-1", username: "rabi" }
  }, { applicationId: "app-1", botUserId: "bot-1", now: 1 });
  assert.equal(selfByUserId?.isSelf, true);
  assert.equal(selfByUserId?.senderStableId, "bot-1");
});

test("Discord 附件消息与空事件的归一", () => {
  const image = normalizeDiscordMessage({
    id: "m5",
    channel_id: "c1",
    guild_id: "g1",
    author: { id: "u1", username: "alice" },
    attachments: [{ id: "a1", filename: "p.png", content_type: "image/png" }]
  }, { applicationId: "app-1", now: 2 });
  assert.equal(image?.messageType, "image");
  assert.equal(image?.rawMessage, "[image]");
  assert.equal(image?.attachments.length, 1);
  assert.equal(normalizeDiscordMessage({}, { applicationId: "app-1" }), null);
  assert.equal(normalizeDiscordMessage({ id: "m6" }, { applicationId: "app-1" }), null);
});

test("Discord 错误归一覆盖 Error、字符串与带 code 的对象", () => {
  const withCode = Object.assign(new Error("boom"), { code: "ECONNRESET" });
  assert.equal(normalizeDiscordError(withCode), "ECONNRESET: boom");
  assert.equal(normalizeDiscordError(new Error("plain")), "plain");
  assert.equal(normalizeDiscordError("raw text"), "raw text");
  assert.equal(normalizeDiscordError({ code: 40001, message: "Unauthorized" }), "40001: Unauthorized");
  assert.equal(normalizeDiscordError({ message: "only message" }), "only message");
  assert.equal(normalizeDiscordError({ code: "EPIPE" }), "EPIPE");
  assert.equal(normalizeDiscordError(null), "null");
});

test("Discord 发送构造正确的 REST 请求体并屏蔽误 @", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      text: async () => JSON.stringify({ id: "sent-1", channel_id: "c1" })
    } as unknown as Response;
  }) as unknown as typeof fetch;

  const result = await sendDiscordMessage(
    { token: "bot-token", applicationId: "app-1" },
    { channelId: "1234567890", text: "  你好  " },
    { fetch: fakeFetch }
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://discord.com/api/v10/channels/1234567890/messages");
  assert.equal(calls[0].init.method, "POST");
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers.Authorization, "Bot bot-token");
  assert.equal(headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
    content: "你好",
    allowed_mentions: { parse: [] }
  });
  assert.equal(result.messageId, "sent-1");
});

test("Discord 发送支持自定义 API 地址并归一失败响应", async () => {
  const calls: string[] = [];
  const failingFetch = (async (url: string | URL | Request) => {
    calls.push(String(url));
    return {
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      text: async () => "{\"message\":\"401: Unauthorized\"}"
    } as unknown as Response;
  }) as unknown as typeof fetch;

  await assert.rejects(
    () => sendDiscordMessage(
      { token: "bot-token", applicationId: "app-1", apiBaseUrl: "https://discord.example/api/v10/" },
      { channelId: "42", text: "hi" },
      { fetch: failingFetch }
    ),
    /Discord 发送失败：401 Unauthorized/
  );
  assert.equal(calls[0], "https://discord.example/api/v10/channels/42/messages");
  await assert.rejects(
    () => sendDiscordMessage({ token: "bot-token", applicationId: "app-1" }, { channelId: "42", text: "   " }),
    /缺少 Discord 消息正文/
  );
  await assert.rejects(
    () => sendDiscordMessage({ applicationId: "app-1" } as never, { channelId: "42", text: "hi" }),
    /discordBotToken/
  );
});

test("Discord 去重按消息 ID 生效并在超出容量时丢最旧", () => {
  const dedupe = createDiscordDedupe(2);
  assert.equal(dedupe.admit("m1"), true);
  assert.equal(dedupe.admit("m2"), true);
  assert.equal(dedupe.admit("m1"), false);
  assert.equal(dedupe.admit("m3"), true);
  assert.equal(dedupe.size, 2);
  // m1 已被挤出窗口，因此不视为重复；这正是固定内存上限的取舍。
  assert.equal(dedupe.admit("m1"), true);
  assert.equal(dedupe.admit(""), false);
});

test("Discord Gateway 状态机：HELLO 启动心跳，READY 记录会话", () => {
  let transition = nextGatewayAction(initialDiscordGatewayState(), { kind: "opened" });
  assert.equal(transition.state.connected, true);
  assert.deepEqual(transition.actions, []);

  transition = nextGatewayAction(transition.state, { kind: "frame", frame: { op: 10, d: { heartbeat_interval: 41_250 } } });
  assert.deepEqual(actionKinds(transition.actions), ["start_heartbeat", "identify"]);
  assert.equal(transition.state.heartbeatIntervalMs, 41_250);
  assert.deepEqual(transition.actions[0], { kind: "start_heartbeat", intervalMs: 41_250 });

  transition = nextGatewayAction(transition.state, {
    kind: "frame",
    frame: { op: 0, s: 1, t: "READY", d: { session_id: "session-1", resume_gateway_url: "wss://resume.example", user: { id: "bot-1" } } }
  });
  assert.deepEqual(actionKinds(transition.actions), ["ready"]);
  assert.deepEqual(transition.actions[0], { kind: "ready", sessionId: "session-1", resumed: false });
  assert.equal(transition.state.sessionId, "session-1");
  assert.equal(transition.state.resumeGatewayUrl, "wss://resume.example");
  assert.equal(transition.state.botUserId, "bot-1");
  assert.equal(transition.state.sequence, 1);
});

test("Discord Gateway 状态机：心跳、ACK 与僵尸连接", () => {
  const readyState = {
    ...initialDiscordGatewayState(),
    connected: true,
    heartbeatIntervalMs: 30_000,
    sequence: 7
  };

  let transition = nextGatewayAction(readyState, { kind: "heartbeat_tick" });
  assert.deepEqual(transition.actions, [{ kind: "send_heartbeat", payload: { op: 1, d: 7 } }]);
  assert.equal(transition.state.awaitingHeartbeatAck, true);

  transition = nextGatewayAction(transition.state, { kind: "frame", frame: { op: 11 } });
  assert.deepEqual(transition.actions, []);
  assert.equal(transition.state.awaitingHeartbeatAck, false);

  const zombie = nextGatewayAction({ ...transition.state, awaitingHeartbeatAck: true }, { kind: "heartbeat_tick" });
  assert.deepEqual(zombie.actions, [{ kind: "close", reason: "Discord 心跳未收到 ACK。" }]);
  assert.equal(zombie.state.awaitingHeartbeatAck, false);
});

test("Discord Gateway 状态机：服务端心跳请求与 MESSAGE_CREATE 推进序号", () => {
  let transition = nextGatewayAction({ ...initialDiscordGatewayState(), connected: true, sequence: 3 }, {
    kind: "frame",
    frame: { op: 1 }
  });
  assert.deepEqual(transition.actions, [{ kind: "send_heartbeat", payload: { op: 1, d: 3 } }]);

  transition = nextGatewayAction({ ...transition.state, awaitingHeartbeatAck: false }, {
    kind: "frame",
    frame: { op: 0, s: 9, t: "MESSAGE_CREATE", d: { id: "m1" } }
  });
  assert.deepEqual(transition.actions, []);
  assert.equal(transition.state.sequence, 9);
});

test("Discord Gateway 状态机：RESUME 与 IDENTIFY 的选择", () => {
  const withSession = {
    ...initialDiscordGatewayState(),
    connected: true,
    sessionId: "session-1",
    sequence: 12,
    resumeGatewayUrl: "wss://resume.example"
  };
  let transition = nextGatewayAction(withSession, { kind: "frame", frame: { op: 10, d: { heartbeat_interval: 5_000 } } });
  assert.deepEqual(actionKinds(transition.actions), ["start_heartbeat", "resume"]);

  const withoutSequence = { ...withSession, sequence: null };
  transition = nextGatewayAction(withoutSequence, { kind: "frame", frame: { op: 10, d: {} } });
  assert.deepEqual(actionKinds(transition.actions), ["start_heartbeat", "identify"]);
  // HELLO 缺少 heartbeat_interval 时退回 Discord 默认值，避免 0 毫秒心跳打爆接口。
  assert.equal(transition.state.heartbeatIntervalMs, 41_250);
});

test("Discord Gateway 状态机：断线退避与致命关闭码", () => {
  let state: DiscordGatewayState = {
    ...initialDiscordGatewayState(),
    connected: true,
    sessionId: "s",
    sequence: 2,
    resumeGatewayUrl: "wss://resume"
  };

  let transition = nextGatewayAction(state, { kind: "closed", code: 1006, reason: "" });
  assert.deepEqual(transition.actions, [{ kind: "reconnect", delayMs: 1_000, reason: "Discord 连接已关闭（关闭码 1006）。" }]);
  assert.equal(transition.state.failures, 1);

  state = transition.state;
  transition = nextGatewayAction(state, { kind: "closed", code: 1006 });
  assert.deepEqual(transition.actions, [{ kind: "reconnect", delayMs: 2_000, reason: "Discord 连接已关闭（关闭码 1006）。" }]);
  assert.equal(transition.state.failures, 2);

  const fatal = nextGatewayAction(state, { kind: "closed", code: 4004, reason: "Authentication failed." });
  assert.deepEqual(actionKinds(fatal.actions), ["stop"]);
  assert.match((fatal.actions[0] as { reason: string }).reason, /4004/);
});

test("Discord Gateway 状态机：会话失效关闭码清空 resume 信息", () => {
  const state = { ...initialDiscordGatewayState(), connected: true, sessionId: "s", sequence: 5, resumeGatewayUrl: "wss://resume" };
  const transition = nextGatewayAction(state, { kind: "closed", code: 4007, reason: "invalid seq" });
  assert.deepEqual(actionKinds(transition.actions), ["reconnect"]);
  assert.equal(transition.state.sessionId, null);
  assert.equal(transition.state.sequence, null);
  assert.equal(transition.state.resumeGatewayUrl, null);
});

test("Discord Gateway 状态机：INVALID_SESSION 与 RECONNECT 关闭当前连接", () => {
  const state = { ...initialDiscordGatewayState(), connected: true, sessionId: "s", sequence: 5, resumeGatewayUrl: "wss://resume" };
  const resumable = nextGatewayAction(state, { kind: "frame", frame: { op: 9, d: true } });
  assert.deepEqual(actionKinds(resumable.actions), ["close"]);
  assert.equal(resumable.state.sessionId, "s");

  const fatal = nextGatewayAction(state, { kind: "frame", frame: { op: 9, d: false } });
  assert.deepEqual(actionKinds(fatal.actions), ["close"]);
  assert.equal(fatal.state.sessionId, null);
  assert.equal(fatal.state.sequence, null);

  const reconnect = nextGatewayAction(state, { kind: "frame", frame: { op: 7 } });
  assert.deepEqual(reconnect.actions, [{ kind: "close", reason: "Discord 服务端要求重连。" }]);
});

test("Discord Gateway 状态机：停止后任何事件都不再重连", () => {
  const stopped = { ...initialDiscordGatewayState({ active: false }), connected: true, failures: 3 };
  for (const event of [{ kind: "opened" as const }, { kind: "closed" as const, code: 1006 }, { kind: "heartbeat_tick" as const }, { kind: "frame" as const, frame: { op: 10, d: {} } }]) {
    const transition = nextGatewayAction(stopped, event);
    assert.deepEqual(actionKinds(transition.actions), ["stop"]);
    assert.equal(transition.state.connected, false);
  }
});

test("Discord 重连退避是 1s 倍增至 30s 上限", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7].map(discordReconnectDelayMs), [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
  assert.equal(discordReconnectDelayMs(0), 1_000);
  assert.equal(discordReconnectDelayMs(-5), 1_000);
});

test("Discord IDENTIFY / RESUME / Gateway 地址符合协议", () => {
  const identify = discordIdentifyPayload("bot-token");
  assert.equal(identify.op, 2);
  assert.deepEqual(identify.d, {
    token: "bot-token",
    intents: DISCORD_INTENTS,
    properties: { os: process.platform, browser: "RabiRoute", device: "RabiRoute" }
  });
  assert.equal(DISCORD_INTENTS, 33281);

  const resume = discordResumePayload("bot-token", "session-1", 42);
  assert.deepEqual(resume, { op: 6, d: { token: "bot-token", session_id: "session-1", seq: 42 } });

  assert.equal(discordGatewaySocketUrl("wss://gateway.discord.gg"), "wss://gateway.discord.gg/?v=10&encoding=json");
  assert.equal(discordGatewaySocketUrl("wss://resume.example/"), "wss://resume.example/?v=10&encoding=json");
  assert.throws(() => discordGatewaySocketUrl("   "), /Gateway 地址/);
});

test("Discord Gateway 查询读取 url 与 shard_count", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      json: async () => ({ url: "wss://gateway.discord.gg", shards: 2, shard_count: 2 })
    } as unknown as Response;
  }) as unknown as typeof fetch;

  const info = await fetchDiscordGateway({ token: "bot-token", applicationId: "app-1" }, { fetch: fakeFetch });
  assert.deepEqual(info, { url: "wss://gateway.discord.gg", shardCount: 2 });
  assert.equal(calls[0].url, "https://discord.com/api/v10/gateway/bot");
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, "Bot bot-token");

  const failing = (async () => ({
    ok: false,
    status: 401,
    statusText: "Unauthorized",
    json: async () => ({})
  }) as unknown as Response) as unknown as typeof fetch;
  await assert.rejects(() => fetchDiscordGateway({ token: "bot-token", applicationId: "app-1" }, { fetch: failing }), /Discord Gateway 查询失败：401/);

  const missingUrl = (async () => ({
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => ({})
  }) as unknown as Response) as unknown as typeof fetch;
  await assert.rejects(() => fetchDiscordGateway({ token: "bot-token", applicationId: "app-1" }, { fetch: missingUrl }), /缺少 url/);
});

test("Discord 主动发送在缺少目标或正文时抛明确错误", async () => {
  const base = { deliveryId: "delivery-1", gatewayId: "gateway-1", routeId: "route-1", sourceDataDirs: [] };
  await assert.rejects(
    () => sendDiscordTextVariant({ ...base, target: { conversationId: "   " }, data: { text: "你好" } }),
    /Missing discord conversation id/
  );
  await assert.rejects(
    () => sendDiscordTextVariant({ ...base, target: { conversationId: "channel-1" }, data: { text: "   " } }),
    /Missing discord message text/
  );
});

test("Discord 主动发送用注入的发送函数返回 messageId", async () => {
  const calls: Array<{ channelId: string; text?: string }> = [];
  const result = await sendDiscordTextVariant({
    deliveryId: "delivery-2",
    gatewayId: "gateway-1",
    routeId: "route-1",
    target: { conversationId: "  channel-1  ", targetType: "group" },
    data: { text: "你好" },
    sourceDataDirs: []
  }, {
    endpoint: { token: "bot-token", applicationId: "app-1" },
    send: async (_endpoint, params) => {
      calls.push({ channelId: params.channelId, text: params.text });
      return { messageId: " sent-9 " };
    }
  });
  assert.deepEqual(result, { messageId: "sent-9", conversationKey: "channel-1" });
  assert.deepEqual(calls, [{ channelId: "channel-1", text: "你好" }]);
  assert.equal(discordTextVariant.type, "discord.text");
  assert.equal(discordTextVariant.contractVersion, 1);
  assert.equal(discordTextVariant.operation, "sendDiscordTextVariant");
  assert.deepEqual(discordTextVariant.paramsSchema, {
    type: "object",
    additionalProperties: false,
    required: ["target", "conversationId"],
    properties: {
      target: { enum: ["private", "group"] },
      conversationId: { type: "string", pattern: "\\S" }
    }
  });
  assert.equal(discordTextVariant.dataSchema.additionalProperties, false);
  assert.deepEqual(discordTextVariant.dataSchema.required, ["text"]);
  assert.equal(discordTextVariant.readText({ text: "完整正文" }), "完整正文");
});

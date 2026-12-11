/**
 * Discord 协议实现：Gateway 心跳/重连状态机、消息归一、REST 出站与错误归一。
 *
 * 本文件刻意不导入任何宿主模块，让 node:test 可以不启动宿主、不联网地覆盖全部协议判定。
 * 需要宿主能力的部分（状态文件、消息记录、投递）全部留在 adapters/discordAdapter.ts。
 */

/** Discord 官方 REST 版本入口，route 字段留空时使用。 */
export const DISCORD_API_BASE_URL = "https://discord.com/api/v10";

/**
 * GUILDS(1) | GUILD_MESSAGES(512) | DIRECT_MESSAGES(4096) | MESSAGE_CONTENT(32768)。
 * MESSAGE_CONTENT 是特权 intent，必须在开发者后台显式打开，否则正文为空。
 */
export const DISCORD_INTENTS = 33281;

/** 断线重连退避上限；超过该值继续按该值重试，避免无限拉长恢复时间。 */
export const DISCORD_MAX_RECONNECT_DELAY_MS = 30_000;

/** 这些关闭码表示凭据、intent 或分片配置不可接受，重试没有意义。 */
const DISCORD_FATAL_CLOSE_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014]);

/** 这些关闭码表示会话已失效，必须丢弃 session 并重新 IDENTIFY。 */
const DISCORD_SESSION_RESET_CLOSE_CODES = new Set([4007, 4009]);

const DEFAULT_HEARTBEAT_INTERVAL_MS = 41_250;

export type DiscordEndpoint = {
  /** Bot token，REST 与 Gateway 共用。 */
  token: string;
  /** 应用 ID，用于把身份命名空间固定到某个机器人，避免多实例串号。 */
  applicationId: string;
  /** REST 基地址，默认 https://discord.com/api/v10。 */
  apiBaseUrl?: string;
};

export type DiscordSendParams = {
  channelId: string;
  text?: string;
  content?: string;
};

export type DiscordSendResult = {
  messageId?: string;
  raw?: unknown;
};

/** 与宿主 MessageAttachmentRecord 结构兼容；这里不下载文件，只保留平台可见元数据。 */
export type DiscordAttachmentRecord = {
  id: string;
  kind: "image" | "video" | "audio" | "file";
  name: string;
  mimeType?: string;
  size?: number;
  status: "ready" | "unavailable";
  error?: string;
  sourceMessageId?: string;
};

/** 归一后的入站记录：字段与宿主 EndpointMessageRecord 对齐，adapter 只补 instanceId。 */
export type DiscordInboundRecord = {
  time: number;
  adapterType: "discord";
  endpointType: "discord";
  rawMessage: string;
  messageId: string;
  conversationId: string;
  chatId?: string;
  groupId?: string;
  userId?: string;
  senderId?: string;
  senderStableId?: string;
  senderIdentityTrusted: true;
  senderName?: string;
  identityNamespace?: string;
  messageType: string;
  repliedMessageId?: string;
  isSelf: boolean;
  segments: unknown[];
  attachments: DiscordAttachmentRecord[];
  botUserId?: string;
  raw: unknown;
};

export type DiscordGatewayInfo = {
  url: string;
  shardCount: number;
};

export type DiscordGatewayPayload = { op: number; d: unknown };

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function stringValue(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

/**
 * 只校验 token 的入口供纯 REST 调用使用；启动配置仍走 assertDiscordEndpoint，
 * 由它同时要求应用 ID 以建立稳定身份命名空间。
 */
function assertDiscordToken(endpoint: Partial<DiscordEndpoint>): void {
  if (!endpoint.token?.trim()) {
    throw new Error("缺少 Discord 机器人 token（discordBotToken）。");
  }
}

export function assertDiscordEndpoint(endpoint: Partial<DiscordEndpoint>): asserts endpoint is DiscordEndpoint {
  assertDiscordToken(endpoint);
  if (!endpoint.applicationId?.trim()) {
    throw new Error("缺少 Discord 应用 ID（discordApplicationId）。");
  }
}

export function normalizeDiscordError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as Error & { code?: string }).code;
    return code ? `${code}: ${error.message}` : error.message;
  }
  if (error && typeof error === "object") {
    const record = error as { code?: unknown; message?: unknown };
    const code = stringValue(record.code);
    const message = stringValue(record.message);
    if (code && message) return `${code}: ${message}`;
    if (message) return message;
    if (code) return code;
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }
  return String(error);
}

export function discordApiBase(endpoint: Pick<DiscordEndpoint, "apiBaseUrl">): string {
  const configured = stringValue(endpoint.apiBaseUrl).replace(/\/+$/, "");
  return configured || DISCORD_API_BASE_URL;
}

/**
 * Route 字段到端点配置的单一归一入口。adapter 与主动发送用的 send variant
 * 都从这里读同一组 `discord*` 字段，避免两处出现配置漂移。
 */
export function discordEndpointFromValues(values: Readonly<Record<string, unknown>>): DiscordEndpoint {
  const read = (key: string): string => (typeof values[key] === "string" ? (values[key] as string).trim() : "");
  return {
    token: read("discordBotToken"),
    applicationId: read("discordApplicationId"),
    apiBaseUrl: read("discordApiBaseUrl")
  };
}

function attachmentKind(contentType: string): DiscordAttachmentRecord["kind"] {
  const type = contentType.toLowerCase();
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/")) return "video";
  if (type.startsWith("audio/")) return "audio";
  return "file";
}

/** Discord 只给出三种可读占位；音频按普通文件处理，避免伪造平台不支持的语音类型。 */
export function discordAttachmentPlaceholder(kind: string): string {
  if (kind === "image") return "[image]";
  if (kind === "video") return "[video]";
  return "[file]";
}

export function attachmentsFromDiscordEvent(event: unknown): DiscordAttachmentRecord[] {
  const message = asRecord(event);
  const sourceMessageId = stringValue(message.id);
  const rawAttachments = Array.isArray(message.attachments) ? message.attachments : [];
  const records: DiscordAttachmentRecord[] = [];
  for (const value of rawAttachments) {
    const attachment = asRecord(value);
    const id = stringValue(attachment.id);
    if (!id) continue;
    const contentType = stringValue(attachment.content_type);
    const record: DiscordAttachmentRecord = {
      id,
      kind: attachmentKind(contentType),
      name: stringValue(attachment.filename) || id,
      status: "ready"
    };
    if (contentType) record.mimeType = contentType;
    const size = attachment.size;
    if (typeof size === "number" && Number.isFinite(size) && size >= 0) record.size = size;
    if (sourceMessageId) record.sourceMessageId = sourceMessageId;
    records.push(record);
  }
  return records;
}

/** 正文归一：纯文本 + 附件占位 + 贴纸占位；空事件返回空串，由调用方决定兜底。 */
export function textFromDiscordEvent(event: unknown): string {
  const message = asRecord(event);
  const parts: string[] = [];
  const content = stringValue(message.content);
  if (content) parts.push(content);
  for (const attachment of attachmentsFromDiscordEvent(event)) {
    parts.push(discordAttachmentPlaceholder(attachment.kind));
  }
  const stickers = Array.isArray(message.sticker_items) ? message.sticker_items : [];
  for (const sticker of stickers) {
    if (!sticker) continue;
    parts.push("[sticker]");
  }
  return parts.join(" ").trim();
}

export function messageTypeFromDiscordEvent(event: unknown): string {
  const message = asRecord(event);
  const content = stringValue(message.content);
  const attachments = attachmentsFromDiscordEvent(event);
  const stickers = Array.isArray(message.sticker_items) ? message.sticker_items.length : 0;
  if (content && attachments.length) return "mixed";
  if (content) return "text";
  if (attachments.length) return attachments[0].kind;
  if (stickers) return "sticker";
  return "unknown";
}

/**
 * 服务器频道带 guild 前缀，私信没有 guild；两种场景的 channel_id 语义不同，
 * 因此会话键必须把 guild 与 channel 一起编码，避免跨服务器同频道号串线。
 */
export function conversationFromDiscordMessage(event: unknown): { conversationId: string; chatId: string; groupId?: string } {
  const message = asRecord(event);
  const channelId = stringValue(message.channel_id);
  if (!channelId) throw new Error("Discord 消息缺少 channel_id。");
  const guildId = stringValue(message.guild_id);
  if (guildId) {
    return { conversationId: `guild:${guildId}#${channelId}`, chatId: channelId, groupId: guildId };
  }
  return { conversationId: `dm:${channelId}`, chatId: channelId };
}

export function normalizeDiscordMessage(
  event: unknown,
  options: { applicationId?: string; botUserId?: string; now?: number } = {}
): DiscordInboundRecord | null {
  const message = asRecord(event);
  const messageId = stringValue(message.id);
  const channelId = stringValue(message.channel_id);
  // 无消息 ID 的事件无法去重也无法回执，直接丢弃而不是造一个不稳定键。
  if (!messageId || !channelId) return null;
  const author = asRecord(message.author);
  const authorId = stringValue(author.id);
  const conversation = conversationFromDiscordMessage(message);
  const attachments = attachmentsFromDiscordEvent(message);
  const applicationId = stringValue(options.applicationId);
  const botUserId = stringValue(options.botUserId);
  const reference = asRecord(message.message_reference);
  const content = stringValue(message.content);

  const segments: unknown[] = [];
  if (content) segments.push({ type: "text", data: { content } });
  for (const attachment of attachments) segments.push({ type: attachment.kind, data: attachment });
  const stickers = Array.isArray(message.sticker_items) ? message.sticker_items : [];
  for (const sticker of stickers) {
    if (!sticker) continue;
    segments.push({ type: "sticker", data: sticker });
  }

  const messageType = messageTypeFromDiscordEvent(message);
  const text = textFromDiscordEvent(message);
  // author.bot 覆盖其它机器人；botUserId 兜住自身消息缺少 bot 标记的边界情况。
  const isSelf = author.bot === true || (Boolean(botUserId) && authorId === botUserId);

  return {
    time: options.now ?? Math.floor(Date.now() / 1000),
    adapterType: "discord",
    endpointType: "discord",
    rawMessage: text || `[${messageType}]`,
    messageId,
    conversationId: conversation.conversationId,
    chatId: conversation.chatId,
    groupId: conversation.groupId,
    userId: authorId || undefined,
    senderId: authorId || undefined,
    senderStableId: authorId || undefined,
    senderIdentityTrusted: true,
    senderName: stringValue(author.global_name) || stringValue(author.username) || authorId || undefined,
    identityNamespace: applicationId ? `bot:${applicationId}` : undefined,
    messageType,
    repliedMessageId: stringValue(reference.message_id) || undefined,
    isSelf,
    segments,
    attachments,
    botUserId: botUserId || undefined,
    raw: event
  };
}

/** 按 message.id 去重；消息量大时丢最旧记录，把内存占用锁在固定上限。 */
export type DiscordDedupe = { admit(messageId: string): boolean; readonly size: number };

export function createDiscordDedupe(capacity = 500): DiscordDedupe {
  const seen = new Map<string, true>();
  const limit = Number.isSafeInteger(capacity) && capacity > 0 ? capacity : 500;
  return {
    admit(messageId: string): boolean {
      const id = stringValue(messageId);
      if (!id) return false;
      if (seen.has(id)) return false;
      seen.set(id, true);
      if (seen.size > limit) {
        const oldest = seen.keys().next();
        if (!oldest.done) seen.delete(oldest.value);
      }
      return true;
    },
    get size(): number {
      return seen.size;
    }
  };
}

export type DiscordGatewayState = {
  /** 与 adapter 生命周期同步；为 false 时状态机不得再产生重连。 */
  active: boolean;
  connected: boolean;
  heartbeatIntervalMs: number;
  sequence: number | null;
  sessionId: string | null;
  resumeGatewayUrl: string | null;
  awaitingHeartbeatAck: boolean;
  failures: number;
  botUserId: string | null;
};

export function initialDiscordGatewayState(patch: Partial<DiscordGatewayState> = {}): DiscordGatewayState {
  return {
    active: true,
    connected: false,
    heartbeatIntervalMs: 0,
    sequence: null,
    sessionId: null,
    resumeGatewayUrl: null,
    awaitingHeartbeatAck: false,
    failures: 0,
    botUserId: null,
    ...patch
  };
}

export type DiscordGatewayEvent =
  | { kind: "opened" }
  | { kind: "frame"; frame: unknown }
  | { kind: "heartbeat_tick" }
  | { kind: "closed"; code?: number; reason?: string };

export type DiscordGatewayAction =
  | { kind: "start_heartbeat"; intervalMs: number }
  | { kind: "stop_heartbeat" }
  | { kind: "send_heartbeat"; payload: DiscordGatewayPayload }
  | { kind: "identify" }
  | { kind: "resume" }
  | { kind: "ready"; sessionId?: string; resumed: boolean }
  | { kind: "close"; reason: string }
  | { kind: "reconnect"; delayMs: number; reason: string }
  | { kind: "stop"; reason: string };

/** 指数退避，上限 30 秒；failures 从 1 开始计数。 */
export function discordReconnectDelayMs(failures: number): number {
  const attempt = Math.max(1, Math.min(6, Math.floor(failures) || 1));
  return Math.min(DISCORD_MAX_RECONNECT_DELAY_MS, 1_000 * 2 ** (attempt - 1));
}

export function discordIdentifyPayload(token: string): DiscordGatewayPayload {
  return {
    op: 2,
    d: {
      token,
      intents: DISCORD_INTENTS,
      properties: { os: process.platform, browser: "RabiRoute", device: "RabiRoute" }
    }
  };
}

export function discordResumePayload(token: string, sessionId: string, sequence: number | null): DiscordGatewayPayload {
  return { op: 6, d: { token, session_id: sessionId, seq: sequence } };
}

export function discordHeartbeatPayload(sequence: number | null): DiscordGatewayPayload {
  return { op: 1, d: sequence };
}

/** Gateway 地址必须带 v=10 与 JSON 编码；resume_gateway_url 也按同一规则拼接。 */
export function discordGatewaySocketUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (!trimmed) throw new Error("缺少 Discord Gateway 地址。");
  const url = new URL(trimmed);
  url.searchParams.set("v", "10");
  url.searchParams.set("encoding", "json");
  return url.toString();
}

/**
 * Gateway 状态机。纯函数：只读 state 与协议事件，返回下一个 state 与要执行的动作。
 * 心跳计时器、socket 与重连计时器由 adapter 执行，便于在单测里断言而不启动定时器。
 */
export function nextGatewayAction(
  state: DiscordGatewayState,
  event: DiscordGatewayEvent
): { state: DiscordGatewayState; actions: DiscordGatewayAction[] } {
  if (!state.active) {
    return {
      state: { ...state, connected: false, awaitingHeartbeatAck: false },
      actions: [{ kind: "stop", reason: "Discord 消息端已停止。" }]
    };
  }

  if (event.kind === "opened") {
    return { state: { ...state, connected: true }, actions: [] };
  }

  if (event.kind === "heartbeat_tick") {
    if (!state.connected) return { state, actions: [] };
    if (state.awaitingHeartbeatAck) {
      // 上一拍没有 ACK 说明连接已是僵尸，主动关闭让重连走正常退避。
      return {
        state: { ...state, awaitingHeartbeatAck: false },
        actions: [{ kind: "close", reason: "Discord 心跳未收到 ACK。" }]
      };
    }
    return {
      state: { ...state, awaitingHeartbeatAck: true },
      actions: [{ kind: "send_heartbeat", payload: discordHeartbeatPayload(state.sequence) }]
    };
  }

  if (event.kind === "closed") {
    const failures = state.failures + 1;
    const code = typeof event.code === "number" && Number.isFinite(event.code) ? event.code : null;
    const next: DiscordGatewayState = {
      ...state,
      connected: false,
      awaitingHeartbeatAck: false,
      heartbeatIntervalMs: 0,
      failures
    };
    if (code !== null && DISCORD_FATAL_CLOSE_CODES.has(code)) {
      return {
        state: next,
        actions: [{ kind: "stop", reason: `Discord 拒绝连接（关闭码 ${code}）：请检查机器人 token、intents 与分片设置。` }]
      };
    }
    const reason = stringValue(event.reason) || (code === null ? "Discord 连接已关闭。" : `Discord 连接已关闭（关闭码 ${code}）。`);
    const resetSession = code !== null && DISCORD_SESSION_RESET_CLOSE_CODES.has(code);
    const patched: DiscordGatewayState = resetSession
      ? { ...next, sessionId: null, sequence: null, resumeGatewayUrl: null }
      : next;
    return { state: patched, actions: [{ kind: "reconnect", delayMs: discordReconnectDelayMs(failures), reason }] };
  }

  const frame = asRecord(event.frame);
  const op = typeof frame.op === "number" ? frame.op : -1;
  const sequence = typeof frame.s === "number" && Number.isFinite(frame.s) ? frame.s : null;
  const nextState: DiscordGatewayState = sequence === null ? state : { ...state, sequence };

  if (op === 10) {
    const rawInterval = asRecord(frame.d).heartbeat_interval;
    const intervalMs = typeof rawInterval === "number" && Number.isFinite(rawInterval) && rawInterval > 0
      ? rawInterval
      : DEFAULT_HEARTBEAT_INTERVAL_MS;
    const resumable = Boolean(nextState.sessionId) && nextState.sequence !== null;
    return {
      state: { ...nextState, heartbeatIntervalMs: intervalMs, awaitingHeartbeatAck: false },
      actions: [{ kind: "start_heartbeat", intervalMs }, resumable ? { kind: "resume" } : { kind: "identify" }]
    };
  }

  if (op === 11) {
    return { state: { ...nextState, awaitingHeartbeatAck: false, failures: 0 }, actions: [] };
  }

  if (op === 1) {
    return {
      state: { ...nextState, awaitingHeartbeatAck: true },
      actions: [{ kind: "send_heartbeat", payload: discordHeartbeatPayload(nextState.sequence) }]
    };
  }

  if (op === 7) {
    return { state: { ...nextState, awaitingHeartbeatAck: false }, actions: [{ kind: "close", reason: "Discord 服务端要求重连。" }] };
  }

  if (op === 9) {
    const resumable = frame.d === true;
    return {
      state: resumable
        ? { ...nextState, awaitingHeartbeatAck: false }
        : { ...nextState, awaitingHeartbeatAck: false, sessionId: null, sequence: null, resumeGatewayUrl: null },
      actions: [{ kind: "close", reason: resumable ? "Discord 会话无效，尝试恢复。" : "Discord 会话已失效，将重新鉴权。" }]
    };
  }

  if (op === 0) {
    const name = stringValue(frame.t);
    if (name === "READY") {
      const payload = asRecord(frame.d);
      const sessionId = stringValue(payload.session_id);
      const resumeGatewayUrl = stringValue(payload.resume_gateway_url);
      const botUserId = stringValue(asRecord(payload.user).id);
      return {
        state: {
          ...nextState,
          connected: true,
          failures: 0,
          sessionId: sessionId || nextState.sessionId,
          resumeGatewayUrl: resumeGatewayUrl || nextState.resumeGatewayUrl,
          botUserId: botUserId || nextState.botUserId
        },
        actions: [{ kind: "ready", sessionId: sessionId || undefined, resumed: false }]
      };
    }
    if (name === "RESUMED") {
      return {
        state: { ...nextState, connected: true, failures: 0 },
        actions: [{ kind: "ready", sessionId: nextState.sessionId ?? undefined, resumed: true }]
      };
    }
    return { state: nextState, actions: [] };
  }

  return { state: nextState, actions: [] };
}

export async function fetchDiscordGateway(
  endpoint: DiscordEndpoint,
  options: { fetch?: typeof fetch } = {}
): Promise<DiscordGatewayInfo> {
  assertDiscordToken(endpoint);
  const request = options.fetch ?? fetch;
  const response = await request(`${discordApiBase(endpoint)}/gateway/bot`, {
    method: "GET",
    headers: { Authorization: `Bot ${endpoint.token}` }
  });
  if (!response.ok) {
    throw new Error(`Discord Gateway 查询失败：${response.status} ${response.statusText}`.trim());
  }
  const payload = asRecord(await response.json());
  const url = stringValue(payload.url);
  if (!url) throw new Error("Discord Gateway 响应缺少 url。");
  const shardCount = typeof payload.shard_count === "number" && Number.isFinite(payload.shard_count) && payload.shard_count > 0
    ? Math.floor(payload.shard_count)
    : 1;
  return { url, shardCount };
}

const inFlightRequests = new Set<AbortController>();

/** 只清理本协议发起的 REST 请求；插件退役时用 abort 而不是等待未知远端。 */
export function disposeDiscordClients(): void {
  for (const controller of inFlightRequests) controller.abort();
  inFlightRequests.clear();
}

export async function sendDiscordMessage(
  endpoint: DiscordEndpoint,
  params: DiscordSendParams,
  options: { fetch?: typeof fetch } = {}
): Promise<DiscordSendResult> {
  assertDiscordToken(endpoint);
  const channelId = stringValue(params.channelId);
  if (!channelId) throw new Error("缺少 Discord 频道 ID（channelId）。");
  const content = String(params.text ?? params.content ?? "").trim();
  if (!content) throw new Error("缺少 Discord 消息正文。");

  const request = options.fetch ?? fetch;
  const controller = new AbortController();
  inFlightRequests.add(controller);
  try {
    const response = await request(`${discordApiBase(endpoint)}/channels/${encodeURIComponent(channelId)}/messages`, {
      method: "POST",
      headers: {
        Authorization: `Bot ${endpoint.token}`,
        "Content-Type": "application/json"
      },
      // allowed_mentions.parse 置空，防止 Agent 正文里的 @everyone/@here 触发真实提醒。
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
      signal: controller.signal
    });
    const payloadText = await response.text();
    if (!response.ok) {
      throw new Error(`Discord 发送失败：${response.status} ${response.statusText} ${payloadText.slice(0, 200)}`.trim());
    }
    let payload: Record<string, unknown> = {};
    if (payloadText) {
      try {
        payload = asRecord(JSON.parse(payloadText));
      } catch {
        payload = {};
      }
    }
    return { messageId: stringValue(payload.id) || undefined, raw: payload };
  } finally {
    inFlightRequests.delete(controller);
  }
}

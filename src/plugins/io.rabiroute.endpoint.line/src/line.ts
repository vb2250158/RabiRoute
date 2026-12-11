import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";

/** LINE Messaging API 固定接入点；字段默认值只在这里声明一份，避免协议与配置投影各自维护。 */
export const LINE_DEFAULT_API_BASE_URL = "https://api.line.me";
export const LINE_DEFAULT_WEBHOOK_PATH = "/line";
const SEND_TIMEOUT_MS = 15_000;

export type LineEndpoint = {
  channelAccessToken: string;
  channelSecret: string;
  /** 机器人自身 userId；仅用于识别自身回声，可留空。 */
  botUserId?: string;
  apiBaseUrl?: string;
};

export type LineSendParams = {
  /** LINE push 的收件人：userId、groupId 或 roomId，不带本端的会话前缀。 */
  to: string;
  text: string;
};

export type LineSendResult = {
  messageId: string;
  /**
   * LINE 的 push 接口成功时返回 `{}`，不含消息 ID。
   * 为满足宿主「必须拿到 messageId」的账本契约，本端在此情况下生成 `line-<uuid>` 投递标识；
   * 该值只代表一次成功投递，不能拿去 LINE 侧反查消息。
   */
  generatedMessageId: boolean;
  raw?: unknown;
};

export type LineInboundMessage = {
  /** `message.id`，去重键。 */
  messageId: string;
  /** webhook 顶层 destination，即接收事件的机器人 userId。 */
  destination: string;
  /** 平台毫秒时间戳已折算成秒。 */
  timestamp: number;
  messageType: string;
  /** 已归一的正文，媒体与结构消息带 `[image]` 等占位。 */
  text: string;
  /** 私聊 `dm:<userId>`、群聊 `group:<groupId>`、多人会话 `room:<roomId>`。 */
  sessionKey: string;
  sourceType: string;
  userId?: string;
  groupId?: string;
  roomId?: string;
  replyToken?: string;
  webhookEventId?: string;
  /** 发送者就是机器人自身时置真，用于防回环。 */
  isSelf: boolean;
  /** 脱敏排障摘要；按平台需要保留 replyToken，不含 channel secret 或 access token。 */
  raw: Record<string, unknown>;
};

export type LinePayloadParseResult = {
  messages: LineInboundMessage[];
  /** 非 message 事件（follow/unfollow/postback/unsend 等）条数。 */
  ignoredEvents: number;
  /** 缺少 message.id 或无法定位会话的 message 事件条数。 */
  ignoredMessages: number;
};

function objectValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function toBodyBuffer(rawBody: Buffer | Uint8Array | string): Buffer {
  if (typeof rawBody === "string") return Buffer.from(rawBody, "utf8");
  return Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody);
}

function safeStringEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

export function assertLineEndpoint(endpoint: Partial<LineEndpoint>): asserts endpoint is LineEndpoint {
  if (!String(endpoint.channelAccessToken ?? "").trim()) {
    throw new Error("Missing LINE channel access token (lineChannelAccessToken).");
  }
  if (!String(endpoint.channelSecret ?? "").trim()) {
    throw new Error("Missing LINE channel secret (lineChannelSecret).");
  }
}

export function normalizeLineError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as Error & { code?: unknown }).code;
    const prefix = typeof code === "string" || typeof code === "number" ? `${String(code)}: ` : "";
    return `${prefix}${error.message}`;
  }
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    const nested = objectValue(record.error);
    // LINE 的校验错误把真正原因放在 details[]，只取首条，避免日志被整段响应淹没。
    const detail = stringValue(objectValue(arrayValue(record.details)[0]).message);
    const message = stringValue(record.message) || stringValue(nested.message) || detail;
    const code = record.code ?? nested.code ?? record.status;
    if (message) {
      return code === undefined || code === null || code === "" ? message : `${String(code)}: ${message}`;
    }
    try {
      return JSON.stringify(error) ?? String(error);
    } catch {
      return String(error);
    }
  }
  return String(error);
}

/**
 * LINE 用 `X-Line-Signature` 携带 `base64(HMAC-SHA256(channelSecret, rawBody))`。
 * 必须校验原始字节：任何重新序列化都会改变签名结果。
 */
export function verifyLineSignature(
  rawBody: Buffer | Uint8Array | string,
  header: string | undefined,
  channelSecret: string
): boolean {
  const secret = String(channelSecret ?? "").trim();
  const provided = String(header ?? "").trim();
  if (!secret || !provided) return false;
  // HMAC-SHA256 是 32 字节，base64 恒为 43 字符加一个 `=`；先卡形状再解码，避免比较任意垃圾串。
  if (!/^[A-Za-z0-9+/]{43}=$/.test(provided)) return false;
  const expected = createHmac("sha256", secret).update(toBodyBuffer(rawBody)).digest();
  const providedBytes = Buffer.from(provided, "base64");
  return providedBytes.length === expected.length && timingSafeEqual(providedBytes, expected);
}

/** 机器人自身 userId 出现在发送者位置时说明是自身回声，必须只记录不唤醒 Agent。 */
export function isSelfLineMessage(userId: string | undefined, botUserId: string | undefined): boolean {
  const sender = String(userId ?? "").trim();
  const self = String(botUserId ?? "").trim();
  return Boolean(sender && self && safeStringEqual(sender, self));
}

/** 平台原文到路由正文的占位映射；未列出的类型保留 `[type]` 便于排障。 */
export function textFromLineMessage(message: unknown): string {
  const item = objectValue(message);
  const type = stringValue(item.type);
  switch (type) {
    case "text":
      return typeof item.text === "string" ? item.text : "";
    case "image":
      return "[image]";
    case "audio":
      return "[voice]";
    case "video":
      return "[video]";
    case "file": {
      // LINE 的 file 消息自带文件名，保留它能让下游判断这是个附件而不是普通空正文。
      const fileName = stringValue(item.fileName);
      return fileName ? `[file] ${fileName}` : "[file]";
    }
    case "sticker":
      return "[sticker]";
    case "location": {
      const title = stringValue(item.title) || stringValue(item.address);
      return title ? `[location] ${title}` : "[location]";
    }
    default:
      return type ? `[${type}]` : "";
  }
}

/** `source.type` 三态到会话稳定键；userId 同时是私聊的对方 ID 与群里的发送者 ID。 */
export function sessionKeyFromLineSource(source: unknown): string {
  const item = objectValue(source);
  switch (stringValue(item.type)) {
    case "user": {
      const userId = stringValue(item.userId);
      return userId ? `dm:${userId}` : "";
    }
    case "group": {
      const groupId = stringValue(item.groupId);
      return groupId ? `group:${groupId}` : "";
    }
    case "room": {
      const roomId = stringValue(item.roomId);
      return roomId ? `room:${roomId}` : "";
    }
    default:
      return "";
  }
}

function normalizeInboundEvent(
  rawEvent: unknown,
  context: { destination: string; botUserId: string; fallbackTimestamp: number }
): LineInboundMessage | undefined {
  const event = objectValue(rawEvent);
  const message = objectValue(event.message);
  const messageId = stringValue(message.id);
  const source = objectValue(event.source);
  const sessionKey = sessionKeyFromLineSource(source);
  // 去重键与投递目标都不可缺失；缺任一项无法安全入站。
  if (!messageId || !sessionKey) return undefined;
  const sourceType = stringValue(source.type);
  const userId = stringValue(source.userId);
  const groupId = stringValue(source.groupId);
  const roomId = stringValue(source.roomId);
  const messageType = stringValue(message.type) || "unknown";
  const replyToken = stringValue(event.replyToken);
  const webhookEventId = stringValue(event.webhookEventId);
  const rawTimestamp = Number(message.timestamp ?? event.timestamp);
  const timestamp = Number.isFinite(rawTimestamp) && rawTimestamp > 0
    ? Math.floor(rawTimestamp > 1e11 ? rawTimestamp / 1000 : rawTimestamp)
    : context.fallbackTimestamp;
  return {
    messageId,
    destination: context.destination,
    timestamp,
    messageType,
    text: textFromLineMessage(message),
    sessionKey,
    sourceType: sourceType || "unknown",
    ...(userId ? { userId } : {}),
    ...(groupId ? { groupId } : {}),
    ...(roomId ? { roomId } : {}),
    ...(replyToken ? { replyToken } : {}),
    ...(webhookEventId ? { webhookEventId } : {}),
    isSelf: isSelfLineMessage(userId, context.botUserId),
    raw: {
      messageId,
      messageType,
      timestamp,
      sourceType: sourceType || "unknown",
      ...(userId ? { userId } : {}),
      ...(groupId ? { groupId } : {}),
      ...(roomId ? { roomId } : {}),
      // replyToken 短时有效且一次性，只随本条事件保留，方便排障时复现回复。
      ...(replyToken ? { replyToken } : {}),
      ...(webhookEventId ? { webhookEventId } : {})
    }
  };
}

/**
 * 遍历 `events[]`，只取 `type === "message"`。
 * 其他事件类型（follow、postback、unsend 等）本端不参与路由，只计数。
 */
export function parseLineEvents(
  payload: unknown,
  botUserId = "",
  now = Date.now()
): LinePayloadParseResult {
  const body = objectValue(payload);
  const destination = stringValue(body.destination);
  const fallbackTimestamp = Math.floor(now / 1000);
  const messages: LineInboundMessage[] = [];
  let ignoredEvents = 0;
  let ignoredMessages = 0;
  for (const rawEvent of arrayValue(body.events)) {
    const event = objectValue(rawEvent);
    if (stringValue(event.type) !== "message") {
      ignoredEvents += 1;
      continue;
    }
    const normalized = normalizeInboundEvent(rawEvent, {
      destination,
      botUserId: String(botUserId ?? "").trim(),
      fallbackTimestamp
    });
    if (normalized) messages.push(normalized);
    else ignoredMessages += 1;
  }
  return { messages, ignoredEvents, ignoredMessages };
}

export type LineDedupe = {
  /** true 表示首次出现；同一 message.id 的重复投递返回 false。 */
  admit(messageId: string): boolean;
  size(): number;
  clear(): void;
};

/** LINE 对未及时确认的 webhook 会重投，同一 message.id 必须只入站一次；容量上限约束长期内存。 */
export function createLineDedupe(limit = 500): LineDedupe {
  const capacity = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 500;
  const seen = new Map<string, true>();
  return {
    admit(messageId) {
      const key = String(messageId ?? "").trim();
      if (!key) return false;
      if (seen.has(key)) return false;
      seen.set(key, true);
      while (seen.size > capacity) {
        const oldest = seen.keys().next().value;
        if (oldest === undefined) break;
        seen.delete(oldest);
      }
      return true;
    },
    size: () => seen.size,
    clear: () => seen.clear()
  };
}

// 测试注入点：外发路径只读全局 fetch，注入后仍走同一请求构造与错误归一。
let fetchImpl: typeof globalThis.fetch | undefined;
const inflight = new Set<AbortController>();

export function setLineFetch(next: typeof globalThis.fetch | undefined): void {
  fetchImpl = next;
}

/** 只释放本协议模块拥有的在途请求；不影响其他消息端。 */
export function disposeLineClients(): void {
  for (const controller of inflight) controller.abort();
  inflight.clear();
}

function apiBaseUrl(endpoint: LineEndpoint): string {
  const configured = String(endpoint.apiBaseUrl ?? "").trim() || LINE_DEFAULT_API_BASE_URL;
  return configured.replace(/\/+$/, "");
}

function responseMessageId(body: unknown): string {
  const record = objectValue(body);
  // 正规 LINE 不返回 ID；这一分支只服务自建网关或兼容代理。
  return stringValue(record.messageId) || stringValue(record.id);
}

function responseErrorText(body: unknown): string {
  const record = objectValue(body);
  const nested = objectValue(record.error);
  return stringValue(record.message) || stringValue(nested.message)
    || stringValue(objectValue(arrayValue(record.details)[0]).message);
}

export async function sendLineMessage(
  endpoint: LineEndpoint,
  params: LineSendParams
): Promise<LineSendResult> {
  assertLineEndpoint(endpoint);
  const to = String(params?.to ?? "").trim();
  const text = String(params?.text ?? "");
  if (!to) throw new Error("Missing LINE recipient (to).");
  if (!text.trim()) throw new Error("Missing LINE message text.");
  const execute = fetchImpl ?? globalThis.fetch;
  if (typeof execute !== "function") throw new Error("LINE send requires a fetch implementation.");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("LINE send timed out.")), SEND_TIMEOUT_MS);
  inflight.add(controller);
  let response: Response;
  try {
    response = await execute(`${apiBaseUrl(endpoint)}/v2/bot/message/push`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${String(endpoint.channelAccessToken).trim()}`
      },
      // 本端只做文本 push；replyToken 回复、多播与富消息不在本端范围内。
      body: JSON.stringify({ to, messages: [{ type: "text", text }] }),
      signal: controller.signal
    });
  } catch (error) {
    throw new Error(`LINE send request failed: ${normalizeLineError(error)}`);
  } finally {
    clearTimeout(timer);
    inflight.delete(controller);
  }

  const raw = await response.text();
  let body: unknown;
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch {
    body = { message: raw.slice(0, 500) };
  }
  if (!response.ok) {
    const detail = responseErrorText(body) || response.statusText || "request rejected";
    throw new Error(`LINE send rejected: HTTP ${response.status} ${detail}`.trim());
  }
  const platformMessageId = responseMessageId(body);
  return {
    messageId: platformMessageId || `line-${randomUUID()}`,
    generatedMessageId: !platformMessageId,
    raw: body
  };
}

import { createHmac, timingSafeEqual } from "node:crypto";

/** Meta Cloud API 固定接入点。字段默认值也在这里声明，避免协议模块和配置投影各自维护一份。 */
export const WHATSAPP_DEFAULT_GRAPH_BASE_URL = "https://graph.facebook.com/v21.0";
export const WHATSAPP_DEFAULT_WEBHOOK_PATH = "/whatsapp";
const SEND_TIMEOUT_MS = 15_000;

export type WhatsappEndpoint = {
  phoneNumberId: string;
  accessToken: string;
  graphBaseUrl?: string;
};

export type WhatsappSendParams = {
  /** E.164 收件人号码，不带加号。 */
  to: string;
  text: string;
};

export type WhatsappSendResult = {
  messageId?: string;
  raw?: unknown;
};

export type WhatsappInboundMessage = {
  messageId: string;
  /** E.164 发送者号码，不带加号；也是平台稳定身份。 */
  from: string;
  /** 平台秒级时间戳。 */
  timestamp: number;
  messageType: string;
  /** 已归一的正文，媒体消息带 [image] 等占位。 */
  text: string;
  senderName?: string;
  /** 接收消息的业务号码，用于身份命名空间。 */
  phoneNumberId?: string;
  /** 私聊 `wa:<from>`，群聊 `group:<groupId>`。 */
  conversationId: string;
  groupId?: string;
  repliedMessageId?: string;
  /** 脱敏后的排障摘要，不含 access token 或原始回调。 */
  raw: Record<string, unknown>;
};

export type WhatsappPayloadParseResult = {
  messages: WhatsappInboundMessage[];
  /** 回调里的投递状态条数；当前只计数，不进入路由。 */
  ignoredStatuses: number;
  /** 缺少 message.id / from 等去重或会话必需字段的条目数。 */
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

/** 常量时间比较，长度不同直接失败，避免 timingSafeEqual 抛异常。 */
function safeStringEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

export function assertWhatsappEndpoint(endpoint: Partial<WhatsappEndpoint>): asserts endpoint is WhatsappEndpoint {
  if (!String(endpoint.phoneNumberId ?? "").trim()) {
    throw new Error("Missing WhatsApp phone number id (whatsappPhoneNumberId).");
  }
  if (!String(endpoint.accessToken ?? "").trim()) {
    throw new Error("Missing WhatsApp access token (whatsappAccessToken).");
  }
}

export function normalizeWhatsappError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as Error & { code?: unknown }).code;
    const prefix = typeof code === "string" || typeof code === "number" ? `${String(code)}: ` : "";
    return `${prefix}${error.message}`;
  }
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    const nested = objectValue(record.error);
    const message = stringValue(record.message) || stringValue(nested.message);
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
 * Meta 用 `X-Hub-Signature-256: sha256=<hex>` 携带 HMAC-SHA256(appSecret, rawBody)。
 * 必须校验原始字节：任何重新序列化都会改变签名结果。
 */
export function verifyWhatsappSignature(
  rawBody: Buffer | Uint8Array | string,
  header: string | undefined,
  appSecret: string
): boolean {
  const secret = String(appSecret ?? "").trim();
  if (!secret) return false;
  const match = /^sha256=([0-9a-f]{64})$/i.exec(String(header ?? "").trim());
  if (!match) return false;
  const expected = createHmac("sha256", secret).update(toBodyBuffer(rawBody)).digest();
  const provided = Buffer.from(match[1], "hex");
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

/** 回调验证挑战使用同一凭据，按常量时间比较避免逐字符试探。 */
export function verifyWhatsappChallenge(
  params: { mode?: string | null; token?: string | null; challenge?: string | null },
  verifyToken: string
): { ok: true; challenge: string } | { ok: false } {
  const expected = String(verifyToken ?? "").trim();
  const token = String(params.token ?? "").trim();
  const challenge = String(params.challenge ?? "");
  if (!expected || String(params.mode ?? "").trim() !== "subscribe" || !challenge) return { ok: false };
  if (!safeStringEqual(token, expected)) return { ok: false };
  return { ok: true, challenge };
}

/** 平台自身的发送号码出现在 from 时说明是自身回声，必须只记录不唤醒 Agent。 */
export function isSelfWhatsappMessage(from: string, phoneNumberId: string): boolean {
  const sender = String(from ?? "").trim();
  const self = String(phoneNumberId ?? "").trim();
  return Boolean(sender && self && safeStringEqual(sender, self));
}

/** 平台原文到路由正文的占位映射；未列出的类型保留 `[type]` 便于排障。 */
export function textFromWhatsappMessage(message: unknown): string {
  const item = objectValue(message);
  const type = stringValue(item.type);
  switch (type) {
    case "text":
      return String(objectValue(item.text).body ?? "");
    case "image":
      return "[image]";
    case "audio":
      return "[voice]";
    case "video":
      return "[video]";
    case "document":
      return "[file]";
    case "sticker":
      return "[sticker]";
    case "location":
      return "[location]";
    case "button": {
      const button = objectValue(item.button);
      return stringValue(button.text) || stringValue(button.payload) || "[button]";
    }
    case "interactive": {
      const interactive = objectValue(item.interactive);
      return stringValue(objectValue(interactive.button_reply).title)
        || stringValue(objectValue(interactive.list_reply).title)
        || stringValue(objectValue(interactive.button_reply).id)
        || stringValue(objectValue(interactive.list_reply).id)
        || "[interactive]";
    }
    default:
      return type ? `[${type}]` : "";
  }
}

function normalizeInboundMessage(
  rawMessage: unknown,
  context: { phoneNumberId: string; senderName: string; groupId: string }
): WhatsappInboundMessage | undefined {
  const message = objectValue(rawMessage);
  const messageId = stringValue(message.id);
  const from = stringValue(message.from);
  // 去重键和会话键都来自这两个字段，缺失时无法安全入站。
  if (!messageId || !from) return undefined;
  const messageType = stringValue(message.type) || "unknown";
  const timestampNumber = Number(message.timestamp);
  const timestamp = Number.isFinite(timestampNumber) && timestampNumber > 0
    ? Math.floor(timestampNumber)
    : Math.floor(Date.now() / 1000);
  const replyContext = objectValue(message.context);
  const groupId = stringValue(replyContext.group_id) || context.groupId || stringValue(message.group_id);
  const repliedMessageId = stringValue(replyContext.id);
  const text = textFromWhatsappMessage(message);
  return {
    messageId,
    from,
    timestamp,
    messageType,
    text,
    ...(context.senderName ? { senderName: context.senderName } : {}),
    ...(context.phoneNumberId ? { phoneNumberId: context.phoneNumberId } : {}),
    conversationId: groupId ? `group:${groupId}` : `wa:${from}`,
    ...(groupId ? { groupId } : {}),
    ...(repliedMessageId ? { repliedMessageId } : {}),
    raw: {
      id: messageId,
      from,
      type: messageType,
      timestamp,
      ...(context.phoneNumberId ? { phoneNumberId: context.phoneNumberId } : {}),
      ...(groupId ? { groupId } : {}),
      ...(repliedMessageId ? { repliedMessageId } : {}),
      ...(context.senderName ? { senderName: context.senderName } : {})
    }
  };
}

/** 遍历 `entry[].changes[].value`，只取 messages，statuses 只计数。 */
export function parseWhatsappPayload(payload: unknown): WhatsappPayloadParseResult {
  const messages: WhatsappInboundMessage[] = [];
  let ignoredStatuses = 0;
  let ignoredMessages = 0;
  for (const entry of arrayValue(objectValue(payload).entry)) {
    for (const change of arrayValue(objectValue(entry).changes)) {
      const value = objectValue(objectValue(change).value);
      ignoredStatuses += arrayValue(value.statuses).length;
      const phoneNumberId = stringValue(objectValue(value.metadata).phone_number_id);
      const contacts = arrayValue(value.contacts);
      const senderName = stringValue(objectValue(objectValue(contacts[0]).profile).name);
      const valueGroupId = stringValue(value.group_id);
      for (const rawMessage of arrayValue(value.messages)) {
        const normalized = normalizeInboundMessage(rawMessage, { phoneNumberId, senderName, groupId: valueGroupId });
        if (normalized) messages.push(normalized);
        else ignoredMessages += 1;
      }
    }
  }
  return { messages, ignoredStatuses, ignoredMessages };
}

export type WhatsappDedupe = {
  /** true 表示首次出现；同一 wamid 的重复投递返回 false。 */
  admit(messageId: string): boolean;
  size(): number;
  clear(): void;
};

/** Meta 会重试未及时确认的回调，同 wamid 必须只入站一次；容量上限防止长期运行无界增长。 */
export function createWhatsappDedupe(limit = 500): WhatsappDedupe {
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

export function setWhatsappFetch(next: typeof globalThis.fetch | undefined): void {
  fetchImpl = next;
}

/** 只释放本协议模块拥有的在途请求；不影响其他消息端。 */
export function disposeWhatsappClients(): void {
  for (const controller of inflight) controller.abort();
  inflight.clear();
}

function graphBaseUrl(endpoint: WhatsappEndpoint): string {
  const configured = String(endpoint.graphBaseUrl ?? "").trim() || WHATSAPP_DEFAULT_GRAPH_BASE_URL;
  return configured.replace(/\/+$/, "");
}

function responseMessageId(body: unknown): string | undefined {
  const first = objectValue(arrayValue(objectValue(body).messages)[0]);
  const id = stringValue(first.id);
  return id || undefined;
}

function responseErrorText(body: unknown): string {
  const record = objectValue(body);
  const nested = objectValue(record.error);
  return stringValue(record.message) || stringValue(nested.message)
    || stringValue((arrayValue(record.error)[0] as Record<string, unknown> | undefined)?.message);
}

export async function sendWhatsappMessage(
  endpoint: WhatsappEndpoint,
  params: WhatsappSendParams
): Promise<WhatsappSendResult> {
  assertWhatsappEndpoint(endpoint);
  const to = String(params?.to ?? "").trim();
  const text = String(params?.text ?? "");
  if (!to) throw new Error("Missing WhatsApp recipient (to).");
  if (!text.trim()) throw new Error("Missing WhatsApp message text.");
  const execute = fetchImpl ?? globalThis.fetch;
  if (typeof execute !== "function") throw new Error("WhatsApp send requires a fetch implementation.");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("WhatsApp send timed out.")), SEND_TIMEOUT_MS);
  inflight.add(controller);
  let response: Response;
  try {
    response = await execute(`${graphBaseUrl(endpoint)}/${encodeURIComponent(String(endpoint.phoneNumberId).trim())}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${String(endpoint.accessToken).trim()}`
      },
      // Meta 只接受这个固定信封，text 类型之外的能力不在本端范围内。
      body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body: text } }),
      signal: controller.signal
    });
  } catch (error) {
    throw new Error(`WhatsApp send request failed: ${normalizeWhatsappError(error)}`);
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
    throw new Error(`WhatsApp send rejected: HTTP ${response.status} ${detail}`.trim());
  }
  const messageId = responseMessageId(body);
  if (!messageId) throw new Error("WhatsApp send response has no message id.");
  return { messageId, raw: body };
}

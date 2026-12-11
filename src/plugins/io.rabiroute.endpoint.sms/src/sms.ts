import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Twilio 兼容网关的固定接入点与默认值放在协议模块里，
 * 避免 adapter 和 sendVariant 各自维护一份常量而产生漂移。
 */
export const SMS_DEFAULT_API_BASE_URL = "https://api.twilio.com";
export const SMS_DEFAULT_WEBHOOK_PATH = "/sms";
/** Twilio 单条消息最多携带 10 个媒体 URL。 */
const MAX_SMS_MEDIA_ITEMS = 10;
const SEND_TIMEOUT_MS = 15_000;

export type SmsEndpoint = {
  accountSid: string;
  authToken: string;
  /** 发送方号码，E.164（含 +）或其他网关要求的号码格式。 */
  from: string;
  apiBaseUrl?: string;
};

export type SmsSendParams = {
  /** 接收方号码，E.164（含 +）。 */
  to: string;
  text: string;
};

export type SmsSendResult = {
  messageId?: string;
  raw?: unknown;
};

/** Twilio 入站回调是 urlencoded 表单，解析后就是这种平坦字符串表。 */
export type SmsCallbackParams = Record<string, string>;

export type SmsInboundMessage = {
  /** MessageSid，去重键。 */
  messageId: string;
  /** 发送方号码，也是平台稳定身份。 */
  from: string;
  /** 接收方号码（业务号码）。 */
  to: string;
  /** 已归一的正文，媒体回调带 [image] / [file] 等占位。 */
  text: string;
  mediaCount: number;
  /** 会话稳定键，固定为 `sms:<From>`。 */
  conversationId: string;
  messageType: string;
};

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 常量时间比较，长度不同直接失败，避免 timingSafeEqual 抛异常。 */
function safeStringEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

export function assertSmsEndpoint(endpoint: Partial<SmsEndpoint>): asserts endpoint is SmsEndpoint {
  if (!String(endpoint.accountSid ?? "").trim()) {
    throw new Error("Missing SMS account sid (smsAccountSid).");
  }
  if (!String(endpoint.authToken ?? "").trim()) {
    throw new Error("Missing SMS auth token (smsAuthToken).");
  }
  if (!String(endpoint.from ?? "").trim()) {
    throw new Error("Missing SMS sender number (smsFrom).");
  }
}

export function normalizeSmsError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as Error & { code?: unknown }).code;
    const prefix = typeof code === "string" || typeof code === "number" ? `${String(code)}: ` : "";
    return `${prefix}${error.message}`;
  }
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    const message = stringValue(record.message);
    const code = record.code ?? record.status;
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
 * Twilio 的 `X-Twilio-Signature`：base64(HMAC-SHA1(authToken, fullUrl + 排序后的 key+value 拼接))。
 * `url` 必须是 Twilio 实际访问的完整 URL（含协议、主机、路径与查询串），
 * 因为签名把 URL 作为前缀一起参与摘要。
 */
export function verifyTwilioSignature(
  url: string,
  params: SmsCallbackParams | URLSearchParams,
  signature: string | undefined,
  authToken: string
): boolean {
  const token = String(authToken ?? "").trim();
  const provided = String(signature ?? "").trim();
  const target = String(url ?? "");
  if (!token || !provided || !target) return false;

  const entries: Array<[string, string]> = params instanceof URLSearchParams
    ? [...params.entries()]
    : Object.entries(params ?? {}).map(([key, value]) => [key, String(value ?? "")]);
  // Twilio 按参数名排序后逐个拼接，不按请求体原始顺序。
  entries.sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));

  let payload = target;
  for (const [key, value] of entries) payload += key + value;

  const expected = createHmac("sha1", token).update(payload, "utf8").digest("base64");
  return safeStringEqual(provided, expected);
}

/** Twilio 以 `application/x-www-form-urlencoded` 提交；重复键只保留首个值。 */
export function parseSmsCallbackBody(rawBody: Buffer | Uint8Array | string): SmsCallbackParams {
  const text = typeof rawBody === "string" ? rawBody : Buffer.from(rawBody).toString("utf8");
  const search = new URLSearchParams(text);
  const params: SmsCallbackParams = {};
  for (const [key, value] of search.entries()) {
    if (key in params) continue;
    params[key] = value;
  }
  return params;
}

/** Twilio 不提供媒体类型字段时按 media content type 归类，未知一律按文件处理。 */
function placeholderForMedia(contentType: string): string {
  const type = contentType.toLowerCase();
  if (type.startsWith("image/")) return "[image]";
  if (type.startsWith("video/")) return "[video]";
  if (type.startsWith("audio/")) return "[voice]";
  return "[file]";
}

/**
 * 回调正文归一：`Body` 是文本正文，`NumMedia > 0` 时按 `MediaUrl0..N` 追加占位，
 * 否则纯媒体短信在下游会变成空消息而被丢弃。
 */
export function textFromSmsCallback(params: SmsCallbackParams | URLSearchParams): string {
  const read = (key: string): string => {
    if (params instanceof URLSearchParams) return stringValue(params.get(key) ?? "");
    return stringValue((params as SmsCallbackParams)[key]);
  };
  const body = read("Body");
  const declared = Number.parseInt(read("NumMedia"), 10);
  const mediaCount = Number.isFinite(declared) ? Math.min(Math.max(declared, 0), MAX_SMS_MEDIA_ITEMS) : 0;
  const placeholders: string[] = [];
  for (let index = 0; index < mediaCount; index += 1) {
    const mediaUrl = read(`MediaUrl${index}`);
    const contentType = read(`MediaContentType${index}`);
    if (!mediaUrl && !contentType) continue;
    placeholders.push(placeholderForMedia(contentType));
  }
  return [body, ...placeholders].filter(Boolean).join(" ");
}

/** 会话键固定 `sms:<From>`；空号码无法定位会话，直接报错而不是静默丢弃。 */
export function sessionKeyFromSmsNumber(number: string): string {
  const normalized = String(number ?? "").trim();
  if (!normalized) throw new Error("Missing SMS number for session key.");
  return `sms:${normalized}`;
}

/** Twilio 的发送正文是固定三个字段的表单；顺序稳定便于排障与断言。 */
export function buildSmsSendBody(params: { from: string; to: string; text: string }): string {
  const from = String(params?.from ?? "").trim();
  const to = String(params?.to ?? "").trim();
  const text = String(params?.text ?? "");
  if (!from) throw new Error("Missing SMS sender number (From).");
  if (!to) throw new Error("Missing SMS recipient number (To).");
  if (!text.trim()) throw new Error("Missing SMS message text (Body).");
  return new URLSearchParams({ From: from, To: to, Body: text }).toString();
}

/** 业务号码出现在 From 时是自身回声，只记录上下文，不唤醒 Agent。 */
export function isSelfSmsMessage(from: string, smsFrom: string): boolean {
  const sender = String(from ?? "").trim();
  const self = String(smsFrom ?? "").trim();
  return Boolean(sender && self && safeStringEqual(sender, self));
}

export type SmsDedupe = {
  /** true 表示首次出现；同一 MessageSid 的重复回调返回 false。 */
  admit(messageId: string): boolean;
  size(): number;
  clear(): void;
};

/** 网关会重投未及时确认的回调，同 MessageSid 必须只入站一次；上限防止长期运行无界增长。 */
export function createSmsDedupe(limit = 500): SmsDedupe {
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

export function setSmsFetch(next: typeof globalThis.fetch | undefined): void {
  fetchImpl = next;
}

/** 只释放本协议模块拥有的在途请求；不影响其他消息端。 */
export function disposeSmsClients(): void {
  for (const controller of inflight) controller.abort();
  inflight.clear();
}

function apiBaseUrl(endpoint: SmsEndpoint): string {
  const configured = String(endpoint.apiBaseUrl ?? "").trim() || SMS_DEFAULT_API_BASE_URL;
  return configured.replace(/\/+$/, "");
}

function responseErrorText(body: unknown): string {
  const record = body && typeof body === "object" ? body as Record<string, unknown> : {};
  return stringValue(record.message) || stringValue(record.more_info) || stringValue(record.code);
}

export async function sendSmsMessage(
  endpoint: SmsEndpoint,
  params: SmsSendParams
): Promise<SmsSendResult> {
  assertSmsEndpoint(endpoint);
  const to = String(params?.to ?? "").trim();
  const text = String(params?.text ?? "");
  if (!to) throw new Error("Missing SMS recipient (to).");
  if (!text.trim()) throw new Error("Missing SMS message text.");

  const execute = fetchImpl ?? globalThis.fetch;
  if (typeof execute !== "function") throw new Error("SMS send requires a fetch implementation.");

  const body = buildSmsSendBody({ from: String(endpoint.from).trim(), to, text });
  const credentials = Buffer.from(
    `${String(endpoint.accountSid).trim()}:${String(endpoint.authToken).trim()}`,
    "utf8"
  ).toString("base64");
  const url = `${apiBaseUrl(endpoint)}/2010-04-01/Accounts/${encodeURIComponent(String(endpoint.accountSid).trim())}/Messages.json`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("SMS send timed out.")), SEND_TIMEOUT_MS);
  inflight.add(controller);
  let response: Response;
  try {
    response = await execute(url, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${credentials}`
      },
      body,
      signal: controller.signal
    });
  } catch (error) {
    throw new Error(`SMS send request failed: ${normalizeSmsError(error)}`);
  } finally {
    clearTimeout(timer);
    inflight.delete(controller);
  }

  const raw = await response.text();
  let parsed: unknown;
  try {
    parsed = raw ? JSON.parse(raw) : {};
  } catch {
    parsed = { message: raw.slice(0, 500) };
  }
  if (!response.ok) {
    const detail = responseErrorText(parsed) || response.statusText || "request rejected";
    throw new Error(`SMS send rejected: HTTP ${response.status} ${detail}`.trim());
  }
  const messageId = stringValue((parsed as Record<string, unknown> | null)?.sid);
  if (!messageId) throw new Error("SMS send response has no message sid.");
  return { messageId, raw: parsed };
}

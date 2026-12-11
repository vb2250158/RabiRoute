/**
 * Zulip REST 协议切片：事件归一、出站请求构造与错误归一。
 *
 * 本模块不拥有定时器、事件队列或生命周期；注册队列与长轮询由适配器驱动。
 * 这里只回答「一条事件怎么读、一条消息怎么发、一次失败怎么归类」，
 * 全部函数可离线验证，不触碰网络和宿主配置。
 */

export const DEFAULT_ZULIP_TOPIC = "RabiRoute";
/** 事件队列按 message.id 去重的窗口，超出上限丢最旧键。 */
export const ZULIP_DEDUPE_LIMIT = 500;

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "heic", "avif"]);
const VIDEO_EXTENSIONS = new Set(["mp4", "mov", "webm", "mkv", "avi"]);
const VOICE_EXTENSIONS = new Set(["mp3", "ogg", "oga", "wav", "m4a", "flac", "aac", "opus", "amr"]);

/** 用户提及必须先于粗体规则处理，否则 `@**名字**` 会被粗体规则留下一个 `@`。 */
const ZULIP_SILENT_MENTION = /@_\*\*([^*\n]+?)\*\*_/g;
const ZULIP_MENTION = /@\*\*([^*\n]+?)\*\*/g;
const ZULIP_FENCED_CODE = /```[a-zA-Z0-9_+-]*\n?([\s\S]*?)```/g;
const ZULIP_INLINE_CODE = /`([^`\n]*)`/g;
const ZULIP_BOLD = /\*\*([^*\n]+?)\*\*/g;
const ZULIP_ITALIC = /\*([^*\n]+?)\*/g;
/** Zulip 把附件渲染为指向 `/user_uploads/` 的 Markdown 链接。 */
const ZULIP_UPLOAD_LINK = /\[([^\]\n]*)\]\(\/user_uploads\/[^)\s]+\)/g;

export type ZulipEndpoint = {
  siteUrl: string;
  botEmail: string;
  apiKey: string;
  /** 频道消息的默认话题；留空时用 `RabiRoute`。 */
  defaultTopic?: string;
};

export type ZulipSendParams = {
  /** 会话键，取自 `sessionKeyFromZulipMessage`：`stream:<频道>` 或 `dm:<用户 ID>`。 */
  conversationId: string;
  text: string;
  /** 频道名覆盖值：会话键只带频道 ID 而服务端需要频道名时使用。 */
  channel?: string;
  topic?: string;
};

export type ZulipSendResult = {
  messageId?: string;
  raw?: unknown;
};

export type ZulipQueue = {
  queueId: string;
  /** 服务端给出的游标；`-1` 表示从本队列的第一条事件开始。 */
  lastEventId: number;
  /** 机器人自己的 Zulip 用户 ID，用于私聊会话键剔除自己。 */
  userId?: string;
};

export type ZulipFetchResponse = {
  ok: boolean;
  status: number;
  statusText?: string;
  json(): Promise<unknown>;
};

export type ZulipFetch = (url: string, init?: RequestInit) => Promise<ZulipFetchResponse>;

export type ZulipSessionKeyOptions = {
  /** 机器人自己的用户 ID；私聊键会把它排除。 */
  selfUserId?: string | number;
  /** 机器人自己的邮箱；用户 ID 拿不到时按邮箱排除自己。 */
  selfEmail?: string;
};

export type ZulipEventsPayload = {
  ok: boolean;
  code?: string;
  detail?: string;
  events: Array<Record<string, unknown>>;
  /** 本批事件里最大的事件 ID；没有事件时为 `-1`。 */
  lastEventId: number;
};

/** 平台错误带上 Zulip 的 `code` 与 HTTP 状态，适配器据此区分「队列过期」和「凭据错」。 */
export class ZulipApiError extends Error {
  readonly code?: string;
  readonly status?: number;

  constructor(message: string, options: { code?: string; status?: number } = {}) {
    super(message);
    this.name = "ZulipApiError";
    if (options.code) this.code = options.code;
    if (typeof options.status === "number") this.status = options.status;
  }
}

const defaultZulipFetch: ZulipFetch = async (url, init) => {
  const response = await fetch(url, init);
  return { ok: response.ok, status: response.status, statusText: response.statusText, json: () => response.json() };
};

let zulipFetch: ZulipFetch = defaultZulipFetch;
/** 单测注入自己的传输，保证没有用例真的联网。 */
export function setZulipFetch(next: ZulipFetch): void {
  zulipFetch = next;
}

export function resetZulipFetch(): void {
  zulipFetch = defaultZulipFetch;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

export function normalizeZulipError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as Error & { code?: unknown }).code;
    return typeof code === "string" && code.trim() ? `${code}: ${error.message}` : error.message;
  }
  if (typeof error === "string") {
    return error;
  }
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    const code = [record.code, record.error_code].find((value): value is string => typeof value === "string" && value.trim() !== "");
    const message = [record.msg, record.message, record.error].find((value): value is string => typeof value === "string" && value.trim() !== "");
    if (code && message) return `${code}: ${message}`;
    if (message) return message;
    if (code) return code;
  }
  return typeof error === "undefined" || error === null ? "" : String(error);
}

/** 401/404 表示 API Key 或站点地址不可用，重试不会自愈。 */
export function isFatalZulipError(error: unknown): boolean {
  if (!(error instanceof ZulipApiError)) return false;
  if (error.status === 401 || error.status === 404) return true;
  return error.code === "INVALID_API_KEY" || error.code === "UNAUTHORIZED";
}

/** Zulip 的事件队列最长保留约 10 分钟；队列过期只能重新注册。 */
export function shouldRebuildZulipQueue(error: unknown): boolean {
  if (!(error instanceof ZulipApiError)) return false;
  return error.code === "BAD_EVENT_QUEUE_ID" || error.status === 400;
}

/** 日志与状态文案都要过一遍，避免把 API Key 写进 gateway-status.json。 */
export function redactZulipText(text: string, secret?: string): string {
  const value = typeof text === "string" ? text : String(text ?? "");
  const key = typeof secret === "string" ? secret.trim() : "";
  return key ? value.split(key).join("<api-key>") : value;
}

/** 接受 `chat.example.com`、`https://chat.example.com/`，以及误粘的 `.../api/v1`。 */
export function normalizeZulipSiteUrl(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return "";
  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  return withProtocol.replace(/\/+$/, "").replace(/\/api\/v1$/i, "").replace(/\/+$/, "");
}

export function assertZulipEndpoint(endpoint: Partial<ZulipEndpoint>): asserts endpoint is ZulipEndpoint {
  if (!normalizeZulipSiteUrl(endpoint.siteUrl)) {
    throw new Error("缺少 Zulip 配置 zulipSiteUrl。");
  }
  if (typeof endpoint.botEmail !== "string" || !endpoint.botEmail.trim()) {
    throw new Error("缺少 Zulip 配置 zulipBotEmail。");
  }
  if (typeof endpoint.apiKey !== "string" || !endpoint.apiKey.trim()) {
    throw new Error("缺少 Zulip 配置 zulipApiKey。");
  }
}

export function zulipApiUrl(endpoint: Partial<ZulipEndpoint>, path: string): string {
  const base = normalizeZulipSiteUrl(endpoint.siteUrl);
  if (!base) {
    throw new Error("缺少 Zulip 配置 zulipSiteUrl。");
  }
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${base}/api/v1${suffix}`;
}

/** Zulip 的机器人鉴权就是 HTTP Basic：`bot_email:api_key`。 */
export function zulipAuthorizationHeader(endpoint: Pick<ZulipEndpoint, "botEmail" | "apiKey">): string {
  const email = typeof endpoint.botEmail === "string" ? endpoint.botEmail.trim() : "";
  const key = typeof endpoint.apiKey === "string" ? endpoint.apiKey.trim() : "";
  if (!email || !key) {
    throw new Error("缺少 Zulip 机器人凭据（zulipBotEmail / zulipApiKey）。");
  }
  return `Basic ${Buffer.from(`${email}:${key}`, "utf8").toString("base64")}`;
}

/** 身份命名空间按 realm 隔离，避免同一个 user_id 在两个 Zulip 站点串号。 */
export function zulipIdentityNamespace(siteUrl: unknown): string | undefined {
  const normalized = normalizeZulipSiteUrl(siteUrl);
  if (!normalized) return undefined;
  try {
    return `realm:${new URL(normalized).host}`;
  } catch {
    return `realm:${normalized}`;
  }
}

function zulipMediaPlaceholder(name: string): string {
  const lower = name.trim().toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot < 0 || dot === lower.length - 1) return "[file]";
  const extension = lower.slice(dot + 1);
  if (IMAGE_EXTENSIONS.has(extension)) return "[image]";
  if (VIDEO_EXTENSIONS.has(extension)) return "[video]";
  if (VOICE_EXTENSIONS.has(extension)) return "[voice]";
  return "[file]";
}

/**
 * 去掉 Zulip Markdown 的展示语法，只保留 Agent 能读的正文。
 *
 * 只处理会干扰阅读的行内语法（提及、粗体、斜体、代码），
 * 链接与列表保持原样，避免把平台自己的语义改写掉。
 */
export function stripZulipMarkdown(text: unknown): string {
  const raw = typeof text === "string" ? text : "";
  if (!raw.trim()) return "";
  let value = raw;
  value = value.replace(ZULIP_SILENT_MENTION, (_match, name: string) => `@${name.trim()}`);
  value = value.replace(ZULIP_MENTION, (_match, name: string) => `@${name.trim()}`);
  // 代码块先于强调语法处理，代码里的星号不应被当成粗体。
  value = value.replace(ZULIP_FENCED_CODE, (_match, body: string) => body);
  value = value.replace(ZULIP_INLINE_CODE, "$1");
  value = value.replace(ZULIP_BOLD, "$1");
  value = value.replace(ZULIP_ITALIC, "$1");
  return value.trim();
}

/** 归一一条 Zulip 消息的正文：去 Markdown、把附件链接换成方括号占位。 */
export function textFromZulipMessage(message: unknown): string {
  const record = asRecord(message);
  if (!record) return "";
  const stripped = stripZulipMarkdown(record.content);
  if (!stripped) return "";
  return stripped.replace(ZULIP_UPLOAD_LINK, (_match, name: string) => zulipMediaPlaceholder(name)).trim();
}

/** 只认 `type === "message"` 的事件；心跳、订阅等其他事件没有消息正文。 */
export function zulipMessageFromEvent(event: unknown): Record<string, unknown> | undefined {
  const record = asRecord(event);
  if (!record) return undefined;
  if (textOf(record.type) !== "message") return undefined;
  return asRecord(record.message);
}

export function textFromZulipEvent(event: unknown): string {
  const message = zulipMessageFromEvent(event);
  return message ? textFromZulipMessage(message) : "";
}

/** 私聊收件人是一个数组；流消息是一条字符串时不属于私聊。 */
function zulipPrivateRecipientIds(value: unknown, options: ZulipSessionKeyOptions): string[] {
  const selfId = textOf(options.selfUserId);
  const selfEmail = textOf(options.selfEmail).toLowerCase();
  if (!Array.isArray(value)) {
    const single = textOf(value);
    return single ? [single] : [];
  }
  const all: string[] = [];
  const others: string[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (!record) continue;
    const id = textOf(record.id);
    if (!id || all.includes(id)) continue;
    all.push(id);
    if (selfId && id === selfId) continue;
    if (selfEmail && textOf(record.email).toLowerCase() === selfEmail) continue;
    others.push(id);
  }
  // 给自己发私信时「对方」为空，退回全部收件人，避免会话键变成空串。
  return (others.length > 0 ? others : all).sort(compareZulipIds);
}

function compareZulipIds(left: string, right: string): number {
  const leftNumber = Number(left);
  const rightNumber = Number(right);
  if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) return leftNumber - rightNumber;
  return left.localeCompare(right);
}

/**
 * 会话键：频道消息按频道（优先 stream_id，其次频道名），私聊按对方用户 ID。
 *
 * 频道与私聊必须落成不同前缀，否则同一个数字在两种会话里会撞键。
 */
export function sessionKeyFromZulipMessage(message: unknown, options: ZulipSessionKeyOptions = {}): string {
  const record = asRecord(message);
  if (!record) return "";
  const type = textOf(record.type).toLowerCase();
  if (type === "stream") {
    const key = textOf(record.stream_id) || textOf(record.display_recipient);
    return key ? `stream:${key}` : "";
  }
  if (type === "private" || type === "direct") {
    const ids = zulipPrivateRecipientIds(record.display_recipient, options);
    return ids.length > 0 ? `dm:${ids.join(",")}` : "";
  }
  return "";
}

/** 机器人自己发出的消息必须识别出来，否则回复会再次触发路由。 */
export function isSelfZulipMessage(message: unknown, botEmail: string, botUserId?: string | number): boolean {
  const record = asRecord(message);
  if (!record) return false;
  const senderEmail = textOf(record.sender_email).toLowerCase();
  const selfEmail = textOf(botEmail).toLowerCase();
  if (senderEmail && selfEmail && senderEmail === selfEmail) return true;
  const selfId = textOf(botUserId);
  return Boolean(selfId) && textOf(record.sender_id) === selfId;
}

export function zulipSenderName(message: unknown): string | undefined {
  const record = asRecord(message);
  if (!record) return undefined;
  const name = textOf(record.sender_full_name);
  if (name) return name;
  const email = textOf(record.sender_email);
  return email || undefined;
}

export function zulipMessageId(message: unknown): string {
  const record = asRecord(message);
  return record ? textOf(record.id) : "";
}

export type ZulipDeduplicator = {
  readonly size: number;
  has(id: string): boolean;
  admit(id: string): boolean;
  clear(): void;
};

/** 有界去重：Zulip 重连或重建队列后可能重放同一条消息。 */
export function createZulipDeduplicator(limit = ZULIP_DEDUPE_LIMIT): ZulipDeduplicator {
  const seen = new Map<string, true>();
  const maximum = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : ZULIP_DEDUPE_LIMIT;
  return {
    get size(): number {
      return seen.size;
    },
    has(id: string): boolean {
      return seen.has(textOf(id));
    },
    admit(id: string): boolean {
      const key = textOf(id);
      if (!key || seen.has(key)) return false;
      seen.set(key, true);
      while (seen.size > maximum) {
        const oldest = seen.keys().next();
        if (oldest.done) break;
        seen.delete(oldest.value);
      }
      return true;
    },
    clear(): void {
      seen.clear();
    }
  };
}

/** 多人群聊的目标要 JSON 编码成数组，单个用户直接写 ID。 */
function zulipDirectRecipients(value: string): string {
  const ids = value.split(",").map(part => part.trim()).filter(Boolean);
  if (ids.length === 0) return "";
  if (ids.length === 1) return ids[0]!;
  return JSON.stringify(ids.map(id => (/^\d+$/.test(id) ? Number(id) : id)));
}

/**
 * 出站请求体：Zulip 的发送接口只接受 `application/x-www-form-urlencoded`。
 *
 * 频道消息必须带 `topic`，私聊不能带；两种形态分开设置，避免把话题塞进私聊。
 */
export function buildZulipSendBody(params: ZulipSendParams): URLSearchParams {
  const conversationId = textOf(params.conversationId);
  const text = typeof params.text === "string" ? params.text : "";
  if (!conversationId) {
    throw new Error("缺少 Zulip 目标会话 conversationId。");
  }
  if (!text.trim()) {
    throw new Error("缺少 Zulip 消息正文。");
  }
  const body = new URLSearchParams();
  if (conversationId.startsWith("stream:")) {
    const channel = textOf(params.channel) || conversationId.slice("stream:".length).trim();
    if (!channel) {
      throw new Error("缺少 Zulip 频道标识，无法发送频道消息。");
    }
    body.set("type", "stream");
    body.set("to", channel);
    body.set("topic", textOf(params.topic) || DEFAULT_ZULIP_TOPIC);
  } else if (conversationId.startsWith("dm:")) {
    const recipients = zulipDirectRecipients(conversationId.slice("dm:".length));
    if (!recipients) {
      throw new Error("缺少 Zulip 私聊对象用户 ID。");
    }
    body.set("type", "direct");
    body.set("to", recipients);
  } else {
    throw new Error(`无法识别的 Zulip 会话标识：${conversationId}`);
  }
  body.set("content", text);
  return body;
}

export function zulipEventsUrl(
  endpoint: Partial<ZulipEndpoint>,
  params: { queueId: string; lastEventId?: number; dontBlock?: boolean }
): string {
  const queueId = textOf(params.queueId);
  if (!queueId) {
    throw new Error("缺少 Zulip 事件队列 queue_id。");
  }
  const last = Number(params.lastEventId);
  const query = new URLSearchParams();
  query.set("queue_id", queueId);
  query.set("last_event_id", String(Number.isFinite(last) ? Math.trunc(last) : -1));
  // 省略 dont_block 就是长轮询；只有显式要求非阻塞时才带上。
  if (params.dontBlock === true) query.set("dont_block", "true");
  return `${zulipApiUrl(endpoint, "/events")}?${query.toString()}`;
}

function zulipErrorDetail(payload: unknown): string {
  const record = asRecord(payload);
  if (!record) return "";
  const code = textOf(record.code);
  const message = textOf(record.msg) || textOf(record.message) || textOf(record.error);
  if (code && message) return `${code}: ${message}`;
  return message || code;
}

async function readZulipJson(response: ZulipFetchResponse): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/** `result !== "success"` 就是失败；事件数组本身允许为空。 */
export function zulipEventsFromPayload(payload: unknown): ZulipEventsPayload {
  const record = asRecord(payload);
  if (!record) {
    return { ok: false, detail: "Zulip 事件接口返回了非 JSON 响应。", events: [], lastEventId: -1 };
  }
  const events: Array<Record<string, unknown>> = [];
  let lastEventId = -1;
  if (Array.isArray(record.events)) {
    for (const item of record.events) {
      const event = asRecord(item);
      if (!event) continue;
      events.push(event);
      const id = Number(event.id);
      if (Number.isFinite(id) && Math.trunc(id) > lastEventId) lastEventId = Math.trunc(id);
    }
  }
  const ok = textOf(record.result) === "success";
  const parsed: ZulipEventsPayload = { ok, events, lastEventId };
  if (!ok) {
    const code = textOf(record.code);
    const detail = zulipErrorDetail(payload);
    if (code) parsed.code = code;
    if (detail) parsed.detail = detail;
  }
  return parsed;
}

/** `POST /api/v1/register` 建立事件队列，只订阅 message 事件。 */
export async function registerZulipQueue(
  endpoint: ZulipEndpoint,
  options: { signal?: AbortSignal } = {}
): Promise<ZulipQueue> {
  assertZulipEndpoint(endpoint);
  const response = await zulipFetch(zulipApiUrl(endpoint, "/register"), {
    method: "POST",
    headers: { authorization: zulipAuthorizationHeader(endpoint), "content-type": "application/json" },
    body: JSON.stringify({ event_types: ["message"] }),
    ...(options.signal ? { signal: options.signal } : {})
  });
  const payload = await readZulipJson(response);
  const record = asRecord(payload);
  if (!response.ok || textOf(record?.result) !== "success") {
    const detail = zulipErrorDetail(payload);
    throw new ZulipApiError(
      `Zulip 注册事件队列失败：HTTP ${response.status}${detail ? ` ${detail}` : ""}`,
      { ...(textOf(record?.code) ? { code: textOf(record?.code) } : {}), status: response.status }
    );
  }
  const queueId = textOf(record?.queue_id);
  if (!queueId) {
    throw new ZulipApiError("Zulip 注册响应缺少 queue_id。", { status: response.status });
  }
  const last = Number(record?.last_event_id);
  return {
    queueId,
    lastEventId: Number.isFinite(last) ? Math.trunc(last) : -1,
    userId: textOf(record?.user_id) || undefined
  };
}

/** 一次 `/api/v1/events`：默认长轮询，由调用方维持 last_event_id。 */
export async function fetchZulipEvents(
  endpoint: ZulipEndpoint,
  params: { queueId: string; lastEventId?: number; dontBlock?: boolean; signal?: AbortSignal }
): Promise<ZulipEventsPayload> {
  assertZulipEndpoint(endpoint);
  const response = await zulipFetch(zulipEventsUrl(endpoint, params), {
    method: "GET",
    headers: { authorization: zulipAuthorizationHeader(endpoint) },
    ...(params.signal ? { signal: params.signal } : {})
  });
  const payload = await readZulipJson(response);
  const parsed = zulipEventsFromPayload(payload);
  if (!parsed.ok) {
    const detail = parsed.detail || `HTTP ${response.status}`;
    throw new ZulipApiError(`Zulip 事件轮询失败：${detail}`, {
      ...(parsed.code ? { code: parsed.code } : {}),
      status: response.status
    });
  }
  return parsed;
}

const pendingSends = new Set<AbortController>();

export async function sendZulipMessage(endpoint: ZulipEndpoint, params: ZulipSendParams): Promise<ZulipSendResult> {
  assertZulipEndpoint(endpoint);
  const body = buildZulipSendBody({
    conversationId: params.conversationId,
    text: params.text,
    ...(params.channel ? { channel: params.channel } : {}),
    topic: textOf(params.topic) || textOf(endpoint.defaultTopic) || DEFAULT_ZULIP_TOPIC
  });
  const controller = new AbortController();
  pendingSends.add(controller);
  try {
    const response = await zulipFetch(zulipApiUrl(endpoint, "/messages"), {
      method: "POST",
      headers: { authorization: zulipAuthorizationHeader(endpoint), "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: controller.signal
    });
    const payload = await readZulipJson(response);
    const record = asRecord(payload);
    if (!response.ok || textOf(record?.result) !== "success") {
      const detail = zulipErrorDetail(payload);
      throw new ZulipApiError(
        `Zulip 发送失败：HTTP ${response.status}${detail ? ` ${detail}` : ""}`,
        { ...(textOf(record?.code) ? { code: textOf(record?.code) } : {}), status: response.status }
      );
    }
    const id = record?.id;
    return {
      ...(id === undefined || id === null || textOf(id) === "" ? {} : { messageId: textOf(id) }),
      raw: payload
    };
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("Zulip 发送已取消。");
    }
    throw error;
  } finally {
    pendingSends.delete(controller);
  }
}

/** 只释放本协议模块的在途发送，不影响别人的连接。 */
export function disposeZulipClients(): void {
  for (const controller of pendingSends.values()) controller.abort();
  pendingSends.clear();
}

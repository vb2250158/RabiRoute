/**
 * Telegram Bot API 协议切片：入站归一、出站请求构造和错误归一。
 *
 * 这里不拥有定时器、套接字或生命周期，长轮询由适配器驱动，本模块只负责
 * 「一次请求怎么发、返回什么、失败怎么读」以及可离线验证的纯函数。
 */

export const DEFAULT_TELEGRAM_API_BASE_URL = "https://api.telegram.org";
export const DEFAULT_TELEGRAM_POLL_TIMEOUT_SECONDS = 30;
/** Telegram 的 getUpdates 长轮询允许 0–50 秒，超出范围会被平台拒绝。 */
const MAX_TELEGRAM_POLL_TIMEOUT_SECONDS = 50;
/** 兜底脱敏：形如 bot123456:AA... 的地址段即使没有显式 token 也不能进日志。 */
const TELEGRAM_URL_TOKEN_PATTERN = /bot\d+:[A-Za-z0-9_-]+/g;

export type TelegramEndpoint = {
  token: string;
  apiBaseUrl?: string;
  pollTimeoutSeconds?: number;
};

export type TelegramChatLike = {
  id?: number | string;
  type?: string;
  title?: string;
  username?: string;
};

export type TelegramUserLike = {
  id?: number;
  is_bot?: boolean;
  username?: string;
  first_name?: string;
  last_name?: string;
};

export type TelegramPhotoSize = {
  file_id?: string;
  file_size?: number;
  width?: number;
  height?: number;
};

export type TelegramMessageLike = {
  message_id?: number;
  date?: number;
  chat?: TelegramChatLike;
  from?: TelegramUserLike;
  text?: string;
  caption?: string;
  photo?: readonly TelegramPhotoSize[];
  document?: unknown;
  voice?: unknown;
  audio?: unknown;
  video?: unknown;
  sticker?: unknown;
  location?: { latitude?: number; longitude?: number };
  reply_to_message?: { message_id?: number };
};

export type TelegramUpdateLike = {
  update_id?: number;
  message?: TelegramMessageLike;
};

export type TelegramMessageKind = "text" | "image" | "file" | "voice" | "video" | "sticker" | "location" | "unknown";

export type TelegramBotIdentity = {
  id?: number;
  username?: string;
  firstName?: string;
};

export type TelegramSendParams = {
  chatId: string;
  text: string;
  parseMode?: string;
};

export type TelegramSendResult = {
  messageId?: string;
  raw?: unknown;
};

export type TelegramFetchResponse = {
  ok: boolean;
  status: number;
  statusText?: string;
  json(): Promise<unknown>;
};

export type TelegramFetch = (url: string, init?: RequestInit) => Promise<TelegramFetchResponse>;

/** 平台错误带上 HTTP/业务错误码，便于适配器区分「凭据错」和「网络抖动」。 */
export class TelegramApiError extends Error {
  readonly code?: number;

  constructor(message: string, code?: number) {
    super(message);
    this.name = "TelegramApiError";
    if (code !== undefined) this.code = code;
  }
}

export function normalizeTelegramApiBaseUrl(value?: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return DEFAULT_TELEGRAM_API_BASE_URL;
  return trimmed.replace(/\/+$/, "");
}

export function normalizeTelegramPollTimeoutSeconds(value?: number): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return DEFAULT_TELEGRAM_POLL_TIMEOUT_SECONDS;
  return Math.min(Math.max(Math.trunc(numeric), 1), MAX_TELEGRAM_POLL_TIMEOUT_SECONDS);
}

export function assertTelegramEndpoint(endpoint: Partial<TelegramEndpoint>): asserts endpoint is TelegramEndpoint {
  const token = typeof endpoint.token === "string" ? endpoint.token.trim() : "";
  if (!token) {
    throw new Error("Missing Telegram bot token (telegramBotToken).");
  }
}

export function normalizeTelegramError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as Error & { code?: unknown }).code;
    const label = code === undefined || code === "" ? "" : `${String(code)}: `;
    return `${label}${error.message}`;
  }
  if (error && typeof error === "object") {
    const shaped = error as { message?: unknown; description?: unknown; code?: unknown; error_code?: unknown };
    const detail = typeof shaped.description === "string"
      ? shaped.description
      : typeof shaped.message === "string" ? shaped.message : "";
    const code = shaped.error_code ?? shaped.code;
    if (detail) return code === undefined ? detail : `${String(code)}: ${detail}`;
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }
  return String(error);
}

/** 401/404 表示令牌或接口地址不可用，409 表示该机器人已被 webhook 或其他进程占用；重试无意义。 */
export function isFatalTelegramError(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code;
  return code === 401 || code === 404 || code === 409;
}

/** 日志与状态文案都要经过这里，避免把 bot token 写进 gateway-status.json。 */
export function redactTelegramText(text: string, token?: string): string {
  let redacted = text;
  const secret = typeof token === "string" ? token.trim() : "";
  if (secret) redacted = redacted.split(secret).join("<token>");
  return redacted.replace(TELEGRAM_URL_TOKEN_PATTERN, "bot<token>");
}

export function telegramApiUrl(
  endpoint: Pick<TelegramEndpoint, "token" | "apiBaseUrl">,
  method: string
): string {
  const token = typeof endpoint.token === "string" ? endpoint.token.trim() : "";
  if (!token) {
    throw new Error("Missing Telegram bot token (telegramBotToken).");
  }
  return `${normalizeTelegramApiBaseUrl(endpoint.apiBaseUrl)}/bot${token}/${method}`;
}

/** 只接受新消息更新；编辑、回调查询等其他 update 类型不进入消息流。 */
export function telegramMessageFromEvent(event: unknown): TelegramMessageLike | undefined {
  if (!event || typeof event !== "object") return undefined;
  const update = event as TelegramUpdateLike;
  const message = update.message as TelegramMessageLike | undefined;
  if (!message || typeof message !== "object") return undefined;
  return message;
}

export function largestTelegramPhoto(photo: readonly TelegramPhotoSize[] | undefined): TelegramPhotoSize | undefined {
  if (!Array.isArray(photo) || photo.length === 0) return undefined;
  const weight = (item: TelegramPhotoSize): number => {
    const size = Number(item?.file_size ?? 0);
    if (Number.isFinite(size) && size > 0) return size;
    const width = Number(item?.width ?? 0);
    const height = Number(item?.height ?? 0);
    return Number.isFinite(width) && Number.isFinite(height) ? width * height : 0;
  };
  let best = photo[0];
  for (const item of photo.slice(1)) {
    if (weight(item) >= weight(best)) best = item;
  }
  return best;
}

export function telegramMessageType(message: TelegramMessageLike): TelegramMessageKind {
  if (Array.isArray(message.photo) && message.photo.length > 0) return "image";
  if (message.document) return "file";
  if (message.voice || message.audio) return "voice";
  if (message.video) return "video";
  if (message.sticker) return "sticker";
  if (message.location) return "location";
  if (typeof message.text === "string" || typeof message.caption === "string") return "text";
  return "unknown";
}

/** 附件统一成方括号占位，正文只保留平台真实给到的文字，空消息返回空串由适配器丢弃。 */
export function telegramMediaPlaceholder(message: TelegramMessageLike): string | undefined {
  switch (telegramMessageType(message)) {
    case "image": return "[image]";
    case "file": return "[file]";
    case "voice": return "[voice]";
    case "video": return "[video]";
    case "sticker": return "[sticker]";
    case "location": return "[location]";
    default: return undefined;
  }
}

function telegramTextBody(message: TelegramMessageLike): string {
  if (typeof message.text === "string") return message.text.trim();
  if (typeof message.caption === "string") return message.caption.trim();
  return "";
}

export function textFromTelegramEvent(event: unknown): string {
  const message = telegramMessageFromEvent(event);
  if (!message) return "";
  const body = telegramTextBody(message);
  const placeholder = telegramMediaPlaceholder(message);
  if (body && placeholder) return `${body} ${placeholder}`;
  return body || placeholder || "";
}

export function replyToMessageIdFromTelegramEvent(event: unknown): string | undefined {
  const message = telegramMessageFromEvent(event);
  const replied = message?.reply_to_message?.message_id;
  return typeof replied === "number" ? String(replied) : undefined;
}

export function segmentsFromTelegramEvent(event: unknown): unknown[] {
  const message = telegramMessageFromEvent(event);
  if (!message) return [];
  const kind = telegramMessageType(message);
  if (kind === "image") {
    const photo = largestTelegramPhoto(message.photo);
    return [{ type: "image", data: photo ? { ...photo } : {} }];
  }
  if (kind === "text") return [{ type: "text", data: { text: telegramTextBody(message) } }];
  if (kind === "unknown") return [];
  return [{ type: kind }];
}

/** 私聊用对方 ID，群/超级群/频道用会话 ID；缺失 chat 时不产生会话键。 */
export function telegramConversationId(chat: TelegramChatLike | undefined): string {
  const id = chat?.id;
  if (id === undefined || id === null || id === "") return "";
  return String(chat?.type ?? "") === "private" ? `private:${id}` : `group:${id}`;
}

export function telegramSenderName(from: TelegramUserLike | undefined): string | undefined {
  const name = [from?.first_name, from?.last_name].filter(part => typeof part === "string" && part.trim().length > 0).join(" ").trim();
  if (name) return name;
  const username = typeof from?.username === "string" ? from.username.trim() : "";
  if (username) return username;
  return from?.id === undefined ? undefined : String(from.id);
}

/**
 * 身份命名空间用于跨账号隔离身份。token 不可作为标识（会泄露且会轮换），
 * 优先用 bot 用户名，其次退回实例 ID。
 */
export function telegramIdentityNamespace(input: { botUsername?: string; instanceId?: string }): string | undefined {
  const username = typeof input.botUsername === "string" ? input.botUsername.trim().replace(/^@/, "") : "";
  if (username) return `bot:${username}`;
  const instanceId = typeof input.instanceId === "string" ? input.instanceId.trim() : "";
  return instanceId ? `instance:${instanceId}` : undefined;
}

/** update_id + message_id 组成去重键；任一缺失时不去重，避免误吞消息。 */
export function telegramDedupeKey(event: unknown): string | undefined {
  if (!event || typeof event !== "object") return undefined;
  const update = event as TelegramUpdateLike;
  const updateId = update.update_id;
  const messageId = update.message?.message_id;
  if (typeof updateId !== "number" || typeof messageId !== "number") return undefined;
  return `${updateId}:${messageId}`;
}

export type TelegramDedupe = {
  admit(key: string | undefined): boolean;
  size(): number;
};

/** 内存去重，超过上限丢最旧的键，长跑进程不会无界增长。 */
export function createTelegramUpdateDedupe(limit = 500): TelegramDedupe {
  const capacity = Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : 500;
  const seen = new Map<string, true>();
  return {
    admit(key) {
      if (!key) return true;
      if (seen.has(key)) return false;
      seen.set(key, true);
      while (seen.size > capacity) {
        const oldest = seen.keys().next();
        if (oldest.done) break;
        seen.delete(oldest.value);
      }
      return true;
    },
    size: () => seen.size
  };
}

export function telegramBotIdentity(value: unknown): TelegramBotIdentity | undefined {
  if (!value || typeof value !== "object") return undefined;
  const shaped = value as { id?: unknown; username?: unknown; first_name?: unknown };
  const id = typeof shaped.id === "number" ? shaped.id : Number(shaped.id);
  const username = typeof shaped.username === "string" ? shaped.username.trim() : "";
  const hasId = Number.isFinite(id);
  if (!hasId && !username) return undefined;
  return {
    id: hasId ? id : undefined,
    username: username || undefined,
    firstName: typeof shaped.first_name === "string" ? shaped.first_name : undefined
  };
}

/** 已解析的机器人身份按「接口地址 + 令牌」缓存，dispose 时整体释放。 */
const telegramIdentityCache = new Map<string, Promise<TelegramBotIdentity | undefined>>();

function telegramIdentityCacheKey(endpoint: TelegramEndpoint): string {
  return `${normalizeTelegramApiBaseUrl(endpoint.apiBaseUrl)}\n${endpoint.token.trim()}`;
}

export function disposeTelegramClients(): void {
  telegramIdentityCache.clear();
}

async function readTelegramResponse(response: TelegramFetchResponse): Promise<unknown> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new TelegramApiError(`Telegram 接口返回了无法解析的响应（HTTP ${response.status}）。`, response.status);
  }
  const shaped = payload as { ok?: boolean; description?: string; error_code?: number; result?: unknown } | undefined;
  if (shaped?.ok === true) return shaped.result;
  const description = typeof shaped?.description === "string" && shaped.description.trim()
    ? shaped.description
    : response.statusText || `HTTP ${response.status}`;
  const code = typeof shaped?.error_code === "number" ? shaped.error_code : (response.ok ? undefined : response.status);
  throw new TelegramApiError(description, code);
}

async function telegramRequest(
  endpoint: TelegramEndpoint,
  method: string,
  body: Record<string, unknown>,
  options: { fetchImpl?: TelegramFetch; signal?: AbortSignal } = {}
): Promise<unknown> {
  const send = options.fetchImpl ?? (fetch as TelegramFetch);
  const response = await send(telegramApiUrl(endpoint, method), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: options.signal
  });
  return readTelegramResponse(response);
}

export function fetchTelegramBotIdentity(
  endpoint: TelegramEndpoint,
  options: { fetchImpl?: TelegramFetch; signal?: AbortSignal } = {}
): Promise<TelegramBotIdentity | undefined> {
  assertTelegramEndpoint(endpoint);
  const key = telegramIdentityCacheKey(endpoint);
  const cached = telegramIdentityCache.get(key);
  if (cached) return cached;
  const pending = telegramRequest(endpoint, "getMe", {}, options)
    .then(result => telegramBotIdentity(result))
    .catch(error => {
      telegramIdentityCache.delete(key);
      throw error;
    });
  telegramIdentityCache.set(key, pending);
  return pending;
}

export type TelegramPollOptions = {
  offset?: number;
  timeoutSeconds?: number;
  signal?: AbortSignal;
  fetchImpl?: TelegramFetch;
};

/** 一次 getUpdates：返回平台原样的 update 数组，offset 由调用方维持。 */
export async function fetchTelegramUpdates(
  endpoint: TelegramEndpoint,
  options: TelegramPollOptions = {}
): Promise<TelegramUpdateLike[]> {
  assertTelegramEndpoint(endpoint);
  const body: Record<string, unknown> = {
    timeout: normalizeTelegramPollTimeoutSeconds(options.timeoutSeconds ?? endpoint.pollTimeoutSeconds)
  };
  const offset = Number(options.offset);
  if (Number.isFinite(offset) && offset > 0) body.offset = Math.trunc(offset);
  const result = await telegramRequest(endpoint, "getUpdates", body, { fetchImpl: options.fetchImpl, signal: options.signal });
  return Array.isArray(result) ? result as TelegramUpdateLike[] : [];
}

export function buildTelegramSendBody(params: TelegramSendParams): { chat_id: string; text: string; parse_mode?: string } {
  const chatId = typeof params.chatId === "string" ? params.chatId.trim() : "";
  if (!chatId) {
    throw new Error("Missing Telegram chat id.");
  }
  const text = typeof params.text === "string" ? params.text : "";
  if (!text.trim()) {
    throw new Error("Missing Telegram message text.");
  }
  const body: { chat_id: string; text: string; parse_mode?: string } = { chat_id: chatId, text };
  const parseMode = typeof params.parseMode === "string" ? params.parseMode.trim() : "";
  if (parseMode) body.parse_mode = parseMode;
  return body;
}

export async function sendTelegramMessage(
  endpoint: TelegramEndpoint,
  params: TelegramSendParams,
  options: { fetchImpl?: TelegramFetch; signal?: AbortSignal } = {}
): Promise<TelegramSendResult> {
  assertTelegramEndpoint(endpoint);
  const body = buildTelegramSendBody(params);
  const result = await telegramRequest(endpoint, "sendMessage", body, options);
  const messageId = (result as { message_id?: unknown } | undefined)?.message_id;
  return {
    messageId: messageId === undefined || messageId === null ? undefined : String(messageId),
    raw: result
  };
}

export type TelegramVariantSenderInput = {
  target: Readonly<Record<string, unknown>>;
  data: Readonly<Record<string, unknown>>;
};

export type TelegramVariantSenderResult = {
  messageId: string;
  conversationKey: string;
};

/**
 * 会话 ID 优先读 `target.conversationId`；平台发送形态也接受同级的
 * `conversationId`，避免调用方按扁平参数传参时静默丢目标。
 */
export function telegramVariantConversationId(input: TelegramVariantSenderInput): string {
  const target = input.target as unknown;
  const nested = target && typeof target === "object"
    ? (target as { conversationId?: unknown }).conversationId
    : undefined;
  const flat = (input as unknown as { conversationId?: unknown }).conversationId;
  return String(nested ?? flat ?? "").trim();
}

/**
 * Agent 主动发送的纯逻辑：参数校验 + 结果归一。
 * 依赖以参数注入，单测可以完全不碰宿主配置和网络。
 */
export function createTelegramTextVariantSender(dependencies: {
  endpoint: () => TelegramEndpoint;
  send: typeof sendTelegramMessage;
}): (input: TelegramVariantSenderInput) => Promise<TelegramVariantSenderResult> {
  return async input => {
    const conversationId = telegramVariantConversationId(input);
    const text = String(input.data?.text ?? "");
    if (!conversationId) {
      throw new Error("Missing telegram conversation id.");
    }
    if (!text.trim()) {
      throw new Error("Missing telegram message text.");
    }
    const result = await dependencies.send(dependencies.endpoint(), { chatId: conversationId, text });
    const messageId = String(result.messageId ?? "").trim();
    if (!messageId) {
      throw new Error("telegram returned no message ID.");
    }
    return { messageId, conversationKey: conversationId };
  };
}

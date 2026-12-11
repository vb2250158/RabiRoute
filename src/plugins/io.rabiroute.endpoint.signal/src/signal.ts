/**
 * signal-cli REST API 协议切片：入站归一、出站请求构造与错误归一。
 *
 * 这里不拥有定时器或生命周期：长轮询由适配器驱动，本模块只描述「一次请求
 * 怎么发、返回什么、失败怎么读」，以及可以离线验证的纯函数。
 */

export const DEFAULT_SIGNAL_BASE_URL = "http://127.0.0.1:8080";
/** signal-cli 的 receive 接口默认 1 秒就返回，太长会让停止操作等更久。 */
export const DEFAULT_SIGNAL_RECEIVE_TIMEOUT_SECONDS = 30;
const MAX_SIGNAL_RECEIVE_TIMEOUT_SECONDS = 120;

export type SignalEndpoint = {
  baseUrl: string;
  number: string;
};

export type SignalAttachmentLike = {
  contentType?: string;
  filename?: string;
  id?: string;
  size?: number;
};

export type SignalQuoteLike = {
  /** signal-cli 用被引用消息的时间戳当引用 ID。 */
  id?: unknown;
  author?: string;
  text?: string;
};

export type SignalGroupInfoLike = {
  groupId?: string;
  groupName?: string;
  type?: string;
};

export type SignalDataMessageLike = {
  timestamp?: number;
  message?: string;
  attachments?: SignalAttachmentLike[];
  quote?: SignalQuoteLike;
  groupInfo?: SignalGroupInfoLike;
  expiresInSeconds?: number;
  viewOnce?: boolean;
};

export type SignalEnvelopeLike = {
  source?: string;
  sourceNumber?: string;
  sourceUuid?: string;
  sourceName?: string;
  sourceDevice?: number;
  timestamp?: number;
  dataMessage?: SignalDataMessageLike;
  /** 自己其他设备发出的回执；本端只据此判自身，不解析其正文。 */
  syncMessage?: unknown;
};

/** receive 接口每批返回 `[{ "envelope": ... }]`；个别版本直接返回 envelope。 */
export type SignalReceiveItem = { envelope?: SignalEnvelopeLike } & SignalEnvelopeLike;

export type SignalMessageKind = "text" | "image" | "file" | "voice" | "video" | "unknown";

export type SignalSendParams = {
  /** E.164 号码，或 signal-cli 群组收件人写法 `group.<base64 groupId>`。 */
  recipient: string;
  text: string;
};

export type SignalSendResult = {
  messageId?: string;
  timestamp?: number;
  recipient: string;
  raw?: unknown;
};

export type SignalFetchResponse = {
  ok: boolean;
  status: number;
  statusText?: string;
  json(): Promise<unknown>;
};

export type SignalFetch = (url: string, init?: RequestInit) => Promise<SignalFetchResponse>;

/** 带上 HTTP 状态码，便于适配器区分「号码配错」和「signal-cli 没起来」。 */
export class SignalApiError extends Error {
  readonly code?: number;

  constructor(message: string, code?: number) {
    super(message);
    this.name = "SignalApiError";
    if (code !== undefined) this.code = code;
  }
}

/** 只去掉首尾与内部空白，保留 `+` 与数字，避免把用户手抄的空格带进号码比较。 */
export function normalizeSignalNumber(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, "") : "";
}

/** 允许只写 `127.0.0.1:8080`：本地 signal-cli 默认是 http，缺协议时补 http。 */
export function normalizeSignalBaseUrl(value?: string): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return DEFAULT_SIGNAL_BASE_URL;
  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  return withProtocol.replace(/\/+$/, "");
}

export function normalizeSignalReceiveTimeoutSeconds(value?: number): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return DEFAULT_SIGNAL_RECEIVE_TIMEOUT_SECONDS;
  return Math.min(Math.max(Math.trunc(numeric), 1), MAX_SIGNAL_RECEIVE_TIMEOUT_SECONDS);
}

export function assertSignalEndpoint(endpoint: Partial<SignalEndpoint>): asserts endpoint is SignalEndpoint {
  if (!normalizeSignalNumber(endpoint.number)) {
    throw new Error("缺少 Signal 配置 signalNumber。");
  }
}

export function normalizeSignalError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as Error & { code?: unknown }).code;
    const label = typeof code === "number" || (typeof code === "string" && code.trim() !== "") ? `${String(code)}: ` : "";
    return `${label}${error.message}`;
  }
  if (typeof error === "string") {
    return error;
  }
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    const rawCode = record.code ?? record.error_code;
    const code = typeof rawCode === "number" || (typeof rawCode === "string" && rawCode.trim() !== "") ? String(rawCode) : "";
    const message = [record.error, record.message].find(
      (value): value is string => typeof value === "string" && value.trim() !== ""
    );
    if (code && message) return `${code}: ${message}`;
    if (message) return message;
    if (code) return code;
  }
  return typeof error === "undefined" ? "" : String(error);
}

/** 号码或路径错误重试不会自愈；429 和 5xx 值得等下一轮。 */
export function isFatalSignalError(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code;
  return code === 400 || code === 401 || code === 403 || code === 404;
}

export function signalReceiveUrl(
  endpoint: Pick<SignalEndpoint, "baseUrl" | "number">,
  timeoutSeconds?: number
): string {
  const number = normalizeSignalNumber(endpoint.number);
  if (!number) {
    throw new Error("缺少 Signal 配置 signalNumber。");
  }
  const base = normalizeSignalBaseUrl(endpoint.baseUrl);
  const timeout = normalizeSignalReceiveTimeoutSeconds(timeoutSeconds);
  return `${base}/v1/receive/${encodeURIComponent(number)}?timeout=${timeout}`;
}

export function signalSendUrl(endpoint: Pick<SignalEndpoint, "baseUrl">): string {
  return `${normalizeSignalBaseUrl(endpoint.baseUrl)}/v2/send`;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? value as Record<string, unknown> : undefined;
}

export function signalDataMessage(envelope: unknown): SignalDataMessageLike | undefined {
  const record = asRecord(envelope);
  const data = asRecord(record?.dataMessage);
  return data ? data as SignalDataMessageLike : undefined;
}

export function signalGroupId(envelope: unknown): string {
  const groupInfo = asRecord(signalDataMessage(envelope)?.groupInfo);
  const groupId = groupInfo?.groupId;
  return typeof groupId === "string" ? groupId.trim() : "";
}

/**
 * 发送者稳定标识优先取 `envelope.source`。
 *
 * 旧版 signal-cli 只给 `sourceNumber`，那时退回号码，避免把同一个人拆成两个身份。
 */
export function signalSenderId(envelope: unknown): string {
  const record = asRecord(envelope);
  const source = normalizeSignalNumber(record?.source);
  if (source) return source;
  return normalizeSignalNumber(record?.sourceNumber);
}

export function signalSenderName(envelope: unknown): string | undefined {
  const name = asRecord(envelope)?.sourceName;
  return typeof name === "string" && name.trim() ? name.trim() : undefined;
}

/** Signal 时间戳是毫秒；群消息的 `dataMessage.timestamp` 才是消息自身时间。 */
export function signalEnvelopeTimestamp(envelope: unknown): number | undefined {
  const record = asRecord(envelope);
  const direct = record?.timestamp;
  if (typeof direct === "number" && Number.isFinite(direct)) return Math.trunc(direct);
  const nested = signalDataMessage(envelope)?.timestamp;
  if (typeof nested === "number" && Number.isFinite(nested)) return Math.trunc(nested);
  return undefined;
}

export function signalEnvelopeTime(envelope: unknown, fallbackSeconds = Math.floor(Date.now() / 1000)): number {
  const timestamp = signalEnvelopeTimestamp(envelope);
  return timestamp === undefined ? fallbackSeconds : Math.floor(timestamp / 1000);
}

export function isSelfSignalEnvelope(envelope: unknown, signalNumber: string): boolean {
  const own = normalizeSignalNumber(signalNumber);
  if (!own) return false;
  const record = asRecord(envelope);
  if (!record) return false;
  return normalizeSignalNumber(record.source) === own || normalizeSignalNumber(record.sourceNumber) === own;
}

/**
 * 会话键：群用 `group:<groupId>`，私聊用 `dm:<对方 E.164>`。
 *
 * signalNumber 只在极端情况下用到：个别回执没有 source 字段，
 * 那时归到「发给自己」的会话，而不是丢弃整条记录。
 */
export function sessionKeyFromSignalEnvelope(envelope: unknown, signalNumber: string): string {
  const groupId = signalGroupId(envelope);
  if (groupId) return `group:${groupId}`;
  const sender = signalSenderId(envelope);
  if (sender) return `dm:${sender}`;
  const own = normalizeSignalNumber(signalNumber);
  return own ? `dm:${own}` : "";
}

/** 平台消息 ID 就是消息时间戳；引用回复的 `quote.id` 与它同源，能对上原文。 */
export function signalMessageId(envelope: unknown): string {
  const timestamp = signalEnvelopeTimestamp(envelope);
  return timestamp === undefined ? "" : String(timestamp);
}

export function repliedMessageIdFromSignalEnvelope(envelope: unknown): string | undefined {
  const quote = asRecord(signalDataMessage(envelope)?.quote);
  const id = quote?.id;
  if (typeof id === "number" && Number.isFinite(id)) return String(Math.trunc(id));
  if (typeof id === "string" && id.trim()) return id.trim();
  return undefined;
}

export function signalAttachmentKind(contentType?: string): Exclude<SignalMessageKind, "text" | "unknown"> {
  const type = typeof contentType === "string" ? contentType.trim().toLowerCase() : "";
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/")) return "video";
  // Signal 的语音消息以 audio/* 到达，宿主统一记成 voice。
  if (type.startsWith("audio/")) return "voice";
  return "file";
}

function signalPlaceholder(contentType?: string): string {
  switch (signalAttachmentKind(contentType)) {
    case "image": return "[image]";
    case "video": return "[video]";
    case "voice": return "[voice]";
    default: return "[file]";
  }
}

function signalAttachments(envelope: unknown): SignalAttachmentLike[] {
  const list = signalDataMessage(envelope)?.attachments;
  return Array.isArray(list) ? list.filter((item): item is SignalAttachmentLike => Boolean(item) && typeof item === "object") : [];
}

export function signalMessageKind(envelope: unknown): SignalMessageKind {
  const data = signalDataMessage(envelope);
  if (!data) return "unknown";
  const attachments = signalAttachments(envelope);
  if (attachments.length > 0) return signalAttachmentKind(attachments[0]?.contentType);
  return typeof data.message === "string" && data.message.trim() ? "text" : "unknown";
}

/**
 * 正文归一：`dataMessage.message` 是正文，附件按 contentType 变成方括号占位。
 *
 * 没有 dataMessage 的 envelope（回执、同步消息等）返回空串，由适配器丢弃。
 */
export function textFromSignalEnvelope(envelope: unknown): string {
  const data = signalDataMessage(envelope);
  if (!data) return "";
  const body = typeof data.message === "string" ? data.message.trim() : "";
  const placeholders = signalAttachments(envelope).map(attachment => signalPlaceholder(attachment.contentType));
  const joined = placeholders.filter(Boolean).join(" ");
  if (body && joined) return `${body} ${joined}`;
  return body || joined;
}

/** 与规范里的通用命名对齐，语义同 `textFromSignalEnvelope`。 */
export function textFromSignalEvent(event: unknown): string {
  return textFromSignalEnvelope(event);
}

export function segmentsFromSignalEnvelope(envelope: unknown): unknown[] {
  const data = signalDataMessage(envelope);
  if (!data) return [];
  const segments: unknown[] = [];
  const text = typeof data.message === "string" ? data.message.trim() : "";
  if (text) segments.push({ type: "text", data: { text } });
  for (const attachment of signalAttachments(envelope)) {
    segments.push({ type: signalAttachmentKind(attachment.contentType), data: { ...attachment } });
  }
  return segments;
}

export type SignalAttachmentRecord = {
  id: string;
  kind: "image" | "video" | "audio" | "file";
  name: string;
  mimeType?: string;
  size?: number;
  /** 本端不下载附件，只保留可核对的元数据。 */
  status: "unavailable";
};

/** 附件元数据不下载：signal-cli 需要另行取附件，本端只登记可读字段。 */
export function signalAttachmentRecords(envelope: unknown): SignalAttachmentRecord[] {
  const list = signalAttachments(envelope);
  return list.map((attachment, index) => {
    const contentType = typeof attachment.contentType === "string" ? attachment.contentType.trim() : "";
    const kind: SignalAttachmentRecord["kind"] = contentType.toLowerCase().startsWith("image/")
      ? "image"
      : contentType.toLowerCase().startsWith("video/") ? "video"
        : contentType.toLowerCase().startsWith("audio/") ? "audio" : "file";
    const filename = typeof attachment.filename === "string" ? attachment.filename.trim() : "";
    const id = typeof attachment.id === "string" && attachment.id.trim() ? attachment.id.trim() : `signal-attachment-${index + 1}`;
    const size = typeof attachment.size === "number" && Number.isFinite(attachment.size) ? Math.trunc(attachment.size) : undefined;
    return {
      id,
      kind,
      name: filename || id,
      ...(contentType ? { mimeType: contentType } : {}),
      ...(size === undefined ? {} : { size }),
      status: "unavailable" as const
    };
  });
}

/** 去重键：同一账号下 `时间戳 + 发送者` 足够唯一，群与私聊也不会串。 */
export function signalDedupeKey(envelope: unknown): string | undefined {
  const timestamp = signalEnvelopeTimestamp(envelope);
  if (timestamp === undefined) return undefined;
  const sender = signalSenderId(envelope);
  return `${timestamp}:${sender}`;
}

export type SignalDedupe = {
  admit(key: string | undefined): boolean;
  size(): number;
};

/** 内存去重，超过上限丢最旧的键，长跑进程不会无界增长。 */
export function createSignalDedupe(limit = 500): SignalDedupe {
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

/**
 * 把会话键换回 signal-cli 的收件人写法。
 *
 * 群组在 `/v2/send` 里必须写成 `group.<groupId>`，私聊就是号码本身；
 * 调用方直接给号码或 `group.<id>` 时原样放行。
 */
export function signalRecipientFromConversationId(conversationId: unknown): string {
  const raw = typeof conversationId === "string" ? conversationId.trim() : "";
  if (!raw) return "";
  if (raw.startsWith("group:")) {
    const groupId = raw.slice("group:".length).trim();
    return groupId ? `group.${groupId}` : "";
  }
  for (const prefix of ["dm:", "private:", "user:"]) {
    if (raw.startsWith(prefix)) return raw.slice(prefix.length).trim();
  }
  return raw;
}

export function envelopesFromSignalReceive(payload: unknown): SignalEnvelopeLike[] {
  if (!Array.isArray(payload)) return [];
  const envelopes: SignalEnvelopeLike[] = [];
  for (const item of payload) {
    const record = asRecord(item);
    if (!record) continue;
    const nested = asRecord(record.envelope);
    if (nested) {
      envelopes.push(nested as SignalEnvelopeLike);
      continue;
    }
    // 兼容直接返回 envelope 的旧版本；至少要有一个可识别的信号字段。
    if ("dataMessage" in record || "source" in record || "sourceNumber" in record) {
      envelopes.push(record as SignalEnvelopeLike);
    }
  }
  return envelopes;
}

async function readJson(response: SignalFetchResponse): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function responseDetail(payload: unknown): string {
  if (payload === undefined || payload === null) return "";
  const detail = normalizeSignalError(payload);
  return detail ? ` ${detail}` : "";
}

export type SignalReceiveOptions = {
  timeoutSeconds?: number;
  signal?: AbortSignal;
  fetchImpl?: SignalFetch;
};

/** 一次 getReceive：signal-cli 会在没有新消息时由 timeout 结束这批请求。 */
export async function receiveSignalEnvelopes(
  endpoint: SignalEndpoint,
  options: SignalReceiveOptions = {}
): Promise<SignalEnvelopeLike[]> {
  assertSignalEndpoint(endpoint);
  const url = signalReceiveUrl(endpoint, options.timeoutSeconds);
  const send = options.fetchImpl ?? fetch as unknown as SignalFetch;
  const response = await send(url, {
    method: "GET",
    ...(options.signal ? { signal: options.signal } : {})
  });
  const payload = await readJson(response);
  if (!response.ok) {
    throw new SignalApiError(`Signal 接收失败：HTTP ${response.status}${responseDetail(payload)}`, response.status);
  }
  return envelopesFromSignalReceive(payload);
}

export function buildSignalSendBody(
  endpoint: Partial<SignalEndpoint>,
  params: SignalSendParams
): { message: string; number: string; recipients: string[] } {
  const number = normalizeSignalNumber(endpoint.number);
  if (!number) {
    throw new Error("缺少 Signal 配置 signalNumber。");
  }
  const recipient = typeof params.recipient === "string" ? params.recipient.trim() : "";
  if (!recipient) {
    throw new Error("缺少 Signal 目标收件人。");
  }
  const text = typeof params.text === "string" ? params.text : "";
  if (!text.trim()) {
    throw new Error("缺少 Signal 消息正文。");
  }
  return { message: text, number, recipients: [recipient] };
}

export type SignalSendOptions = {
  fetchImpl?: SignalFetch;
  signal?: AbortSignal;
};

const pendingSends = new Set<AbortController>();

/** dispose 时中断在途发送，避免停机后还有请求拖着进程。 */
export function disposeSignalClients(): void {
  for (const controller of pendingSends) controller.abort();
  pendingSends.clear();
}

export async function sendSignalMessage(
  endpoint: SignalEndpoint,
  params: SignalSendParams,
  options: SignalSendOptions = {}
): Promise<SignalSendResult> {
  assertSignalEndpoint(endpoint);
  const body = buildSignalSendBody(endpoint, params);
  const send = options.fetchImpl ?? fetch as unknown as SignalFetch;
  const controller = new AbortController();
  const onExternalAbort = (): void => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener("abort", onExternalAbort, { once: true });
  }
  pendingSends.add(controller);
  try {
    const response = await send(signalSendUrl(endpoint), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const payload = await readJson(response);
    if (!response.ok) {
      throw new SignalApiError(`Signal 发送失败：HTTP ${response.status}${responseDetail(payload)}`, response.status);
    }
    const raw = (payload ?? {}) as { timestamp?: unknown };
    const timestamp = typeof raw.timestamp === "number" && Number.isFinite(raw.timestamp) ? Math.trunc(raw.timestamp) : undefined;
    return {
      ...(timestamp === undefined ? {} : { messageId: String(timestamp), timestamp }),
      recipient: body.recipients[0],
      raw: payload
    };
  } catch (error) {
    if (controller.signal.aborted && !(error instanceof SignalApiError)) {
      throw new Error("Signal 发送已取消。");
    }
    throw error;
  } finally {
    options.signal?.removeEventListener("abort", onExternalAbort);
    pendingSends.delete(controller);
  }
}

/**
 * Slack 平台协议：Socket Mode 入站、chat.postMessage 出站、事件归一与错误归一。
 *
 * 该模块不读宿主状态、不写文件，便于用纯函数单测覆盖；连接与发送都可以注入
 * fetch / WebSocket 工厂，测试不会真的联网。
 */

export const SLACK_DEFAULT_API_BASE_URL = "https://slack.com/api";

/** 内存去重窗口。Slack Socket Mode 在重连后可能重投同一事件，需要按平台消息 ID 拦一次。 */
export const SLACK_DEDUPLICATION_LIMIT = 500;

export type SlackEndpoint = {
  botToken: string;
  /** App-Level Token（xapp-），只用于 apps.connections.open。 */
  appToken: string;
  apiBaseUrl?: string;
};

export type SlackSendParams = {
  channel: string;
  text: string;
  /** 线程内回复时填原线程时间戳；顶层消息留空。 */
  threadTs?: string;
};

export type SlackSendResult = {
  messageId?: string;
  channel?: string;
  raw?: unknown;
};

export type SlackEventEnvelope = {
  envelopeId: string;
  teamId?: string;
  event: Record<string, unknown>;
  payload: Record<string, unknown>;
};

export type ParsedSlackEnvelope =
  | { kind: "hello" }
  | { kind: "events_api"; envelope: SlackEventEnvelope }
  | { kind: "disconnect"; reason?: string }
  | { kind: "unknown"; type?: string };

export type SlackFetch = typeof fetch;

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function normalizeSlackApiBaseUrl(value?: string): string {
  const trimmed = textOf(value);
  return (trimmed || SLACK_DEFAULT_API_BASE_URL).replace(/\/+$/, "");
}

export function slackApiUrl(endpoint: Pick<SlackEndpoint, "apiBaseUrl">, method: string): string {
  return `${normalizeSlackApiBaseUrl(endpoint.apiBaseUrl)}/${method.replace(/^\/+/, "")}`;
}

export function assertSlackEndpoint(endpoint: Partial<SlackEndpoint>): asserts endpoint is SlackEndpoint {
  if (!textOf(endpoint.botToken)) {
    throw new Error("缺少 Slack Bot Token（slackBotToken）。");
  }
  if (!textOf(endpoint.appToken)) {
    throw new Error("缺少 Slack App-Level Token（slackAppToken）。");
  }
}

export function normalizeSlackError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as Error & { code?: unknown }).code;
    return typeof code === "string" && code ? `${code}: ${error.message}` : error.message;
  }
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const item = error as { message?: unknown; error?: unknown; code?: unknown };
    const message = textOf(item.message) || textOf(item.error);
    if (message) return typeof item.code === "string" && item.code ? `${item.code}: ${message}` : message;
    try {
      return JSON.stringify(error) ?? String(error);
    } catch {
      return String(error);
    }
  }
  return String(error);
}

/** Slack Web API 用 HTTP 200 + `ok:false` 表达业务失败，所以必须同时看状态码和 ok。 */
export function slackApiOk(response: unknown): boolean {
  const item = asRecord(response);
  return item?.ok === true;
}

export function slackApiError(response: unknown): string {
  const item = asRecord(response);
  const error = textOf(item?.error);
  if (error) return error;
  const warning = textOf(item?.warning);
  return warning || "unknown_error";
}

export function parseSlackEnvelope(envelope: unknown): ParsedSlackEnvelope {
  const frame = asRecord(envelope);
  if (!frame) return { kind: "unknown" };
  const type = textOf(frame.type);
  if (type === "hello") return { kind: "hello" };
  if (type === "disconnect") return { kind: "disconnect", reason: textOf(frame.reason) || undefined };
  if (type !== "events_api") return { kind: "unknown", type: type || undefined };
  const payload = asRecord(frame.payload);
  const event = asRecord(payload?.event);
  if (!payload || !event) return { kind: "unknown", type };
  const teamId = textOf(payload.team_id) || textOf(event.team_id);
  return {
    kind: "events_api",
    envelope: {
      envelopeId: textOf(frame.envelope_id),
      teamId: teamId || undefined,
      event,
      payload
    }
  };
}

/** 先 ack 再处理：Slack 要求 3 秒内回执，否则会重投并把事件标记为失败。 */
export function slackAckPayload(envelopeId: string): { envelope_id: string; payload: Record<string, never> } {
  return { envelope_id: envelopeId, payload: {} };
}

/** warning（限流/服务端准备下线）与 refresh_requested 都需要重新取连接地址。 */
export function slackDisconnectNeedsReconnect(reason?: string): boolean {
  const value = textOf(reason);
  return value === "" || value === "warning" || value === "refresh_requested";
}

/**
 * 只有普通用户的消息才算入站。机器人消息（`bot_id`）与带 `subtype` 的系统消息
 * （编辑、加入/离开、频道事件、bot_message 等）一律丢弃，避免自问自答与重复投递。
 */
export function isSlackUserMessage(event: unknown): boolean {
  const item = asRecord(event);
  if (!item || item.type !== "message") return false;
  if (textOf(item.bot_id)) return false;
  if (textOf(item.subtype)) return false;
  return true;
}

export function slackPlaceholderForMimetype(mimetype: unknown): string {
  const value = textOf(mimetype).toLowerCase();
  return value.startsWith("image/") ? "[image]" : "[file]";
}

export function textFromSlackEvent(event: unknown): string {
  const item = asRecord(event);
  if (!item) return "";
  const parts: string[] = [];
  const text = typeof item.text === "string" ? item.text.trim() : "";
  if (text) parts.push(text);
  const files = Array.isArray(item.files) ? item.files : [];
  for (const file of files) {
    parts.push(slackPlaceholderForMimetype(asRecord(file)?.mimetype));
  }
  return parts.join(" ");
}

/** 私聊按对方频道建会话；频道消息按频道建；线程再单独一段，避免线程串进主频道上下文。 */
export function slackConversationKey(event: unknown): string {
  const item = asRecord(event);
  if (!item) return "";
  const channel = textOf(item.channel);
  if (!channel) return "";
  const scope = item.channel_type === "im" ? `dm:${channel}` : `channel:${channel}`;
  const threadTs = textOf(item.thread_ts);
  return threadTs ? `${scope}#${threadTs}` : scope;
}

/** 引用只在确实是「回复某条消息」时成立；顶层消息的 thread_ts 等于自身 ts。 */
export function slackReplyThreadTs(event: unknown): string | undefined {
  const item = asRecord(event);
  if (!item) return undefined;
  const threadTs = textOf(item.thread_ts);
  if (!threadTs) return undefined;
  return threadTs === textOf(item.ts) ? undefined : threadTs;
}

export function slackMessageKey(event: unknown): string {
  const item = asRecord(event);
  if (!item) return "";
  return textOf(item.client_msg_id) || textOf(item.ts);
}

export function slackMessageType(event: unknown): "text" | "image" | "file" {
  const item = asRecord(event);
  const files = Array.isArray(item?.files) ? item?.files ?? [] : [];
  if (!files.length) return "text";
  return files.every(file => textOf(asRecord(file)?.mimetype).toLowerCase().startsWith("image/")) ? "image" : "file";
}

/** 身份命名空间按工作区（team）隔离，避免同一个 user id 在两个 Slack 工作区串号。 */
export function slackIdentityNamespace(teamId?: string): string | undefined {
  const value = textOf(teamId);
  return value ? `workspace:${value}` : undefined;
}

export type SlackDeduper = {
  /** true 表示第一次见到该消息，可以入站。 */
  admit(key: string): boolean;
  size(): number;
  clear(): void;
};

export function createSlackDeduper(limit = SLACK_DEDUPLICATION_LIMIT): SlackDeduper {
  const seen = new Set<string>();
  const capacity = Math.max(1, Math.floor(limit));
  return {
    admit(key: string): boolean {
      const value = textOf(key);
      // 平台没给稳定 ID 时不做拦截，宁可重复一次也不要丢消息。
      if (!value) return true;
      if (seen.has(value)) return false;
      seen.add(value);
      while (seen.size > capacity) {
        const oldest = seen.values().next();
        if (oldest.done) break;
        seen.delete(oldest.value);
      }
      return true;
    },
    size: () => seen.size,
    clear: () => seen.clear()
  };
}

function authorization(endpoint: SlackEndpoint, token: string): Record<string, string> {
  assertSlackEndpoint(endpoint);
  return { authorization: `Bearer ${textOf(token)}` };
}

export type SlackApiRequestOptions = { fetchImpl?: SlackFetch };

async function postSlackForm(
  endpoint: SlackEndpoint,
  method: string,
  token: string,
  options: SlackApiRequestOptions = {}
): Promise<Record<string, unknown>> {
  const request = options.fetchImpl ?? fetch;
  const response = await request(slackApiUrl(endpoint, method), {
    method: "POST",
    headers: { ...authorization(endpoint, token), "content-type": "application/x-www-form-urlencoded" }
  });
  if (!response.ok) {
    throw new Error(`Slack ${method} 失败：HTTP ${response.status} ${response.statusText}`.trim());
  }
  const payload = asRecord(await response.json());
  if (!payload) throw new Error(`Slack ${method} 返回了非 JSON 响应。`);
  if (!slackApiOk(payload)) throw new Error(`Slack ${method} 失败：${slackApiError(payload)}`);
  return payload;
}

/** 用 App-Level Token 取一次 WSS 地址；disconnect 后必须重新调用，不能复用旧地址。 */
export async function openSlackSocketUrl(endpoint: SlackEndpoint, options: SlackApiRequestOptions = {}): Promise<string> {
  const payload = await postSlackForm(endpoint, "apps.connections.open", endpoint.appToken, options);
  const url = textOf(payload.url);
  if (!url) throw new Error("Slack apps.connections.open 未返回连接地址。");
  return url;
}

export type SlackAuthInfo = {
  ok: boolean;
  botUserId?: string;
  botId?: string;
  teamId?: string;
  error?: string;
};

/** 查自己是谁，用来识别「本账号发言」，避免回复触发回环。失败不致命。 */
export async function fetchSlackAuthInfo(endpoint: SlackEndpoint, options: SlackApiRequestOptions = {}): Promise<SlackAuthInfo> {
  const request = options.fetchImpl ?? fetch;
  try {
    assertSlackEndpoint(endpoint);
    const response = await request(slackApiUrl(endpoint, "auth.test"), {
      method: "POST",
      headers: { ...authorization(endpoint, endpoint.botToken), "content-type": "application/x-www-form-urlencoded" }
    });
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}` };
    const payload = asRecord(await response.json());
    if (!payload || !slackApiOk(payload)) return { ok: false, error: payload ? slackApiError(payload) : "invalid_response" };
    return {
      ok: true,
      botUserId: textOf(payload.user_id) || undefined,
      botId: textOf(payload.bot_id) || undefined,
      teamId: textOf(payload.team_id) || undefined
    };
  } catch (error) {
    return { ok: false, error: normalizeSlackError(error) };
  }
}

export async function sendSlackMessage(
  endpoint: SlackEndpoint,
  params: SlackSendParams,
  options: SlackApiRequestOptions = {}
): Promise<SlackSendResult> {
  assertSlackEndpoint(endpoint);
  const channel = textOf(params.channel);
  if (!channel) throw new Error("缺少 Slack 会话 ID（channel）。");
  const text = typeof params.text === "string" ? params.text : "";
  if (!text.trim()) throw new Error("缺少 Slack 消息正文。");

  const body: Record<string, unknown> = { channel, text };
  const threadTs = textOf(params.threadTs);
  if (threadTs) body.thread_ts = threadTs;

  const request = options.fetchImpl ?? fetch;
  const response = await request(slackApiUrl(endpoint, "chat.postMessage"), {
    method: "POST",
    headers: { ...authorization(endpoint, endpoint.botToken), "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    throw new Error(`Slack chat.postMessage 失败：HTTP ${response.status} ${response.statusText}`.trim());
  }
  const payload = asRecord(await response.json());
  if (!payload) throw new Error("Slack chat.postMessage 返回了非 JSON 响应。");
  if (!slackApiOk(payload)) throw new Error(`Slack chat.postMessage 失败：${slackApiError(payload)}`);
  return { messageId: textOf(payload.ts) || undefined, channel: textOf(payload.channel) || undefined, raw: payload };
}

const disposers = new Set<() => void>();

/** 端点重载时释放仍在跑的连接；只清本实现自己登记的句柄。 */
export function registerSlackDisposer(dispose: () => void): () => void {
  disposers.add(dispose);
  return () => { disposers.delete(dispose); };
}

export function disposeSlackClients(): void {
  for (const dispose of [...disposers]) {
    try {
      dispose();
    } catch {
      // 释放失败不应阻塞重载；连接对象已被丢弃。
    }
  }
  disposers.clear();
}

export type SlackSocketLike = {
  send(data: string): void;
  close(): void;
  addEventListener?(type: string, listener: (event: unknown) => void): void;
  on?(type: string, listener: (...args: unknown[]) => void): void;
};

export type SlackSocketFactory = (url: string) => SlackSocketLike;

export type SlackSocketStatusKind = "connecting" | "connected" | "disconnected" | "reconnecting";

export type SlackSocketStatus = {
  kind: SlackSocketStatusKind;
  connected: boolean;
  reason?: string;
  attempt?: number;
};

export type SlackSocketModeOptions = {
  endpoint: SlackEndpoint;
  onEvent: (envelope: SlackEventEnvelope) => void | Promise<void>;
  onStatus?: (status: SlackSocketStatus) => void;
  /** Socket Mode 帧本身不是业务错误，交给调用方记日志。 */
  onFrameError?: (message: string) => void;
  fetchImpl?: SlackFetch;
  socketFactory?: SlackSocketFactory;
  reconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
};

export type SlackSocketModeSession = {
  /** 第一次收到 hello 时兑现；拿到连接地址失败或首连失败会 reject。 */
  ready: Promise<void>;
  isConnected(): boolean;
  close(): Promise<void>;
};

function socketText(data: unknown): string {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  return "";
}

type Listener = (payload: unknown) => void;

function listen(socket: SlackSocketLike, type: string, listener: Listener): void {
  if (typeof socket.addEventListener === "function") {
    socket.addEventListener(type, event => listener(event));
    return;
  }
  if (typeof socket.on === "function") {
    // ws 的 message / close 回调首参就是数据或 code。
    socket.on(type, (...args) => listener(args[0]));
  }
}

export function createSlackSocketMode(options: SlackSocketModeOptions): SlackSocketModeSession {
  const { endpoint } = options;
  assertSlackEndpoint(endpoint);
  const reconnectDelayMs = options.reconnectDelayMs ?? 1_000;
  const maxReconnectDelayMs = options.maxReconnectDelayMs ?? 30_000;
  const factory: SlackSocketFactory = options.socketFactory
    ?? (url => new WebSocket(url) as unknown as SlackSocketLike);

  let socket: SlackSocketLike | undefined;
  let closed = false;
  let connected = false;
  let attempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  const pending = new Set<Promise<unknown>>();
  let resolveReady: () => void = () => {};
  let rejectReady: (error: unknown) => void = () => {};
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // 没人 await 时不要产生未处理拒绝；真正的错误通过 onStatus 汇报。
  ready.catch(() => {});

  const report = (status: SlackSocketStatus): void => {
    options.onStatus?.(status);
  };

  const clearReconnect = (): void => {
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
  };

  const scheduleReconnect = (reason: string): void => {
    if (closed || reconnectTimer !== undefined) return;
    connected = false;
    attempt += 1;
    const delay = Math.min(reconnectDelayMs * attempt, maxReconnectDelayMs);
    report({ kind: "reconnecting", connected: false, reason, attempt });
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      void connect().catch(error => options.onFrameError?.(normalizeSlackError(error)));
    }, delay);
  };

  const handleFrame = (text: string): void => {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(text);
    } catch {
      options.onFrameError?.("Slack Socket Mode 收到无法解析的帧。");
      return;
    }
    const parsed = parseSlackEnvelope(parsedJson);
    if (parsed.kind === "hello") {
      connected = true;
      attempt = 0;
      report({ kind: "connected", connected: true });
      resolveReady();
      return;
    }
    if (parsed.kind === "disconnect") {
      connected = false;
      const reason = parsed.reason ?? "unknown";
      report({ kind: "disconnected", connected: false, reason });
      // 服务端要求换新地址：先关旧连接，再重新 apps.connections.open。
      try { socket?.close(); } catch { /* 已关闭 */ }
      socket = undefined;
      if (slackDisconnectNeedsReconnect(parsed.reason)) scheduleReconnect(reason);
      return;
    }
    if (parsed.kind !== "events_api") return;
    const { envelope } = parsed;
    // 先 ack 再处理：处理里可能await 一次完整投递，超过 3 秒 Slack 会重投。
    if (envelope.envelopeId) {
      try { socket?.send(JSON.stringify(slackAckPayload(envelope.envelopeId))); }
      catch (error) { options.onFrameError?.(`Slack ack 发送失败：${normalizeSlackError(error)}`); }
    }
    let admitted: Promise<unknown>;
    try {
      admitted = Promise.resolve(options.onEvent(envelope));
    } catch (error) {
      admitted = Promise.reject(error);
    }
    pending.add(admitted);
    void admitted.catch(error => options.onFrameError?.(normalizeSlackError(error)))
      .finally(() => { pending.delete(admitted); });
  };

  async function connect(): Promise<void> {
    if (closed) return;
    report({ kind: "connecting", connected: false, attempt });
    const url = await openSlackSocketUrl(endpoint, { fetchImpl: options.fetchImpl });
    if (closed) return;
    const next = factory(url);
    socket = next;
    listen(next, "message", payload => {
      const text = socketText((payload as { data?: unknown } | undefined)?.data ?? payload);
      if (text) handleFrame(text);
    });
    listen(next, "open", () => {
      // hello 帧才是真正的就绪信号，这里只更新传输层状态。
      report({ kind: "connecting", connected: false, attempt });
    });
    listen(next, "close", () => {
      if (closed) return;
      connected = false;
      report({ kind: "disconnected", connected: false, reason: "socket_closed" });
      if (socket === next) socket = undefined;
      scheduleReconnect("socket_closed");
    });
    listen(next, "error", error => {
      if (closed) return;
      report({ kind: "disconnected", connected: false, reason: normalizeSlackError(error) });
    });
  }

  async function start(): Promise<void> {
    try {
      await connect();
    } catch (error) {
      rejectReady(error);
      if (!closed) scheduleReconnect(normalizeSlackError(error));
    }
  }

  void start().catch(() => {});

  return {
    ready,
    isConnected: () => connected,
    async close(): Promise<void> {
      closed = true;
      clearReconnect();
      connected = false;
      try { socket?.close(); } catch { /* 已关闭 */ }
      socket = undefined;
      await Promise.allSettled([...pending]);
    }
  };
}

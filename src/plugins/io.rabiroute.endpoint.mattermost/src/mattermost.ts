/**
 * Mattermost 消息端协议层：地址归一、事件解析、正文归一、去重与外发。
 *
 * 这个模块只依赖 Node 内置能力（全局 fetch / AbortController），不导入宿主模块，
 * 因此可以在不联网的情况下单独跑单测。宿主端口只在 adapter 里接触。
 */

/** 官方默认地址；route-config 的默认值也取这里，避免两处各写一份。 */
export const MATTERMOST_DEFAULT_BASE_URL = "http://localhost:8065";
export const MATTERMOST_API_PREFIX = "/api/v4";
export const MATTERMOST_DEFAULT_DEDUPE_LIMIT = 500;
const SEND_TIMEOUT_MS = 15_000;
const IDENTITY_TIMEOUT_MS = 8_000;

export type MattermostEndpoint = {
  /** 服务器根地址，形如 `https://mattermost.example.com`（可带子路径）。 */
  baseUrl: string;
  /** 机器人个人访问令牌或 Bot 账号令牌。 */
  token: string;
  /** 团队 ID；只用于身份命名空间，不配置时回退到服务器 host。 */
  teamId?: string;
};

export type MattermostSendParams = {
  channelId: string;
  text: string;
  /** 非空时把消息发到该根帖下，保持线程会话键一致。 */
  rootId?: string;
};

export type MattermostSendResult = {
  postId?: string;
  raw?: unknown;
};

export type MattermostBotIdentity = {
  id?: string;
  username?: string;
};

export type MattermostInboundMessage = {
  /** 平台消息 ID，去重键。 */
  postId: string;
  channelId: string;
  /** 线程根帖 ID；普通频道消息为空。 */
  rootId?: string;
  teamId?: string;
  userId: string;
  senderName: string;
  /** 平台创建时间，已换算为 unix 秒。 */
  createAt: number;
  messageType: string;
  /** 已归一正文，附件消息带 `[file]` 占位。 */
  text: string;
  /** 会话稳定键：`channel:<id>`，线程内再追加 `#<rootId>`。 */
  conversationId: string;
  /** 排障用摘要，不含令牌。 */
  raw: Record<string, unknown>;
};

export type MattermostIgnoredReason =
  | "unsupported_event"
  | "invalid_json"
  | "invalid_post"
  | "system_post"
  | "missing_id"
  | "missing_channel";

export type MattermostParseResult =
  | { ok: true; message: MattermostInboundMessage }
  | { ok: false; reason: MattermostIgnoredReason };

export type MattermostDedupe = {
  /** true 表示首次出现；同一个 post.id 的重复推送返回 false。 */
  admit(postId: string): boolean;
  size(): number;
  clear(): void;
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

/**
 * 用户经常把 `ws://`、`.../api/v4` 或末尾斜杠一起粘进配置。
 * 这里统一成 `<scheme>//<host><path>`，协议层再自己拼 `/api/v4`，避免出现重复前缀。
 */
export function normalizeMattermostBaseUrl(value: unknown): string {
  const raw = String(value ?? "").trim() || MATTERMOST_DEFAULT_BASE_URL;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return MATTERMOST_DEFAULT_BASE_URL;
  }
  const protocol = parsed.protocol === "https:" || parsed.protocol === "wss:" ? "https:" : "http:";
  // 带 /api/v4 子路径的地址再拼一次就会变成 /api/v4/api/v4。
  const pathname = parsed.pathname.replace(/\/+$/g, "").replace(/\/api\/v4$/i, "");
  return `${protocol}//${parsed.host}${pathname}`;
}

export function mattermostApiUrl(baseUrl: string, apiPath: string): string {
  const suffix = apiPath.startsWith("/") ? apiPath : `/${apiPath}`;
  return `${normalizeMattermostBaseUrl(baseUrl)}${MATTERMOST_API_PREFIX}${suffix}`;
}

/** 全局 WebSocket 不能带自定义请求头，所以连接地址只放路径，令牌走首帧鉴权。 */
export function mattermostWsUrl(baseUrl: string): string {
  const socketBase = normalizeMattermostBaseUrl(baseUrl)
    .replace(/^http:/i, "ws:")
    .replace(/^https:/i, "wss:");
  return `${socketBase}${MATTERMOST_API_PREFIX}/websocket`;
}

export function mattermostAuthFrame(
  token: string,
  seq = 1
): { seq: number; action: "authentication_challenge"; data: { token: string } } {
  const value = String(token ?? "").trim();
  if (!value) throw new Error("Missing Mattermost bot token (mattermostBotToken).");
  return { seq, action: "authentication_challenge", data: { token: value } };
}

/** 会话键必须能区分频道与线程，否则两条线程会互相串会话。 */
export function mattermostConversationId(channelId: string, rootId?: string): string {
  const channel = String(channelId ?? "").trim();
  if (!channel) throw new Error("Missing Mattermost channel id (channelId).");
  const root = String(rootId ?? "").trim();
  return root ? `channel:${channel}#${root}` : `channel:${channel}`;
}

/** 未配置团队 ID 时用服务器 host，保证同一 host 的多条路由共享一个身份命名空间。 */
export function mattermostIdentityNamespace(baseUrl: string, teamId?: string): string {
  const team = String(teamId ?? "").trim();
  if (team) return `team:${team}`;
  try {
    return `team:${new URL(normalizeMattermostBaseUrl(baseUrl)).host}`;
  } catch {
    return `team:${MATTERMOST_DEFAULT_BASE_URL.replace(/^https?:\/\//, "")}`;
  }
}

export function assertMattermostEndpoint(
  endpoint: Partial<MattermostEndpoint>
): asserts endpoint is MattermostEndpoint {
  if (!String(endpoint.baseUrl ?? "").trim()) {
    throw new Error("Missing Mattermost base URL (mattermostBaseUrl).");
  }
  if (!String(endpoint.token ?? "").trim()) {
    throw new Error("Missing Mattermost bot token (mattermostBotToken).");
  }
}

export function normalizeMattermostError(error: unknown): string {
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
    const code = record.status_code ?? record.code ?? nested.code ?? record.id;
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

/** Mattermost 用 `system_*` 表示成员加入、频道改名等系统动态，不能当成用户消息。 */
export function isMattermostSystemPost(post: unknown): boolean {
  return stringValue(objectValue(post).type).toLowerCase().startsWith("system_");
}

export function mattermostPostHasFiles(post: unknown): boolean {
  const item = objectValue(post);
  if (arrayValue(objectValue(item.metadata).files).length > 0) return true;
  // 部分服务器/旧版本只回传 file_ids，metadata 为空；两者任一非空都算附件。
  return arrayValue(item.file_ids).length > 0;
}

/** 正文保留 Markdown 原文，附件只追加占位，避免把二进制塞进路由文本。 */
export function textFromMattermostPost(post: unknown): string {
  const item = objectValue(post);
  if (isMattermostSystemPost(item)) return "";
  const message = typeof item.message === "string" ? item.message.trim() : "";
  if (!mattermostPostHasFiles(item)) return message;
  return message ? `${message} [file]` : "[file]";
}

/** 毫秒与秒都见过的两版数据都接受：大于 1e11 视为毫秒。 */
function toUnixSeconds(value: unknown, fallback: number): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return fallback;
  return numeric >= 1e11 ? Math.floor(numeric / 1000) : Math.floor(numeric);
}

function tryParseObject(value: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * `data.post` 在 Mattermost 事件里是 JSON 字符串而不是对象，
 * 所以必须先解一次字符串；同时接受已解好的对象，便于测试与非标准代理。
 */
export function parseMattermostEvent(
  raw: unknown,
  options: { now?: () => number } = {}
): MattermostParseResult {
  let frame: unknown = raw;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return { ok: false, reason: "invalid_json" };
    frame = tryParseObject(text);
    if (!frame) return { ok: false, reason: "invalid_json" };
  }
  const event = objectValue(frame);
  if (stringValue(event.event) !== "posted") return { ok: false, reason: "unsupported_event" };

  const data = objectValue(event.data);
  const broadcast = objectValue(event.broadcast);
  const rawPost = typeof data.post === "string" ? tryParseObject(data.post) : data.post;
  const post = objectValue(rawPost);
  if (Object.keys(post).length === 0) return { ok: false, reason: "invalid_post" };
  if (isMattermostSystemPost(post)) return { ok: false, reason: "system_post" };

  const postId = stringValue(post.id);
  if (!postId) return { ok: false, reason: "missing_id" };
  // 频道优先取广播字段：它属于外层事件，不受 post 结构差异影响。
  const channelId = stringValue(broadcast.channel_id) || stringValue(post.channel_id);
  if (!channelId) return { ok: false, reason: "missing_channel" };

  const rootId = stringValue(post.root_id);
  const userId = stringValue(post.user_id);
  const teamId = stringValue(broadcast.team_id) || stringValue(data.team_id) || stringValue(post.team_id);
  const text = textFromMattermostPost(post);
  const messageType = stringValue(post.type) || (mattermostPostHasFiles(post) ? "file" : "text");
  const fallbackNow = Math.floor((options.now?.() ?? Date.now()) / 1000);

  return {
    ok: true,
    message: {
      postId,
      channelId,
      ...(rootId ? { rootId } : {}),
      ...(teamId ? { teamId } : {}),
      userId,
      senderName: stringValue(data.sender_name) || userId,
      createAt: toUnixSeconds(post.create_at, fallbackNow),
      messageType,
      text,
      conversationId: mattermostConversationId(channelId, rootId),
      raw: {
        postId,
        channelId,
        ...(rootId ? { rootId } : {}),
        ...(teamId ? { teamId } : {}),
        userId,
        type: messageType,
        hasFiles: mattermostPostHasFiles(post),
        createAt: toUnixSeconds(post.create_at, fallbackNow)
      }
    }
  };
}

/**
 * SPEC 合同里的 `textFrom<Name>Event`：接受 `posted` 事件（原始帧字符串或对象），
 * 也可以直接传 post 原文；不可路由的事件返回空串。
 */
export function textFromMattermostEvent(event: unknown): string {
  if (typeof event === "string") {
    const parsed = parseMattermostEvent(event);
    return parsed.ok ? parsed.message.text : "";
  }
  const record = objectValue(event);
  if ("event" in record) {
    const parsed = parseMattermostEvent(record);
    return parsed.ok ? parsed.message.text : "";
  }
  return textFromMattermostPost(event);
}

/**
 * Mattermost 在重连、追帧或客户端重试时会重复推送同一 post。
 * 容量上限防止长期运行无界增长，超出容量丢最旧。
 */
export function createMattermostDedupe(limit = MATTERMOST_DEFAULT_DEDUPE_LIMIT): MattermostDedupe {
  const capacity = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : MATTERMOST_DEFAULT_DEDUPE_LIMIT;
  const seen = new Map<string, true>();
  return {
    admit(postId) {
      const key = String(postId ?? "").trim();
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

/**
 * 防回环：自己的推送会以普通 `posted` 事件回来。
 * `GET /api/v4/users/me` 拿到 id 与 username 后，两条线索任一命中都算自己。
 */
export function isSelfMattermostSender(
  sender: { userId?: string; senderName?: string },
  bot: MattermostBotIdentity = {}
): boolean {
  const userId = String(sender.userId ?? "").trim();
  const botUserId = String(bot.id ?? "").trim();
  if (userId && botUserId && userId === botUserId) return true;
  const senderName = String(sender.senderName ?? "").trim();
  const botUsername = String(bot.username ?? "").trim();
  return Boolean(senderName && botUsername && senderName.toLowerCase() === botUsername.toLowerCase());
}

export function buildMattermostPostBody(
  params: Partial<MattermostSendParams> = {}
): Record<string, unknown> {
  const channelId = String(params.channelId ?? "").trim();
  if (!channelId) throw new Error("Missing Mattermost channel id (channelId).");
  const message = String(params.text ?? "");
  if (!message.trim()) throw new Error("Missing Mattermost message text.");
  // 默认只发协议要求的两个字段；线程根帖按需附带，避免改变普通频道消息口径。
  const body: Record<string, unknown> = { channel_id: channelId, message };
  const rootId = String(params.rootId ?? "").trim();
  if (rootId) body.root_id = rootId;
  return body;
}

// 测试注入点：外发与身份查询都只走同一份 fetch 引用。
let fetchImpl: typeof globalThis.fetch | undefined;
const inflight = new Set<AbortController>();

export function setMattermostFetch(next: typeof globalThis.fetch | undefined): void {
  fetchImpl = next;
}

/** 只释放本协议模块拥有的在途请求，不影响其他消息端。 */
export function disposeMattermostClients(): void {
  for (const controller of inflight) controller.abort();
  inflight.clear();
}

function resolveFetch(): typeof globalThis.fetch {
  const execute = fetchImpl ?? globalThis.fetch;
  if (typeof execute !== "function") throw new Error("Mattermost requires a fetch implementation.");
  return execute;
}

async function readJsonBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { message: text.slice(0, 500) };
  }
}

function responseErrorDetail(body: unknown, fallback: string): string {
  const record = objectValue(body);
  const nested = objectValue(record.error);
  const message = stringValue(record.message) || stringValue(nested.message);
  const code = stringValue(record.id) || stringValue(nested.id);
  const detail = message || fallback;
  return code && code !== detail ? `${code}: ${detail}` : detail;
}

type AbortHandle = { controller: AbortController; timer: NodeJS.Timeout };

function startAbort(timeoutMs: number, reason: string): AbortHandle {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(reason)), timeoutMs);
  timer.unref?.();
  inflight.add(controller);
  return { controller, timer };
}

/** 只清理计时器与在途登记；这里不能 abort，否则会连带取消已返回响应体的读取。 */
function endAbort(handle: AbortHandle): void {
  clearTimeout(handle.timer);
  inflight.delete(handle.controller);
}

export async function sendMattermostMessage(
  endpoint: MattermostEndpoint,
  params: MattermostSendParams
): Promise<MattermostSendResult> {
  assertMattermostEndpoint(endpoint);
  const body = buildMattermostPostBody(params);
  const execute = resolveFetch();
  const handle = startAbort(SEND_TIMEOUT_MS, "Mattermost send timed out.");
  let response: Response;
  try {
    response = await execute(mattermostApiUrl(endpoint.baseUrl, "/posts"), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${String(endpoint.token).trim()}`
      },
      body: JSON.stringify(body),
      signal: handle.controller.signal
    });
  } catch (error) {
    throw new Error(`Mattermost send request failed: ${normalizeMattermostError(error)}`);
  } finally {
    endAbort(handle);
  }

  const parsed = await readJsonBody(response);
  if (!response.ok) {
    const detail = responseErrorDetail(parsed, response.statusText || "request rejected");
    throw new Error(`Mattermost send rejected: HTTP ${response.status} ${detail}`.trim());
  }
  const postId = stringValue(objectValue(parsed).id);
  if (!postId) throw new Error("Mattermost send response has no post id.");
  return { postId, raw: parsed };
}

/**
 * 机器人自身身份用于防回环。取不到时不阻塞消息处理，调用方按「未知身份」降级。
 */
export async function fetchMattermostBotIdentity(
  endpoint: MattermostEndpoint
): Promise<MattermostBotIdentity | undefined> {
  assertMattermostEndpoint(endpoint);
  const execute = resolveFetch();
  const handle = startAbort(IDENTITY_TIMEOUT_MS, "Mattermost identity lookup timed out.");
  try {
    const response = await execute(mattermostApiUrl(endpoint.baseUrl, "/users/me"), {
      method: "GET",
      headers: { authorization: `Bearer ${String(endpoint.token).trim()}` },
      signal: handle.controller.signal
    });
    const parsed = await readJsonBody(response);
    if (!response.ok) {
      const detail = responseErrorDetail(parsed, response.statusText || "request rejected");
      throw new Error(`Mattermost identity lookup rejected: HTTP ${response.status} ${detail}`.trim());
    }
    const id = stringValue(objectValue(parsed).id);
    const username = stringValue(objectValue(parsed).username);
    return id || username ? { ...(id ? { id } : {}), ...(username ? { username } : {}) } : undefined;
  } finally {
    endAbort(handle);
  }
}

import { createSign, timingSafeEqual } from "node:crypto";

/** Google 固定接入点与默认值集中在这里，避免协议模块与配置投影各维护一份。 */
export const GOOGLECHAT_DEFAULT_API_BASE_URL = "https://chat.googleapis.com/v1";
export const GOOGLECHAT_DEFAULT_WEBHOOK_PATH = "/googlechat";
export const GOOGLECHAT_TOKEN_URI = "https://oauth2.googleapis.com/token";
/** Chat bot 只需要这一个 scope；换取访问令牌时必须与它完全一致。 */
export const GOOGLECHAT_BOT_SCOPE = "https://www.googleapis.com/auth/chat.bot";
/** 提前 300 秒视为过期，避免请求刚好在令牌失效瞬间发出。 */
const TOKEN_REFRESH_MARGIN_SECONDS = 300;
const SEND_TIMEOUT_MS = 15_000;
const DEFAULT_JWT_LIFETIME_SECONDS = 3600;

export type GoogleChatEndpoint = {
  /** 服务账号 JSON 原文。 */
  serviceAccountJson: string;
  apiBaseUrl?: string;
};

/**
 * 宿主可能把路由字段原样投影进来（`googlechatServiceAccountJson`），也可能先归一成
 * 驼峰形状。两种都接受，读取处只保留一个真源解析入口，避免出现两套凭据逻辑。
 */
export type GoogleChatEndpointInput = Partial<GoogleChatEndpoint> & {
  googlechatServiceAccountJson?: string;
  googlechatApiBaseUrl?: string;
};

export type GoogleChatSendParams = {
  /** 会话资源名，如 `spaces/AAAA`；缺少 `spaces/` 前缀时自动补齐。 */
  spaceName: string;
  text: string;
};

export type GoogleChatSendResult = {
  /** Message 资源名，如 `spaces/AAAA/messages/xxx`。 */
  messageId?: string;
  raw?: unknown;
};

export type GoogleChatServiceAccount = {
  clientEmail: string;
  privateKey: string;
  projectId?: string;
};

export type GoogleServiceAccountClaims = {
  iss: string;
  scope?: string;
  aud?: string;
  /** unix 秒；缺省为签发时间 + 1 小时。 */
  exp?: number;
  /** unix 秒；缺省取 `now`。 */
  iat?: number;
};

export type GoogleChatInboundMessage = {
  /** 消息资源名 `spaces/AAAA/messages/xxx`；也是去重键。 */
  messageId: string;
  spaceName: string;
  spaceType?: string;
  spaceDisplayName?: string;
  threadName?: string;
  /** 发送者资源名 `users/123`，作为平台稳定身份。 */
  senderStableId: string;
  senderName?: string;
  senderType?: string;
  /** 已归一的正文，提及替换为 `@用户`，附件带 `[image]` / `[file]`。 */
  text: string;
  messageType: string;
  /** `space:` + space.name，线程再追加 `#` + thread.name。 */
  conversationId: string;
  timestamp: number;
  repliedMessageId?: string;
  isBot: boolean;
  /** 脱敏摘要，不含 verification token 与服务账号私钥。 */
  raw: Record<string, unknown>;
};

export type GoogleChatParseResult =
  | { ok: true; message: GoogleChatInboundMessage }
  | { ok: false; reason: "not-message" | "malformed" | "bot"; detail?: string };

export type GoogleChatCallbackAuth =
  | { ok: true; signatureVerified: boolean; verificationTokenConfigured: boolean }
  | { ok: false; status: 401; reason: "missing-bearer" | "verification-token-mismatch" };

export type GoogleChatDedupe = {
  /** true 表示首次出现；同一消息资源名重复投递返回 false。 */
  admit(messageId: string): boolean;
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

/** 常量时间比较，长度不同直接失败，避免 timingSafeEqual 抛异常。 */
function safeStringEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

/**
 * JWT 各段使用 base64url（无填充）。Node 只提供标准 base64，这里自己换成 URL 安全字母表，
 * 不引入第三方编码库。
 */
export function base64UrlEncode(value: Buffer | Uint8Array | string): string {
  const buffer = typeof value === "string" ? Buffer.from(value, "utf8") : Buffer.from(value);
  return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function nowSeconds(now: number | Date): number {
  const milliseconds = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) {
    throw new Error("Google Chat JWT 需要有效的签发时间。");
  }
  return Math.floor(milliseconds / 1000);
}

/**
 * 服务账号自签 JWT（RS256）。Google 的 JWT-bearer 流程要求 `iss` 是服务账号邮箱、
 * `aud` 是令牌端点、`scope` 是 Chat bot scope；签名用 node:crypto，失败时只报原因，
 * 绝不回显私钥或签发内容。
 */
export function buildGoogleServiceAccountJwt(
  claims: GoogleServiceAccountClaims,
  privateKey: string,
  now: number | Date = Date.now()
): string {
  const issuer = String(claims?.iss ?? "").trim();
  if (!issuer) throw new Error("Google Chat JWT 缺少签发者 iss（服务账号 client_email）。");
  const key = String(privateKey ?? "").trim();
  if (!key) throw new Error("Google Chat JWT 缺少服务账号 private_key。");
  const issuedAt = Number.isFinite(claims?.iat) && Number(claims.iat) > 0
    ? Math.floor(Number(claims.iat))
    : nowSeconds(now);
  const expiresAt = Number.isFinite(claims?.exp) && Number(claims.exp) > 0
    ? Math.floor(Number(claims.exp))
    : issuedAt + DEFAULT_JWT_LIFETIME_SECONDS;

  const header = { alg: "RS256", typ: "JWT" };
  const payload = {
    iss: issuer,
    scope: String(claims?.scope ?? "").trim() || GOOGLECHAT_BOT_SCOPE,
    aud: String(claims?.aud ?? "").trim() || GOOGLECHAT_TOKEN_URI,
    exp: expiresAt,
    iat: issuedAt
  };
  const signingInput = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(JSON.stringify(payload))}`;
  let signature: Buffer;
  try {
    const signer = createSign("RSA-SHA256");
    signer.update(signingInput, "utf8");
    signer.end();
    signature = signer.sign(key);
  } catch {
    // 原始错误会带上 OpenSSL 对密钥文件的描述，这里统一收敛为不含凭据的中文提示。
    throw new Error("Google Chat 服务账号私钥签名失败（googlechatServiceAccountJson）：private_key 不是有效的 RSA PEM 私钥。");
  }
  return `${signingInput}.${base64UrlEncode(signature)}`;
}

/**
 * 解析服务账号 JSON。错误文案点名配置字段，且从不输出原文——粘贴内容里就是私钥。
 */
export function parseGoogleChatServiceAccount(raw: string): GoogleChatServiceAccount {
  const text = String(raw ?? "").trim();
  if (!text) {
    throw new Error("Google Chat 服务账号 JSON 为空（googlechatServiceAccountJson）。");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Google Chat 服务账号 JSON 解析失败（googlechatServiceAccountJson）：不是合法 JSON，为避免泄露凭据未输出原文。");
  }
  const record = objectValue(parsed);
  const clientEmail = stringValue(record.client_email);
  const privateKey = stringValue(record.private_key);
  if (!clientEmail) {
    throw new Error("Google Chat 服务账号 JSON 缺少 client_email（googlechatServiceAccountJson）。");
  }
  if (!privateKey) {
    throw new Error("Google Chat 服务账号 JSON 缺少 private_key（googlechatServiceAccountJson）。");
  }
  const projectId = stringValue(record.project_id);
  return {
    clientEmail,
    // 部分粘贴方式会把换行双转义，这里再兜一次；正常 PEM 不含字面反斜杠，无副作用。
    privateKey: privateKey.replace(/\\n/g, "\n"),
    ...(projectId ? { projectId } : {})
  };
}

function serviceAccountJsonOf(endpoint: GoogleChatEndpointInput): string {
  return String(endpoint?.serviceAccountJson ?? endpoint?.googlechatServiceAccountJson ?? "").trim();
}

export function assertGoogleChatEndpoint(
  endpoint: GoogleChatEndpointInput
): asserts endpoint is GoogleChatEndpoint {
  const raw = serviceAccountJsonOf(endpoint);
  if (!raw) {
    throw new Error("Missing Google Chat service account JSON (googlechatServiceAccountJson).");
  }
  // 在签名前就暴露凭据问题，避免等到发送时才发现字段缺失。
  parseGoogleChatServiceAccount(raw);
}

export function normalizeGoogleChatError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as Error & { code?: unknown }).code;
    const prefix = typeof code === "string" || typeof code === "number" ? `${String(code)}: ` : "";
    return `${prefix}${error.message}`;
  }
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    const nested = objectValue(record.error);
    const message = stringValue(record.message) || stringValue(nested.message) || stringValue(record.error_description);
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
 * Google Chat 的用户提及是 `<users/123>`（也支持 `<users/all>`）。路由正文不需要保留资源名，
 * 用统一的 `@用户` 占位；其他尖括号标注（链接等）原样保留。
 */
export function stripGoogleChatMentions(text: string): string {
  return String(text ?? "").replace(/<users\/[^>]*>/gi, "@用户");
}

function attachmentPlaceholder(contentType: string): string {
  const type = String(contentType ?? "").trim().toLowerCase();
  return type.startsWith("image/") ? "[image]" : "[file]";
}

/**
 * 消息正文归一：文本去提及格式，附件按 contentType 映射占位。两者都有时并列保留，
 * 否则下游会丢掉「带图的说明文字」或「只有附件的消息」。
 */
export function textFromGoogleChatMessage(message: unknown): string {
  const item = objectValue(message);
  const text = stripGoogleChatMentions(stringValue(item.text)).trim();
  const placeholders = arrayValue(item.attachment)
    .map(attachment => attachmentPlaceholder(stringValue(objectValue(attachment).contentType)))
    .filter(Boolean);
  const suffix = placeholders.join(" ");
  if (text && suffix) return `${text} ${suffix}`;
  return text || suffix || "";
}

/**
 * 会话键：`space:` + space.name；线程再追加 `#` + thread.name。线程是 Google Chat 里
 * 真正区分话题的边界，同一 space 的不同线程不能被合成一个会话。
 */
export function sessionKeyFromGoogleChat(spaceName: string, threadName?: string): string {
  const space = String(spaceName ?? "").trim();
  if (!space) return "";
  const thread = String(threadName ?? "").trim();
  return thread ? `space:${space}#${thread}` : `space:${space}`;
}

/** 从 `spaces/AAAA/messages/xxx` 反推 space 资源名，兼容事件缺少 space 对象的情况。 */
function spaceNameFromMessageName(messageName: string): string {
  const match = /^(spaces\/[^/]+)\/messages\//.exec(messageName);
  return match ? match[1] : "";
}

function parseRfc3339Seconds(value: string): number | undefined {
  if (!value) return undefined;
  const milliseconds = Date.parse(value);
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return undefined;
  return Math.floor(milliseconds / 1000);
}

/**
 * Google Chat 每个回调只承载一个事件。非 MESSAGE（如卡片点击、加入/移除）不进路由；
 * BOT 发送者一律丢弃，既防自身回环也防其他机器人消息互相触发。
 */
export function parseGoogleChatEvent(
  body: unknown,
  now: number | Date = Date.now()
): GoogleChatParseResult {
  const event = objectValue(body);
  const eventType = stringValue(event.type).toUpperCase();
  if (eventType && eventType !== "MESSAGE") {
    return { ok: false, reason: "not-message", detail: eventType };
  }
  const message = objectValue(event.message);
  if (Object.keys(message).length === 0) {
    return { ok: false, reason: "malformed", detail: "message" };
  }
  const messageId = stringValue(message.name);
  const space = objectValue(event.space);
  const spaceName = stringValue(space.name) || spaceNameFromMessageName(messageId);
  const sender = objectValue(message.sender);
  const senderStableId = stringValue(sender.name);
  // 去重键、会话键和身份定位都依赖这三个字段，缺任何一个都无法安全入站。
  if (!messageId || !spaceName || !senderStableId) {
    return { ok: false, reason: "malformed", detail: "identity" };
  }
  const senderType = stringValue(sender.type).toUpperCase();
  if (senderType === "BOT") {
    return { ok: false, reason: "bot", detail: senderStableId };
  }
  const threadName = stringValue(objectValue(message.thread).name);
  const repliedMessageId = stringValue(objectValue(message.quotedMessageMetadata).name);
  const messageType = stringValue(message.messageType).toUpperCase() || eventType || "MESSAGE";
  const timestamp = parseRfc3339Seconds(stringValue(message.createTime))
    ?? nowSeconds(now);
  const text = textFromGoogleChatMessage(message);
  return {
    ok: true,
    message: {
      messageId,
      spaceName,
      ...(stringValue(space.type) ? { spaceType: stringValue(space.type).toUpperCase() } : {}),
      ...(stringValue(space.displayName) ? { spaceDisplayName: stringValue(space.displayName) } : {}),
      ...(threadName ? { threadName } : {}),
      senderStableId,
      ...(stringValue(sender.displayName) ? { senderName: stringValue(sender.displayName) } : {}),
      ...(senderType ? { senderType } : {}),
      text,
      messageType,
      conversationId: sessionKeyFromGoogleChat(spaceName, threadName),
      timestamp,
      ...(repliedMessageId ? { repliedMessageId } : {}),
      isBot: false,
      raw: {
        messageId,
        spaceName,
        ...(stringValue(space.type) ? { spaceType: stringValue(space.type).toUpperCase() } : {}),
        ...(threadName ? { threadName } : {}),
        senderStableId,
        ...(senderType ? { senderType } : {}),
        messageType,
        attachmentCount: arrayValue(message.attachment).length,
        ...(repliedMessageId ? { repliedMessageId } : {})
      }
    }
  };
}

function bearerTokenOf(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header;
  const match = /^Bearer\s+(\S+)$/i.exec(String(raw ?? "").trim());
  return match ? match[1] : "";
}

/**
 * 回调入口鉴权。本版只确认 `Authorization: Bearer` 存在，并按可选的 verification token
 * 做常量时间比对；不做 Google 签发 OIDC 的完整验签，所以未配置 token 时
 * `signatureVerified` 必须保持 false，由 README 与卡片提示在 Google Cloud 侧补齐。
 */
export function verifyGoogleChatCallbackAuth(input: {
  authorization?: string | string[];
  verificationToken?: string;
  eventToken?: string;
}): GoogleChatCallbackAuth {
  if (!bearerTokenOf(input?.authorization)) {
    return { ok: false, status: 401, reason: "missing-bearer" };
  }
  const configured = String(input?.verificationToken ?? "").trim();
  if (!configured) {
    return { ok: true, signatureVerified: false, verificationTokenConfigured: false };
  }
  const provided = String(input?.eventToken ?? "").trim();
  if (!safeStringEqual(provided, configured)) {
    return { ok: false, status: 401, reason: "verification-token-mismatch" };
  }
  return { ok: true, signatureVerified: true, verificationTokenConfigured: true };
}

/** Google Chat 会重投未及时确认的事件，同一消息资源名只能入站一次。 */
export function createGoogleChatDedupe(limit = 500): GoogleChatDedupe {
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
type TokenCacheEntry = { accessToken: string; expiresAtMs: number };
const tokenCache = new Map<string, TokenCacheEntry>();

export function setGoogleChatFetch(next: typeof globalThis.fetch | undefined): void {
  fetchImpl = next;
}

/** 只释放本协议模块拥有的在途请求与令牌缓存；不影响其他消息端。 */
export function disposeGoogleChatClients(): void {
  for (const controller of inflight) controller.abort();
  inflight.clear();
  tokenCache.clear();
}

function apiBaseUrlOf(endpoint: GoogleChatEndpointInput): string {
  const configured = String(endpoint?.apiBaseUrl ?? endpoint?.googlechatApiBaseUrl ?? "").trim()
    || GOOGLECHAT_DEFAULT_API_BASE_URL;
  return configured.replace(/\/+$/, "");
}

function normalizeSpaceName(value: string): string {
  const name = String(value ?? "").trim();
  if (!name) return "";
  return name.startsWith("spaces/") ? name : `spaces/${name}`;
}

function tokenErrorText(body: unknown): string {
  const record = objectValue(body);
  return stringValue(record.error_description) || stringValue(record.error)
    || stringValue(objectValue(record.error).message);
}

async function requestAccessToken(
  account: GoogleChatServiceAccount,
  nowMs: number,
  execute: typeof globalThis.fetch
): Promise<{ accessToken: string; expiresAtMs: number }> {
  const assertion = buildGoogleServiceAccountJwt({ iss: account.clientEmail }, account.privateKey, nowMs);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Google Chat token request timed out.")), SEND_TIMEOUT_MS);
  inflight.add(controller);
  let response: Response;
  try {
    response = await execute(GOOGLECHAT_TOKEN_URI, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      // JWT-bearer 是固定信封：grant_type 常量 + assertion 必须整体 URL 编码。
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion
      }).toString(),
      signal: controller.signal
    });
  } catch (error) {
    throw new Error(`Google Chat 服务账号换取访问令牌失败：${normalizeGoogleChatError(error)}`);
  } finally {
    clearTimeout(timer);
    inflight.delete(controller);
  }

  const raw = await response.text();
  let body: unknown;
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch {
    body = { error_description: raw.slice(0, 300) };
  }
  if (!response.ok) {
    const detail = tokenErrorText(body) || response.statusText || "request rejected";
    throw new Error(`Google Chat 服务账号换取访问令牌失败：HTTP ${response.status} ${detail}`.trim());
  }
  const accessToken = stringValue(objectValue(body).access_token);
  if (!accessToken) throw new Error("Google Chat 令牌响应缺少 access_token。");
  const expiresIn = Number(objectValue(body).expires_in);
  // 缓存到 expires_in - 300 秒；服务端给出异常短有效期时保留最小窗口，避免立刻重取。
  const ttlSeconds = Number.isFinite(expiresIn) && expiresIn > 0
    ? Math.max(expiresIn - TOKEN_REFRESH_MARGIN_SECONDS, 30)
    : DEFAULT_JWT_LIFETIME_SECONDS - TOKEN_REFRESH_MARGIN_SECONDS;
  return { accessToken, expiresAtMs: nowMs + ttlSeconds * 1000 };
}

async function getGoogleChatAccessToken(
  endpoint: GoogleChatEndpointInput,
  execute: typeof globalThis.fetch,
  nowMs = Date.now()
): Promise<string> {
  const account = parseGoogleChatServiceAccount(serviceAccountJsonOf(endpoint));
  const cached = tokenCache.get(account.clientEmail);
  if (cached && cached.expiresAtMs > nowMs) return cached.accessToken;
  const issued = await requestAccessToken(account, nowMs, execute);
  tokenCache.set(account.clientEmail, issued);
  return issued.accessToken;
}

function responseMessageId(body: unknown): string | undefined {
  const name = stringValue(objectValue(body).name);
  return name || undefined;
}

export async function sendGoogleChatMessage(
  endpoint: GoogleChatEndpointInput,
  params: GoogleChatSendParams
): Promise<GoogleChatSendResult> {
  assertGoogleChatEndpoint(endpoint);
  const spaceName = normalizeSpaceName(params?.spaceName ?? "");
  const text = String(params?.text ?? "");
  if (!spaceName) throw new Error("Missing Google Chat space name (spaceName).");
  if (!text.trim()) throw new Error("Missing Google Chat message text.");
  const execute = fetchImpl ?? globalThis.fetch;
  if (typeof execute !== "function") throw new Error("Google Chat send requires a fetch implementation.");

  const accessToken = await getGoogleChatAccessToken(endpoint, execute);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Google Chat send timed out.")), SEND_TIMEOUT_MS);
  inflight.add(controller);
  let response: Response;
  try {
    response = await execute(`${apiBaseUrlOf(endpoint)}/${spaceName}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${accessToken}`
      },
      // Chat API 的文本消息只要这一个字段；卡片等富消息不在本端范围内。
      body: JSON.stringify({ text }),
      signal: controller.signal
    });
  } catch (error) {
    throw new Error(`Google Chat send request failed: ${normalizeGoogleChatError(error)}`);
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
    const detail = tokenErrorText(body) || stringValue(objectValue(body).message) || response.statusText || "request rejected";
    throw new Error(`Google Chat send rejected: HTTP ${response.status} ${detail}`.trim());
  }
  const messageId = responseMessageId(body);
  if (!messageId) throw new Error("Google Chat send response has no message name.");
  return { messageId, raw: body };
}

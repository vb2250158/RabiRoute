/**
 * Microsoft Teams endpoint protocol: Bot Framework v3 activity mapping and
 * outbound activity delivery. Everything here is pure or injectable so the
 * endpoint can be tested without credentials or network access.
 */

export const TEAMS_BOT_SCOPE = "https://api.botframework.com/.default";
export const TEAMS_TOKEN_SAFETY_MARGIN_MS = 300_000;
export const TEAMS_DEFAULT_TOKEN_TTL_MS = 3_600_000;
export const TEAMS_HTTP_TIMEOUT_MS = 10_000;
export const TEAMS_SERVICE_URL_CACHE_LIMIT = 500;
export const TEAMS_ACTIVITY_DEDUPE_LIMIT = 500;
export const TEAMS_DEFAULT_WEBHOOK_PATH = "/teams";

export type TeamsEndpoint = {
  appId: string;
  appPassword: string;
  /** Optional Azure AD tenant; Bot Framework multi-tenant bots leave this empty. */
  tenantId?: string;
};

export type TeamsSendParams = {
  /** Bot Framework conversation id from an inbound activity. */
  conversationId: string;
  text?: string;
  /** Recently observed serviceUrl for the conversation; the cache is used when omitted. */
  serviceUrl?: string;
  allowedServiceUrlPrefixes?: readonly string[] | string;
};

export type TeamsSendResult = {
  messageId?: string;
  activityId?: string;
  raw?: unknown;
};

export type TeamsConversationType = "personal" | "groupChat" | "channel" | string;

export type TeamsConversation = {
  id?: string;
  conversationType?: TeamsConversationType;
  name?: string;
  tenantId?: string;
  isGroup?: boolean;
};

export type TeamsChannelAccount = {
  id?: string;
  name?: string;
  aadObjectId?: string;
  role?: string;
};

export type TeamsAttachment = {
  contentType?: string;
  contentUrl?: string;
  name?: string;
  content?: unknown;
};

export type TeamsActivity = {
  type?: string;
  id?: string;
  timestamp?: string;
  text?: string;
  textFormat?: string;
  serviceUrl?: string;
  channelId?: string;
  replyToId?: string;
  from?: TeamsChannelAccount;
  recipient?: TeamsChannelAccount;
  conversation?: TeamsConversation;
  attachments?: TeamsAttachment[];
  value?: unknown;
};

export type TeamsMessageAttachment = {
  id: string;
  kind: "image" | "file";
  name: string;
  mimeType?: string;
  status: "ready" | "unavailable";
  sourceMessageId?: string;
};

/** Mirrors the host EndpointMessageRecord contract without importing host types. */
export type TeamsMessageRecord = {
  time: number;
  adapterType: string;
  endpointType?: string;
  instanceId?: string;
  rawMessage: string;
  messageId: string;
  conversationId: string;
  chatId?: string;
  groupId?: string;
  userId?: string;
  senderId?: string;
  senderStableId?: string;
  senderIdentityTrusted?: boolean;
  senderName?: string;
  identityNamespace?: string;
  messageType?: string;
  repliedMessageId?: string;
  isSelf?: boolean;
  segments?: unknown[];
  attachments?: TeamsMessageAttachment[];
  botUserId?: string;
  raw?: unknown;
};

const tokenCache = new Map<string, { token: string; expiresAt: number }>();
const SERVICE_URL_STORE_KEY = Symbol.for("rabiroute.teams.serviceUrls");
let fallbackActivitySequence = 0;

/** Runtime and egress are separate bundles in one process, so the cache lives on globalThis. */
function serviceUrlStore(): Map<string, string> {
  const scope = globalThis as unknown as Record<symbol, unknown>;
  const current = scope[SERVICE_URL_STORE_KEY];
  if (current instanceof Map) return current as Map<string, string>;
  const created = new Map<string, string>();
  scope[SERVICE_URL_STORE_KEY] = created;
  return created;
}

function requiredString(value: unknown, field: string): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw new Error(`Missing Teams ${field}.`);
  return text;
}

export function assertTeamsEndpoint(endpoint: Partial<TeamsEndpoint>): asserts endpoint is TeamsEndpoint {
  if (!endpoint.appId?.trim()) {
    throw new Error("Missing Teams bot app id (teamsAppId).");
  }
  if (!endpoint.appPassword?.trim()) {
    throw new Error("Missing Teams bot app password (teamsAppPassword).");
  }
}

export type TeamsSettings = {
  appId: string;
  appPassword: string;
  tenantId: string;
  webhookPort: number;
  webhookPath: string;
  allowedServiceUrlPrefixes: string[];
};

function configTextField(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  return typeof value === "string" ? value.trim() : "";
}

function configPortField(source: Record<string, unknown>, key: string): number {
  const value = Number(source[key]);
  return Number.isSafeInteger(value) && value >= 0 && value <= 65535 ? value : 0;
}

/**
 * The single Route reader for this endpoint. Inbound listening and
 * Agent-initiated sends must observe exactly the same Route values; a second
 * lookup path would let a reply leave from a different bot than the one that
 * received the conversation.
 */
export function readTeamsSettings(source: Record<string, unknown>): TeamsSettings {
  const allowed = source.teamsAllowedServiceUrlPrefixes;
  return {
    appId: configTextField(source, "teamsAppId"),
    appPassword: configTextField(source, "teamsAppPassword"),
    tenantId: configTextField(source, "teamsTenantId"),
    webhookPort: configPortField(source, "teamsWebhookPort") || configPortField(source, "gatewayPort"),
    webhookPath: normalizeTeamsWebhookPath(configTextField(source, "teamsWebhookPath")),
    allowedServiceUrlPrefixes: normalizeTeamsServiceUrlPrefixes(Array.isArray(allowed) ? allowed.map(String) : configTextField(source, "teamsAllowedServiceUrlPrefixes"))
  };
}

export function teamsEndpointFromSettings(settings: TeamsSettings): TeamsEndpoint {
  return {
    appId: settings.appId,
    appPassword: settings.appPassword,
    ...(settings.tenantId ? { tenantId: settings.tenantId } : {})
  };
}

export const TEAMS_CONVERSATION_SERVICE_URL_LIMIT = 200;

/** Bounded conversationId → serviceUrl map persisted for out-of-process senders. */
export function mergeTeamsConversationServiceUrls(
  existing: unknown,
  conversationId: string,
  serviceUrl: string,
  limit = TEAMS_CONVERSATION_SERVICE_URL_LIMIT
): Record<string, string> {
  const id = typeof conversationId === "string" ? conversationId.trim() : "";
  const url = typeof serviceUrl === "string" ? serviceUrl.trim() : "";
  const merged: Record<string, string> = {};
  if (existing && typeof existing === "object" && !Array.isArray(existing)) {
    for (const [key, value] of Object.entries(existing as Record<string, unknown>)) {
      if (typeof value === "string" && value.trim() && !merged[key]) merged[key] = value.trim();
    }
  }
  if (!id || !url) return merged;
  delete merged[id];
  merged[id] = url;
  const capacity = Number.isSafeInteger(limit) && limit > 0 ? limit : TEAMS_CONVERSATION_SERVICE_URL_LIMIT;
  const keys = Object.keys(merged);
  for (const key of keys.slice(0, Math.max(0, keys.length - capacity))) delete merged[key];
  return merged;
}

export function normalizeTeamsError(error: unknown): string {
  const text = (() => {
    if (error instanceof Error) {
      const code = (error as Error & { code?: unknown }).code;
      return code === undefined || code === null || code === "" ? error.message : `${String(code)}: ${error.message}`;
    }
    if (error && typeof error === "object") {
      const record = error as Record<string, unknown>;
      const description = record.error_description ?? record.message;
      const message = description ?? record.error;
      // Azure OAuth failures put the machine code in `error` and the human text in `error_description`.
      const code = record.code ?? record.status ?? record.statusCode
        ?? (description !== undefined && typeof record.error === "string" ? record.error : undefined);
      const detail = typeof message === "string" && message.trim() ? message.trim() : JSON.stringify(record).slice(0, 300);
      return code === undefined || code === null || code === "" ? detail : `${String(code)}: ${detail}`;
    }
    return String(error);
  })();
  return redactTeamsSecrets(text);
}

/** Logs and diagnostics never echo a bot password or bearer token. */
export function redactTeamsSecrets(text: string): string {
  return String(text ?? "")
    .replace(/(client_secret=)[^&\s"']+/gi, "$1***")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1***");
}

export function teamsTokenRequestUrl(tenantId?: string): string {
  const tenant = typeof tenantId === "string" ? tenantId.trim() : "";
  const safeTenant = /^[A-Za-z0-9._-]+$/.test(tenant) && tenant !== "." && tenant !== ".." ? tenant : "botframework.com";
  return `https://login.microsoftonline.com/${encodeURIComponent(safeTenant)}/oauth2/v2.0/token`;
}

function teamsTokenCacheKey(endpoint: TeamsEndpoint): string {
  return `${endpoint.appId}\n${endpoint.tenantId ?? ""}`;
}

export async function getTeamsAccessToken(
  endpoint: TeamsEndpoint,
  options: { forceRefresh?: boolean; now?: number } = {}
): Promise<string> {
  assertTeamsEndpoint(endpoint);
  const key = teamsTokenCacheKey(endpoint);
  const now = options.now ?? Date.now();
  const cached = tokenCache.get(key);
  if (!options.forceRefresh && cached && cached.expiresAt > now) return cached.token;
  const response = await fetch(teamsTokenRequestUrl(endpoint.tenantId), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: endpoint.appId,
      client_secret: endpoint.appPassword,
      scope: TEAMS_BOT_SCOPE
    }).toString(),
    signal: AbortSignal.timeout(TEAMS_HTTP_TIMEOUT_MS)
  });
  const raw = await response.text();
  let body: Record<string, unknown> = {};
  try {
    body = raw ? JSON.parse(raw) as Record<string, unknown> : {};
  } catch {
    body = { error_description: raw.slice(0, 300) };
  }
  const token = typeof body.access_token === "string" ? body.access_token : "";
  if (!response.ok || !token) {
    throw new Error(`Teams bot token request failed (${response.status}): ${normalizeTeamsError(body)}`);
  }
  const expiresIn = Number(body.expires_in);
  const ttlMs = Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn * 1000 : TEAMS_DEFAULT_TOKEN_TTL_MS;
  tokenCache.set(key, { token, expiresAt: now + Math.max(0, ttlMs - TEAMS_TOKEN_SAFETY_MARGIN_MS) });
  return token;
}

export function disposeTeamsClients(): void {
  tokenCache.clear();
  serviceUrlStore().clear();
}

/** Tenant accounts, channels and 1:1 chats need distinct session keys even for equal ids. */
export function sessionKeyFromTeamsConversation(conversation: TeamsConversation | undefined): string {
  const id = typeof conversation?.id === "string" ? conversation.id.trim() : "";
  if (!id) return "";
  const type = typeof conversation?.conversationType === "string" ? conversation.conversationType.trim().toLowerCase() : "";
  return type === "personal" ? `dm:${id}` : `conv:${id}`;
}

export function rememberTeamsServiceUrl(conversationId: string, serviceUrl: string): void {
  const id = typeof conversationId === "string" ? conversationId.trim() : "";
  const url = typeof serviceUrl === "string" ? serviceUrl.trim() : "";
  if (!id || !url) return;
  const store = serviceUrlStore();
  store.delete(id);
  store.set(id, url);
  while (store.size > TEAMS_SERVICE_URL_CACHE_LIMIT) {
    const oldest = store.keys().next();
    if (oldest.done) break;
    store.delete(oldest.value);
  }
}

export function readTeamsServiceUrl(conversationId: string): string | undefined {
  const id = typeof conversationId === "string" ? conversationId.trim() : "";
  return id ? serviceUrlStore().get(id) : undefined;
}

export function normalizeTeamsServiceUrlPrefixes(value: readonly string[] | string | undefined): string[] {
  const source = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
  const prefixes: string[] = [];
  for (const item of source) {
    const prefix = normalizeTeamsServiceUrlPrefix(item);
    if (prefix && !prefixes.includes(prefix)) prefixes.push(prefix);
  }
  return prefixes;
}

function normalizeTeamsServiceUrlPrefix(value: unknown): string | undefined {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return undefined;
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return undefined;
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return undefined;
  }
}

/**
 * Bot Framework serves activities from smba.trafficmanager.net (public cloud) or
 * a region-specific *.botframework.com host. Anything else is an operator
 * allowance, because a forged serviceUrl would let a caller redirect sends.
 */
export function isAllowedTeamsServiceUrl(url: string | undefined, prefixes: readonly string[] | string | undefined = []): boolean {
  const text = typeof url === "string" ? url.trim() : "";
  if (!text) return false;
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return false;
  const host = parsed.hostname.toLowerCase();
  if (host === "smba.trafficmanager.net") return true;
  if (host === "botframework.com" || host.endsWith(".botframework.com")) return true;
  const target = `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, "")}`;
  return normalizeTeamsServiceUrlPrefixes(prefixes).some(prefix => target === prefix || target.startsWith(`${prefix}/`));
}

/** Removes `<at>...</at>` mention markup, which is transport framing rather than message text. */
export function stripTeamsMentions(text: string): string {
  return String(text ?? "")
    .replace(/<at\b[^>]*>[\s\S]*?<\/at>/gi, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    // A mention is often followed by a separator ("@bot, hi"); it is framing, not content.
    .replace(/^[\s,.;:!?，。；：！？]+/, "")
    .trim();
}

function attachmentPlaceholder(attachment: TeamsAttachment): string {
  const contentType = typeof attachment.contentType === "string" ? attachment.contentType.toLowerCase() : "";
  return contentType.startsWith("image/") ? "[image]" : "[file]";
}

export function attachmentsFromTeamsActivity(activity: TeamsActivity | undefined): TeamsAttachment[] {
  return Array.isArray(activity?.attachments) ? activity.attachments.filter(item => item && typeof item === "object") : [];
}

export function teamMessageAttachmentsFromActivity(activity: TeamsActivity | undefined): TeamsMessageAttachment[] {
  const messageId = typeof activity?.id === "string" ? activity.id : "";
  return attachmentsFromTeamsActivity(activity).map((attachment, index) => {
    const contentType = typeof attachment.contentType === "string" ? attachment.contentType : undefined;
    const isImage = Boolean(contentType?.toLowerCase().startsWith("image/"));
    return {
      id: `${messageId || "activity"}:${index}`,
      kind: isImage ? "image" : "file",
      name: typeof attachment.name === "string" && attachment.name.trim()
        ? attachment.name.trim()
        : contentType || (isImage ? "image" : "file"),
      ...(contentType ? { mimeType: contentType } : {}),
      // Nothing is downloaded here, so the record never claims a usable local file.
      status: "unavailable",
      ...(messageId ? { sourceMessageId: messageId } : {})
    };
  });
}

/** Normalizes one Teams activity into the text the router and the Agent see. */
export function textFromTeamsActivity(activity: unknown): string {
  const item = activity as TeamsActivity | undefined;
  if (!item || typeof item !== "object") return "";
  const text = typeof item.text === "string" ? stripTeamsMentions(item.text) : "";
  const placeholders = attachmentsFromTeamsActivity(item).map(attachmentPlaceholder);
  if (text && placeholders.length) return `${text} ${placeholders.join(" ")}`.trim();
  if (text) return text;
  return placeholders.join(" ").trim();
}

export function isSelfTeamsActivity(activity: TeamsActivity | undefined): boolean {
  const from = activity?.from;
  if (!from) return false;
  if (typeof from.role === "string" && from.role.toLowerCase() === "bot") return true;
  const recipientId = typeof activity?.recipient?.id === "string" ? activity.recipient.id.trim() : "";
  const fromId = typeof from.id === "string" ? from.id.trim() : "";
  return Boolean(recipientId && fromId && recipientId === fromId);
}

export type TeamsRecordOptions = {
  identityNamespace: string;
  botUserId?: string;
  now?: () => Date;
};

/** Only `message` activities become routable records; other activity types stay transport noise. */
export function recordFromTeamsActivity(activity: TeamsActivity | undefined, options: TeamsRecordOptions): TeamsMessageRecord | null {
  if (!activity || typeof activity !== "object") return null;
  if (typeof activity.type === "string" && activity.type !== "message") return null;
  const conversationId = sessionKeyFromTeamsConversation(activity.conversation);
  const rawMessage = textFromTeamsActivity(activity);
  if (!conversationId || !rawMessage) return null;
  const from = activity.from ?? {};
  const senderId = typeof from.id === "string" ? from.id.trim() : "";
  const senderStableId = (typeof from.aadObjectId === "string" && from.aadObjectId.trim()) || senderId;
  const channelId = typeof activity.conversation?.id === "string" ? activity.conversation.id : "";
  const conversationType = activity.conversation?.conversationType;
  const isChannelConversation = conversationType === "channel" || conversationType === "groupChat";
  const messageId = typeof activity.id === "string" ? activity.id.trim() : "";
  const timestamp = activity.timestamp ? Date.parse(activity.timestamp) : Number.NaN;
  const time = Number.isFinite(timestamp) ? Math.floor(timestamp / 1000) : Math.floor((options.now?.() ?? new Date()).getTime() / 1000);
  return {
    time,
    adapterType: "teams",
    endpointType: "teams",
    rawMessage,
    messageId: messageId || `teams-${time}-${(++fallbackActivitySequence).toString(36)}`,
    conversationId,
    chatId: channelId || undefined,
    groupId: isChannelConversation ? channelId || undefined : undefined,
    userId: senderId || undefined,
    senderId: senderId || undefined,
    senderStableId: senderStableId || undefined,
    // Teams activities are authenticated by the Bot Framework connector before they reach the bot URL.
    senderIdentityTrusted: true,
    senderName: typeof from.name === "string" ? from.name : undefined,
    identityNamespace: options.identityNamespace,
    messageType: "message",
    repliedMessageId: typeof activity.replyToId === "string" && activity.replyToId.trim() ? activity.replyToId.trim() : undefined,
    isSelf: isSelfTeamsActivity(activity),
    segments: attachmentsFromTeamsActivity(activity),
    attachments: teamMessageAttachmentsFromActivity(activity),
    ...(options.botUserId ? { botUserId: options.botUserId } : {}),
    raw: activity
  };
}

export type TeamsActivityDeduplicator = {
  /** True when this activity id is new; repeated ids are dropped without growing memory. */
  accept(activityId: string): boolean;
  readonly size: number;
};

export function createTeamsActivityDeduplicator(limit = TEAMS_ACTIVITY_DEDUPE_LIMIT): TeamsActivityDeduplicator {
  const capacity = Number.isSafeInteger(limit) && limit > 0 ? limit : TEAMS_ACTIVITY_DEDUPE_LIMIT;
  const seen = new Set<string>();
  return {
    accept(activityId: string): boolean {
      const id = typeof activityId === "string" ? activityId.trim() : "";
      if (!id) return false;
      if (seen.has(id)) return false;
      seen.add(id);
      while (seen.size > capacity) {
        const oldest = seen.values().next();
        if (oldest.done) break;
        seen.delete(oldest.value);
      }
      return true;
    },
    get size(): number {
      return seen.size;
    }
  };
}

export function normalizeTeamsWebhookPath(value: string | undefined): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return TEAMS_DEFAULT_WEBHOOK_PATH;
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/** Reads the bearer token without validating its signature (see README risk note). */
export function readTeamsBearerToken(authorization: string | undefined): string | undefined {
  const value = typeof authorization === "string" ? authorization.trim() : "";
  const match = /^Bearer\s+(\S+)$/i.exec(value);
  return match?.[1];
}

export function parseTeamsActivityBody(rawBody: string | Buffer): TeamsActivity {
  const text = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody ?? "");
  if (!text.trim()) throw new Error("Teams callback body is empty.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Teams callback body is not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Teams callback body is not a Bot Framework activity object.");
  }
  return parsed as TeamsActivity;
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

export async function sendTeamsMessage(
  endpoint: TeamsEndpoint,
  params: TeamsSendParams
): Promise<TeamsSendResult> {
  assertTeamsEndpoint(endpoint);
  const conversationId = requiredString(params?.conversationId, "conversation id (conversationId)");
  const text = typeof params.text === "string" ? params.text : "";
  if (!text.trim()) throw new Error("Missing Teams message text (text).");
  const serviceUrl = (typeof params.serviceUrl === "string" && params.serviceUrl.trim())
    || readTeamsServiceUrl(conversationId)
    || "";
  if (!serviceUrl) {
    throw new Error(`No Teams serviceUrl is cached for conversation ${conversationId}; wait for an inbound activity before replying.`);
  }
  if (!isAllowedTeamsServiceUrl(serviceUrl, params.allowedServiceUrlPrefixes)) {
    throw new Error(`Teams serviceUrl is not allowlisted: ${serviceUrl}`);
  }
  rememberTeamsServiceUrl(conversationId, serviceUrl);
  const token = await getTeamsAccessToken(endpoint);
  const response = await fetch(`${trimTrailingSlash(serviceUrl)}/v3/conversations/${encodeURIComponent(conversationId)}/activities`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ type: "message", text }),
    signal: AbortSignal.timeout(TEAMS_HTTP_TIMEOUT_MS)
  });
  const raw = await response.text();
  let body: Record<string, unknown> = {};
  try {
    body = raw ? JSON.parse(raw) as Record<string, unknown> : {};
  } catch {
    body = { error_description: raw.slice(0, 300) };
  }
  if (!response.ok) {
    throw new Error(`Teams activity send failed (${response.status}): ${normalizeTeamsError(body)}`);
  }
  const activityId = typeof body.id === "string" ? body.id : undefined;
  return { ...(activityId ? { messageId: activityId, activityId } : {}), raw: body };
}

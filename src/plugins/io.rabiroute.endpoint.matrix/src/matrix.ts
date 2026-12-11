import { randomBytes } from "node:crypto";

/**
 * Matrix Client-Server connection.
 *
 * Route-owned values reach the package through the host config namespace; the
 * fields stay optional at the type level because a partially filled Route must
 * still be readable before validation.
 */
export type MatrixEndpoint = {
  homeserverUrl: string;
  accessToken: string;
  /** Fallback credential: only used when no access token is configured. */
  password: string;
  userId: string;
};

export type MatrixSendParams = {
  roomId: string;
  text: string;
  /** Reusing the id makes a retried PUT idempotent on the homeserver. */
  txnId?: string;
};

export type MatrixSendResult = {
  eventId?: string;
  txnId: string;
  roomId: string;
  raw?: unknown;
};

export type MatrixIncomingEvent = {
  roomId: string;
  event: Record<string, unknown>;
};

export type MatrixSyncParams = {
  /** Previous `next_batch`; absent starts from the server's initial sync history. */
  since?: string;
  timeoutMs?: number;
  /** Only the first sync asks for a small timeline window. */
  timelineLimit?: number;
  signal?: AbortSignal;
};

export type MatrixSyncResult = {
  nextBatch?: string;
  events: MatrixIncomingEvent[];
  raw: unknown;
};

export type MatrixLoginResult = {
  accessToken: string;
  userId: string;
  raw?: unknown;
};

export type MatrixResponse = {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
};

export type MatrixFetch = (
  url: string,
  init: Readonly<{ method: string; headers: Readonly<Record<string, string>>; body?: string; signal?: AbortSignal }>
) => Promise<MatrixResponse>;

const defaultMatrixFetch: MatrixFetch = async (url, init) => {
  const response = await fetch(url, init);
  return {
    ok: response.ok,
    status: response.status,
    json: () => response.json(),
    text: () => response.text()
  };
};

let matrixFetch: MatrixFetch = defaultMatrixFetch;
const pendingSends = new Map<string, AbortController>();

/** Tests inject their own transport so no case reaches the network. */
export function setMatrixFetch(next: MatrixFetch): void {
  matrixFetch = next;
}

export function resetMatrixFetch(): void {
  matrixFetch = defaultMatrixFetch;
}

export function normalizeMatrixError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as Error & { code?: unknown }).code;
    return typeof code === "string" && code.trim() ? `${code}: ${error.message}` : error.message;
  }
  if (typeof error === "string") {
    return error;
  }
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    const code = [record.errcode, record.code].find((value): value is string => typeof value === "string" && value.trim() !== "");
    const message = [record.error, record.message].find((value): value is string => typeof value === "string" && value.trim() !== "");
    if (code && message) return `${code}: ${message}`;
    if (message) return message;
    if (code) return code;
  }
  return typeof error === "undefined" ? "" : String(error);
}

/** Accepts `matrix.org` and `https://matrix.org/`, and returns a request base URL. */
export function normalizeMatrixHomeserver(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return "";
  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  return withProtocol.replace(/\/+$/, "");
}

export function assertMatrixEndpoint(endpoint: Partial<MatrixEndpoint>): asserts endpoint is MatrixEndpoint {
  if (!endpoint.homeserverUrl?.trim()) {
    throw new Error("缺少 Matrix 配置 matrixHomeserverUrl。");
  }
  if (!endpoint.userId?.trim()) {
    throw new Error("缺少 Matrix 配置 matrixUserId。");
  }
  if (!endpoint.accessToken?.trim() && !endpoint.password?.trim()) {
    throw new Error("缺少 Matrix 配置 matrixAccessToken 或 matrixPassword。");
  }
}

/** Matrix rooms are the conversation: a direct message is also just a room. */
export function sessionKeyFromMatrixRoom(roomId: unknown): string {
  const id = typeof roomId === "string" ? roomId.trim() : String(roomId ?? "").trim();
  return id ? `room:${id}` : "";
}

export function matrixTxnId(now: number = Date.now()): string {
  return `rabi-${Math.trunc(now)}-${randomBytes(6).toString("hex")}`;
}

export function repliedEventIdFromMatrixEvent(event: unknown): string | undefined {
  if (!event || typeof event !== "object") return undefined;
  const content = (event as { content?: unknown }).content;
  if (!content || typeof content !== "object") return undefined;
  const relates = (content as Record<string, unknown>)["m.relates_to"];
  if (!relates || typeof relates !== "object") return undefined;
  const reply = (relates as Record<string, unknown>)["m.in_reply_to"];
  if (!reply || typeof reply !== "object") return undefined;
  const eventId = (reply as Record<string, unknown>).event_id;
  return typeof eventId === "string" && eventId.trim() ? eventId.trim() : undefined;
}

/**
 * Normalizes one Matrix event into the text the host records.
 *
 * Only `m.room.message` carries a chat body; every other event type returns an
 * empty string so the adapter can ignore it without guessing at content.
 */
export function textFromMatrixEvent(event: unknown): string {
  if (!event || typeof event !== "object") return "";
  const record = event as { type?: unknown; content?: unknown };
  if (record.type !== "m.room.message") return "";
  const content = record.content;
  if (!content || typeof content !== "object") return "";
  const { msgtype, body } = content as { msgtype?: unknown; body?: unknown };
  const text = typeof body === "string" ? body : "";
  switch (msgtype) {
    case "m.text":
      return text;
    case "m.emote":
      return text.trim() ? `* ${text}` : "";
    case "m.image":
      return "[image]";
    case "m.file":
      return "[file]";
    case "m.audio":
      return "[voice]";
    case "m.video":
      return "[video]";
    default:
      return "";
  }
}

/**
 * Bounded event-id memory.
 *
 * Matrix replays timeline events after a reconnect, so the adapter admits each
 * `event_id` once and drops the oldest key past the cap instead of growing for
 * the lifetime of the process.
 */
export function createMatrixDeduplicator(limit = 1000): {
  readonly size: number;
  has(id: string): boolean;
  admit(id: string): boolean;
  clear(): void;
} {
  const seen = new Map<string, true>();
  const maximum = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 1000;
  return {
    get size(): number {
      return seen.size;
    },
    has(id: string): boolean {
      return seen.has(String(id ?? "").trim());
    },
    admit(id: string): boolean {
      const key = String(id ?? "").trim();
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

export type MatrixDeduplicator = ReturnType<typeof createMatrixDeduplicator>;

export function matrixSyncUrl(endpoint: Partial<MatrixEndpoint>, params: Omit<MatrixSyncParams, "signal"> = {}): string {
  const base = normalizeMatrixHomeserver(endpoint.homeserverUrl);
  if (!base) {
    throw new Error("缺少 Matrix 配置 matrixHomeserverUrl。");
  }
  const query = new URLSearchParams();
  const timeout = Number.isFinite(params.timeoutMs) ? Math.max(0, Math.trunc(params.timeoutMs as number)) : 30000;
  query.set("timeout", String(timeout));
  const since = typeof params.since === "string" ? params.since.trim() : "";
  if (since) query.set("since", since);
  const limit = Number.isFinite(params.timelineLimit) ? Math.trunc(params.timelineLimit as number) : 0;
  if (limit > 0) query.set("filter", JSON.stringify({ room: { timeline: { limit } } }));
  return `${base}/_matrix/client/v3/sync?${query.toString()}`;
}

/**
 * Flattens `/sync` output into room-scoped message events.
 *
 * Invited rooms are deliberately skipped: this endpoint answers joined
 * conversations and must not accept an invitation on the user's behalf.
 */
export function eventsFromMatrixSync(payload: unknown): { nextBatch?: string; events: MatrixIncomingEvent[] } {
  const events: MatrixIncomingEvent[] = [];
  if (!payload || typeof payload !== "object") return { events };
  const root = payload as { next_batch?: unknown; rooms?: unknown };
  const nextBatch = typeof root.next_batch === "string" && root.next_batch.trim() ? root.next_batch.trim() : undefined;
  const rooms = root.rooms;
  if (!rooms || typeof rooms !== "object") return { nextBatch, events };
  const join = (rooms as { join?: unknown }).join;
  if (!join || typeof join !== "object") return { nextBatch, events };
  for (const [roomId, room] of Object.entries(join as Record<string, unknown>)) {
    if (!room || typeof room !== "object") continue;
    const timeline = (room as { timeline?: unknown }).timeline;
    if (!timeline || typeof timeline !== "object") continue;
    const timelineEvents = (timeline as { events?: unknown }).events;
    if (!Array.isArray(timelineEvents)) continue;
    for (const event of timelineEvents) {
      if (!event || typeof event !== "object") continue;
      events.push({ roomId, event: event as Record<string, unknown> });
    }
  }
  return { nextBatch, events };
}

function matrixErrorDetail(payload: unknown): string {
  if (payload === undefined || payload === null) return "";
  const detail = normalizeMatrixError(payload);
  return detail ? ` ${detail}` : "";
}

async function readJson(response: MatrixResponse): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

export async function requestMatrixSync(endpoint: MatrixEndpoint, params: MatrixSyncParams = {}): Promise<MatrixSyncResult> {
  if (!endpoint.accessToken?.trim()) {
    throw new Error("缺少 Matrix 配置 matrixAccessToken，无法读取 Matrix 同步。");
  }
  const response = await matrixFetch(matrixSyncUrl(endpoint, {
    ...(params.since === undefined ? {} : { since: params.since }),
    ...(params.timeoutMs === undefined ? {} : { timeoutMs: params.timeoutMs }),
    ...(params.timelineLimit === undefined ? {} : { timelineLimit: params.timelineLimit })
  }), {
    method: "GET",
    headers: { Authorization: `Bearer ${endpoint.accessToken}` },
    ...(params.signal ? { signal: params.signal } : {})
  });
  const payload = await readJson(response);
  if (!response.ok) {
    throw new Error(`Matrix 同步失败：HTTP ${response.status}${matrixErrorDetail(payload)}`);
  }
  return { ...eventsFromMatrixSync(payload), raw: payload };
}

/** Password login is only a way to obtain a token; the result stays in memory. */
export async function loginMatrixWithPassword(endpoint: Partial<MatrixEndpoint>, userId?: string): Promise<MatrixLoginResult> {
  const base = normalizeMatrixHomeserver(endpoint.homeserverUrl);
  if (!base) {
    throw new Error("缺少 Matrix 配置 matrixHomeserverUrl。");
  }
  const password = typeof endpoint.password === "string" ? endpoint.password.trim() : "";
  if (!password) {
    throw new Error("缺少 Matrix 配置 matrixPassword。");
  }
  const user = (typeof userId === "string" && userId.trim()) || (typeof endpoint.userId === "string" ? endpoint.userId.trim() : "");
  if (!user) {
    throw new Error("缺少 Matrix 配置 matrixUserId。");
  }
  const response = await matrixFetch(`${base}/_matrix/client/v3/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "m.login.password", identifier: { type: "m.id.user", user }, password })
  });
  const payload = await readJson(response);
  if (!response.ok) {
    throw new Error(`Matrix 登录失败：HTTP ${response.status}${matrixErrorDetail(payload)}`);
  }
  const record = (payload ?? {}) as { access_token?: unknown; user_id?: unknown };
  const accessToken = typeof record.access_token === "string" ? record.access_token.trim() : "";
  if (!accessToken) {
    throw new Error("Matrix 登录响应缺少 access_token。");
  }
  return {
    accessToken,
    userId: typeof record.user_id === "string" && record.user_id.trim() ? record.user_id.trim() : user,
    raw: payload
  };
}

export async function sendMatrixMessage(endpoint: MatrixEndpoint, params: MatrixSendParams): Promise<MatrixSendResult> {
  assertMatrixEndpoint(endpoint);
  const roomId = typeof params.roomId === "string" ? params.roomId.trim() : "";
  if (!roomId) {
    throw new Error("缺少 Matrix 目标会话 roomId。");
  }
  const text = typeof params.text === "string" ? params.text : "";
  if (!text.trim()) {
    throw new Error("缺少 Matrix 消息正文。");
  }
  const accessToken = endpoint.accessToken.trim();
  if (!accessToken) {
    throw new Error("缺少 Matrix 配置 matrixAccessToken，无法外发消息。");
  }
  const txnId = typeof params.txnId === "string" && params.txnId.trim() ? params.txnId.trim() : matrixTxnId();
  const base = normalizeMatrixHomeserver(endpoint.homeserverUrl);
  const url = `${base}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${encodeURIComponent(txnId)}`;
  const controller = new AbortController();
  pendingSends.set(txnId, controller);
  try {
    const response = await matrixFetch(url, {
      method: "PUT",
      headers: { Authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({ msgtype: "m.text", body: text }),
      signal: controller.signal
    });
    const payload = await readJson(response);
    if (!response.ok) {
      throw new Error(`Matrix 发送失败：HTTP ${response.status}${matrixErrorDetail(payload)}`);
    }
    const eventId = (payload as { event_id?: unknown } | undefined)?.event_id;
    return {
      ...(typeof eventId === "string" && eventId.trim() ? { eventId } : {}),
      txnId,
      roomId,
      raw: payload
    };
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error("Matrix 发送已取消。");
    }
    throw error;
  } finally {
    pendingSends.delete(txnId);
  }
}

/** Releases only this protocol implementation's in-flight sends. */
export function disposeMatrixClients(): void {
  for (const controller of pendingSends.values()) controller.abort();
  pendingSends.clear();
}

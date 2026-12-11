import {
  OPENHANDS_DEFAULT_BASE_URL,
  OPENHANDS_ROUTES,
  OPENHANDS_SESSION_KEY_HEADER,
  classifyOpenHandsFailure,
  describeOpenHandsErrorBody,
  looksLikeConnectionRefused,
  normalizeBaseUrl,
  openhandsUrl,
  parseOpenHandsAlive,
  parseOpenHandsConversation,
  parseOpenHandsConversationPage,
  type OpenHandsConversation,
  type OpenHandsConversationPage,
  type OpenHandsFailure
} from "./openhandsContract.js";

/**
 * Minimal client for the documented OpenHands Agent Server REST API.
 *
 * It owns one transport, reports the server's own acceptance, and never retries a
 * request on its own: a timeout is reported as uncertain so the caller can decide.
 */

export type OpenHandsHttpRequest = Readonly<{
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}>;

export type OpenHandsHttpResult = Readonly<{ status: number; text: string; body: unknown }>;

export type OpenHandsTransport = (request: OpenHandsHttpRequest) => Promise<OpenHandsHttpResult>;

export class OpenHandsServerError extends Error {
  constructor(
    readonly failure: OpenHandsFailure,
    readonly options: Readonly<{ status?: number; uncertain?: boolean }> = {}
  ) {
    super(`${failure.message} ${failure.repair}`.trim());
    this.name = "OpenHandsServerError";
  }
  get code(): string { return `OPENHANDS_${this.failure.class.toUpperCase().replace(/-/g, "_")}`; }
  get status(): number | undefined { return this.options.status; }
  get uncertain(): boolean { return this.options.uncertain === true; }
}

function parseJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

/** Default transport. A caller-supplied `fetch` keeps tests free of sockets. */
export function createOpenHandsFetchTransport(fetchImpl: typeof globalThis.fetch = globalThis.fetch): OpenHandsTransport {
  return async request => {
    const response = await fetchImpl(request.url, {
      method: request.method,
      headers: request.headers,
      ...(request.body === undefined ? {} : { body: request.body }),
      ...(request.signal ? { signal: request.signal } : {})
    });
    const text = await response.text();
    return { status: response.status, text, body: parseJson(text) };
  };
}

export type OpenHandsClientOptions = Readonly<{
  baseUrl?: string;
  apiKey?: string;
  timeoutMs?: number;
  transport?: OpenHandsTransport;
  fetchImpl?: typeof globalThis.fetch;
}>;

export class OpenHandsAgentServerClient {
  readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly transport: OpenHandsTransport;

  constructor(options: OpenHandsClientOptions = {}) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.apiKey = options.apiKey?.trim() ?? "";
    this.timeoutMs = Number.isFinite(options.timeoutMs) && (options.timeoutMs ?? 0) > 0 ? options.timeoutMs! : 120_000;
    this.transport = options.transport ?? createOpenHandsFetchTransport(options.fetchImpl ?? globalThis.fetch);
  }

  /** True when a credential will be sent; the server ignores one it did not configure. */
  get hasCredential(): boolean {
    return Boolean(this.apiKey);
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.apiKey) headers[OPENHANDS_SESSION_KEY_HEADER] = this.apiKey;
    return headers;
  }

  private async request(
    pathname: string,
    options: Readonly<{ method: "GET" | "POST"; body?: unknown; query?: Record<string, string | number | undefined>; signal?: AbortSignal; timeoutMs?: number }>
  ): Promise<OpenHandsHttpResult> {
    const url = openhandsUrl(this.baseUrl, pathname, options.query);
    const headers = { ...this.headers() };
    if (options.body !== undefined) headers["content-type"] = "application/json";
    const timeout = AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    options.signal?.throwIfAborted();
    try {
      return await this.transport({
        url,
        method: options.method,
        headers,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        signal
      });
    } catch (error) {
      if (options.signal?.aborted && options.method === "GET") throw error;
      if (timedOutError(error)) {
        throw new OpenHandsServerError(classifyOpenHandsFailure({ timedOut: true })!, { uncertain: options.method === "POST" });
      }
      const causeCode = String((error as { cause?: { code?: unknown }; code?: unknown } | undefined)?.cause?.code
        ?? (error as { code?: unknown } | undefined)?.code ?? "");
      const couldNotConnect = /^(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|UND_ERR_CONNECT_TIMEOUT)$/.test(causeCode);
      const failure = classifyOpenHandsFailure(looksLikeConnectionRefused(error) ? { unreachable: true } : undefined)
        ?? {
          class: "service" as const,
          message: "OpenHands Agent Server 连接中断，未收到本次响应。",
          repair: `确认服务地址可访问（默认 ${OPENHANDS_DEFAULT_BASE_URL}），并确认本机网络策略未拦截该端口。`
        };
      throw new OpenHandsServerError(failure, { uncertain: options.method === "POST" && !couldNotConnect });
    }
  }

  private fail(result: OpenHandsHttpResult, dispatchedWrite = false): OpenHandsServerError {
    const detail = describeOpenHandsErrorBody(result.body) || result.text.slice(0, 400);
    const failure = classifyOpenHandsFailure({ status: result.status, detail })
      ?? {
        class: "protocol" as const,
        message: `OpenHands 返回未预期的 HTTP ${result.status}。`,
        repair: "读取该次响应正文，确认服务版本与请求字段后重试。"
      };
    return new OpenHandsServerError(failure, { status: result.status, uncertain: dispatchedWrite && (result.status === 429 || result.status >= 500) });
  }

  /** `GET /alive`; never throws so a scan can report the reason instead of failing. */
  async alive(options: Readonly<{ signal?: AbortSignal }> = {}): Promise<{ healthy: boolean; detail: string; status: number }> {
    try {
      const result = await this.request(OPENHANDS_ROUTES.alive, { method: "GET", signal: options.signal, timeoutMs: Math.min(this.timeoutMs, 5000) });
      const parsed = parseOpenHandsAlive(result.status, result.body);
      return { ...parsed, status: result.status };
    } catch (error) {
      return {
        healthy: false,
        status: error instanceof OpenHandsServerError ? error.status ?? 0 : 0,
        detail: error instanceof OpenHandsServerError ? error.failure.message : String(error)
      };
    }
  }

  /** `GET /api/conversations/search` — one page, newest first by default. */
  async searchConversations(options: Readonly<{ limit?: number; pageId?: string; status?: string; signal?: AbortSignal }> = {}): Promise<OpenHandsConversationPage> {
    const result = await this.request(OPENHANDS_ROUTES.conversationSearch, {
      method: "GET",
      query: { limit: options.limit ?? 100, ...(options.pageId ? { page_id: options.pageId } : {}), ...(options.status ? { status: options.status } : {}) },
      ...(options.signal ? { signal: options.signal } : {})
    });
    if (result.status < 200 || result.status >= 300) throw this.fail(result);
    return parseOpenHandsConversationPage(result.body);
  }

  /** `GET /api/conversations/{id}` — exact read used to prove the bound id still exists. */
  async getConversation(id: string, options: Readonly<{ signal?: AbortSignal }> = {}): Promise<OpenHandsConversation | undefined> {
    const result = await this.request(`${OPENHANDS_ROUTES.conversations}/${encodeURIComponent(id)}`, { method: "GET", ...(options.signal ? { signal: options.signal } : {}) });
    if (result.status === 404) return undefined;
    if (result.status < 200 || result.status >= 300) throw this.fail(result);
    return parseOpenHandsConversation(result.body);
  }

  async searchMessageEvents(id: string, options: { limit: number; pageId?: string; signal?: AbortSignal }): Promise<{ events: unknown[]; nextPageId?: string }> {
    const result = await this.request(`${OPENHANDS_ROUTES.conversations}/${encodeURIComponent(id)}/events/search`, {
      method: "GET",
      query: { kind: "MessageEvent", sort_order: "TIMESTAMP_DESC", limit: options.limit, page_id: options.pageId },
      signal: options.signal
    });
    if (result.status < 200 || result.status >= 300) throw this.fail(result);
    const body = result.body as { items?: unknown; next_page_id?: unknown } | undefined;
    if (!Array.isArray(body?.items)) throw new Error("OpenHands returned an invalid conversation event page.");
    return { events: body.items, nextPageId: typeof body.next_page_id === "string" ? body.next_page_id : undefined };
  }

  /** `POST /api/conversations/{id}/events` with `run` — the single delivery route. */
  async sendMessage(id: string, body: unknown, options: Readonly<{ signal?: AbortSignal }> = {}): Promise<{ status: number }> {
    const result = await this.request(`${OPENHANDS_ROUTES.conversations}/${encodeURIComponent(id)}/events`, {
      method: "POST", body, ...(options.signal ? { signal: options.signal } : {})
    });
    if (result.status < 200 || result.status >= 300) throw this.fail(result, true);
    return { status: result.status };
  }

  /**
   * `POST /api/conversations` — creates, or reuses the conversation with the same
   * client-supplied `conversation_id` (`200`) without re-sending its first message.
   */
  async startConversation(body: unknown, options: Readonly<{ signal?: AbortSignal }> = {}): Promise<{ conversation: OpenHandsConversation; created: boolean; status: number }> {
    const result = await this.request(OPENHANDS_ROUTES.conversations, { method: "POST", body, ...(options.signal ? { signal: options.signal } : {}) });
    if (result.status < 200 || result.status >= 300) throw this.fail(result, true);
    const conversation = parseOpenHandsConversation(result.body);
    if (!conversation) {
      throw new OpenHandsServerError({
        class: "protocol",
        message: "OpenHands 接受了创建请求，但响应里没有会话 ID。",
        repair: "读取该次响应正文确认服务版本；不要重投，先在 OpenHands 界面确认会话是否已出现。"
      }, { status: result.status, uncertain: true });
    }
    return { conversation, created: result.status === 201, status: result.status };
  }

  /** `GET /api/conversations/{id}/agent_final_response` — read-only result probe. */
  async finalResponse(id: string, options: Readonly<{ signal?: AbortSignal }> = {}): Promise<string> {
    const result = await this.request(`${OPENHANDS_ROUTES.conversations}/${encodeURIComponent(id)}/agent_final_response`, { method: "GET", ...(options.signal ? { signal: options.signal } : {}) });
    if (result.status === 404) return "";
    if (result.status < 200 || result.status >= 300) throw this.fail(result);
    const response = (result.body as { response?: unknown } | undefined)?.response;
    return typeof response === "string" ? response : "";
  }

  /** `POST /api/conversations/{id}/run` — resumes a conversation whose run was refused with 429. */
  async runConversation(id: string, options: Readonly<{ signal?: AbortSignal }> = {}): Promise<{ status: number }> {
    const result = await this.request(`${OPENHANDS_ROUTES.conversations}/${encodeURIComponent(id)}/run`, { method: "POST", ...(options.signal ? { signal: options.signal } : {}) });
    if (result.status < 200 || result.status >= 300) throw this.fail(result);
    return { status: result.status };
  }
}

function timedOutError(error: unknown): boolean {
  const name = (error as { name?: unknown })?.name;
  return name === "TimeoutError" || name === "AbortError";
}

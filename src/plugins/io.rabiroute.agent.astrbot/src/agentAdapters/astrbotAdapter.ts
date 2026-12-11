/**
 * RabiRoute → AstrBot Agent Adapter
 *
 * Bridges RabiRoute notifications into AstrBot's LLM pipeline,
 * analogous to how codexRuntime.ts bridges to Codex.
 *
 * Requires an explicit AstrBot ChatUI session ID. Delivery fails closed when
 * the new `/api/chat/send` contract is not configured.
 */

import { requireAstrbotUrl } from "./astrbotEndpoint.js";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";

// --------------- types ---------------

type AstrBotAgentState = {
  agentAdapterType: "astrbot";
  monitorThreadId?: string;
  monitorThreadName?: string;
  monitorThreadSource?: string;
  notificationCount?: number;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorAt?: string;
  lastResponsePreview?: string;
};

// --------------- state ---------------

let memoryState: AstrBotAgentState | null = null;

function readState(): AstrBotAgentState {
  memoryState ??= baseState();
  return memoryState;
}

function writeState(state: AstrBotAgentState): void {
  memoryState = state;
  reportAgentState("astrbot", state);
}

function baseState(): AstrBotAgentState {
  return {
    agentAdapterType: "astrbot",
  };
}

// --------------- config helpers ---------------

function getAstrBotUrl(): string {
  return requireAstrbotUrl();
}

function getAstrBotUsername(): string {
  return process.env.ASTRBOT_USERNAME ?? "";
}

function getAstrBotPassword(): string {
  return process.env.ASTRBOT_PASSWORD ?? "";
}

function getAstrBotSessionId(): string {
  return process.env.ASTRBOT_SESSION_ID ?? "";
}

let cachedToken: string | null = null;
let tokenExpiresAt = 0;
let cachedCredentials: { baseUrl: string; username: string; password: string } | undefined;

// --------------- auth ---------------

async function login(baseUrl: string, username: string, password: string, signal: AbortSignal): Promise<string> {
  const now = Date.now();
  if (cachedToken && now < tokenExpiresAt - 60000 && cachedCredentials?.baseUrl === baseUrl
    && cachedCredentials.username === username && cachedCredentials.password === password) {
    return cachedToken;
  }

  if (!password) {
    throw new Error(
      "ASTRBOT_PASSWORD environment variable is not set. " +
        "Set it to your AstrBot dashboard password so RabiRoute can authenticate."
    );
  }

  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    redirect: "error",
    signal,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`AstrBot login failed (HTTP ${response.status}): ${text}`);
  }

  const body = (await response.json()) as { status?: string; message?: string; error?: string; data?: { token?: string } | null };
  if (body.status === "error" || body.error) {
    throw new Error(`AstrBot login failed: ${body.message || body.error || "unknown error"}`);
  }
  const token = body?.data?.token;
  if (!token) {
    throw new Error("AstrBot login response missing token");
  }

  // JWT tokens have a 3-part structure; we don't decode, just cache for 55 min
  cachedToken = token;
  cachedCredentials = { baseUrl, username, password };
  tokenExpiresAt = now + 55 * 60 * 1000;

  return token;
}

// --------------- deliver ---------------

export async function connectAstrBotChatUi(signal: AbortSignal) {
  const baseUrl = getAstrBotUrl();
  const username = getAstrBotUsername();
  return { baseUrl, username, token: await login(baseUrl, username, getAstrBotPassword(), signal) };
}

type AstrBotDeliveryContext = {
  owner?: Awaited<ReturnType<typeof connectAstrBotChatUi>>;
  signal?: AbortSignal;
  assertAuthorized?: () => void | Promise<void>;
};

let notificationQueue: Promise<void> = Promise.resolve();

export async function notifyAstrbot(message: string, threadId?: string, context: AstrBotDeliveryContext = {}): Promise<void> {
  const sessionId = threadId ?? getAstrBotSessionId().trim();
  const previous = notificationQueue;
  let resolveNext: () => void;
  notificationQueue = new Promise<void>((resolve) => {
    resolveNext = resolve;
  });

  try {
    await previous;
    await deliverOnce(message, sessionId, context);
  } finally {
    resolveNext!();
  }
}

async function deliverOnce(message: string, sessionId: string, context: AstrBotDeliveryContext): Promise<void> {
  const state = readState();

  try {
    if (!sessionId || sessionId !== sessionId.trim()) {
      throw new Error(
        "ASTRBOT_SESSION_ID is required. Bind an AstrBot ChatUI session before sending messages."
      );
    }
    const timeout = AbortSignal.timeout(getTimeoutMs("agent.astrbot.delivery", 30_000));
    const signal = context.signal ? AbortSignal.any([timeout, context.signal]) : timeout;
    const { baseUrl, token } = context.owner ?? await connectAstrBotChatUi(signal);
    await context.assertAuthorized?.();
    signal.throwIfAborted();
    const reply = await deliverToChatUiSession(baseUrl, token, sessionId, message, signal);

    writeState({
      ...state,
      monitorThreadId: `astrbot-chatui:${sessionId}`,
      monitorThreadName: `AstrBot ChatUI ${sessionId}`,
      monitorThreadSource: baseUrl,
      notificationCount: (state.notificationCount ?? 0) + 1,
      lastNotificationAt: new Date().toISOString(),
      lastResponsePreview: reply.slice(0, 500),
      lastNotificationError: undefined,
      lastNotificationErrorAt: undefined,
    });

    // The response has already been delivered to AstrBot's LLM.
    // AstrBot handles its own output (e.g. QQ send via its own platform adapters).
    console.log(
      `[astrbotAdapter] Delivered message (${message.length} chars), ` +
        `response preview: ${reply.slice(0, 120)}`
    );
  } catch (error) {
    const messageText = error instanceof Error ? error.message : String(error);
    console.error(`[astrbotAdapter] Notification error: ${messageText}`);

    writeState({
      ...state,
      lastNotificationError: messageText,
      lastNotificationErrorAt: new Date().toISOString(),
    });
    throw error;
  }
}

async function deliverToChatUiSession(baseUrl: string, token: string, sessionId: string, message: string, signal: AbortSignal): Promise<string> {
  const uncertain = (message: string, cause?: unknown) => Object.assign(new Error(message, { cause }), {
    code: "AGENT_DELIVERY_UNCONFIRMED", sessionId
  });
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${baseUrl}/api/chat/send`, {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        session_id: sessionId,
        message,
        enable_streaming: false,
      }),
    });
    text = await response.text();
  } catch (cause) {
    throw uncertain("AstrBot ChatUI delivery is unconfirmed. Check the original session before resending.", cause);
  }
  if (!response.ok) {
    throw uncertain(`AstrBot ChatUI send did not return acceptance (HTTP ${response.status}). Check the original session before resending.`);
  }
  if (response.headers.get("content-type")?.includes("application/json")) {
    let result: { status?: string } | undefined;
    try { result = JSON.parse(text); }
    catch { /* A malformed owner response cannot confirm dispatch. */ }
    if (result?.status === "error") throw new Error("AstrBot ChatUI rejected the bound session request.");
  }

  const plainParts: string[] = [];
  let acknowledged = false;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload) continue;
    let event: { type?: string; data?: unknown; chain_type?: string } | null;
    try { event = JSON.parse(payload); }
    catch { continue; }
    if (event?.type === "error") throw uncertain("AstrBot ChatUI stream reported an error. Check the original session before resending.");
    if (event?.type === "message_saved" || event?.type === "end") acknowledged = true;
    if (event?.type === "plain" && typeof event.data === "string"
      && !["tool_call", "tool_call_result", "reasoning", "agent_stats"].includes(event.chain_type ?? "")) {
      plainParts.push(event.data);
    }
  }
  const reply = plainParts.join("").trim();
  if (!acknowledged && !reply) {
    throw uncertain("AstrBot ChatUI delivery is unconfirmed. Check the original session before resending.");
  }
  return reply;
}

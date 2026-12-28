import { getTimeoutMs } from "../shared/timeoutSettings.js";
import { COMPUTER_WEBGUI_HEADER } from "../shared/peerTunnelContract.js";
import { apiRequestHeaderAllowed, apiRequestTimingPolicy, externalModelAuthorization, externalModelRelayCapability,
  externalModelRelayMaxBytes, externalModelRoute } from '../../packages/rabi-api-contract/request.mjs';
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { issueInternalManagerHopHeaders } from '../shared/internalManagerHop.js';
import { APPLICATION_ACCESS_CAPABILITY, REVERSE_LAN_CAPABILITY } from '../peerTunnel/runtime.js';
import { PERSONA_REFERENCE_CAPABILITY } from "../shared/personaPeerService.js";
import { normalizeRabiPcVersion, rabiPcVersionAdvertisement } from "../shared/rabiPcVersionContract.js";
import { allowsRabiLinkSpeechModelRequest, providesRabiLinkModel, rabiLinkModelScope, rabiLinkSpeechCatalogScope, type RabiLinkModelSettings } from "../shared/rabiLinkModelServices.js";
import { assertRabiLinkSpeechPolicySupport, rabiLinkSpeechPolicyHeaders } from "./rabiLinkSpeechModelPolicy.js";
type RelayProxyRequest = {
  remainingBudgetMs?: number;
  singleAttempt?: boolean;
  nonReplayable?: boolean;
  publicApiTransport?: boolean;
  externalModelAuthorization?: string;
  externalModelCallerIp?: string;
  connectionIdentity?: { appId?: string; deviceId?: string; authenticatedAt?: number };
  expectedWorkerFencing?: boolean;
  id?: string;
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  bodyBase64?: string;
};

export type RabiLinkRelayRuntimeConfig = RabiLinkModelSettings & {
  enabled: boolean;
  url: string;
  token: string;
  deviceId: string;
  deviceGuid: string;
  deviceName: string;
  /** The package version of the running Manager, never a configured peer version. */
  rabiPcVersion?: string;
  claimWaitMs: number;
  localWebguiUrl: string;
  /** Current local owner identity, injected by Manager and never learned from a remote packet. */
  applicationGenerationId?: string;
  /** Direct Manager endpoints advertised only to PCs using the same application token. */
  peerUrls?: string[];
  accountTunnel?: boolean;
  localSpeechUrl: string | (() => string);
  canStartLocalSpeech?: () => boolean;
  prepareLocalSpeech?: (method: string, path: string, assertCurrent: () => void) => Promise<void>;
};

// Per-generation landmarks, not a per-request trace. No payloads or identifiers.
type ChannelTimes = Partial<Record<
  "notificationAt" | "claimStartedAt" | "claimFailedAt" | "emptyAt" | "claimedAt"
  | "localStartedAt" | "localFinishedAt" | "receiptRetryAt" | "receiptReturnedAt", number>>;

export type RabiLinkRelayRuntimeStatus = {
  channelTimes?: { webgui: ChannelTimes; speech: ChannelTimes };
  state: "disabled" | "incomplete" | "connecting" | "online" | "error";
  message: string;
  capabilities?: string[];
  lastConnectedAt?: string;
  lastSuccessAt?: string;
  error?: string;
};

export type RabiLinkRelayRuntimeOptions = {
  localRequestTimeoutMs?: number;
  localRequestAttempts?: number;
  localSpeechRequestTimeoutMs?: number;
  relayWriteTimeoutMs?: number;
  relayWriteAttempts?: number;
  channelRetryDelayMs?: number;
  onStatus?: (status: RabiLinkRelayRuntimeStatus) => void;
  onEvent?: (eventType: string, data: Record<string, unknown>) => void;
};

const RETRY_DELAY_MS = 3000;
const MAX_CHANNEL_RETRY_DELAY_MS = 30_000;
const DEFAULT_LOCAL_REQUEST_TIMEOUT_MS = 5000;
const DEFAULT_LOCAL_REQUEST_ATTEMPTS = 3;
const DEFAULT_LOCAL_SPEECH_REQUEST_TIMEOUT_MS = 180000;
const DEFAULT_RELAY_WRITE_TIMEOUT_MS = 5000;
const DEFAULT_RELAY_WRITE_ATTEMPTS = 4;
const WEBGUI_EVENT_STREAM_PATHS = ["/api/events", "/api/speech/events"] as const;

/** Resolve only where speech is actually used; general Relay/WebGUI startup remains independent. */
function resolveSpeechUrl(config: RabiLinkRelayRuntimeConfig): string {
  return typeof config.localSpeechUrl === "function" ? config.localSpeechUrl() : config.localSpeechUrl;
}

function speechEndpointAvailable(config: RabiLinkRelayRuntimeConfig): boolean {
  try { return Boolean(resolveSpeechUrl(config)); }
  catch { return false; }
}

function normalizeBaseUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function abortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function runtimeErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (!(error instanceof Error) || !("cause" in error) || !error.cause) return message;
  const cause = error.cause;
  const causeMessage = cause instanceof Error ? cause.message : String(cause);
  const causeCode = typeof cause === "object" && cause !== null && "code" in cause
    ? String((cause as { code?: unknown }).code ?? "").trim()
    : "";
  const detail = [causeCode, causeMessage].filter(Boolean).join(" ");
  return detail && detail !== message ? `${message}: ${detail}` : message;
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    if (signal.aborted) return finish();
    timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
    if (signal.aborted) finish();
  });
}

function proxyRequests(body: Record<string, unknown>): RelayProxyRequest[] {
  const requests = Array.isArray(body.requests) ? body.requests : [];
  return requests.filter((item): item is RelayProxyRequest => Boolean(item && typeof item === "object" && !Array.isArray(item)));
}

function finiteRequestSignal(signal: AbortSignal | null | undefined, timeoutMs: number): AbortSignal | undefined {
  if (!(timeoutMs > 0)) return signal ?? undefined;
  const deadline = AbortSignal.timeout(Math.ceil(timeoutMs));
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

// A half-open transport can ignore fetch cancellation. Detach the wait at the
// original deadline and dispose of any response that arrives after it.
async function openRelayResponse(url: string, init: RequestInit): Promise<Response> {
  const signal = init.signal;
  if (!signal) return fetch(url, init);
  signal.throwIfAborted();
  const pending = fetch(url, init);
  let abort!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
  try {
    const response = await Promise.race([pending, stopped]);
    signal.throwIfAborted();
    return response;
  } catch (error) {
    if (signal.aborted) void pending.then(response => response.body?.cancel()).catch(() => {});
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

async function readRelayBody(response: Response, signal: AbortSignal | undefined, accept: (chunk: Uint8Array) => void) {
  if (signal?.aborted) {
    void response.body?.cancel().catch(() => {});
    signal.throwIfAborted();
  }
  if (!response.body) return;
  const reader = response.body.getReader();
  // Cancelling the reader releases a pending read even when the underlying
  // source never settles its own cancellation promise.
  const cancel = () => { void reader.cancel(signal?.reason).catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) return;
      accept(value);
    }
  } catch (error) {
    if (!signal?.aborted) cancel();
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

async function relayJson(
  config: RabiLinkRelayRuntimeConfig,
  pathname: string,
  init: RequestInit = {},
  timeoutMs = 0
): Promise<Record<string, unknown>> {
  const signal = finiteRequestSignal(init.signal, timeoutMs);
  const response = await openRelayResponse(`${config.url}${pathname}`, { ...init, signal });
  const decoder = new TextDecoder();
  let text = "";
  try {
    await readRelayBody(response, signal, chunk => { text += decoder.decode(chunk, { stream: true }); });
  } catch (error) {
    // Once the server has rejected the request, a truncated body is not a lost claim.
    if (!response.ok) throw new Error(String(response.status) + " " + response.statusText, { cause: error });
    throw error;
  }
  text += decoder.decode();
  let body: Record<string, unknown> = {};
  if (text.trim()) {
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new Error(`RabiLink Relay returned invalid JSON (${response.status}).`);
    }
  }
  if (!response.ok) {
    throw new Error(String(body?.message || body?.error || `${response.status} ${response.statusText}`));
  }
  return body;
}

async function consumeRelayEvents(
  config: RabiLinkRelayRuntimeConfig,
  signal: AbortSignal,
  onEvent: (eventType: string, data: Record<string, unknown>) => void
): Promise<void> {
  const silence = new AbortController();
  let heartbeatTimeout: ReturnType<typeof setTimeout> | undefined;
  const resetHeartbeatDeadline = () => {
    clearTimeout(heartbeatTimeout);
    heartbeatTimeout = setTimeout(() => silence.abort(new Error("RabiLink Relay event heartbeat expired.")), 90_000);
    heartbeatTimeout.unref();
  };
  const params = new URLSearchParams({
    ...workerIdentity(config),
    deviceName: config.deviceName,
    capabilities: workerCapabilities(config)
  });
  appendWorkerDiscovery(params, config);
  resetHeartbeatDeadline();
  const streamSignal = AbortSignal.any([signal, silence.signal]);
  const response = await openRelayResponse(`${config.url}/api/rabilink/events?${params}`, {
    method: "GET",
    headers: { ...relayHeaders(config), accept: "text/event-stream" },
    signal: streamSignal
  }).catch(error => { clearTimeout(heartbeatTimeout); throw silence.signal.reason ?? error; });
  if (!response.ok || !response.body) {
    clearTimeout(heartbeatTimeout);
    void response.body?.cancel().catch(() => {});
    throw new Error(`RabiLink Relay event stream failed: ${response.status} ${response.statusText}`);
  }
  const decoder = new TextDecoder();
  let buffer = "";
  let eventType = "message";
  let dataLines: string[] = [];
  let hasEventFields = false;
  try {
    await readRelayBody(response, streamSignal, value => {
      resetHeartbeatDeadline();
      buffer += decoder.decode(value, { stream: true });
      while (!streamSignal.aborted) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) break;
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (!line) {
          if (hasEventFields) onEvent(eventType, parseEventData(dataLines.join("\n")));
          eventType = "message";
          dataLines = [];
          hasEventFields = false;
        } else if (line.startsWith("event:")) {
          eventType = line.slice(6).trim() || "message";
          hasEventFields = true;
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).replace(/^ /, ""));
          hasEventFields = true;
        }
      }
    });
  } catch (error) {
    throw silence.signal.reason ?? error;
  } finally {
    clearTimeout(heartbeatTimeout);
  }
}

async function publishWebguiEvent(
  config: RabiLinkRelayRuntimeConfig,
  streamPath: string,
  eventType: string,
  data: Record<string, unknown>,
  options: Required<Pick<RabiLinkRelayRuntimeOptions, "relayWriteAttempts" | "relayWriteTimeoutMs">>,
  signal: AbortSignal
): Promise<void> {
  const historyInvalidation = eventType === "persona_chat_history_invalidated";
  const connectionEvent = historyInvalidation || eventType === "persona_avatar_changed" || eventType === "route_agent_activity_changed";
  const payload = historyInvalidation ? { workerId: config.deviceId, workerGuid: config.deviceGuid }
    : eventType === "route_agent_activity_changed" ? { ...data, workerId: config.deviceId } : data;
  await relayJsonReliably(config, "/worker/webgui-events", {
    method: "POST",
    headers: relayHeaders(config, true),
    body: JSON.stringify({ streamPath, eventType, data: payload, deliveryChannel: connectionEvent ? "connection" : "manager", ...workerIdentity(config) })
  }, options.relayWriteAttempts, options.relayWriteTimeoutMs, signal);
}

function parseEventData(value: string): Record<string, unknown> {
  if (!value.trim()) return {};
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : { value: parsed };
  } catch {
    return { value };
  }
}

async function consumeLocalWebguiEvents(
  config: RabiLinkRelayRuntimeConfig,
  streamPath: string,
  signal: AbortSignal,
  onEvent: (eventType: string, data: Record<string, unknown>) => Promise<void>
): Promise<void> {
  const response = await fetch(safeLocalUrl(config, streamPath), {
    method: "GET",
    headers: {
      accept: "text/event-stream",
      "user-agent": "RabiRoute/1.0"
    },
    signal
  });
  const contentType = response.headers.get("content-type") || "";
  if (!response.ok || !response.body || !contentType.startsWith("text/event-stream")) {
    throw new Error(`Local Manager event stream failed: ${response.status} ${response.statusText}`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let eventType = "message";
  let dataLines: string[] = [];
  let hasEventFields = false;
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      while (true) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) break;
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (!line) {
          if (hasEventFields) await onEvent(eventType, parseEventData(dataLines.join("\n")));
          eventType = "message";
          dataLines = [];
          hasEventFields = false;
        } else if (line.startsWith("event:")) {
          eventType = line.slice(6).trim() || "message";
          hasEventFields = true;
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).replace(/^ /, ""));
          hasEventFields = true;
        }
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // The runtime stop signal may already have closed the local stream.
    }
  }
}

async function forwardLocalWebguiEvents(
  config: RabiLinkRelayRuntimeConfig,
  streamPath: string,
  signal: AbortSignal,
  options: Required<Pick<RabiLinkRelayRuntimeOptions, "relayWriteAttempts" | "relayWriteTimeoutMs" | "channelRetryDelayMs">>,
  onOwnerEvent: (eventType: string, data: Record<string, unknown>) => Promise<void>,
  onUnavailable: () => void
): Promise<void> {
  let failures = 0;
  let pendingHistoryInvalidation = false;
  let historyFlight: Promise<void> | undefined;
  const enqueueHistoryInvalidation = (): void => {
    pendingHistoryInvalidation = true;
    if (historyFlight || signal.aborted) return;
    const flush = async (): Promise<void> => {
      while (pendingHistoryInvalidation && !signal.aborted) {
        pendingHistoryInvalidation = false;
        // The hint carries no durable change. An unavailable connection channel cannot delay the Manager stream.
        await publishWebguiEvent(config, streamPath, "persona_chat_history_invalidated", {}, {
          ...options, relayWriteAttempts: 1
        }, signal).catch(() => {});
      }
    };
    historyFlight = flush().finally(() => {
      historyFlight = undefined;
      if (pendingHistoryInvalidation && !signal.aborted) enqueueHistoryInvalidation();
    });
  };
  try {
    while (!signal.aborted) {
      let relayWriteFailed = false;
      try {
        await consumeLocalWebguiEvents(
          config,
          streamPath,
          signal,
          async (eventType, data) => {
            if (eventType === "ready") failures = 0;
            await onOwnerEvent(eventType, data);
            if (eventType === "ready" || signal.aborted) return;
            try {
              await publishWebguiEvent(config, streamPath, eventType, data, options, signal);
            } catch (error) {
              relayWriteFailed = true;
              throw error;
            }
            if (streamPath === "/api/events" && eventType === "persona_chat_history_changed") enqueueHistoryInvalidation();
          }
        );
        if (!signal.aborted) throw new Error("Local Manager event stream closed.");
      } catch (error) {
        if (signal.aborted || abortError(error)) return;
        // Forwarding can fail even when the local event source is healthy.
        if (!relayWriteFailed) onUnavailable();
        failures += 1;
        await delay(Math.min(options.channelRetryDelayMs * failures, MAX_CHANNEL_RETRY_DELAY_MS), signal);
        continue;
      }
      failures = 0;
    }
  } finally {
    await historyFlight;
  }
}

async function relayJsonReliably(
  config: RabiLinkRelayRuntimeConfig,
  pathname: string,
  init: RequestInit,
  attempts: number,
  timeoutMs: number,
  signal: AbortSignal,
  onFirstRetry?: () => void
): Promise<Record<string, unknown>> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (signal.aborted) throw signal.reason ?? new Error("RabiLink Relay runtime stopped.");
    try {
      return await relayJson(config, pathname, { ...init, signal }, timeoutMs);
    } catch (error) {
      lastError = error;
      if (signal.aborted) throw error;
      if (attempt === 1 && attempt < attempts) onFirstRetry?.();
      if (attempt < attempts) await delay(150 * attempt, signal);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError || "RabiLink Relay request failed."));
}

function relayHeaders(config: RabiLinkRelayRuntimeConfig, hasBody = false): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RabiLink-Token": config.token,
    "User-Agent": "RabiRoute/1.0"
  };
  if (hasBody) headers["Content-Type"] = "application/json";
  return headers;
}

function workerIdentity(config: RabiLinkRelayRuntimeConfig): Record<string, string> {
  return {
    deviceId: config.deviceId,
    deviceGuid: config.deviceGuid
  };
}

function appendWorkerDiscovery(params: URLSearchParams, config: RabiLinkRelayRuntimeConfig): void {
  params.set("deviceKind", "pc");
  if (config.peerUrls?.length) params.set("peerUrls", JSON.stringify(config.peerUrls));
}

type SpeechAdvertisement = { available: boolean; speechAvailable: boolean; canStart?: boolean };
const asrAdvertisements = new WeakMap<RabiLinkRelayRuntimeConfig, SpeechAdvertisement>();

async function probeSpeechAdvertisement(config: RabiLinkRelayRuntimeConfig, signal: AbortSignal): Promise<SpeechAdvertisement> {
  if (signal.aborted) return { available: false, speechAvailable: false };
  let available = false;
  let speechAvailable = false;
  try {
    const endpoint = resolveSpeechUrl(config);
    if (endpoint) {
      const response = await fetch(`${endpoint}/v1/capabilities`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(getTimeoutMs("backend.manager.rabiLinkRelayRuntime.probeSpeechAdvertisement.AbortSignal.timeout.request", 3000))]), redirect: "error"
      });
      if (response.ok) {
        const body = await response.json() as { providers?: { asr?: Record<string, { enabled?: boolean }> } };
        speechAvailable = !!body.providers && typeof body.providers === "object";
        available = speechAvailable && Object.values(body.providers?.asr || {}).some(provider => provider.enabled !== false);
      }
    }
  } catch { /* An unavailable local service must not be advertised as usable ASR. */ }
  return { available, speechAvailable, canStart: config.canStartLocalSpeech?.() };
}

function workerCapabilities(config: RabiLinkRelayRuntimeConfig): string {
  const speech = asrAdvertisements.get(config);
  const offersAsr = providesRabiLinkModel(config, "asr");
  return ["wearable-observation-policy-v1", "webgui", "video-direct", "peer-rpc-v1", "peer-tunnel-v1", APPLICATION_ACCESS_CAPABILITY, REVERSE_LAN_CAPABILITY, PERSONA_REFERENCE_CAPABILITY, config.accountTunnel && config.applicationGenerationId ? externalModelRelayCapability : "", rabiPcVersionAdvertisement(config.rabiPcVersion), (speech?.speechAvailable || speech?.canStart) && rabiLinkSpeechCatalogScope(config).length ? "speech" : "", speech?.available && offersAsr ? "asr" : "", config.accountTunnel ? "host-account-tunnel-v1" : ""]
    .filter(Boolean)
    .join(",");
}

function safeLocalUrl(config: RabiLinkRelayRuntimeConfig, pathname: string): string {
  const base = new URL(config.localWebguiUrl);
  const localUrl = new URL(pathname.startsWith("/") ? pathname : `/${pathname}`, base);
  localUrl.protocol = base.protocol;
  localUrl.host = base.host;
  // Decode repeatedly so encoded separators, dot segments and nested escapes cannot
  // turn a retired API into an ordinary WebGUI request at a downstream boundary.
  let encodedPath = localUrl.pathname;
  while (true) {
    const decodedPath = decodeURIComponent(encodedPath);
    const normalizedPath = new URL(`/${decodedPath.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+/, "")}`, base).pathname;
    const checkedPath = normalizedPath.replace(/\/+$/, "").toLowerCase();
    if (checkedPath === "/api/persona-sync" || checkedPath.startsWith("/api/persona-sync/")) {
      throw new Error("Persona synchronization API has been removed.");
    }
    if (decodedPath === encodedPath || !/%[0-9a-f]{2}/i.test(decodedPath)) break;
    encodedPath = decodedPath;
  }
  return localUrl.toString();
}

function localPathname(value: string): string {
  try {
    return new URL(value || "/", "http://127.0.0.1").pathname;
  } catch {
    return "";
  }
}

function isWebguiEventStreamProxy(localPath: string, headers: Record<string, string>): boolean {
  const pathname = localPathname(localPath);
  return WEBGUI_EVENT_STREAM_PATHS.some(streamPath => streamPath === pathname)
    || String(headers.accept || "").toLowerCase().includes("text/event-stream");
}

function safeSpeechUrl(config: RabiLinkRelayRuntimeConfig, pathname: string): string {
  const base = new URL(resolveSpeechUrl(config));
  const localUrl = new URL(pathname.startsWith("/") ? pathname : `/${pathname}`, base);
  localUrl.protocol = base.protocol;
  localUrl.host = base.host;
  return localUrl.toString();
}

function isLoopbackUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return ["http:", "https:"].includes(parsed.protocol)
      && ["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function compactResponse(
  method: string,
  localPath: string,
  statusCode: number,
  body: Buffer,
  requestHeaders: Record<string, string>
): Buffer {
  if (!["POST", "PATCH", "PUT", "DELETE"].includes(method.toUpperCase())) return body;
  if (!localPath.startsWith("/gateways") && !localPath.startsWith("/manager-config")) return body;
  if (statusCode < 200 || statusCode >= 300) return body;
  if (requestHeaders["idempotency-key"] || requestHeaders["if-match"]) return body;
  return Buffer.from(JSON.stringify({ code: 0, ok: true }), "utf8");
}

async function finishWebguiRequest(
  config: RabiLinkRelayRuntimeConfig,
  requestId: string,
  body: Record<string, unknown>,
  options: Required<Pick<RabiLinkRelayRuntimeOptions, "relayWriteAttempts" | "relayWriteTimeoutMs">>,
  signal: AbortSignal,
  onFirstRetry?: () => void
): Promise<void> {
  await relayJsonReliably(config, `/worker/webgui-requests/${encodeURIComponent(requestId)}/response`, {
    method: "POST",
    headers: relayHeaders(config, true),
    body: JSON.stringify({ ...body, ...workerIdentity(config) })
  }, options.relayWriteAttempts, options.relayWriteTimeoutMs, signal, onFirstRetry);
}

async function proxyWebguiRequest(
  config: RabiLinkRelayRuntimeConfig,
  request: RelayProxyRequest,
  options: Required<RabiLinkRelayRuntimeOptions>,
  signal: AbortSignal,
  assertCurrent: () => void,
  times: ChannelTimes,
  onFirstRetry: (() => void) | undefined,
  onAcknowledged: () => void
): Promise<void> {
  const requestId = stringValue(request.id);
  if (!requestId || signal.aborted) return;
  const timing = apiRequestTimingPolicy({ method: request.method, path: request.path }, { defaultBudgetMs: getTimeoutMs("history.transport", 3000) });
  const budgetMs = timing ? Math.max(0, Math.min(timing.budgetMs,
    typeof request.remainingBudgetMs === "number" && Number.isFinite(request.remainingBudgetMs) ? request.remainingBudgetMs : timing.budgetMs)) : 0;
  if (timing && budgetMs <= 0) return;
  const overall = timing ? new AbortController() : undefined;
  const reading = timing ? new AbortController() : undefined;
  const queryDeadlineAt = performance.now() + Math.max(1, budgetMs - 100);
  const deadlineError = () => new Error("SEARCH_DEADLINE_EXCEEDED");
  const overallTimer = overall ? setTimeout(() => overall.abort(deadlineError()), budgetMs) : undefined;
  const queryTimer = reading ? setTimeout(() => reading.abort(deadlineError()), Math.max(1, budgetMs - 100)) : undefined;
  const completionSignal = overall ? AbortSignal.any([signal, overall.signal]) : signal;
  const readingSignal = reading ? AbortSignal.any([completionSignal, reading.signal]) : signal;
  const completionOptions = timing ? { relayWriteAttempts: 1, relayWriteTimeoutMs: 0 } : options;
  const readLocalResponse = async (): Promise<Record<string, unknown> | undefined> => {
    const method = stringValue(request.method).toUpperCase() || "GET";
    const localPath = stringValue(request.path) || "/";
    const modelAuthorization = stringValue(request.externalModelAuthorization);
    if (modelAuthorization && (!config.accountTunnel || !config.applicationGenerationId || !externalModelAuthorization.test(modelAuthorization)
      || !externalModelRoute(method, new URL(safeLocalUrl(config, localPath)).pathname))) throw new Error("MODEL_API_RELAY_REQUEST_INVALID");
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(request.headers || {})) {
      const lower = key.toLowerCase();
      if ((request.publicApiTransport === true ? apiRequestHeaderAllowed(lower) : ["accept", "content-type", "user-agent", "range", "if-range", "idempotency-key", "if-match", "x-rabiroute-expected-application-generation-id", "x-rabiroute-expected-manager-instance-id"].includes(lower)) && !/[\r\n\0]/.test(String(value || ""))) {
        headers[lower] = String(value || "");
      }
    }
    // Only authenticated queue metadata establishes the caller; HTTP headers cannot set it.
    const identity = request.connectionIdentity;
    const hasIdentity = typeof identity?.appId === 'string' && Boolean(identity.appId)
      && typeof identity.deviceId === 'string'
      && (identity.deviceId === '$application' || /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(identity.deviceId));
    if (request.publicApiTransport === true && (!hasIdentity || !config.applicationGenerationId)) throw new Error('RELAY_CONNECTION_IDENTITY_INVALID');
    if (modelAuthorization) headers.authorization = modelAuthorization;
    else if (request.publicApiTransport !== true) headers[COMPUTER_WEBGUI_HEADER] = "1";
    const sourceDeviceId = request.publicApiTransport === true ? identity!.deviceId! : '$application';
    const scope = createHash('sha256').update(config.url.replace(/\/+$/, '') + '\n' + config.token).digest('hex');
    if (isWebguiEventStreamProxy(localPath, headers)) {
      throw new Error("SSE event streams must use the Relay event channel instead of the finite WebGUI response proxy.");
    }
    const requestBody = request.bodyBase64 ? Buffer.from(request.bodyBase64, "base64") : undefined;
    if (localPath.split('?')[0].startsWith('/__rabilink/')) throw new Error('RESERVED_TRANSPORT_PATH');
    let localUrl = safeLocalUrl(config, localPath);
    const forwardUrl = new URL(localUrl);
    if (timing?.budgetParameterValid) {
      forwardUrl.searchParams.set("budgetMs", String(Math.max(1, Math.floor(queryDeadlineAt - performance.now()))));
      localUrl = forwardUrl.toString();
    }
    const forwardTarget = forwardUrl.pathname + forwardUrl.search;
    const requestAttempts = timing || modelAuthorization ? 1 : method === "GET" || method === "HEAD" ? options.localRequestAttempts : 1;
    const modelSignal = modelAuthorization ? AbortSignal.any([signal, AbortSignal.timeout(24_000)]) : undefined;
    let response: Response | null = null;
    let lastError: unknown;
    for (let attempt = 1; attempt <= requestAttempts; attempt += 1) {
      try {
        assertCurrent();
        if (signal.aborted) return;
        // Issue inside the main-process attempt so retries have distinct nonces.
        const attemptHeaders = config.applicationGenerationId ? { ...headers, ...issueInternalManagerHopHeaders({
          kind: 'relay', generation: config.applicationGenerationId, scope, deviceId: sourceDeviceId, method, target: forwardTarget,
          ...(Number.isSafeInteger(identity?.authenticatedAt) ? { authenticatedAt: identity!.authenticatedAt! } : {}),
          ...(modelAuthorization && typeof request.externalModelCallerIp === "string" && isIP(request.externalModelCallerIp)
            ? { externalModelCallerIp: request.externalModelCallerIp } : {})
        }, () => { assertCurrent(); return !signal.aborted; }) } : { ...headers, 'x-rabiroute-relay-proxy': '1' };
        times.localStartedAt = Date.now();
        response = await fetch(localUrl, {
          method,
          headers: attemptHeaders,
          body: method === "GET" || method === "HEAD" ? undefined : requestBody,
          signal: modelSignal ?? (timing ? readingSignal : finiteRequestSignal(readingSignal, options.localRequestTimeoutMs)),
          ...(modelAuthorization ? { redirect: "error" as const } : {})
        });
        break;
      } catch (error) {
        lastError = error;
        if (signal.aborted) return;
        if (attempt < requestAttempts) await delay(100 * attempt, signal);
      }
    }
    if (!response) {
      throw lastError instanceof Error ? lastError : new Error("Local Rabi WebGUI request failed.");
    }
    if (signal.aborted) return;
    const responseContentType = response.headers.get("content-type") || "";
    if (responseContentType.toLowerCase().startsWith("text/event-stream")) {
      try {
        await response.body?.cancel();
      } catch {
        // The stream may already have closed while the protocol mismatch was detected.
      }
      throw new Error("SSE event streams must use the Relay event channel instead of the finite WebGUI response proxy.");
    }
    if (modelAuthorization && response.body) {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        if (Number(response.headers.get("content-length")) > externalModelRelayMaxBytes) size = externalModelRelayMaxBytes + 1;
        while (size <= externalModelRelayMaxBytes) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.byteLength;
          if (size <= externalModelRelayMaxBytes) chunks.push(chunk.value);
        }
        times.localFinishedAt = Date.now();
        if (size > externalModelRelayMaxBytes) {
          const body = { error: "MODEL_API_RELAY_RESPONSE_TOO_LARGE", maxBytes: externalModelRelayMaxBytes };
          return { ok: true, statusCode: 413, headers: { "content-type": "application/json" },
            bodyBase64: Buffer.from(JSON.stringify(body)).toString("base64") };
        }
        return { ok: true, statusCode: response.status, headers: Object.fromEntries(response.headers),
          bodyBase64: Buffer.concat(chunks, size).toString("base64") };
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    }
    const rawBody = Buffer.from(await response.arrayBuffer());
    if (signal.aborted) return;
    times.localFinishedAt = Date.now();
    const responseBody = compactResponse(method, localPath, response.status, rawBody, headers);
    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });
    return {
      ok: true,
      statusCode: response.status,
      headers: responseHeaders,
      bodyBase64: responseBody.toString("base64")
    };
  };
  // A failed acknowledgement must never replace an already computed response.
  const localFailure = (error: unknown) => {
    if (timing) {
      const errorCode = readingSignal.aborted ? "SEARCH_DEADLINE_EXCEEDED" : "SEARCH_TRANSPORT_ERROR";
      return {
        ok: true, statusCode: 503, headers: { "content-type": "application/json" },
        bodyBase64: Buffer.from(JSON.stringify({ code: -1, errorCode, requestId }), "utf8").toString("base64")
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      statusCode: 502,
      headers: { "content-type": "text/plain; charset=utf-8" },
      bodyBase64: Buffer.from(message, "utf8").toString("base64"),
      error: message
    };
  };
  try {
    const result = await readLocalResponse().catch(localFailure);
    if (result && !completionSignal.aborted) {
      await finishWebguiRequest(config, requestId, result, completionOptions, completionSignal, () => {
        times.receiptRetryAt = Date.now();
        onFirstRetry?.();
      });
      times.receiptReturnedAt = Date.now();
      onAcknowledged();
    }
  } catch (error) {
    // An expired response write still needs channel backoff. Stop only suppresses its own cancellation.
    if (!signal.aborted) throw error;
  } finally {
    clearTimeout(overallTimer); clearTimeout(queryTimer);
  }
}

async function claimWebguiRequests(
  config: RabiLinkRelayRuntimeConfig,
  waitMs: number,
  signal: AbortSignal,
  timeoutMs: number
): Promise<RelayProxyRequest[]> {
  const params = new URLSearchParams({
    limit: "1",
    deviceId: config.deviceId,
    deviceGuid: config.deviceGuid,
    deviceName: config.deviceName,
    waitMs: String(waitMs),
    capabilities: workerCapabilities(config)
  });
  appendWorkerDiscovery(params, config);
  const body = await relayJson(config, `/worker/webgui-requests?${params}`, {
    method: "GET",
    headers: relayHeaders(config),
    signal
  }, waitMs + timeoutMs);
  return proxyRequests(body);
}

async function finishSpeechRequest(
  config: RabiLinkRelayRuntimeConfig,
  requestId: string,
  body: Record<string, unknown>,
  options: Required<Pick<RabiLinkRelayRuntimeOptions, "relayWriteAttempts" | "relayWriteTimeoutMs">>,
  signal: AbortSignal,
  onFirstRetry?: () => void
): Promise<void> {
  await relayJsonReliably(config, `/worker/speech-requests/${encodeURIComponent(requestId)}/response`, {
    method: "POST",
    headers: relayHeaders(config, true),
    body: JSON.stringify({ ...body, ...workerIdentity(config) })
  }, options.relayWriteAttempts, options.relayWriteTimeoutMs, signal, onFirstRetry);
}

async function proxySpeechRequest(
  config: RabiLinkRelayRuntimeConfig,
  request: RelayProxyRequest,
  options: Required<RabiLinkRelayRuntimeOptions>,
  signal: AbortSignal,
  times: ChannelTimes,
  onFirstRetry: (() => void) | undefined,
  onAcknowledged: () => void
): Promise<void> {
  const requestId = stringValue(request.id);
  if (!requestId || signal.aborted) return;
  const readLocalResponse = async (): Promise<Record<string, unknown> | undefined> => {
    const method = stringValue(request.method).toUpperCase() || "GET";
    const requestedPath = stringValue(request.path) || "/";
    const localPath = requestedPath === "/messages" ? "/api/speech/messages" : requestedPath;
    if (!allowsRabiLinkSpeechModelRequest(config, localPath)) {
      return {
        ok: true,
        statusCode: 403,
        headers: { "content-type": "application/json; charset=utf-8" },
        bodyBase64: Buffer.from(JSON.stringify({ error: { message: "此电脑未提供该模型服务。" } })).toString("base64")
      };
    }
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(request.headers || {})) {
      const lower = key.toLowerCase();
      if (["accept", "content-type", "user-agent"].includes(lower)) headers[lower] = String(value || "");
    }
    const requestBody = request.bodyBase64 ? Buffer.from(request.bodyBase64, "base64") : undefined;
    if (localPath.split('?')[0] === '/v1/audio-streams/rabilink/start') {
      const input = requestBody ? JSON.parse(requestBody.toString('utf8')) : {};
      if ((input.captureId || input.processingPolicy === 'transcribe') && request.expectedWorkerFencing !== true) throw new Error('CAPTURE_EXPECTED_WORKER_REQUIRED');
    }
    const managerVideoOffer = method === "POST" && localPath === "/api/rabilink/video/offer";
    const managerSpeechIngress = localPath === "/api/speech/messages" || managerVideoOffer;
    if (!managerSpeechIngress) {
      await config.prepareLocalSpeech?.(method, localPath, () => {
        signal.throwIfAborted();
        if (!allowsRabiLinkSpeechModelRequest(config, localPath)) throw new Error("RabiLink model permission changed.");
      });
      if (!resolveSpeechUrl(config)) throw new Error("Local speech service is not configured.");
      const policy = rabiLinkSpeechPolicyHeaders(config, localPath);
      if (Object.keys(policy).length) {
        await assertRabiLinkSpeechPolicySupport(new URL(safeSpeechUrl(config, "/health")).origin, signal);
        if (!allowsRabiLinkSpeechModelRequest(config, localPath)) throw new Error("RabiLink model permission changed.");
      }
      headers["x-rabilink-tunnel-local"] = "relay-speech";
      Object.assign(headers, rabiLinkSpeechPolicyHeaders(config, localPath));
      if (method === "GET") {
        headers["x-rabilink-speech-catalog-scope"] = rabiLinkSpeechCatalogScope(config).join(",");
      }
    }
    times.localStartedAt = Date.now();
    const response = await fetch(
      managerSpeechIngress ? safeLocalUrl(config, localPath) : safeSpeechUrl(config, localPath), {
      method,
      headers,
      body: method === "GET" || method === "HEAD" ? undefined : requestBody,
      signal: finiteRequestSignal(signal, options.localSpeechRequestTimeoutMs)
    });
    if (signal.aborted) return;
    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });
    let bytes = Buffer.from(await response.arrayBuffer());
    times.localFinishedAt = Date.now();
    if (localPath.split('?')[0] === '/v1/capabilities' && response.status === 200) {
      try {
        const capabilities = JSON.parse(bytes.toString('utf8'));
        if (capabilities.rabilinkAudioStream?.processingPolicyFrozen === true) {
          capabilities.rabilinkAudioStream.expectedWorkerFencing = true;
          bytes = Buffer.from(JSON.stringify(capabilities));
        }
      } catch { /* Invalid owner response remains unchanged, never becomes a capability claim. */ }
    }
    return {
      ok: true,
      statusCode: response.status,
      headers: responseHeaders,
      bodyBase64: bytes.toString("base64")
    };
  };
  const result = await readLocalResponse().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      statusCode: 502,
      headers: { "content-type": "application/json; charset=utf-8" },
      bodyBase64: Buffer.from(JSON.stringify({ error: { message, type: "local_speech_proxy_error" } }), "utf8").toString("base64"),
      error: message
    };
  });
  if (result && !signal.aborted) {
    await finishSpeechRequest(config, requestId, result, options, signal, () => {
      times.receiptRetryAt = Date.now();
      onFirstRetry?.();
    });
    times.receiptReturnedAt = Date.now();
    onAcknowledged();
  }
}

async function claimSpeechRequests(
  config: RabiLinkRelayRuntimeConfig,
  waitMs: number,
  signal: AbortSignal,
  timeoutMs: number
): Promise<RelayProxyRequest[]> {
  const params = new URLSearchParams({
    limit: "1",
    deviceId: config.deviceId,
    deviceGuid: config.deviceGuid,
    deviceName: config.deviceName,
    waitMs: String(waitMs),
    capabilities: workerCapabilities(config)
  });
  appendWorkerDiscovery(params, config);
  const body = await relayJson(config, `/worker/speech-requests?${params}`, {
    method: "GET",
    headers: relayHeaders(config),
    signal
  }, waitMs + timeoutMs);
  return proxyRequests(body);
}

function normalizeConfig(config: RabiLinkRelayRuntimeConfig): RabiLinkRelayRuntimeConfig {
  return {
    ...config,
    url: normalizeBaseUrl(config.url),
    token: config.token.trim(),
    deviceId: config.deviceId.trim(),
    deviceGuid: config.deviceGuid.trim(),
    deviceName: config.deviceName.trim(),
    rabiPcVersion: normalizeRabiPcVersion(config.rabiPcVersion) ?? undefined,
    claimWaitMs: Math.max(0, Math.min(60000, Number(config.claimWaitMs) || 0)),
    localWebguiUrl: normalizeBaseUrl(config.localWebguiUrl),
    peerUrls: [...new Set((config.peerUrls || []).map(normalizeBaseUrl).filter(Boolean))].slice(0, 8),
    localSpeechUrl: typeof config.localSpeechUrl === "function" ? config.localSpeechUrl : normalizeBaseUrl(config.localSpeechUrl)
  };
}

type ChannelWake = {
  pending: boolean;
  resume?: () => void;
  failed?: boolean;
  notified?: boolean;
  interruptBackoff?: () => void;
};

export class RabiLinkRelayRuntime {
  private currentConfig: RabiLinkRelayRuntimeConfig | null = null;
  private modelSettings: RabiLinkModelSettings = {};
  private publishModelCapabilities?: () => void;
  private signature = "";
  private generation = 0;
  private controller: AbortController | null = null;
  private runFlight: Promise<void> | null = null;
  private stopFlight: Promise<void> | null = null;
  private channelTimes?: RabiLinkRelayRuntimeStatus["channelTimes"];
  private runtimeStatus: RabiLinkRelayRuntimeStatus = {
    state: "disabled",
    message: "RabiLink Relay 全局连接已关闭。"
  };
  private readonly options: Required<RabiLinkRelayRuntimeOptions>;
  private readonly onStatus?: (status: RabiLinkRelayRuntimeStatus) => void;
  private readonly onEvent?: (eventType: string, data: Record<string, unknown>) => void;

  constructor(options: RabiLinkRelayRuntimeOptions = {}) {
    this.onStatus = options.onStatus;
    this.onEvent = options.onEvent;
    this.options = {
      localRequestTimeoutMs: Math.max(1, Number(options.localRequestTimeoutMs) || getTimeoutMs("backend.manager.rabiLinkRelayRuntime.DEFAULT_LOCAL_REQUEST_TIMEOUT_MS", DEFAULT_LOCAL_REQUEST_TIMEOUT_MS)),
      localRequestAttempts: Math.max(1, Math.min(5, Number(options.localRequestAttempts) || DEFAULT_LOCAL_REQUEST_ATTEMPTS)),
      localSpeechRequestTimeoutMs: Math.max(1, Number(options.localSpeechRequestTimeoutMs) || getTimeoutMs("backend.manager.rabiLinkRelayRuntime.DEFAULT_LOCAL_SPEECH_REQUEST_TIMEOUT_MS", DEFAULT_LOCAL_SPEECH_REQUEST_TIMEOUT_MS)),
      relayWriteTimeoutMs: Math.max(1, Number(options.relayWriteTimeoutMs) || getTimeoutMs("backend.manager.rabiLinkRelayRuntime.DEFAULT_RELAY_WRITE_TIMEOUT_MS", DEFAULT_RELAY_WRITE_TIMEOUT_MS)),
      relayWriteAttempts: Math.max(1, Math.min(5, Number(options.relayWriteAttempts) || DEFAULT_RELAY_WRITE_ATTEMPTS)),
      channelRetryDelayMs: Math.max(10, Math.min(
        MAX_CHANNEL_RETRY_DELAY_MS,
        Number(options.channelRetryDelayMs) || RETRY_DELAY_MS
      )),
      onStatus: options.onStatus ?? (() => undefined),
      onEvent: options.onEvent ?? (() => undefined)
    };
  }

  private setStatus(status: RabiLinkRelayRuntimeStatus): void {
    this.runtimeStatus = status;
    this.onStatus?.(this.status());
  }

  status(): RabiLinkRelayRuntimeStatus {
    const config = this.currentConfig;
    const times = this.channelTimes;
    return { ...this.runtimeStatus,
      ...(times ? { channelTimes: { webgui: { ...times.webgui }, speech: { ...times.speech } } } : {}),
      capabilities: config ? workerCapabilities(config).split(',').filter(Boolean) : [] };
  }

  sync(input: RabiLinkRelayRuntimeConfig): Promise<void> {
    const config = normalizeConfig(input);
    const { provideModelServices, modelScope, modelOverrides, modelCategoryScope, ...connection } = config;
    this.modelSettings = { provideModelServices, modelScope: rabiLinkModelScope(modelScope), modelOverrides, modelCategoryScope };
    const signature = JSON.stringify(connection);
    if (signature === this.signature) {
      if (this.currentConfig) {
        Object.assign(this.currentConfig, this.modelSettings);
        this.publishModelCapabilities?.();
      }
      return this.stopFlight?.then(() => undefined) ?? Promise.resolve();
    }
    this.signature = signature;
    if (this.stopFlight) {
      return this.stopFlight.then(async () => {
        if (this.signature === signature) await this.applyConfig(config);
      });
    }
    return this.applyConfig(config);
  }

  stop(): Promise<void> {
    this.signature = "";
    if (this.stopFlight) return this.stopFlight;
    const runFlight = this.stopLoop();
    const stopFlight = (async () => {
      await runFlight?.catch(() => {});
      this.setStatus({ state: "disabled", message: "RabiLink Relay 全局连接已关闭。" });
    })();
    const tracked = stopFlight.finally(() => {
      if (this.stopFlight === tracked) this.stopFlight = null;
    });
    this.stopFlight = tracked;
    return tracked;
  }

  private applyConfig(config: RabiLinkRelayRuntimeConfig): Promise<void> {
    const previousRun = this.stopLoop();
    const previousDone = previousRun?.catch(() => {}) ?? Promise.resolve();
    if (!config.enabled) {
      this.setStatus({ state: "disabled", message: "RabiLink Relay 全局连接已关闭。" });
      return previousDone;
    }
    if (!config.url || !config.token) {
      this.setStatus({ state: "incomplete", message: "开启 Relay 前需要填写服务器地址和应用 token。" });
      return previousDone;
    }
    if (!isLoopbackUrl(config.localWebguiUrl)) {
      this.setStatus({ state: "incomplete", message: "本机 Rabi WebGUI 地址必须使用 127.0.0.1、localhost 或 ::1。" });
      return previousDone;
    }


    Object.assign(config, this.modelSettings);
    this.currentConfig = config;
    const generation = this.generation;
    const controller = new AbortController();
    this.controller = controller;
    this.setStatus({ state: "connecting", message: "正在连接 RabiLink Relay..." });
    const runFlight = previousDone
      .then(() => {
        if (!this.active(generation, controller.signal)) return;
        return this.run(config, generation, controller.signal);
      });
    const tracked = runFlight.finally(() => {
      if (this.runFlight === tracked) this.runFlight = null;
    });
    this.runFlight = tracked;
    return previousDone;
  }

  private stopLoop(): Promise<void> | null {
    this.channelTimes = undefined;
    this.currentConfig = null;
    this.publishModelCapabilities = undefined;
    this.generation += 1;
    this.controller?.abort(new Error("RabiLink Relay runtime stopped."));
    this.controller = null;
    return this.runFlight;
  }

  private active(generation: number, signal: AbortSignal): boolean {
    return generation === this.generation && !signal.aborted;
  }

  private markOnline(speechEnabled: boolean): void {
    const now = new Date().toISOString();
    this.setStatus({
      state: "online",
      message: speechEnabled
        ? "RabiLink Relay 已连接，本机 WebGUI 与语音能力已在服务器上线。"
        : "RabiLink Relay 已连接，本机已在服务器上线。",
      lastConnectedAt: this.runtimeStatus.lastConnectedAt || now,
      lastSuccessAt: now
    });
  }

  private async drainChannel(
    signal: AbortSignal,
    canClaim: () => boolean,
    claim: (waitMs: number, signal: AbortSignal) => Promise<RelayProxyRequest[]>,
    wake: ChannelWake, times: ChannelTimes,
    proxy: (request: RelayProxyRequest, onFirstRetry?: () => void) => Promise<void>
  ): Promise<void> {
    // One local execution at a time. Only a completed read's immutable receipt
    // may overlap the next claim. Never detach it from this drain or generation.
    let pending: { id: string; done: Promise<void>; settled: boolean } | undefined;
    try {
      while (!signal.aborted && canClaim()) {
        if (pending?.settled) {
          await pending.done;
          pending = undefined;
        }
        wake.pending = false;
        wake.notified = false;
        times.claimStartedAt = Date.now();
        const requests = await claim(0, signal).catch(error => {
          if (!signal.aborted) times.claimFailedAt = Date.now();
          throw error;
        });
        if (requests.length) times.claimedAt = Date.now();
        else times.emptyAt = Date.now();
        if (requests.length === 0) {
          if (!pending) return;
          if (!wake.pending && !pending.settled) {
            await new Promise<void>(resolve => { wake.resume = resolve; });
            wake.resume = undefined;
          }
          if (!wake.pending) return;
          continue;
        }
        for (const request of requests) {
          const id = stringValue(request.id);
          if (pending && pending.id === id) {
            // A renewed lease must not execute the same read again.
            await pending.done;
            pending = undefined;
            continue;
          }
          if (pending || !id || request.method !== "GET" || request.nonReplayable || request.singleAttempt) {
            await proxy(request);
            continue;
          }
          let release!: () => void;
          const retrying = new Promise<void>(resolve => { release = resolve; });
          const done = proxy(request, release);
          if (await Promise.race([done.then(() => false), retrying.then(() => true)])) {
            const receipt = { id, done, settled: false };
            pending = receipt;
            const settle = () => { receipt.settled = true; wake.resume?.(); };
            void done.then(settle, () => { wake.failed = true; settle(); });
          }
        }
      }
    } catch (error) {
      // Waiting for an older receipt must not allow that receipt to clear a newer failure.
      wake.failed = true;
      throw error;
    } finally {
      wake.resume = undefined;
      await pending?.done;
    }
  }

  private async run(config: RabiLinkRelayRuntimeConfig, generation: number, signal: AbortSignal): Promise<void> {
    const webgui: ChannelTimes = {}, speech: ChannelTimes = {};
    this.channelTimes = { webgui, speech };
    let connection = new AbortController();
    const faults = new Map<"WebGUI" | "语音", string>();
    let relayReady = false;
    let speechAvailabilityEpoch = 0;
    let capabilityFlight: Promise<void> | null = null;
    let pendingSpeech = false;
    let publishedCapabilities = workerCapabilities(config);
    const webguiEvents = new Map<string, Promise<void>>();
    const canClaim = (): boolean => relayReady && this.active(generation, signal);
    const notify = (eventType: string, data: Record<string, unknown>): void => {
      try { this.onEvent?.(eventType, data); }
      catch { /* Relay ownership and proxy delivery do not depend on observers. */ }
    };
    const reportChannels = (): void => {
      if (!canClaim()) return;
      for (const [name, error] of [...faults].reverse()) {
        if (name === "语音" && !speechEndpointAvailable(config)) continue;
        const message = 'RabiLink ' + name + ' 事件处理失败：' + error;
        if (this.runtimeStatus.state !== "error" || this.runtimeStatus.message !== message) {
          this.setStatus({ state: "error", message, error, lastConnectedAt: this.runtimeStatus.lastConnectedAt,
            lastSuccessAt: this.runtimeStatus.lastSuccessAt });
        }
        return;
      }
      this.markOnline(asrAdvertisements.get(config)?.speechAvailable === true && allowsRabiLinkSpeechModelRequest(config, "/v1/capabilities"));
    };
    const startWebguiEvents = (): void => {
      if (signal.aborted) return;
      for (const streamPath of WEBGUI_EVENT_STREAM_PATHS) {
        if (webguiEvents.has(streamPath)) continue;
        const running = forwardLocalWebguiEvents(config, streamPath, signal, this.options,
          async eventType => {
            if (!this.active(generation, signal)) return;
            if (streamPath === '/api/events' && eventType === 'speech_model_management_changed'
              || streamPath === '/api/speech/events' && (eventType === 'ready' || eventType === 'capabilities_changed')) void refreshCapabilities().catch(() => {});
          }, () => {
            if (!this.active(generation, signal) || streamPath !== '/api/speech/events') return;
            speechAvailabilityEpoch++;
            asrAdvertisements.set(config, { available: false, speechAvailable: false, canStart: asrAdvertisements.get(config)?.canStart });
            publishCapabilities();
          })
          .finally(() => webguiEvents.delete(streamPath));
        webguiEvents.set(streamPath, running);
      }
    };
    const createChannel = (
      name: "WebGUI" | "语音",
      times: ChannelTimes,
      claim: (signal: AbortSignal) => Promise<RelayProxyRequest[]>,
      proxy: (request: RelayProxyRequest, onFirstRetry: (() => void) | undefined, onAcknowledged: () => void) => Promise<void>
    ) => {
      const wake: ChannelWake = { pending: false };
      let flight: Promise<void> | null = null;
      let failures = 0;
      const drain = (notified = false): void => {
        if (!canClaim()) return;
        if (flight) {
          // An availability event can arrive after the Relay took an empty snapshot.
          wake.pending = true;
          wake.resume?.();
          if (notified) {
            wake.notified = true;
            wake.interruptBackoff?.();
          }
          return;
        }
        const started = connection;
        const current = () => canClaim() && !started.signal.aborted;
        wake.failed = false;
        let retry = false;
        let lostClaim: Error | undefined;
        const acknowledge = () => {
          // A successful finish proves transport recovery even with a non-empty queue.
          if (current() && !wake.failed && faults.delete(name)) {
            failures = 0;
            reportChannels();
          }
        };
        const attempt: Promise<void> = this.drainChannel(
          signal, current,
          async (_waitMs, channelSignal) => {
            try { return await claim(channelSignal); }
            catch (error) {
              // Preserve the exact failure source if an outstanding receipt also rejects.
              if (error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError")) {
                lostClaim = new Error(runtimeErrorMessage(error), { cause: error });
                throw lostClaim;
              }
              throw error;
            }
          },
          wake, times, (request, onFirstRetry) => proxy(request, onFirstRetry, acknowledge)
        ).then(() => {
          if (!current()) return;
          failures = 0;
          faults.delete(name);
          reportChannels();
        }).catch(async error => {
          // A session reconnect does not settle a response already in flight.
          if (!this.active(generation, signal)) return;
          if (lostClaim && error === lostClaim && !current()) return;
          retry = true;
          failures++;
          faults.set(name, runtimeErrorMessage(error));
          reportChannels();
          const wait = Math.min(this.options.channelRetryDelayMs * failures, MAX_CHANNEL_RETRY_DELAY_MS);
          // Only a fresh notice on this queue may shorten transport backoff. Keep
          // a floor under bursts. A failed receipt or HTTP rejection waits in full.
          const floor = 1_000;
          if (!lostClaim || error !== lostClaim || wait <= floor) return delay(wait, signal);
          const interrupt = new AbortController();
          const allowWake = setTimeout(() => {
            wake.interruptBackoff = () => interrupt.abort();
            if (wake.notified) interrupt.abort();
          }, floor);
          try { await delay(wait, AbortSignal.any([signal, started.signal, interrupt.signal])); }
          finally { clearTimeout(allowWake); wake.interruptBackoff = undefined; }
        }).finally(() => {
          if (flight === attempt) flight = null;
          if (retry || wake.pending) drain();
        });
        flight = attempt;
      };
      return { drain, get flight() { return flight; } };
    };
    const web = createChannel("WebGUI", webgui,
      s => claimWebguiRequests(config, 0, s, this.options.relayWriteTimeoutMs),
      (request, retry, ack) => proxyWebguiRequest(config, request, this.options, signal, () => {
        if (!this.active(generation, signal) || this.currentConfig !== config) throw new Error('RELAY_CONNECTION_CHANGED');
      }, webgui, retry, ack));
    const voice = createChannel("语音", speech,
      s => claimSpeechRequests(config, 0, s, this.options.relayWriteTimeoutMs),
      (request, retry, ack) => proxySpeechRequest(config, request, this.options, signal, speech, retry, ack));
    const publishCapabilities = (): void => {
      if (!this.active(generation, signal)) return;
      const capabilities = workerCapabilities(config);
      if (publishedCapabilities === capabilities) return;
      publishedCapabilities = capabilities;
      this.onStatus?.(this.status());
      if (relayReady) { web.drain(); voice.drain(); }
    };
    this.publishModelCapabilities = publishCapabilities;
    // Manager/Speech own readiness. Coalesce their events; idle connections never poll business state.
    const refreshCapabilities = (): Promise<void> => {
      if (!this.active(generation, signal)) return Promise.resolve();
      pendingSpeech = true;
      if (capabilityFlight) return capabilityFlight;
      const flight = (async () => {
        while (this.active(generation, signal) && pendingSpeech) {
          pendingSpeech = false;
          const epoch = speechAvailabilityEpoch;
          const advertisement = await probeSpeechAdvertisement(config, signal);
          if (!this.active(generation, signal)) return;
          if (epoch === speechAvailabilityEpoch) asrAdvertisements.set(config, advertisement);
          publishCapabilities();
        }
      })();
      const tracked = flight.finally(() => { if (capabilityFlight === tracked) capabilityFlight = null; });
      capabilityFlight = tracked;
      return tracked;
    };
    await refreshCapabilities();
    if (!this.active(generation, signal)) return;
    try {
      while (this.active(generation, signal)) {
        try {
          await consumeRelayEvents(config, signal, (eventType, data) => {
            notify(eventType, data);
            if (eventType === "ready") {
              relayReady = true;
              if (connection.signal.aborted) connection = new AbortController();
              reportChannels();
              startWebguiEvents();
              web.drain();
              voice.drain();
            } else if (eventType === "webgui_available") {
              webgui.notificationAt = Date.now();
              web.drain(true);
            } else if (eventType === "speech_available") {
              speech.notificationAt = Date.now();
              voice.drain(true);
            }
          });
          if (this.active(generation, signal)) throw new Error("RabiLink Relay event stream closed.");
        } catch (error) {
          if (!this.active(generation, signal)) return;
          relayReady = false;
          connection.abort();
          if (config.accountTunnel) notify("relay_connection_lost", {});
          const message = runtimeErrorMessage(error);
          this.setStatus({
            state: "error",
            message: `RabiLink Relay 事件流连接失败：${message}`,
            lastConnectedAt: this.runtimeStatus.lastConnectedAt,
            lastSuccessAt: this.runtimeStatus.lastSuccessAt,
            error: message
          });
          await delay(RETRY_DELAY_MS, signal);
        }
      }
    } finally {
      await Promise.allSettled([
        ...(capabilityFlight ? [capabilityFlight] : []),
        ...webguiEvents.values(),
        ...(web.flight ? [web.flight] : []),
        ...(voice.flight ? [voice.flight] : [])
      ]);
    }
  }
}

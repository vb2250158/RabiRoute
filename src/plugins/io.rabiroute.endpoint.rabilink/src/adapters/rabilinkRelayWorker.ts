import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config, runtimeLayout, rolePathsForRoute } from "@rabiroute/host-api/config";
import { appendRoleChat, archiveRoleChatAttachment, wakeRoleChatOwner } from "@rabiroute/host-api/roleChatLedger";
import { readAgentSendReceipt } from "@rabiroute/host-api/manager/agentSendIdempotency";
import { isAgentThreadCapableAdapter } from "@rabiroute/host-api/shared/agentAdapterCapabilities";
import type { AgentSessionDestination } from "@rabiroute/host-api/shared/agentDeliveryTarget";
import { forwardMessage } from "@rabiroute/host-api/forwarding";
import { appendAdapterLog, type VoiceTranscriptEventRecord } from "@rabiroute/host-api/history";
import {
  appendRabiLinkConversationEntry,
  DEFAULT_RABILINK_CONVERSATION_SPLIT_AFTER_MS
} from "@rabiroute/host-api/rabilinkConversationLedger";
import { startDefaultRabiLinkConversationReviewer } from "@rabiroute/host-api/rabilinkConversationReviewer";
import {
  ingestWearableHealthObservation,
  type WearableHealthObservationInput
} from "@rabiroute/host-api/wearableHealth";
import {
  buildWearableHealthAlertRecord,
  wearableHealthAlertTemplateValues
} from "@rabiroute/host-api/wearableHealthAlertDelivery";
import {
  acceptWebhookPayload,
  nestedTextFromData,
  patchRelayStatus,
  stringPayloadField,
  type RabiLinkChatDeliveryStatus,
  type WebhookAdapterProfile,
  type WebhookPayload
} from "@rabiroute/host-api/adapters/webhookAdapter";
import { identityEndpointsForForward } from "@rabiroute/host-api/routing/identityContext";
import { claimMobileVoiceInput } from "@rabiroute/host-api/shared/mobileVoiceCall";
import { normalizeRabiLinkTaskInput } from './rabilinkTaskInput.js';

type RelayTask = Record<string, unknown>;
export type RabiLinkRelayTaskDisposition = "review_request" | "record_only" | "direct";

export function rabiLinkRelayTaskNeedsReviewWake(disposition: RabiLinkRelayTaskDisposition): boolean {
  return disposition !== "direct";
}

export type RabiLinkRelayWorkerLease = {
  workerKey: string;
  release(): Promise<void>;
};

type RelayWorkerStatusPatch = Parameters<typeof patchRelayStatus>[1];
type RelayWorkerLogEntry = Parameters<typeof appendAdapterLog>[1];
type RelayClaimScope = { routeId: string; legacyRouteIds: string[]; chatOnly: boolean };

type RabiLinkRelayWorkerDependencies = {
  consumeEvents(signal: AbortSignal, onEvent: (eventType: string) => void, scope?: RelayClaimScope): Promise<void>;
  claimTask(signal: AbortSignal, scope?: RelayClaimScope): Promise<RelayTask | null>;
  handleTask(profile: WebhookAdapterProfile, webhookPath: string, task: RelayTask, signal: AbortSignal): Promise<void>;
  delay(ms: number, signal: AbortSignal): Promise<void>;
  patchStatus(profile: WebhookAdapterProfile, patch: RelayWorkerStatusPatch): void;
  appendLog(adapterType: WebhookAdapterProfile["type"], entry: RelayWorkerLogEntry): void;
  startReviewer(): void;
};

type RelayWorkerState = {
  workerKey: string;
  profile: WebhookAdapterProfile;
  webhookPath: string;
  claimScope?: RelayClaimScope;
  controller: AbortController;
  leases: Set<symbol>;
  dependencies: RabiLinkRelayWorkerDependencies;
  loopPromise: Promise<void>;
  drainPromise: Promise<void> | null;
  stoppingPromise: Promise<void> | null;
};

const runningRelayWorkers = new Map<string, RelayWorkerState>();
// Package revisions share admission evidence in the same Gateway process.
const acceptedTasksKey = Symbol.for("rabi.rabilink.accepted-relay-tasks.v1");
const relayGlobals = globalThis as unknown as Record<symbol, Set<string>>;
const acceptedRelayTasks = relayGlobals[acceptedTasksKey] ??= new Set<string>();
const acceptedChatStatusKey = Symbol.for("rabi.rabilink.accepted-chat-status.v1");
const chatStatusGlobals = globalThis as unknown as Record<symbol, Map<string, RabiLinkChatDeliveryStatus>>;
const acceptedChatStatus = chatStatusGlobals[acceptedChatStatusKey] ??= new Map();
const pendingReceiptGlobals = globalThis as unknown as Record<symbol, Map<string, string>>;
const pendingChatReceipts = pendingReceiptGlobals[Symbol.for("rabi.rabilink.pending-chat-receipts.v1")] ??= new Map();
const MAX_ACCEPTED_RELAY_TASKS = 2048;
const RELAY_WRITE_ATTEMPTS = 4;
const RELAY_WRITE_TIMEOUT_MS = 5000;

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const error = new Error("RabiLink Relay worker stopped.");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError(signal);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms));
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      reject(abortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function normalizedRelayBaseUrl(): string {
  return config.rabiLinkRelayUrl.trim().replace(/\/+$/, "");
}

function relayHeaders(hasBody = false): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RabiLink-Token": config.rabiLinkRelayAppToken,
    "User-Agent": "RabiRoute/1.0"
  };
  if (hasBody) {
    headers["Content-Type"] = "application/json";
  }
  return headers;
}

function relayWorkerIdentityPayload(): Record<string, string> {
  return {
    deviceId: config.rabiLinkRelayDeviceId,
    deviceGuid: config.rabiLinkRelayDeviceGuid
  };
}

async function fetchRelayJson(
  pathname: string,
  init: RequestInit = {},
  fallbackPathname?: string,
  relayBaseUrl = "",
  timeoutMs = 0
): Promise<Record<string, unknown>> {
  const baseUrl = relayBaseUrl.trim().replace(/\/+$/, "") || normalizedRelayBaseUrl();
  const controller = timeoutMs > 0 ? new AbortController() : null;
  const upstreamSignal = init.signal;
  const abortFromUpstream = () => controller?.abort(upstreamSignal?.reason);
  if (controller && upstreamSignal) {
    if (upstreamSignal.aborted) abortFromUpstream();
    else upstreamSignal.addEventListener("abort", abortFromUpstream, { once: true });
  }
  const timer = controller
    ? setTimeout(() => controller.abort(new Error(`RabiLink Relay request timed out after ${timeoutMs} ms.`)), timeoutMs)
    : null;
  try {
    const response = await fetch(`${baseUrl}${pathname}`, {
      ...init,
      signal: controller?.signal || upstreamSignal
    });
    if (response.status === 404 && fallbackPathname) {
      await response.body?.cancel().catch(() => {});
      return fetchRelayJson(fallbackPathname, init, undefined, baseUrl, timeoutMs);
    }
    const text = await response.text();
    const body = text.trim() ? JSON.parse(text) as Record<string, unknown> : {};
    if (!response.ok) {
      throw Object.assign(new Error(String(body.message || body.error || `${response.status} ${response.statusText}`)), { statusCode: response.status });
    }
    return body;
  } finally {
    if (timer) clearTimeout(timer);
    upstreamSignal?.removeEventListener("abort", abortFromUpstream);
  }
}

async function consumeRelayEvents(signal: AbortSignal, onEvent: (eventType: string) => void, scope?: RelayClaimScope): Promise<void> {
  const params = new URLSearchParams({
    deviceId: config.rabiLinkRelayDeviceId,
    deviceGuid: config.rabiLinkRelayDeviceGuid,
    deviceName: hostname(),
    capabilities: "tasks"
  });
  if (scope) params.set("subscription", "route-tasks");
  const response = await fetch(`${normalizedRelayBaseUrl()}/api/rabilink/events?${params}`, {
    method: "GET",
    headers: { ...relayHeaders(), accept: "text/event-stream" },
    signal
  });
  if (!response.ok || !response.body) {
    throw new Error(`RabiLink Relay event stream failed: ${response.status} ${response.statusText}`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let eventType = "message";
  while (true) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    while (true) {
      const newline = buffer.indexOf("\n");
      if (newline < 0) break;
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      if (!line) {
        onEvent(eventType);
        eventType = "message";
      } else if (line.startsWith("event:")) {
        eventType = line.slice(6).trim() || "message";
      }
    }
  }
}

async function fetchRelayJsonReliably(
  pathname: string,
  init: RequestInit,
  relayBaseUrl = "",
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const requestSignal = signal ?? init.signal ?? undefined;
  let lastError: unknown;
  for (let attempt = 1; attempt <= RELAY_WRITE_ATTEMPTS; attempt += 1) {
    throwIfAborted(requestSignal ?? new AbortController().signal);
    try {
      return await fetchRelayJson(pathname, { ...init, signal: requestSignal }, undefined, relayBaseUrl, getTimeoutMs("backend.adapters.rabilinkRelayWorker.RELAY_WRITE_TIMEOUT_MS", RELAY_WRITE_TIMEOUT_MS));
    } catch (error) {
      lastError = error;
      if (requestSignal?.aborted) throw abortError(requestSignal);
      if (attempt < RELAY_WRITE_ATTEMPTS) await sleep(150 * attempt, requestSignal);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError || "RabiLink Relay request failed."));
}

function rememberAcceptedRelayTask(taskKey: string): void {
  acceptedRelayTasks.delete(taskKey);
  acceptedRelayTasks.add(taskKey);
  while (acceptedRelayTasks.size > MAX_ACCEPTED_RELAY_TASKS) {
    const oldest = acceptedRelayTasks.values().next().value;
    if (typeof oldest !== "string") break;
    acceptedRelayTasks.delete(oldest);
    acceptedChatStatus.delete(oldest);
    pendingChatReceipts.delete(oldest);
  }
}

function taskFromClaimResponse(body: Record<string, unknown>): RelayTask | null {
  if (body.task && typeof body.task === "object" && !Array.isArray(body.task)) {
    return body.task as RelayTask;
  }
  if (body.data && typeof body.data === "object" && !Array.isArray(body.data)) {
    const data = body.data as Record<string, unknown>;
    if (data.task && typeof data.task === "object" && !Array.isArray(data.task)) {
      return data.task as RelayTask;
    }
    if (Array.isArray(data.tasks) && data.tasks[0] && typeof data.tasks[0] === "object") {
      return data.tasks[0] as RelayTask;
    }
  }
  if (Array.isArray(body.tasks) && body.tasks[0] && typeof body.tasks[0] === "object") {
    return body.tasks[0] as RelayTask;
  }
  return null;
}

function relayTaskId(task: RelayTask): string {
  return stringPayloadField(task.id) || stringPayloadField(task.taskId);
}

function relayTaskText(task: RelayTask): string {
  return stringPayloadField(task.text)
    || stringPayloadField(task.normalizedText)
    || stringPayloadField(task.message)
    || stringPayloadField(task.content)
    || stringPayloadField(task.query)
    || stringPayloadField(task.prompt)
    || nestedTextFromData(task.data);
}

export function rabiLinkRelayPayloadFromTask(task: Record<string, unknown>, taskId: string): WebhookPayload {
  const sender = stringPayloadField(task.sender) || relayTaskSender(task) || "RabiLink device";
  const sourceDeviceId = stringPayloadField(task.sourceDeviceId) || stringPayloadField(task.deviceId);
  return {
    type: "rabilink",
    id: taskId,
    // Live inputs keep their stable source id through AgentPacket and the formal
    // send API, including when a Relay acceptance response was lost.
    messageId: String(task.clientMessageId || "").startsWith("rabi-call-v1.") ? String(task.clientMessageId) : taskId,
    sender,
    source: sender,
    context: stringPayloadField(task.context),
    sessionId: stringPayloadField(task.conversationId) || stringPayloadField(task.sessionId),
    routeProfileId: stringPayloadField(task.routeProfileId),
    // The authenticated Relay worker owns this key. A device payload cannot choose another account's namespace or ID.
    identityNamespace: sourceDeviceId ? "relay:rabilink" : undefined,
    senderStableId: sourceDeviceId,
    configurationRequested: task.configurationRequested === true,
    text: relayTaskText(task),
    data: task,
    sourceDeviceId,
    sourceDeviceName: stringPayloadField(task.sourceDeviceName) || stringPayloadField(task.deviceName) || "RabiLink device",
    sourceDeviceKind: stringPayloadField(task.sourceDeviceKind),
    sourceHostId: stringPayloadField(task.sourceHostId),
    sourceHostName: stringPayloadField(task.sourceHostName),
    voiceprintId: stringPayloadField(task.voiceprintId),
    segments: Array.isArray(task.segments) ? task.segments : undefined,
    transport: stringPayloadField(task.transport)
  };
}

type RelayAttachment = Record<string, unknown>;

async function materializeRelayAttachments(task: RelayTask, taskId: string, signal: AbortSignal): Promise<RelayAttachment[]> {
  throwIfAborted(signal);
  const input = Array.isArray(task.attachments) ? task.attachments.slice(0, 8) as RelayAttachment[] : [];
  if (!input.length) return [];
  const directory = path.join(config.memoryDataDir, "rabilink-media", taskId.replace(/[^a-zA-Z0-9._-]+/g, "_"));
  fs.mkdirSync(directory, { recursive: true });
  const output: RelayAttachment[] = [];
  for (const item of input) {
    throwIfAborted(signal);
    const downloadPath = stringPayloadField(item.downloadPath);
    const fileName = path.basename(stringPayloadField(item.fileName) || `${stringPayloadField(item.id) || randomUUID()}.bin`).replace(/[^a-zA-Z0-9._-]+/g, "_");
    if (!downloadPath.startsWith("/api/rabilink/devices/media/")) continue;
    const response = await fetch(`${normalizedRelayBaseUrl()}${downloadPath}`, { headers: relayHeaders(), signal });
    if (!response.ok) throw new Error(`RabiLink media download failed: ${response.status} ${response.statusText}`);
    const localPath = path.join(directory, fileName);
    const data = Buffer.from(await response.arrayBuffer());
    throwIfAborted(signal);
    fs.writeFileSync(localPath, data);
    output.push({ ...item, fileName, localPath, downloadPath: undefined });
  }
  return output;
}

async function finishRelayTask(taskId: string, body: Record<string, unknown>): Promise<void> {
  // Once a task has a result, bounded finish writes keep their own timeouts.
  // Stopping the subscription must still allow that result to reach Relay.
  await fetchRelayJsonReliably(`/worker/tasks/${encodeURIComponent(taskId)}/finish`, {
    method: "POST",
    headers: relayHeaders(true),
    body: JSON.stringify({ ...body, ...relayWorkerIdentityPayload() })
  });
}

async function chatReceiptWasReceived(receiptId: string, signal: AbortSignal): Promise<boolean> {
  const manager = process.env.GATEWAY_MANAGER_URL;
  if (!manager || !/^agent-[a-f0-9]{64}$/.test(receiptId)) return false;
  try {
    const recordPath = `/api/agent/deliveries/${receiptId}`;
    const request = { signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]), redirect: "error" as const };
    const response = await fetch(new URL(recordPath, manager), request);
    if (!response.ok) return false;
    let { data } = await response.json();
    if (data?.deliveryId === receiptId && data.state === "awaiting_confirmation") {
      const reconciled = await fetch(new URL(`${recordPath}/reconcile`, manager), {
        ...request, method: "POST", headers: { "content-type": "application/json" }, body: "{}"
      });
      if (!reconciled.ok) return false;
      ({ data } = await reconciled.json());
    }
    return data?.deliveryId === receiptId && data.state === "received" &&
      data.receipt?.deliveryId === receiptId && data.receipt.accepted === true;
  } catch {
    signal.throwIfAborted();
    return false;
  }
}

async function reportRelayHostReceived(taskId: string, signal: AbortSignal): Promise<void> {
  await fetchRelayJson(`/worker/tasks/${encodeURIComponent(taskId)}/host-received`, {
    method: "POST", headers: relayHeaders(true), signal, body: JSON.stringify(relayWorkerIdentityPayload())
  }, undefined, normalizedRelayBaseUrl(), RELAY_WRITE_TIMEOUT_MS);
}

function relayTaskField(task: RelayTask, key: string): string {
  return stringPayloadField(task[key]);
}

function relayTaskBoolean(task: RelayTask, key: string): boolean {
  return task[key] === true || String(task[key] || "").trim().toLowerCase() === "true";
}

function relayTaskProactivityPreference(task: RelayTask): "agent_decides" | "quiet" | "balanced" | "proactive" | undefined {
  const value = relayTaskField(task, "proactivityPreference");
  return value === "agent_decides" || value === "quiet" || value === "balanced" || value === "proactive"
    ? value
    : undefined;
}

function relayTaskNumber(task: RelayTask, key: string): number | undefined {
  const value = Number(task[key]);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function relayTaskRecordedAt(task: RelayTask): string {
  const capturedAt = relayTaskNumber(task, "capturedAt");
  if (!capturedAt) return new Date().toISOString();
  const milliseconds = capturedAt < 10_000_000_000 ? capturedAt * 1000 : capturedAt;
  const date = new Date(milliseconds);
  return Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString();
}

function relayTaskSender(task: RelayTask): string {
  const source = task.source;
  if (source && typeof source === "object" && !Array.isArray(source)) {
    return stringPayloadField((source as Record<string, unknown>).sender);
  }
  return "";
}

function isConversationReviewRequest(task: RelayTask): boolean {
  return relayTaskBoolean(task, "reviewRequested") || relayTaskField(task, "type") === "rabilink.review_request";
}

function isRecordOnlyObservation(task: RelayTask): boolean {
  return relayTaskField(task, "deliveryMode") === "observe" || relayTaskField(task, "type") === "rabilink.observation";
}

function wearableHealthObservationFromTask(task: RelayTask): WearableHealthObservationInput | null {
  const health = task.health;
  if (!health || typeof health !== "object" || Array.isArray(health)) return null;
  const value = health as Record<string, unknown>;
  if (!Array.isArray(value.samples) || value.samples.length === 0) return null;
  return {
    eventId: relayTaskField(task, "clientMessageId") || relayTaskField(task, "id"),
    capturedAt: relayTaskNumber(task, "capturedAt"),
    source: "rabilink-wearable",
    sourceDeviceId: relayTaskField(task, "sourceDeviceId"),
    sourceDeviceName: relayTaskField(task, "sourceDeviceName"),
    sourceDeviceKind: relayTaskField(task, "sourceDeviceKind") || "wearable",
    transport: relayTaskField(task, "transport") || "rabilink",
    policy: value.policy,
    samples: value.samples
  };
}

export type WearableHealthRelayTaskOptions = {
  enabled?: boolean;
  memoryDataDir?: string;
  agentRoleId?: string;
  managerPort?: string | number;
  forward?: typeof forwardMessage;
  appendLog?: typeof appendAdapterLog;
};

export function handleWearableHealthRelayTask(
  task: RelayTask,
  taskId: string,
  options: WearableHealthRelayTaskOptions = {}
): boolean {
  const observation = wearableHealthObservationFromTask(task);
  if (!observation) return false;
  const processingPolicy = relayTaskField(task, "processingPolicy");
  if (processingPolicy !== "transcribe" && processingPolicy !== "agent") {
    throw new Error("Wearable observation processing policy missing or unsupported; deferred.");
  }
  const enabled = options.enabled ?? config.messageEndpointTypes.includes("wearable");
  const appendLog = options.appendLog ?? appendAdapterLog;
  if (!enabled) {
    appendLog("wearable", {
      level: "warning",
      event: "health_observation_ignored",
      message: "Structured wearable health observation was ignored because the wearable message adapter is disabled.",
      data: { taskId, sourceDeviceId: relayTaskField(task, "sourceDeviceId") }
    });
    return true;
  }
  const memoryDataDir = options.memoryDataDir ?? config.memoryDataDir;
  const agentRoleId = options.agentRoleId ?? config.agentRoleId;
  const managerPort = options.managerPort ?? process.env.GATEWAY_MANAGER_PORT;
  if (!managerPort) throw new Error("GATEWAY_MANAGER_PORT was not supplied by the owning RabiRoute Manager.");
  const deliver = options.forward ?? forwardMessage;
  const result = ingestWearableHealthObservation(memoryDataDir, observation);
  for (const alert of processingPolicy === "agent" ? result.alerts : []) {
    const record = buildWearableHealthAlertRecord(alert, {
      agentRoleId,
      managerPort,
      sourceDeviceId: relayTaskField(task, "sourceDeviceId"),
      sourceDeviceName: relayTaskField(task, "sourceDeviceName"),
      sourceDeviceKind: relayTaskField(task, "sourceDeviceKind") || "wearable",
      transport: relayTaskField(task, "transport") || "rabilink"
    });
    deliver("wearable_health_alert", record, wearableHealthAlertTemplateValues(alert));
  }
  appendLog("wearable", {
    event: "health_observation_recorded",
    message: `Recorded ${result.accepted.length} wearable health samples; ${result.deduplicated.length} deduplicated; ${result.alerts.length} alerts.`,
    data: {
      taskId,
      eventId: result.eventId,
      sourceDeviceId: relayTaskField(task, "sourceDeviceId"),
      acceptedCount: result.accepted.length,
      deduplicatedCount: result.deduplicated.length,
      alertCount: result.alerts.length
    }
  });
  return true;
}

export function rabiLinkRelayTaskDisposition(task: RelayTask): RabiLinkRelayTaskDisposition {
  if (isConversationReviewRequest(task)) return "review_request";
  if (isRecordOnlyObservation(task)) return "record_only";
  return "direct";
}

function conversationSplitAfterMs(): number {
  const hours = Number(config.routeVariables.rabilinkConversationSplitAfterHours);
  return Number.isFinite(hours) && hours > 0
    ? Math.max(60 * 1000, hours * 60 * 60 * 1000)
    : DEFAULT_RABILINK_CONVERSATION_SPLIT_AFTER_MS;
}

export async function publishRabiLinkRelayMessage(
  text: string,
  options: {
    source?: string;
    taskId?: string;
    deliveryId?: string;
    proactive?: boolean;
    final?: boolean;
    metadata?: Record<string, unknown>;
    attachments?: Array<Record<string, unknown>>;
    targetDeviceIds?: string[];
    targetDeviceKinds?: string[];
    presentation?: Array<"text" | "tts" | "notification" | "haptic">;
    priority?: "quiet" | "normal" | "urgent";
    relay?: {
      enabled?: boolean;
      url?: string;
      token?: string;
      deviceId?: string;
      deviceGuid?: string;
    };
  } = {}
): Promise<Record<string, unknown>> {
  const value = text.trim();
  if (!value && !options.attachments?.length) throw new Error("RabiLink outbound message text and attachments are empty.");
  const relayUrl = options.relay?.url?.trim().replace(/\/+$/, "") || normalizedRelayBaseUrl();
  const relayToken = options.relay?.token?.trim() || config.rabiLinkRelayAppToken.trim();
  const relayEnabled = options.relay
    ? options.relay.enabled !== false && Boolean(relayUrl && relayToken)
    : config.rabiLinkRelayEnabled && Boolean(relayUrl && relayToken);
  if (!relayEnabled) {
    throw new Error("RabiLink Relay is not configured for outbound delivery.");
  }
  const deliveryId = options.deliveryId?.trim() || randomUUID();
  return fetchRelayJsonReliably("/worker/messages", {
    method: "POST",
    headers: {
      "X-RabiLink-Token": relayToken,
      "User-Agent": "RabiRoute/1.0",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      text: value,
      source: options.source?.trim() || "RabiRoute active intelligence",
      taskId: options.taskId?.trim() || "",
      deliveryId,
      proactive: options.proactive !== false,
      final: options.final !== false,
      metadata: options.metadata || {},
      routeProfileId: String(options.metadata?.routeProfileId || ""),
      attachments: options.attachments || [],
      targetDeviceIds: options.targetDeviceIds || [],
      targetDeviceKinds: options.targetDeviceKinds || [],
      presentation: options.presentation || [],
      priority: options.priority || "normal",
      deviceId: options.relay?.deviceId?.trim() || config.rabiLinkRelayDeviceId,
      deviceGuid: options.relay?.deviceGuid?.trim() || config.rabiLinkRelayDeviceGuid
    })
  }, relayUrl);
}

export async function uploadRabiLinkRelayAttachment(
  filePath: string,
  contentType: string,
  fileName: string,
  relay: { url?: string; token?: string } = {}
): Promise<Record<string, unknown>> {
  const relayUrl = relay.url?.trim().replace(/\/+$/, "") || normalizedRelayBaseUrl();
  const relayToken = relay.token?.trim() || config.rabiLinkRelayAppToken.trim();
  const data = fs.readFileSync(filePath);
  if (data.length > 64 * 1024 * 1024) throw new Error("RabiLink attachment exceeds 64 MiB.");
  const response = await fetch(`${relayUrl}/api/rabilink/devices/media?fileName=${encodeURIComponent(fileName)}`, {
    method: "POST",
    headers: { "X-RabiLink-Token": relayToken, "Content-Type": contentType || "application/octet-stream" },
    body: data
  });
  const body = await response.json() as Record<string, unknown>;
  if (!response.ok) throw new Error(String(body.message || `RabiLink attachment upload failed: ${response.status}`));
  return body.attachment as Record<string, unknown>;
}

function resolveQuestionAnswer(deliveryId: string, task: RelayTask): { target: AgentSessionDestination; text: string } {
  const receipt = readAgentSendReceipt(runtimeLayout.stateRoot, deliveryId);
  const question = (receipt?.audit as { mobileQuestion?: unknown } | undefined)?.mobileQuestion as {
    sender: { agentType: string; sessionId: string };
    routeId: string;
    target: { targetDeviceIds: string[] };
    text: string;
    options: Array<{ id: string; label: string }>;
  } | undefined;
  const optionId = relayTaskField(task, "questionOptionId");
  const answer = relayTaskText(task);
  const skipped = task.questionSkipped === true;
  if (!question || receipt?.state === "reserved" || !isAgentThreadCapableAdapter(question.sender.agentType)
    || task.routeProfileId !== question.routeId || task.sourceDeviceId !== question.target.targetDeviceIds[0]
    || !answer || answer.length > 2000
    || (optionId && (skipped || !question.options.some(option => option.id === optionId && option.label === answer)))) {
    throw new Error("The answer does not match a RabiLink question sent by this PC.");
  }
  return {
    target: {
      kind: "session", agentTargetId: `local:${question.sender.agentType}`, agentAdapter: question.sender.agentType,
      sessionId: question.sender.sessionId, sessionName: question.sender.sessionId, workspace: ""
    },
    text: `Agent 提问：\n${question.text}\n\n${skipped ? "用户跳过了此问题。" : `用户回答：\n${answer}`}`
  };
}

async function handleRelayTask(profile: WebhookAdapterProfile, webhookPath: string, task: RelayTask, signal: AbortSignal): Promise<void> {
  const pendingReceipt = relayTaskField(task, "chatReceiptId");
  if (pendingReceipt) {
    const delivered = await chatReceiptWasReceived(pendingReceipt, signal);
    const id = relayTaskField(task, "id");
    await finishRelayTask(id, delivered
      ? { status: "done", chatDeliveryStatus: "delivered" }
      : { status: "done", chatReceiptId: pendingReceipt, chatDeliveryStatus: relayTaskField(task, "chatDeliveryStatus") });
    return;
  }
  throwIfAborted(signal);
  const taskId = relayTaskId(task);
  if (!taskId) {
    throw new Error("Relay task has no id.");
  }
  const taskKey = JSON.stringify([normalizedRelayBaseUrl(), config.rabiLinkRelayDeviceId, config.rabiLinkRelayDeviceGuid, taskId]);
  const questionDeliveryId = relayTaskField(task, "questionDeliveryId");
  let questionAnswer: ReturnType<typeof resolveQuestionAnswer> | undefined;
  try {
    task = normalizeRabiLinkTaskInput(task);
    if (task.ingressPath === "/api/rabilink/devices/question-answer") {
      if (!questionDeliveryId) throw new Error("The Relay question receipt is absent.");
      questionAnswer = resolveQuestionAnswer(questionDeliveryId, task);
    }
  }
  catch (error) {
    await finishRelayTask(taskId, { ok: false, status: 'done', accepted: false, error: error instanceof Error ? error.message : 'Invalid RabiLink input' });
    return;
  }
  if (!acceptedRelayTasks.has(taskKey)) {
    // Validate before any forwarding. Older Relay servers preserve clientMessageId
    // but do not understand live-call deadlines; the PC is the final authority.
    if (String(task.clientMessageId || "").startsWith("rabi-call-v1.")) {
      try {
        claimMobileVoiceInput(path.join(config.memoryDataDir, "rabilink-live-inputs"), task, config.rabiLinkRelayDeviceId);
      } catch (error) {
        // Non-replayable live input: a crash after claiming is uncertain, never
        // grounds for a second Agent turn. The retained audio remains recoverable.
        await finishRelayTask(taskId, { ok: false, status: "done", accepted: false, error: error instanceof Error ? error.message : "Live input rejected" });
        return;
      }
    }
    if (handleWearableHealthRelayTask(task, taskId)) {
      rememberAcceptedRelayTask(taskKey);
      await finishRelayTask(taskId, {
        ok: true,
        status: "done",
        accepted: true
      });
      return;
    }
    const attachments = await materializeRelayAttachments(task, taskId, signal);
    if (attachments.length) task.attachments = attachments;
    throwIfAborted(signal);
    const text = relayTaskText(task);
    const clientMessageId = relayTaskField(task, "clientMessageId");
    const disposition = rabiLinkRelayTaskDisposition(task);
    const reviewRequested = disposition === "review_request";
    const recordOnly = disposition === "record_only";
    const preferenceObservation = relayTaskField(task, "type") === "rabilink.preference";
    const entryId = reviewRequested
      ? `rabilink-control:${clientMessageId || taskId}`
      : `rabilink-user:${clientMessageId || taskId}`;
    let acceptedRecord: VoiceTranscriptEventRecord | undefined;
    let chatDeliveryStatus: RabiLinkChatDeliveryStatus | undefined;
    let pendingReceiptId: string | undefined;
    let hostReceipt: Promise<unknown> | undefined;
    if (!reviewRequested) {
      const payload = rabiLinkRelayPayloadFromTask(task, taskId);
      const mobileChat = disposition === "direct" && (task.ingressPath === "/api/rabilink/devices/input" || Boolean(questionAnswer))
        && task.deliveryMode === "direct"
        && (task.type === "rabilink.message" || task.type === "rabilink.configuration_request")
        && Boolean(payload.routeProfileId);
      const roleChat = mobileChat && !questionAnswer && task.type === "rabilink.message"
        && relayTaskField(task, "sourceDeviceKind") === "phone" && !clientMessageId.startsWith("rabi-call-v1.");
      if (roleChat) {
        const routeId = String(payload.routeProfileId).toLowerCase();
        const route = config.routeProfiles.find(candidate => candidate.id.toLowerCase() === routeId && candidate.enabled !== false);
        if (route && !route.agentRoleDeviceId) {
          const { roleDir, roleId } = rolePathsForRoute(route);
          if (roleDir && roleId) {
            const media = await Promise.all(attachments.map(item => archiveRoleChatAttachment(roleDir, roleId, String(item.localPath), {
              kind: item.kind === "image" ? "image" : item.kind === "audio" ? "voice" : "file",
              name: String(item.fileName || item.name || "attachment"),
              size: Number(item.size) || undefined
            })));
            const recorded = new Date(relayTaskRecordedAt(task)).getTime();
            const id = `phone-${taskId}`;
            const { inserted } = appendRoleChat(roleDir, { id, time: Number.isFinite(recorded) ? recorded : Date.now(),
              direction: "user", text, attachments: media, clientMessageId: clientMessageId || undefined });
            if (inserted) void wakeRoleChatOwner(roleId, id).catch(error => {
              appendAdapterLog(profile.type, { level: "warning", event: "role_chat_wake_unavailable",
                message: error instanceof Error ? error.message : String(error) });
            });
          }
        }
      }
      if (questionAnswer) payload.text = questionAnswer.text;
      try {
        acceptedRecord = await acceptWebhookPayload(
          profile,
          webhookPath,
          payload,
          Buffer.byteLength(JSON.stringify(payload)),
          { forward: !recordOnly, recordFirst: false, trustedSenderIdentity: true, builtinRabiLinkChat: mobileChat, rabiLinkAnswerTarget: questionAnswer?.target, signal,
            ...(mobileChat && !questionAnswer && task.type === "rabilink.message" &&
              relayTaskField(task, "sourceDeviceKind") === "phone" && clientMessageId && !clientMessageId.startsWith("rabi-call-v1.") && {
              onRabiLinkChatStatus: (status: RabiLinkChatDeliveryStatus, receiptId?: string) => {
                chatDeliveryStatus = status;
                pendingReceiptId = receiptId;
                if (status === "host_received") {
                  hostReceipt = reportRelayHostReceived(taskId, signal).catch(() => undefined);
                }
              }
            }) }
        );
      } catch (error) {
        if (questionAnswer) {
          await finishRelayTask(taskId, { ok: false, status: "done", accepted: false,
            error: error instanceof Error ? error.message : "The Agent could not receive the answer." });
          return;
        }
        if (chatDeliveryStatus !== "host_received") throw error;
        chatDeliveryStatus = "delivery_unconfirmed";
        // The phone already owns an ingress receipt. Settle that same task without redoing delivery.
        appendAdapterLog(profile.type, {
          level: "warning",
          event: "relay_chat_delivery_unconfirmed",
          message: error instanceof Error ? error.message : String(error),
          data: { taskId }
        });
      }
    }
    appendRabiLinkConversationEntry(config.memoryDataDir, {
      entryId,
      recordedAt: relayTaskRecordedAt(task),
      direction: reviewRequested ? "control" : "user_to_agent",
      kind: reviewRequested ? "review_request" : preferenceObservation ? "preference" : "voice_transcript",
      text,
      source: relayTaskField(task, "type") || "rabilink",
      sender: relayTaskField(task, "sender") || relayTaskSender(task) || "RabiLink device",
      messageId: clientMessageId || taskId,
      taskId,
      sessionId: relayTaskField(task, "sessionId"),
      sourceDeviceId: relayTaskField(task, "sourceDeviceId"),
      sourceDeviceName: relayTaskField(task, "sourceDeviceName") || "RabiLink device",
      sourceDeviceKind: relayTaskField(task, "sourceDeviceKind"),
      channelType: relayTaskField(task, "channelType"),
      transport: relayTaskField(task, "transport"),
      proactivityPreference: relayTaskProactivityPreference(task),
      preferenceKind: relayTaskField(task, "preferenceKind"),
      preferenceValue: relayTaskField(task, "preferenceValue"),
      explicitPreference: relayTaskBoolean(task, "explicitPreference"),
      routeProfileId: relayTaskField(task, "routeProfileId"),
      sequence: relayTaskNumber(task, "sequence"),
      capturedAt: relayTaskNumber(task, "capturedAt"),
      requiresReview: !reviewRequested && recordOnly,
      reviewRequested,
      identityEndpoints: acceptedRecord
        ? identityEndpointsForForward(profile.routeKind, acceptedRecord, { routeProfileId: acceptedRecord.routeProfileId })
        : undefined,
      attachments
    }, { splitAfterMs: conversationSplitAfterMs() });
    if (chatDeliveryStatus) acceptedChatStatus.set(taskKey, chatDeliveryStatus);
    if (pendingReceiptId) pendingChatReceipts.set(taskKey, pendingReceiptId);
    rememberAcceptedRelayTask(taskKey);
    await hostReceipt;
    if (rabiLinkRelayTaskNeedsReviewWake(disposition)) {
      startDefaultRabiLinkConversationReviewer()?.wake();
    }
    appendAdapterLog(profile.type, {
      event: "relay_task_claimed",
      message: text.slice(0, 500),
      data: {
        taskId,
        relayUrl: normalizedRelayBaseUrl(),
        deliveryMode: disposition
      }
    });
  } else {
    appendAdapterLog(profile.type, {
      event: "relay_task_finish_retried",
      message: "Relay task was already accepted locally; retrying only its remote completion acknowledgement.",
      data: { taskId, relayUrl: normalizedRelayBaseUrl() }
    });
  }
  await finishRelayTask(taskId, {
    ok: true,
    status: "done",
    accepted: true,
    ...(acceptedChatStatus.has(taskKey) && { chatDeliveryStatus: acceptedChatStatus.get(taskKey) }),
    ...(pendingChatReceipts.has(taskKey) && { chatReceiptId: pendingChatReceipts.get(taskKey) })
  });
}

async function claimRelayTask(signal: AbortSignal, scope?: RelayClaimScope): Promise<RelayTask | null> {
  const params = new URLSearchParams({
    limit: "1",
    deviceId: config.rabiLinkRelayDeviceId,
    deviceGuid: config.rabiLinkRelayDeviceGuid,
    deviceName: hostname(),
    waitMs: "0",
    taskFormat: 'opaque-v1',
    chatReceiptRecovery: "1"
  });
  const claim = async () => taskFromClaimResponse(await fetchRelayJson(`/worker/tasks?${params}`, {
    method: "GET", headers: relayHeaders(), signal
  }));
  if (!scope) return claim();
  params.set("taskFormat", "opaque-route-v1");
  params.set("routeId", scope.routeId);
  if (scope.chatOnly) params.set("chatOnly", "1");
  for (const id of scope.legacyRouteIds) params.append("legacyRouteId", id);
  try {
    return await claim();
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode !== 426 || scope.chatOnly) throw error;
    params.set("taskFormat", "opaque-v1");
    return claim();
  }
}

let relayWorkerDependencyOverrides: Partial<RabiLinkRelayWorkerDependencies> = {};

function relayWorkerDependencies(): RabiLinkRelayWorkerDependencies {
  return {
    consumeEvents: consumeRelayEvents,
    claimTask: claimRelayTask,
    handleTask: handleRelayTask,
    delay: (ms, signal) => sleep(ms, signal),
    patchStatus: patchRelayStatus,
    appendLog: appendAdapterLog,
    startReviewer: () => { startDefaultRabiLinkConversationReviewer(); },
    ...relayWorkerDependencyOverrides
  };
}

function workerIsActive(state: RelayWorkerState): boolean {
  return !state.controller.signal.aborted && runningRelayWorkers.get(state.workerKey) === state;
}

function drainAvailableTasks(state: RelayWorkerState): Promise<void> {
  if (state.drainPromise) return state.drainPromise;
  const drain = (async () => {
    while (workerIsActive(state)) {
      const task = await state.dependencies.claimTask(state.controller.signal, state.claimScope);
      if (!task || !workerIsActive(state)) return;
      await state.dependencies.handleTask(state.profile, state.webhookPath, task, state.controller.signal);
    }
  })();
  const trackedDrain = drain.finally(() => {
    if (state.drainPromise === trackedDrain) state.drainPromise = null;
  });
  state.drainPromise = trackedDrain;
  return trackedDrain;
}

async function runRelayWorker(state: RelayWorkerState): Promise<void> {
  const { profile, dependencies, controller } = state;
  const signal = controller.signal;
  while (workerIsActive(state)) {
    dependencies.patchStatus(profile, {
      relayWorker: "connecting",
      relayUrl: normalizedRelayBaseUrl(),
      relayDeviceId: config.rabiLinkRelayDeviceId,
      message: "RabiLink Relay worker 正在连接事件流。"
    });
    try {
      await dependencies.consumeEvents(signal, (eventType) => {
        if (!workerIsActive(state)) return;
        if (eventType !== "ready" && eventType !== "task_available") return;
        dependencies.patchStatus(profile, {
          status: "running",
          relayWorker: "running",
          message: "RabiLink Relay 事件流已连接。"
        });
        void drainAvailableTasks(state).catch((error) => {
          if (!workerIsActive(state)) return;
          dependencies.appendLog(profile.type, {
            level: "error",
            event: "relay_event_drain_failed",
            message: error instanceof Error ? error.message : String(error),
            error
          });
        });
      }, state.claimScope);
      if (!workerIsActive(state)) break;
      throw new Error("RabiLink Relay event stream closed.");
    } catch (error) {
      if (!workerIsActive(state) || signal.aborted) break;
      const message = error instanceof Error ? error.message : String(error);
      dependencies.patchStatus(profile, { status: "error", relayWorker: "error", message });
      dependencies.appendLog(profile.type, {
        level: "error",
        event: "relay_event_stream_error",
        message,
        data: {
          relayUrl: normalizedRelayBaseUrl(),
          relayDeviceId: config.rabiLinkRelayDeviceId
        }
      });
      try {
        await dependencies.delay(3000, signal);
      } catch (delayError) {
        if (signal.aborted) break;
        throw delayError;
      }
    }
  }
}

async function stopRelayWorker(state: RelayWorkerState): Promise<void> {
  if (state.stoppingPromise) return state.stoppingPromise;
  state.stoppingPromise = (async () => {
    const errors: unknown[] = [];
    state.controller.abort();
    try {
      await state.loopPromise;
    } catch (error) {
      if (!state.controller.signal.aborted) errors.push(error);
    }
    while (state.drainPromise) {
      try {
        await state.drainPromise;
      } catch (error) {
        if (!state.controller.signal.aborted) errors.push(error);
      }
    }
    if (runningRelayWorkers.get(state.workerKey) === state) {
      runningRelayWorkers.delete(state.workerKey);
    }
    try {
      state.dependencies.patchStatus(state.profile, {
        relayWorker: "disabled",
        message: "RabiLink Relay worker 已停止。"
      });
    } catch (error) {
      errors.push(error);
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) throw new AggregateError(errors, "RabiLink Relay worker cleanup failed.");
  })();
  return state.stoppingPromise;
}

function createRelayWorkerLease(state: RelayWorkerState): RabiLinkRelayWorkerLease {
  const leaseId = Symbol(state.workerKey);
  state.leases.add(leaseId);
  let releasePromise: Promise<void> | null = null;
  return {
    workerKey: state.workerKey,
    release(): Promise<void> {
      if (releasePromise) return releasePromise;
      releasePromise = (async () => {
        if (!state.leases.delete(leaseId)) return;
        if (state.leases.size > 0) return;
        await stopRelayWorker(state);
      })();
      return releasePromise;
    }
  };
}

export async function acquireRabiLinkRelayWorker(
  profile: WebhookAdapterProfile,
  webhookPath: string,
  legacyInputs = true
): Promise<RabiLinkRelayWorkerLease> {
  const relayBaseUrl = normalizedRelayBaseUrl();
  const workerKey = relayBaseUrl
    ? `${relayBaseUrl}:${config.rabiLinkRelayDeviceId}`
    : `disabled:${config.rabiLinkRelayDeviceId}`;
  if (!config.rabiLinkRelayEnabled || !relayBaseUrl) {
    relayWorkerDependencies().patchStatus(profile, {
      relayWorker: "disabled",
      message: "RabiLink Relay worker is disabled."
    });
    const released = Promise.resolve();
    return { workerKey, release: () => released };
  }

  const existing = runningRelayWorkers.get(workerKey);
  if (existing?.stoppingPromise) {
    await existing.stoppingPromise;
    return acquireRabiLinkRelayWorker(profile, webhookPath, legacyInputs);
  }
  if (existing) return createRelayWorkerLease(existing);
  if (profile.type !== "rabilink" || profile.routeKind !== "rabilink") {
    throw new Error("The first RabiLink Relay worker lease must use the rabilink profile.");
  }

  const routeId = process.env.GATEWAY_ID;
  const route = config.routeProfiles.find(item => item.id === routeId);
  const state: RelayWorkerState = {
    workerKey,
    profile,
    webhookPath,
    claimScope: routeId ? { routeId, legacyRouteIds: [route?.name, route?.agentRoleId].filter((id): id is string => Boolean(id)), chatOnly: !legacyInputs } : undefined,
    controller: new AbortController(),
    leases: new Set<symbol>(),
    dependencies: relayWorkerDependencies(),
    loopPromise: Promise.resolve(),
    drainPromise: null,
    stoppingPromise: null
  };
  runningRelayWorkers.set(workerKey, state);
  try {
    state.dependencies.startReviewer();
    state.loopPromise = runRelayWorker(state);
    return createRelayWorkerLease(state);
  } catch (error) {
    state.controller.abort();
    if (runningRelayWorkers.get(workerKey) === state) runningRelayWorkers.delete(workerKey);
    throw error;
  }
}

export type RabiLinkRelayWorkerTestOverrides = Partial<RabiLinkRelayWorkerDependencies>;

export function setRabiLinkRelayWorkerTestOverrides(
  overrides: RabiLinkRelayWorkerTestOverrides
): () => void {
  if (runningRelayWorkers.size > 0) {
    throw new Error("Cannot replace RabiLink Relay worker dependencies while a worker is running.");
  }
  const previous = relayWorkerDependencyOverrides;
  relayWorkerDependencyOverrides = { ...overrides };
  return () => {
    if (runningRelayWorkers.size > 0) {
      throw new Error("Cannot restore RabiLink Relay worker dependencies while a worker is running.");
    }
    relayWorkerDependencyOverrides = previous;
  };
}

export function rabiLinkRelayWorkerSnapshotForTests(): Array<{
  workerKey: string;
  leaseCount: number;
  aborted: boolean;
  profileType: WebhookAdapterProfile["type"];
}> {
  return Array.from(runningRelayWorkers.values(), (state) => ({
    workerKey: state.workerKey,
    leaseCount: state.leases.size,
    aborted: state.controller.signal.aborted,
    profileType: state.profile.type
  }));
}

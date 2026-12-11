import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import fs from "node:fs";
import path from "node:path";
import { config } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import {
  OPENHANDS_DEFAULT_BASE_URL,
  buildOpenHandsMessageBody,
  buildOpenHandsStartBody,
  normalizeBaseUrl,
  planOpenHandsDelivery
} from "./openhandsContract.js";
import { OpenHandsAgentServerClient, OpenHandsServerError } from "./openhandsAgentServer.js";

/**
 * The single real message path for this Agent.
 *
 * A bound conversation is addressed by its full id through
 * `POST /api/conversations/{id}/events`. An unbound route creates one conversation
 * with a Rabi-generated `conversation_id` and its first message, then reports the id
 * for the user to save. There is no second Runtime and no fallback transport.
 */

export type OpenHandsState = {
  agentAdapterType: "openhands";
  monitorSessionId?: string;
  monitorSessionName: string;
  monitorSessionSource: string;
  monitorProjectPath?: string;
  bound?: boolean;
  notificationCount?: number;
  lastAcceptedStatus?: number;
  lastDeliveryId?: string;
  lastAcceptedAt?: string;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorAt?: string;
  lastFailureClass?: string;
  lastDeliveryUncertain?: boolean;
  lastPromptPath?: string;
  lastOutputPath?: string;
  lastSessionMode?: "resume" | "create";
};

type OpenHandsRuntimeConfig = {
  openhandsBaseUrl?: string;
  openhandsConversationId?: string;
  openhandsConversationName?: string;
  openhandsWorkspace?: string;
  openhandsSessionApiKey?: string;
  openhandsTimeoutMs?: number;
  codexCwd?: string;
};

let notificationQueue: Promise<void> = Promise.resolve();
let memoryState: OpenHandsState = baseState();

/** Host configuration is authoritative through the route's environment projection. */
function runtimeConfig(): OpenHandsRuntimeConfig {
  return config as unknown as OpenHandsRuntimeConfig;
}

export function resolveOpenHandsBaseUrl(envValue: string | undefined, configuredValue: string | undefined): string {
  const value = envValue?.trim() || configuredValue?.trim() || OPENHANDS_DEFAULT_BASE_URL;
  return normalizeBaseUrl(value);
}

function baseUrl(): string {
  return resolveOpenHandsBaseUrl(process.env.OPENHANDS_BASE_URL, runtimeConfig().openhandsBaseUrl);
}

function conversationId(): string {
  return process.env.OPENHANDS_CONVERSATION_ID?.trim() || runtimeConfig().openhandsConversationId?.trim() || "";
}

function conversationName(): string {
  return process.env.OPENHANDS_CONVERSATION_NAME?.trim() || runtimeConfig().openhandsConversationName?.trim() || "";
}

function workspace(): string {
  return process.env.OPENHANDS_WORKSPACE?.trim() || runtimeConfig().openhandsWorkspace?.trim() || runtimeConfig().codexCwd?.trim() || "";
}

function apiKey(): string {
  return process.env.OPENHANDS_SESSION_API_KEY?.trim() || runtimeConfig().openhandsSessionApiKey?.trim() || "";
}

function timeoutMs(): number {
  const configured = Number(process.env.OPENHANDS_TIMEOUT_MS ?? runtimeConfig().openhandsTimeoutMs);
  return getTimeoutMs("agent.openhands.request", Number.isFinite(configured) && configured > 0 ? configured : 120_000);
}

export function createOpenHandsClient(overrides: { baseUrl?: string; apiKey?: string; timeoutMs?: number } = {}): OpenHandsAgentServerClient {
  return new OpenHandsAgentServerClient({
    baseUrl: overrides.baseUrl ?? baseUrl(),
    apiKey: overrides.apiKey ?? apiKey(),
    timeoutMs: overrides.timeoutMs ?? timeoutMs()
  });
}

function writeState(state: OpenHandsState): void {
  memoryState = state;
  reportAgentState("openhands", state);
}

function baseState(): OpenHandsState {
  return {
    agentAdapterType: "openhands",
    monitorSessionName: conversationName() || "OpenHands",
    monitorSessionSource: baseUrl(),
    monitorProjectPath: workspace(),
    bound: Boolean(conversationId())
  };
}

function truncate(value: string, maxLength = 4000): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
}

function appendJsonl(filePath: string, item: unknown): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${JSON.stringify(item)}\n`, "utf8");
  } catch (error) {
    recordDataMutationAudit({
      level: "error",
      group: "agent-session",
      event: "openhands_record_append_failed",
      owner: "openhands",
      action: "append-record",
      target: { type: "openhands-record", id: path.basename(filePath) },
      dataSource: { kind: "ledger", id: path.basename(filePath) },
      outcome: "failed",
      error
    });
    return;
  }
  recordDataMutationAudit({
    group: "agent-session",
    event: "openhands_record_appended",
    owner: "openhands",
    action: "append-record",
    target: { type: "openhands-record", id: path.basename(filePath) },
    dataSource: { kind: "ledger", id: path.basename(filePath) },
    outcome: "committed"
  });
}

type OpenHandsDeliveryOptions = { deliveryId?: string; threadId?: string; workspace?: string; signal?: AbortSignal };

export async function notifyOpenHands(message: string, options: OpenHandsDeliveryOptions = {}): Promise<void> {
  notificationQueue = notificationQueue.catch(() => undefined).then(() => notifyOpenHandsInternal(message, options));
  return notificationQueue;
}

async function notifyOpenHandsInternal(message: string, options: OpenHandsDeliveryOptions): Promise<void> {
  options.signal?.throwIfAborted();
  const state = readState();
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(config.dataDir, "openhands-prompts", `${id}.txt`);
  const outputPath = path.join(config.dataDir, "openhands-output.jsonl");
  fs.mkdirSync(path.dirname(promptPath), { recursive: true });
  fs.writeFileSync(promptPath, message, "utf8");

  const plan = planOpenHandsDelivery({
    boundConversationId: options.threadId?.trim() || conversationId(),
    deliveryId: options.deliveryId,
    workspace: options.workspace?.trim() || workspace(),
    baseUrl: baseUrl()
  });
  const client = createOpenHandsClient();

  try {
    let acceptedStatus: number;
    if (plan.mode === "resume") {
      const result = await client.sendMessage(plan.conversationId, buildOpenHandsMessageBody(message), { signal: options.signal });
      acceptedStatus = result.status;
    } else {
      const started = await client.startConversation(buildOpenHandsStartBody({
        conversationId: plan.conversationId,
        workspace: plan.workspace ?? "",
        message,
        ...(conversationName() ? { title: conversationName() } : {})
      }), { signal: options.signal });
      acceptedStatus = started.status;
      if (started.conversation.id.toLowerCase() !== plan.conversationId.toLowerCase() || !started.created) {
        throw new OpenHandsServerError({
          class: "protocol",
          message: started.created ? "OpenHands 返回的创建会话 ID 与请求不一致。" : "OpenHands 返回了已存在的会话，未确认这次首条消息。",
          repair: "请按原会话 ID 核对消息记录，确认后再决定是否重试。"
        }, { status: started.status, uncertain: true });
      }
    }

    appendJsonl(outputPath, {
      id,
      deliveryId: options.deliveryId,
      time: now.toISOString(),
      baseUrl: plan.baseUrl,
      conversationId: plan.conversationId,
      sessionMode: plan.mode,
      acceptedStatus,
      promptPath,
      failure: null
    });

    writeState({
      ...state,
      monitorSessionId: plan.conversationId,
      monitorSessionName: conversationName() || state.monitorSessionName,
      monitorSessionSource: plan.baseUrl,
      monitorProjectPath: plan.workspace ?? state.monitorProjectPath,
      bound: plan.mode === "resume",
      notificationCount: (state.notificationCount ?? 0) + 1,
      lastAcceptedStatus: acceptedStatus,
      lastDeliveryId: options.deliveryId,
      lastAcceptedAt: new Date().toISOString(),
      lastNotificationAt: new Date().toISOString(),
      lastNotificationError: undefined,
      lastNotificationErrorAt: undefined,
      lastFailureClass: undefined,
      lastDeliveryUncertain: undefined,
      lastPromptPath: promptPath,
      lastOutputPath: outputPath,
      lastSessionMode: plan.mode
    });
  } catch (error) {
    const failure = error instanceof OpenHandsServerError ? error.failure : undefined;
    const uncertain = error instanceof OpenHandsServerError && error.uncertain;
    const message_ = error instanceof Error ? error.message : String(error);
    appendJsonl(outputPath, {
      id,
      deliveryId: options.deliveryId,
      time: now.toISOString(),
      baseUrl: plan.baseUrl,
      conversationId: plan.conversationId,
      requestedConversationId: plan.conversationId,
      sessionMode: plan.mode,
      promptPath,
      ...(error instanceof OpenHandsServerError ? { status: error.status, uncertain } : {}),
      failure: failure ?? { class: "protocol", message: message_ }
    });
    writeState({
      ...state,
      monitorSessionId: plan.conversationId,
      monitorSessionName: conversationName() || state.monitorSessionName,
      monitorSessionSource: plan.baseUrl,
      monitorProjectPath: plan.workspace ?? state.monitorProjectPath,
      bound: plan.mode === "resume",
      lastPromptPath: promptPath,
      lastOutputPath: outputPath,
      lastNotificationError: message_,
      lastNotificationErrorAt: new Date().toISOString(),
      lastFailureClass: failure?.class ?? "protocol",
      lastDeliveryId: options.deliveryId,
      lastDeliveryUncertain: uncertain || undefined,
      lastSessionMode: plan.mode
    });
    if (uncertain) throw Object.assign(new Error(message_, { cause: error }), {
      code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: plan.conversationId
    });
    throw error;
  }
}

function readState(): OpenHandsState {
  return memoryState;
}

/** Visible for tests and diagnostics: the last reported state. */
export function currentOpenHandsState(): OpenHandsState {
  return readState();
}

/** Visible for tests: start from a clean state instead of a previous route's. */
export function resetOpenHandsState(): void {
  memoryState = baseState();
}

export type { OpenHandsAgentServerClient };

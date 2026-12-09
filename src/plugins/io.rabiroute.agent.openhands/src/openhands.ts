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
  lastAcceptedAt?: string;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorAt?: string;
  lastFailureClass?: string;
  lastDeliveryUncertain?: boolean;
  lastPromptPath?: string;
  lastOutputPath?: string;
  lastSessionMode?: "resume" | "create" | "reuse";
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

/**
 * The pending create id is read from the reported state before a new one is made,
 * so a retried first delivery reuses the same `conversation_id` and cannot open a
 * second conversation.
 */
function pendingCreateId(): string {
  const created = memoryState.lastSessionMode === "create" ? memoryState.monitorSessionId?.trim() ?? "" : "";
  return created && !conversationId() ? created : "";
}export function createOpenHandsClient(overrides: { baseUrl?: string; apiKey?: string; timeoutMs?: number } = {}): OpenHandsAgentServerClient {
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
    throw error;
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

export type OpenHandsDeliveryPlan = {
  mode: "resume" | "create";
  conversationId: string;
  workspace?: string;
  baseUrl: string;
};

export async function notifyOpenHands(message: string): Promise<void> {
  notificationQueue = notificationQueue.catch(() => undefined).then(() => notifyOpenHandsInternal(message));
  return notificationQueue;
}

async function notifyOpenHandsInternal(message: string): Promise<void> {
  const state = readState();
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(config.dataDir, "openhands-prompts", `${id}.txt`);
  const outputPath = path.join(config.dataDir, "openhands-output.jsonl");
  fs.mkdirSync(path.dirname(promptPath), { recursive: true });
  fs.writeFileSync(promptPath, message, "utf8");

  const plan = planOpenHandsDelivery({
    boundConversationId: conversationId(),
    pendingCreateId: pendingCreateId(),
    workspace: workspace(),
    baseUrl: baseUrl()
  });
  const client = createOpenHandsClient();

  try {
    let acceptedStatus: number;
    let sessionId = plan.conversationId;
    let mode: OpenHandsState["lastSessionMode"] = plan.mode;
    let uncertain = false;

    if (plan.mode === "resume") {
      const result = await client.sendMessage(plan.conversationId, buildOpenHandsMessageBody(message));
      acceptedStatus = result.status;
    } else {
      const started = await client.startConversation(buildOpenHandsStartBody({
        conversationId: plan.conversationId,
        workspace: plan.workspace ?? "",
        message,
        ...(conversationName() ? { title: conversationName() } : {})
      }));
      acceptedStatus = started.status;
      sessionId = started.conversation.id;
      // 200 means the server reused this client-chosen id, so this attempt did not
      // send the first message again. That is the idempotent path, not a new turn.
      mode = started.created ? "create" : "reuse";
      uncertain = !started.created;
    }

    appendJsonl(outputPath, {
      id,
      time: now.toISOString(),
      baseUrl: plan.baseUrl,
      conversationId: sessionId,
      requestedConversationId: plan.conversationId,
      sessionMode: mode,
      acceptedStatus,
      promptPath,
      failure: null
    });

    writeState({
      ...state,
      monitorSessionId: sessionId,
      monitorSessionName: conversationName() || state.monitorSessionName,
      monitorSessionSource: plan.baseUrl,
      monitorProjectPath: plan.workspace ?? state.monitorProjectPath,
      bound: plan.mode === "resume",
      notificationCount: (state.notificationCount ?? 0) + 1,
      lastAcceptedStatus: acceptedStatus,
      lastAcceptedAt: new Date().toISOString(),
      lastNotificationAt: new Date().toISOString(),
      lastNotificationError: undefined,
      lastNotificationErrorAt: undefined,
      lastFailureClass: undefined,
      lastDeliveryUncertain: uncertain || undefined,
      lastPromptPath: promptPath,
      lastOutputPath: outputPath,
      lastSessionMode: mode
    });
  } catch (error) {
    const failure = error instanceof OpenHandsServerError ? error.failure : undefined;
    const message_ = error instanceof Error ? error.message : String(error);
    appendJsonl(outputPath, {
      id,
      time: now.toISOString(),
      baseUrl: plan.baseUrl,
      conversationId: plan.conversationId,
      requestedConversationId: plan.conversationId,
      sessionMode: plan.mode,
      promptPath,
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
      lastDeliveryUncertain: error instanceof OpenHandsServerError && error.uncertain ? true : undefined,
      lastSessionMode: plan.mode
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

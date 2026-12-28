import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { currentEnvelopeDeliveryId, withoutLegacyTransportSuffix } from "@rabiroute/host-api/shared/deliveryIdentity";
import fs from "node:fs";
import path from "node:path";
import { confirmedCodexEnds, createCodexDesktopActivityOwner, type ObservedCodexTurn } from "./codexDesktopActivity.js";
import { config, runtimeLayout } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { appendAdapterLog } from "@rabiroute/host-api/history";
import { CodexAppServerClient } from "./codexAppServerClient.js";
import {
  CodexDesktopBridge,
  CodexDesktopPromptNotSentError,
  agentDeliveryMarkerForTest,
  findCodexDesktopStateDatabase,
  listCodexDesktopActivityCandidates,
  listCodexDesktopThreads,
  readCodexDesktopDeliveryThread,
  readCodexDesktopOwnerThread,
  readCodexDesktopStateThreadsByIds,
  readCodexDesktopThread,
  type CodexDesktopDelivery,
  type CodexDesktopDeliveryEvent,
  type CodexDesktopReasoningEffort,
  type CodexDesktopThread
} from "./codexDesktopBridge.js";
import { createCodexWorkspaceMatcher, isCodexTaskId, sameCodexWorkspace } from "@rabiroute/host-api/codexTaskIdentity";
import { normalizeCodexThreadTitle } from "@rabiroute/host-api/shared/codexThreadTitle";
import {
  resolveAndDeliverCodexSession,
  resolveCodexSession,
  type CodexSessionResolverDependencies
} from "./codexSessionResolver.js";
import {
  readCodexRolloutActivity,
  type CodexRolloutActivity
} from "./codexRolloutActivity.js";
import { rabiRoutePackageVersion } from "@rabiroute/host-api/packageInfo";
import type { CodexMonitorThread, CodexIdleNotificationResult, CodexTurnSandbox, CodexNotificationTurnOptions, CodexThreadSummary, CodexThreadRuntimeStatus, CodexThreadCreateParams, CodexThreadCreateResult, CodexModelCatalogEntry } from "@rabiroute/host-api/agentAdapters/codexContracts";
import type { CodexDesktopBridgeOptions } from "./codexDesktopBridge.js";
import { createRepairedCodexDesktop } from "./windowsDesktopRepairedDelivery.js";
export type { CodexMonitorThread, CodexIdleNotificationResult, CodexTurnSandbox, CodexNotificationTurnOptions, CodexThreadSummary, CodexThreadRuntimeStatus, CodexThreadCreateParams, CodexThreadCreateResult, CodexModelCatalogEntry } from "@rabiroute/host-api/agentAdapters/codexContracts";

type CodexState = {
  monitorThreadId?: string;
  monitorThreadName?: string;
  monitorThreadCwd?: string;
  monitorThreadUpdatedAt?: string;
  monitorThreadSource?: string;
  lastAutoDiscoveryAt?: string;
  notificationCount?: number;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorAt?: string;
  lastDeliveryChannel?: string;
  lastDeliveryId?: string;
  lastDeliveryStatus?: "accepted" | "delivered" | "failed";
  lastDeliveryAcceptedAt?: string;
  lastDeliveryDeliveredAt?: string;
  lastDeliveryFailedAt?: string;
  bindingUpdateRequestedAt?: string;
  bindingPreviousThreadId?: string;
  bindingThreadId?: string;
  bindingThreadName?: string;
  bindingWorkspace?: string;
  desktopHostRequired?: boolean;
};

type CodexModelListResponse = {
  data?: unknown;
  nextCursor?: unknown;
};

type CodexAppServerThreadMetadata = {
  id?: unknown;
  name?: unknown;
  cwd?: unknown;
  updatedAt?: unknown;
};

type CodexTaskBootstrap = {
  client: CodexAppServerClient;
  threadId: string;
};
type GuardedCodexThreadCreate = CodexThreadCreateParams & { assertCurrent?: () => void };

export function createCodexRuntime(options: { desktopBridgeOptions?: CodexDesktopBridgeOptions; createDesktopBridge?: (options: CodexDesktopBridgeOptions) =>
  Pick<CodexDesktopBridge, "close" | "deliver" | "isReady" | "threadActiveSince"> & Partial<Pick<CodexDesktopBridge, "watchProgress">>;
  createQuotaMetadataClient?: (cwd: string) => Pick<CodexAppServerClient, "request" | "close">;
} = {}) {

  function resolvePrimaryCodexTurnOptions(settings: {
    agentModel?: string;
    agentReasoningEffort?: CodexDesktopReasoningEffort;
  }, override?: CodexNotificationTurnOptions): { model?: string; reasoningEffort?: CodexDesktopReasoningEffort } {
    if (override) {
      const model = override.model.trim();
      if (!model) throw new Error("A notification model override requires a non-empty model.");
      return { model, ...(override.reasoningEffort ? { reasoningEffort: override.reasoningEffort } : {}) };
    }
    const model = settings.agentModel?.trim();
    return {
      ...(model ? { model } : {}),
      ...(settings.agentReasoningEffort ? { reasoningEffort: settings.agentReasoningEffort } : {})
    };
  }


  function logCodexDesktopDeliveryEvent(event: CodexDesktopDeliveryEvent): void {
    const level = event.stage === "start_rejected" || event.stage === "model_rejected"
      ? "error"
      : event.stage === "steer_rejected" || event.stage === "owner_load_retry" || event.stage === "delivery_unconfirmed" || event.stage === "delivery_receipt_missing"
        ? "warning"
        : "info";
    appendAdapterLog("codex", {
      event: `desktop_delivery_${event.stage}`,
      level,
      message: `Codex Desktop delivery stage=${event.stage} threadId=${event.threadId}${event.method ? ` method=${event.method}` : ""}${event.action ? ` action=${event.action}` : ""}`,
      data: event
    });
  }


  const bridgeOptions = { ...options.desktopBridgeOptions, onDeliveryEvent: logCodexDesktopDeliveryEvent,
    onThreadActivity(id: string | null, active: boolean) {
      activityEvent(id, active);
      options.desktopBridgeOptions?.onThreadActivity?.(id, active);
    }
  };
  const desktopBridge = options.createDesktopBridge?.(bridgeOptions) ?? new CodexDesktopBridge(bridgeOptions);
  const repairedDesktop = createRepairedCodexDesktop({
    onSlowOperation: timing => appendAdapterLog("codex", {
      event: "desktop_repair_operation_timing",
      level: "info",
      message: `Codex Desktop ${timing.operation} took ${timing.elapsedMs} ms.`,
      data: timing
    })
  });

  function primeCodexDesktopRepair(): void {
    if (!options.createDesktopBridge) void repairedDesktop.ready();
  }

  async function isCodexDesktopReady(threadId?: string): Promise<boolean> {
    return await desktopBridge.isReady(threadId) || (!options.createDesktopBridge && await repairedDesktop.ready());
  }
  const readActivityOwners = createCodexDesktopActivityOwner();

  let memoryState: CodexState = {};

  let notificationQueue: Promise<unknown> = Promise.resolve();


  let disposal: Promise<void> | undefined;




  /** Release only this package's IPC client after its original deliveries settle. */
  function disposeCodexAdapterTransport(): Promise<void> {
    return disposal ??= (async () => {
      await notificationQueue.catch(() => undefined);
      desktopBridge.close();
      repairedDesktop.dispose();
    })();
  }


  function readState(): CodexState {
    return memoryState;
  }


  function writeState(state: CodexState): void {
    memoryState = state;
    reportAgentState("codex", state);
  }


  function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }


  function recordCodexFailure(error: unknown, deliveryId?: string): void {
    const failedAt = new Date().toISOString();
    writeState({
      ...readState(),
      lastDeliveryChannel: "desktop-ipc",
      lastDeliveryId: deliveryId ?? readState().lastDeliveryId,
      lastDeliveryStatus: "failed",
      lastDeliveryFailedAt: failedAt,
      desktopHostRequired: true,
      lastNotificationError: errorMessage(error),
      lastNotificationErrorAt: failedAt
    });
  }


  function recordAcceptedDelivery(deliveryId: string): void {
    const acceptedAt = new Date().toISOString();
    writeState({
      ...readState(),
      lastDeliveryChannel: "desktop-ipc",
      lastDeliveryId: deliveryId,
      lastDeliveryStatus: "accepted",
      lastDeliveryAcceptedAt: acceptedAt,
      lastNotificationError: "",
      lastNotificationErrorAt: "",
      desktopHostRequired: true
    });
  }

  function codexThreadMatchesConfiguredTargetForTest(
    thread: { name?: string; cwd?: string },
    threadName: string,
    codexCwd: string
  ): boolean {
    return thread.name === threadName
      && sameCodexWorkspace(thread.cwd, codexCwd);
  }

  function codexThreadDeliveryTargetIsStaleForTest(error: unknown): boolean {
    const message = errorMessage(error).toLocaleLowerCase();
    return message.includes("thread not found")
      || message.includes("task was not found")
      || message.includes("no rollout found for thread id");
  }


  function codexLaunchCommand(): { command: string; args: string[] } {
    return {
      command: process.execPath,
      args: [createRequire(path.join(runtimeLayout.packageRoot, "package.json")).resolve("@openai/codex/bin/codex.js")]
    };
  }


  function createCodexMetadataClient(cwd: string): CodexAppServerClient {
    const launch = codexLaunchCommand();
    return new CodexAppServerClient({
      command: launch.command,
      commandArgs: launch.args,
      cwd,
      dataDir: config.dataDir,
      env: buildCodexBootstrapEnv(),
      clientVersion: rabiRoutePackageVersion()
    });
  }

  function normalizeCodexModelListForTest(value: unknown): {
    models: CodexModelCatalogEntry[];
    nextCursor?: string;
  } {
    const response = value && typeof value === "object" ? value as CodexModelListResponse : {};
    const models = Array.isArray(response.data)
      ? response.data.flatMap((item): CodexModelCatalogEntry[] => {
          if (!item || typeof item !== "object") return [];
          const raw = item as Record<string, unknown>;
          if (raw.hidden === true) return [];
          const id = typeof raw.model === "string" && raw.model.trim()
            ? raw.model.trim()
            : typeof raw.id === "string"
              ? raw.id.trim()
              : "";
          if (!id) return [];
          const name = typeof raw.displayName === "string" && raw.displayName.trim()
            ? raw.displayName.trim()
            : id;
          const reasoningEfforts = Array.isArray(raw.supportedReasoningEfforts)
            ? raw.supportedReasoningEfforts.flatMap((effort): Array<{ id: string; description?: string }> => {
                if (!effort || typeof effort !== "object") return [];
                const option = effort as Record<string, unknown>;
                const reasoningEffort = typeof option.reasoningEffort === "string" ? option.reasoningEffort.trim() : "";
                if (!reasoningEffort) return [];
                const description = typeof option.description === "string" && option.description.trim()
                  ? option.description.trim()
                  : undefined;
                return [{ id: reasoningEffort, ...(description ? { description } : {}) }];
              })
            : [];
          const description = typeof raw.description === "string" && raw.description.trim()
            ? raw.description.trim()
            : undefined;
          const defaultReasoningEffort = typeof raw.defaultReasoningEffort === "string" && raw.defaultReasoningEffort.trim()
            ? raw.defaultReasoningEffort.trim()
            : undefined;
          return [{
            id,
            name,
            ...(description ? { description } : {}),
            ...(raw.isDefault === true ? { isDefault: true } : {}),
            ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
            reasoningEfforts
          }];
        })
      : [];
    const nextCursor = typeof response.nextCursor === "string" && response.nextCursor.trim()
      ? response.nextCursor.trim()
      : undefined;
    return { models, ...(nextCursor ? { nextCursor } : {}) };
  }

  async function listCodexModels(cwd: string, timeoutMs = getTimeoutMs("agent.codex.models", 8000)): Promise<CodexModelCatalogEntry[]> {
    const client = createCodexMetadataClient(cwd);
    const timer = setTimeout(() => client.close(), Math.max(100, timeoutMs));
    try {
      const byId = new Map<string, CodexModelCatalogEntry>();
      let cursor: string | undefined;
      for (let page = 0; page < 20; page += 1) {
        const parsed = normalizeCodexModelListForTest(await client.request("model/list", {
          limit: 100,
          includeHidden: false,
          ...(cursor ? { cursor } : {})
        }));
        for (const model of parsed.models) byId.set(model.id, model);
        if (!parsed.nextCursor) break;
        cursor = parsed.nextCursor;
      }
      return [...byId.values()];
    } finally {
      clearTimeout(timer);
      client.close();
    }
  }


  async function readCodexQuota(cwd: string, signal: AbortSignal): Promise<unknown> {
    // Quota reads start a fresh app-server and are metadata reads. Reusing the
    // short model-catalog budget makes a cold start over eight seconds look
    // like an unavailable account even though the server can answer shortly
    // afterwards.
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(getTimeoutMs("agent.codex.metadataRead", 60_000))]);
    deadline.throwIfAborted();
    const client = options.createQuotaMetadataClient?.(cwd) ?? createCodexMetadataClient(cwd);
    const close = () => client.close();
    deadline.addEventListener("abort", close, { once: true });
    try {
      const response = await client.request("account/rateLimits/read", undefined);
      deadline.throwIfAborted();
      return response;
    } finally {
      deadline.removeEventListener("abort", close);
      close();
    }
  }

  function appServerThreadUpdatedAt(value: unknown, fallback: string): string {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
    const timestampMs = value < 1_000_000_000_000 ? value * 1000 : value;
    const parsed = new Date(timestampMs);
    return Number.isNaN(parsed.getTime()) ? fallback : parsed.toISOString();
  }

  function mergeCodexDesktopThreadsWithMetadataForTest(
    localThreads: CodexDesktopThread[],
    metadataThreads: CodexAppServerThreadMetadata[],
    options: { query?: string; limit?: number; offset?: number; allowedWorkspaces?: string[] } = {}
  ): CodexDesktopThread[] {
    const query = options.query?.trim().toLocaleLowerCase() ?? "";
    const workspaceAllowed = createCodexWorkspaceMatcher(options.allowedWorkspaces);
    const limit = Math.max(1, Math.min(10_000, Math.floor(options.limit ?? 20) || 20));
    const offset = Math.max(0, Math.floor(options.offset ?? 0) || 0);
    const localById = new Map(localThreads.map((thread) => [thread.id, thread]));

    return metadataThreads.flatMap((metadata) => {
      const id = typeof metadata.id === "string" ? metadata.id.trim() : "";
      const local = localById.get(id);
      if (!local || local.archived) return [];
      // app-server metadata is used only for identity, workspace, recency, and
      // pagination. The left-sidebar Name already stored in local.title is the
      // only name source.
      const title = local.title;
      const metadataCwd = typeof metadata.cwd === "string" ? metadata.cwd.trim() : "";
      const cwd = metadataCwd || local.cwd;
      if (query && !title.toLocaleLowerCase().includes(query)) return [];
      if (!workspaceAllowed(cwd)) return [];
      if (metadataCwd && local.cwd && !sameCodexWorkspace(metadataCwd, local.cwd)) return [];
      return [{
        ...local,
        title,
        cwd,
        updatedAt: appServerThreadUpdatedAt(metadata.updatedAt, local.updatedAt)
      }];
    }).sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
      .slice(offset, offset + limit);
  }


  /**
   * The bootstrap process is only used to create an empty persistent task when a
   * user typed a new title. It never executes the user's prompt. Actual turns are
   * always started by the Desktop owner over Desktop IPC.
   */
  function buildCodexBootstrapEnv(
    env: NodeJS.ProcessEnv = process.env,
    execPath: string = process.execPath,
    delimiter: string = path.delimiter
  ): NodeJS.ProcessEnv {
    const pathKey = Object.keys(env).find((key) => key.toLocaleLowerCase() === "path") ?? "PATH";
    const nextEnv: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(env)) {
      const normalizedKey = key.toLocaleLowerCase();
      if (normalizedKey !== "path" && normalizedKey !== "codex_app_server_ws_url") nextEnv[key] = value;
    }
    nextEnv[pathKey] = [path.dirname(execPath), env[pathKey] || ""].filter(Boolean).join(delimiter);
    return nextEnv;
  }


  async function bootstrapEmptyDesktopThread(params: GuardedCodexThreadCreate): Promise<CodexTaskBootstrap> {
    const client = createCodexMetadataClient(params.cwd);
    try {
      const result = await client.request("thread/start", {
        cwd: params.cwd,
        sandbox: params.sandbox,
        ephemeral: false,
        serviceName: "rabiroute-desktop-bootstrap",
        developerInstructions: params.developerInstructions
      }, params.assertCurrent) as { thread?: { id?: string } };
      const threadId = result.thread?.id;
      if (!threadId) throw new Error(`thread/start did not return thread id: ${JSON.stringify(result)}`);
      params.onCreationStage?.("thread_created", threadId);
      params.onCreationStage?.("naming", threadId);
      await client.request("thread/name/set", { threadId, name: params.title }, params.assertCurrent);
      return { client, threadId };
    } catch (error) {
      client.close();
      throw error;
    }
  }


  function wait(delayMs: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, delayMs));
  }


  async function waitForDesktopFirstMessage(threadId: string): Promise<void> {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (readCodexDesktopOwnerThread(threadId)?.firstUserMessage) return;
      await wait(100);
    }
  }


  async function setCodexTaskName(
    threadId: string,
    title: string,
    cwd: string,
    existingClient?: CodexAppServerClient
  ): Promise<void> {
    const client = existingClient ?? createCodexMetadataClient(cwd);
    try {
      await client.request("thread/name/set", { threadId, name: title });
    } finally {
      if (!existingClient) client.close();
    }
  }

  function ensureCodexDesktopDeliveryMarkerForTest(
    prompt: string,
    requestedDeliveryId?: string
  ): { prompt: string; deliveryId: string } {
    const historicalPrefix = withoutLegacyTransportSuffix(prompt);
    if (historicalPrefix && currentEnvelopeDeliveryId(historicalPrefix)) {
      throw new Error("Desktop prompt contains a historical transport suffix; reconcile instead of resending.");
    }
    const existingDeliveryId = agentDeliveryMarkerForTest(prompt);
    if (existingDeliveryId) {
      if (requestedDeliveryId && existingDeliveryId.toLowerCase() !== requestedDeliveryId.toLowerCase()) {
        throw new Error("Desktop delivery ID conflicts with the message envelope.");
      }
      return { prompt, deliveryId: existingDeliveryId };
    }
    const deliveryId = requestedDeliveryId || randomUUID();
    return {
      prompt: `${prompt.trimEnd()}\n\n[投递编号]\ndeliveryId: ${deliveryId}`,
      deliveryId
    };
  }


  async function deliverDesktopMessage(params: {
    assertAuthorized?: () => void | Promise<void>;
    thread: CodexDesktopThread;
    deliveryMode?: "queue";
    prompt: string;
    cwd: string;
    sandbox: CodexTurnSandbox;
    deliveryId?: string;
    model?: string;
    reasoningEffort?: CodexDesktopReasoningEffort;
    imagePaths?: string[];
  }): Promise<CodexDesktopDelivery & { deliveryId: string; warning?: string }> {
    const prepared = ensureCodexDesktopDeliveryMarkerForTest(params.prompt, params.deliveryId);
    const preserveEmptyTaskTitle = !params.thread.firstUserMessage && Boolean(params.thread.title);
    const input = {
      assertAuthorized: params.assertAuthorized,
      threadId: params.thread.id,
      ...(params.deliveryMode === "queue" ? { readActiveForQueue: () => codexDesktopThreadIsActive(params.thread), queueActivityPath: params.thread.rolloutPath } : {}),
      prompt: prepared.prompt,
      cwd: params.cwd,
      sandbox: params.sandbox,
      model: params.model,
      reasoningEffort: params.reasoningEffort,
      imagePaths: params.imagePaths
    };
    const nativeThreadId = params.deliveryMode === "queue" ? params.thread.id : undefined;
    const repaired = !options.createDesktopBridge && process.platform === "win32" && !await desktopBridge.isReady(nativeThreadId)
      ? await repairedDesktop.deliver({ ...input, deliveryMode: params.deliveryMode, rolloutPath: params.thread.rolloutPath }) : undefined;
    const delivery = repaired ?? await desktopBridge.deliver(input);
    // Steering an accepted first turn does not introduce a first message or a new title.
    if (preserveEmptyTaskTitle && repaired?.action !== "steered") {
      try {
        await waitForDesktopFirstMessage(params.thread.id);
        await setCodexTaskName(params.thread.id, params.thread.title, params.cwd);
      } catch (error) {
        return {
          ...delivery,
          deliveryId: prepared.deliveryId,
          warning: `Desktop 已接收消息，但任务名恢复失败：${errorMessage(error)}`
        };
      }
    }
    return { ...delivery, deliveryId: prepared.deliveryId };
  }


  function asSummary(thread: CodexDesktopThread): CodexThreadSummary {
    return { id: thread.id, title: thread.title, updatedAt: thread.updatedAt, cwd: thread.cwd, archived: thread.archived };
  }

  async function listCodexThreads(options: {
    query?: string;
    limit?: number;
    offset?: number;
    allowedWorkspaces: string[];
    stateDbOnly?: boolean;
    signal?: AbortSignal;
  }): Promise<CodexThreadSummary[]> {
    return listCodexDesktopThreads({
      query: options.query,
      limit: options.limit,
      offset: options.offset,
      allowedWorkspaces: options.allowedWorkspaces
    }).map(thread => ({ ...asSummary(thread), rootSession: !thread.isSubagent }));
  }

  async function readCodexThread(threadId: string, options?: { ownerOnly?: boolean }): Promise<unknown> {
    const thread = options?.ownerOnly ? readCodexDesktopOwnerThread(threadId) : readCodexDesktopThread(threadId);
    if (!thread) throw new Error(`Codex Desktop task was not found: ${threadId}`);
    if (options?.ownerOnly) return { ...asSummary(thread), title: thread.id, source: "Codex Desktop state", rolloutPath: thread.rolloutPath };
    const status = await codexDesktopThreadRuntimeStatus(thread);
    return {
      id: thread.id,
      name: thread.title,
      title: thread.title,
      cwd: thread.cwd,
      updatedAt: thread.updatedAt,
      archived: thread.archived,
      source: "Codex Desktop state",
      rolloutPath: thread.rolloutPath,
      active: status === "active",
      status: { type: status }
    };
  }

  function codexThreadRuntimeStatusFromSourcesForTest(
    desktopReady: boolean,
    desktopActiveSinceMs: number | null,
    rollout: CodexRolloutActivity,
    ownerStartedMs = 0
  ): CodexThreadRuntimeStatus {
    if (!desktopReady && !(ownerStartedMs > 0 && rollout.observedAtMs >= ownerStartedMs)) return "unavailable";
    if (rollout.observedAtMs < ownerStartedMs) rollout = { state: "unknown", observedAtMs: 0 };
    if (desktopActiveSinceMs != null && desktopActiveSinceMs < ownerStartedMs) desktopActiveSinceMs = null;
    if (rollout.state === "active") return "active";
    if (desktopActiveSinceMs != null && (rollout.state === "unknown" || desktopActiveSinceMs > rollout.observedAtMs)) {
      return "active";
    }
    if (rollout.state === "inactive") return "idle";
    return "notLoaded";
  }

  function codexThreadIsActiveFromSourcesForTest(
    desktopActiveSinceMs: number | null,
    rollout: CodexRolloutActivity
  ): boolean {
    if (rollout.state === "active") return true;
    if (desktopActiveSinceMs == null) return false;
    if (rollout.state === "unknown") return true;
    return desktopActiveSinceMs > rollout.observedAtMs;
  }


  async function codexDesktopThreadIsActive(thread: CodexDesktopThread): Promise<boolean> {
    return (await codexDesktopThreadRuntimeStatus(thread)) === "active";
  }


  async function codexDesktopThreadRuntimeStatus(thread: CodexDesktopThread): Promise<CodexThreadRuntimeStatus> {
    const repairedStatus = await repairedDesktop.readThreadActivity(thread.id);
    if (repairedStatus) return repairedStatus;
    const desktopReady = await desktopBridge.isReady();
    return (await classifyCodexDesktopThread(thread, desktopReady)).status;
  }

  async function classifyCodexDesktopThread(
    thread: CodexDesktopThread, desktopReady: boolean, sinceMs = 0
  ) {
    const rollout: CodexRolloutActivity = thread.rolloutPath
      ? await readCodexRolloutActivity(thread.rolloutPath, { threadId: thread.id, includeTurnId: true })
      : { state: "unknown", observedAtMs: 0 };
    const activeSince = desktopReady ? desktopBridge.threadActiveSince(thread.id) : null;
    return { status: codexThreadRuntimeStatusFromSourcesForTest(desktopReady, activeSince, rollout, sinceMs), rollout };
  }

  // Evidence is local to this observer and never sent in the activity response.
  const observedTurns = new Map<string, ObservedCodexTurn>();
  async function scanDesktopActivity(signal?: AbortSignal) {
    const scanRevision = revision;
    const owners = await readActivityOwners();
    signal?.throwIfAborted();
    if (!owners.length) throw new Error("Codex Desktop activity is unavailable.");
    const desktopReady = await desktopBridge.isReady();
    signal?.throwIfAborted();
    const sinceMs = Math.min(...owners.map(owner => owner.startedMs));
    const candidates = listCodexDesktopActivityCandidates(sinceMs);
    const pending = new Map(observedTurns);
    const activeSessions: { id: string; title: string }[] = [];
    const idleSessionIds: string[] = [];
    for (let offset = 0; offset < candidates.length; offset += 8) {
      signal?.throwIfAborted();
      const batch = candidates.slice(offset, offset + 8);
      const statuses = await Promise.all(batch.map(thread => classifyCodexDesktopThread(thread, desktopReady, sinceMs)));
      for (const [index, { status, rollout }] of statuses.entries()) {
        const { id, title } = batch[index];
        if (status === "active") {
          activeSessions.push({ id, title });
          pending.delete(id);
          if (rollout.state === "active" && rollout.turnId && rollout.observedAtMs >= sinceMs &&
              (transitions.get(id)?.revision ?? 0) <= scanRevision) {
            observedTurns.set(id, { turnId: rollout.turnId, observedAtMs: rollout.observedAtMs });
          }
        } else if (status === "idle") {
          idleSessionIds.push(id);
          pending.delete(id);
          observedTurns.delete(id);
        }
      }
    }
    const ended = await confirmedCodexEnds(pending, readCodexDesktopStateThreadsByIds,
      id => desktopBridge.threadActiveSince(id), signal);
    signal?.throwIfAborted();
    for (const id of ended) {
      if (pending.get(id) !== observedTurns.get(id)) continue;
      // Keep this result like an IPC transition until a newer owner observation.
      // A delayed directory refresh can otherwise miss the only idle snapshot.
      activityEvent(id, false);
      idleSessionIds.push(id);
    }
    return { activeCount: activeSessions.length, activeSessions, idleSessionIds, source: desktopReady ? "desktop-ipc-and-rollout" as const : "desktop-rollout" as const };
  }

  type Observation = Awaited<ReturnType<typeof scanDesktopActivity>>;
  let observation: Observation | undefined;
  let revision = 0;
  const transitions = new Map<string, { active: boolean; revision: number }>();
  function activityEvent(id: string | null, active: boolean) {
    if (!id) return; // IPC loss has no turn-level meaning.
    observedTurns.delete(id);
    transitions.set(id, { active, revision: ++revision });
  }

  // The Manager owns one observer. Neither list pages nor activity readers probe Desktop.
  function observeActivity(signal: AbortSignal, changed: () => void) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let watcher: fs.FSWatcher | undefined;
    let scanning = false, again = false;
    const schedule = (delay: number) => {
      if (signal.aborted) return;
      clearTimeout(timer);
      timer = setTimeout(scan, delay).unref();
    };
    const dirty = () => {
      if (scanning) { again = true; return; }
      if (dirtyScheduled) return;
      dirtyScheduled = true;
      schedule(250);
    };
    let dirtyScheduled = false;
    async function scan() {
      if (signal.aborted) return;
      scanning = true;
      dirtyScheduled = false;
      const before = revision;
      try {
        const result = await scanDesktopActivity(signal);
        if (signal.aborted) return;
        const active = new Map(result.activeSessions.map(row => [row.id, row]));
        const idle = new Set(result.idleSessionIds);
        for (const [id, row] of transitions) {
          if (row.revision <= before && (active.has(id) || idle.has(id))) transitions.delete(id);
        }
        for (const row of observation?.activeSessions ?? []) if (!idle.has(row.id) && !active.has(row.id)) active.set(row.id, row);
        const next = { ...result, activeSessions: [...active.values()], activeCount: active.size };
        if (JSON.stringify(next) !== JSON.stringify(observation)) { observation = next; changed(); }
        if (!watcher) {
          const file = findCodexDesktopStateDatabase();
          if (file) {
            watcher = fs.watch(path.dirname(file), { persistent: false }, (_, name) => {
              if (!name || name === path.basename(file) || name === path.basename(file) + '-wal') dirty();
            });
            watcher.on('error', () => { watcher?.close(); watcher = undefined; });
          }
        }
      } catch { /* Keep the last observation through owner disconnects. */ }
      finally {
        scanning = false;
        // event-driven-allow: rollout writes may not touch the SQLite index.
        schedule(again ? 1000 : 15_000);
        again = false;
      }
    }
    signal.addEventListener('abort', () => { clearTimeout(timer); watcher?.close(); }, { once: true });
    schedule(0);
  }

  async function readActiveCodexDesktopSessions(signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (!observation) throw new Error("Codex Desktop activity has not been observed yet.");
    const active = new Map(observation.activeSessions.map(row => [row.id, row]));
    const idle = new Set(observation.idleSessionIds);
    for (const [id, row] of transitions) {
      if (row.active) {
        idle.delete(id);
        if (!active.has(id)) active.set(id, { id, title: id });
      } else {
        active.delete(id);
        idle.add(id);
      }
    }
    return { ...observation, activeCount: active.size, activeSessions: [...active.values()], idleSessionIds: [...idle] };
  }

  async function readCodexSessionActivity(
    threads: readonly CodexDesktopThread[], signal?: AbortSignal
  ): Promise<ReadonlySet<string> | undefined> {
    if (!observation) return;
    const { activeSessions } = await readActiveCodexDesktopSessions(signal);
    const ids = new Set(activeSessions.map(row => row.id));
    return new Set(threads.filter(row => !row.archived && ids.has(row.id)).map(row => row.id));
  }

  async function renameCodexThread(params: {
    threadId: string;
    title: string;
    cwd: string;
  }): Promise<CodexThreadSummary> {
    const thread = readCodexDesktopThread(params.threadId);
    if (!thread) throw new Error(`Codex Desktop task was not found: ${params.threadId}`);
    if (thread.archived) throw new Error(`Codex Desktop task is archived: ${params.threadId}`);
    const title = normalizeCodexThreadTitle(params.title);
    await setCodexTaskName(thread.id, title, params.cwd);
    return {
      id: thread.id,
      title,
      updatedAt: new Date().toISOString(),
      cwd: thread.cwd,
      archived: false
    };
  }

  async function createCodexThread(params: GuardedCodexThreadCreate): Promise<CodexThreadCreateResult> {
    const normalizedParams = {
      ...params,
      title: normalizeCodexThreadTitle(params.title)
    };
    if (normalizedParams.prompt.trim() && !await desktopBridge.isReady()) {
      if (!options.createDesktopBridge && process.platform === "win32") {
        const initialDelivery = ensureCodexDesktopDeliveryMarkerForTest(normalizedParams.prompt);
        const created = await repairedDesktop.create({ ...normalizedParams, prompt: initialDelivery.prompt });
        if (created) return created;
      }
      throw new CodexDesktopPromptNotSentError("Codex Desktop 直连未就绪，未创建会话。请检查 Codex 连接器。");
    }
    const bootstrap = await bootstrapEmptyDesktopThread(normalizedParams);
    const created: CodexThreadCreateResult = {
      id: bootstrap.threadId,
      title: normalizedParams.title,
      updatedAt: new Date().toISOString(),
      source: "Codex Desktop task bootstrap",
      initialTurnStatus: normalizedParams.prompt.trim() ? "started" : "not-requested"
    };
    try {
      if (!normalizedParams.prompt.trim()) return created;
      normalizedParams.onCreationStage?.("initial_turn", bootstrap.threadId);
      const initialDelivery = ensureCodexDesktopDeliveryMarkerForTest(normalizedParams.prompt);
      await desktopBridge.deliver({
        threadId: bootstrap.threadId,
        prompt: initialDelivery.prompt,
        cwd: normalizedParams.cwd,
        sandbox: normalizedParams.sandbox,
        ...(normalizedParams.imagePaths?.length ? { imagePaths: normalizedParams.imagePaths } : {})
      });
      try {
        await waitForDesktopFirstMessage(bootstrap.threadId);
        await setCodexTaskName(bootstrap.threadId, normalizedParams.title, normalizedParams.cwd, bootstrap.client);
      } catch (error) {
        created.initialTurnError = `Desktop 已接收消息，但任务名恢复失败：${errorMessage(error)}`;
      }
    } catch (error) {
      created.initialTurnStatus = "failed";
      created.initialTurnError = errorMessage(error);
    } finally {
      bootstrap.client.close();
    }
    return created;
  }

  async function waitForCodexDesktopThreadForTest(
    params: { threadId: string; cwd: string; expectedName?: string; attempts?: number; delayMs?: number },
    dependencies: {
      read: (threadId: string) => CodexDesktopThread | null;
      wait: (delayMs: number) => Promise<void>;
    } = { read: readCodexDesktopThread, wait }
  ): Promise<CodexDesktopThread> {
    const attempts = Math.max(1, params.attempts ?? 20);
    const delayMs = Math.max(1, params.delayMs ?? 100);
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const thread = dependencies.read(params.threadId);
      if (thread) {
        // The task's own directory is reported to callers; an enabled Agent may drive a
        // task from another directory unless a limit is configured explicitly.
        if (!params.expectedName || thread.title === params.expectedName) return thread;
      }
      if (attempt + 1 < attempts) await dependencies.wait(delayMs);
    }
    throw new Error(params.expectedName
      ? `Codex Desktop sidebar Name was not available after waiting for the Desktop index: ${params.threadId}`
      : `Codex Desktop task was not found after waiting for the Desktop index: ${params.threadId}`);
  }

  async function sendCodexThreadMessage(params: {
    deliveryMode?: "queue";
    assertAuthorized?: () => void | Promise<void>;
    threadId: string;
    prompt: string;
    cwd: string;
    sandbox: CodexTurnSandbox;
    model?: string;
    reasoningEffort?: CodexDesktopReasoningEffort;
    imagePaths?: string[];
  }): Promise<CodexDesktopDelivery & { warning?: string }> {
    const thread = readCodexDesktopDeliveryThread(params.threadId);
    if (!thread) throw new Error(`Codex Desktop task was not found: ${params.threadId}`);
    if (thread.archived) throw new Error(`Codex Desktop task is archived: ${params.threadId}`);
    return deliverDesktopMessage({
      assertAuthorized: params.assertAuthorized,
      thread,
      deliveryMode: params.deliveryMode,
      prompt: params.prompt,
      cwd: params.cwd,
      sandbox: params.sandbox,
      model: params.model,
      reasoningEffort: params.reasoningEffort,
      imagePaths: params.imagePaths
    });
  }


  function monitorThreadFromDesktop(thread: CodexDesktopThread): CodexMonitorThread {
    return {
      id: thread.id,
      threadName: thread.title,
      updatedAt: thread.updatedAt,
      source: "Codex Desktop state + Desktop IPC",
      cwd: thread.cwd
    };
  }


  function bindDesktopThread(thread: CodexDesktopThread): CodexMonitorThread {
    const now = new Date().toISOString();
    writeState({
      ...readState(),
      monitorThreadId: thread.id,
      monitorThreadName: thread.title,
      monitorThreadCwd: thread.cwd,
      monitorThreadUpdatedAt: thread.updatedAt,
      monitorThreadSource: "Codex Desktop state + Desktop IPC",
      lastAutoDiscoveryAt: now,
      desktopHostRequired: true
    });
    return monitorThreadFromDesktop(thread);
  }


  function currentCodexThreadId(): string {
    const rememberedThreadId = readState().monitorThreadId;
    return isCodexTaskId(config.codexThreadId)
      ? config.codexThreadId
      : (isCodexTaskId(rememberedThreadId) ? rememberedThreadId : "");
  }


  function codexSessionDependencies(): CodexSessionResolverDependencies<CodexDesktopThread> {
    return {
      scope: desktopBridge,
      // readCodexDesktopThread is the canonical Desktop task read model: opaque
      // identity/workspace come from owner state, while the displayed title is
      // overlaid from the same index used by Desktop's left sidebar.
      read: async (candidateId) => readCodexDesktopThread(candidateId),
      list: async ({ title, cwd }) => listCodexDesktopThreads({
        query: title,
        limit: 10_000,
        allowedWorkspaces: [cwd]
      }),
      create: async () => {
        const created = await createCodexThread({
          title: config.codexThreadName,
          prompt: "",
          cwd: config.codexCwd,
          developerInstructions: "这是由 RabiRoute 创建并交给 Codex Desktop 执行的任务。实际消息仅通过 Desktop IPC 投递。",
          sandbox: "workspace-write"
        });
        return waitForCodexDesktopThreadForTest({
          threadId: created.id,
          cwd: config.codexCwd,
          expectedName: config.codexThreadName
        });
      }
    };
  }


  async function resolveMonitorThread(createIfMissing: boolean): Promise<{
    thread: CodexDesktopThread;
    replacementForThreadId?: string;
  } | null> {
    const previousThreadId = currentCodexThreadId();
    const resolution = await resolveCodexSession({
      threadId: previousThreadId,
      title: config.codexThreadName,
      cwd: config.codexCwd,
      createIfMissing
    }, codexSessionDependencies());

    if (resolution.kind === "ambiguous") {
      throw new Error(`Codex Desktop task name is ambiguous; select the exact task in RibiWebGUI: ${config.codexThreadName}`);
    }
    if (resolution.kind === "archived") {
      throw new Error(`Codex Desktop task is archived; restore it or select another task in RibiWebGUI: ${config.codexThreadName}`);
    }
    if (resolution.kind === "missing") return null;
    if (resolution.kind === "created") config.codexThreadId = resolution.thread.id;
    return {
      thread: resolution.thread,
      ...(resolution.kind === "created" && previousThreadId !== resolution.thread.id
        ? { replacementForThreadId: previousThreadId }
        : {})
    };
  }

  async function isCodexMonitorThreadActive(): Promise<boolean> {
    const resolved = await resolveMonitorThread(false);
    if (!resolved) return false;
    bindDesktopThread(resolved.thread);
    return codexDesktopThreadIsActive(resolved.thread);
  }


  function recordDeliveredNotification(
    thread: CodexDesktopThread,
    now: Date,
    deliveryId: string,
    replacementForThreadId?: string
  ): CodexMonitorThread {
    const nextState: CodexState = {
      ...readState(),
      monitorThreadId: thread.id,
      monitorThreadName: thread.title,
      monitorThreadCwd: thread.cwd,
      monitorThreadUpdatedAt: now.toISOString(),
      monitorThreadSource: "Codex Desktop state + Desktop IPC",
      notificationCount: (readState().notificationCount ?? 0) + 1,
      lastNotificationAt: now.toISOString(),
      lastDeliveryChannel: "desktop-ipc",
      lastDeliveryId: deliveryId,
      lastDeliveryStatus: "delivered",
      lastDeliveryDeliveredAt: now.toISOString(),
      lastNotificationError: "",
      lastNotificationErrorAt: "",
      desktopHostRequired: true,
      ...(replacementForThreadId !== undefined ? {
        bindingUpdateRequestedAt: now.toISOString(),
        bindingPreviousThreadId: replacementForThreadId,
        bindingThreadId: thread.id,
        bindingThreadName: thread.title,
        bindingWorkspace: thread.cwd
      } : {})
    };
    writeState(nextState);
    return {
      id: thread.id,
      threadName: thread.title,
      updatedAt: nextState.monitorThreadUpdatedAt ?? now.toISOString(),
      source: nextState.monitorThreadSource ?? "Codex Desktop IPC",
      cwd: thread.cwd
    };
  }


  async function deliverNotification(message: string, deliveryId: string, imagePaths: string[] = []): Promise<CodexMonitorThread> {
    const turnOptions = resolvePrimaryCodexTurnOptions(config);
    const previousThreadId = currentCodexThreadId();
    const resolution = await resolveAndDeliverCodexSession({
      threadId: currentCodexThreadId(),
      title: config.codexThreadName,
      cwd: config.codexCwd,
      prompt: message
    }, {
      ...codexSessionDependencies(),
      deliver: ({ thread, prompt }) => deliverDesktopMessage({
        thread,
        prompt,
        cwd: config.codexCwd,
        deliveryId,
        sandbox: "workspace-write",
        imagePaths,
        ...turnOptions
      }).then(() => undefined)
    }, ({ thread }) => {
      config.codexThreadId = thread.id;
      bindDesktopThread(thread);
    });
    return recordDeliveredNotification(
      resolution.thread,
      new Date(),
      deliveryId,
      resolution.kind === "created" && previousThreadId !== resolution.thread.id ? previousThreadId : undefined
    );
  }

  async function notifyCodex(message: string, imagePaths: string[] = []): Promise<CodexMonitorThread> {
    const result = notificationQueue.catch(() => undefined).then(async () => {
      const deliveryId = randomUUID();
      recordAcceptedDelivery(deliveryId);
      try {
        return await deliverNotification(message, deliveryId, imagePaths);
      } catch (error) {
        recordCodexFailure(error, deliveryId);
        throw error;
      }
    });
    notificationQueue = result;
    return result;
  }

  async function notifyCodexWhenIdle(message: string, turnOptions?: CodexNotificationTurnOptions): Promise<CodexIdleNotificationResult> {
    const deliveryTurnOptions = resolvePrimaryCodexTurnOptions(config, turnOptions);
    const result = notificationQueue.catch(() => undefined).then(async () => {
      const resolved = await resolveMonitorThread(true);
      if (!resolved) throw new Error("Codex Desktop task could not be resolved.");
      bindDesktopThread(resolved.thread);
      if (await codexDesktopThreadIsActive(resolved.thread)) {
        return { status: "busy", thread: monitorThreadFromDesktop(resolved.thread) } satisfies CodexIdleNotificationResult;
      }
      const deliveryId = randomUUID();
      recordAcceptedDelivery(deliveryId);
      try {
        await deliverDesktopMessage({
          thread: resolved.thread,
          prompt: message,
          cwd: config.codexCwd,
          deliveryId,
          sandbox: "workspace-write",
          ...deliveryTurnOptions
        });
        return {
          status: "delivered",
          thread: recordDeliveredNotification(
            resolved.thread,
            new Date(),
            deliveryId,
            resolved.replacementForThreadId
          )
        } satisfies CodexIdleNotificationResult;
      } catch (error) {
        recordCodexFailure(error, deliveryId);
        throw error;
      }
    });
    notificationQueue = result;
    return result;
  }
  return Object.freeze({ resolvePrimaryCodexTurnOptions, disposeCodexAdapterTransport, codexThreadMatchesConfiguredTargetForTest, codexThreadDeliveryTargetIsStaleForTest, normalizeCodexModelListForTest, listCodexModels, readCodexQuota, mergeCodexDesktopThreadsWithMetadataForTest, buildCodexBootstrapEnv, ensureCodexDesktopDeliveryMarkerForTest, listCodexThreads, readCodexThread, readActiveCodexDesktopSessions, codexThreadRuntimeStatusFromSourcesForTest, codexThreadIsActiveFromSourcesForTest, renameCodexThread, createCodexThread, waitForCodexDesktopThreadForTest, sendCodexThreadMessage, isCodexMonitorThreadActive, notifyCodex, notifyCodexWhenIdle, isCodexDesktopReady, primeCodexDesktopRepair,
    readCodexSessionActivity, observeActivity,
    watchCodexProgress: (...args: Parameters<CodexDesktopBridge["watchProgress"]>) => desktopBridge.watchProgress?.(...args)
  });
}

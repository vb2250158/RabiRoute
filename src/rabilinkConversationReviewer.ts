import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import {
  notifyCodex,
  notifyCodexWhenIdle,
  type CodexIdleNotificationResult,
  type CodexNotificationTurnOptions,
  type CodexMonitorThread
} from "./agentAdapters/codexNative.js";
import { appendAdapterLog } from "./history.js";
import {
  readRabiLinkConversationTimeline,
  rabiLinkConversationArchiveDir,
  rabiLinkConversationArchiveIndexPath,
  rabiLinkConversationLedgerPath,
  type RabiLinkConversationEntry
} from "./rabilinkConversationLedger.js";
import { observeIdentityEndpoint, resolveIdentityRelationContext, type IdentityEndpointLookup } from "./identityRelations.js";
import { identityContextLines } from "./routing/identityContext.js";
import { renderRabiDelivery } from "./shared/rabiMessage.js";
import { normalizeCodexReasoningEffort } from "./shared/gatewayConfigModel.js";

const DEFAULT_REVIEW_INTERVAL_MS = 5000;
const DEFAULT_REVIEW_SETTLE_MS = 4000;
const DEFAULT_REFLECTION_INTERVAL_MS = 30 * 60 * 1000;

type ReviewState = {
  schemaVersion: 1;
  lastScheduledUserEntryId?: string;
  lastHandledReviewRequestId?: string;
  lastScheduledAt?: string;
  lastDeliveryThreadId?: string;
  lastDeliveryThreadName?: string;
  lastDeliveryKind?: "manual" | "automatic" | "reflection";
};

export type RabiLinkConversationReviewResult =
  | { status: "idle" | "settling" | "disabled" | "busy"; pendingUserCount: number; manual: boolean; reflection: boolean }
  | { status: "delivered"; pendingUserCount: number; manual: boolean; reflection: boolean; prompt: string };

export type RabiLinkConversationReviewerOptions = {
  dataDir: string;
  routeProfileId: string;
  gatewayManagerUrl: string;
  agentRolePath?: string;
  agentRoleId?: string;
  autoReviewEnabled?: boolean;
  continuousReflectionEnabled?: boolean;
  intervalMs?: number;
  settleMs?: number;
  reflectionIntervalMs?: number;
  reflectionTurnOptions?: CodexNotificationTurnOptions;
  now?: () => number;
  notifyWhenIdle?: (message: string, turnOptions?: CodexNotificationTurnOptions) => Promise<CodexIdleNotificationResult>;
  notifyNow?: (message: string) => Promise<unknown>;
  onBackgroundError?: (error: unknown, trigger: string) => void;
};

export function resolveRabiLinkReflectionTurnOptions(variables: Record<string, string>): CodexNotificationTurnOptions | undefined {
  const model = variables.rabilinkReflectionModel?.trim();
  const effort = variables.rabilinkReflectionReasoningEffort?.trim();
  if (!model) {
    if (effort) throw new Error("rabilinkReflectionReasoningEffort requires rabilinkReflectionModel.");
    return undefined;
  }
  const reasoningEffort = normalizeCodexReasoningEffort(effort);
  if (effort && !reasoningEffort) throw new Error("Invalid rabilinkReflectionReasoningEffort.");
  return { model, ...(reasoningEffort ? { reasoningEffort } : {}) };
}

function optionalBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  const text = String(value ?? "").trim().toLowerCase();
  if (["1", "true", "yes", "on", "enabled"].includes(text)) return true;
  if (["0", "false", "no", "off", "disabled"].includes(text)) return false;
  return fallback;
}

function boundedNumber(value: unknown, fallback: number, min: number, max: number): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.round(number))) : fallback;
}

function reviewStatePath(dataDir: string): string {
  return path.join(path.resolve(dataDir), "rabilink-conversation-review-state.json");
}

function readReviewState(dataDir: string): ReviewState {
  const filePath = reviewStatePath(dataDir);
  try {
    const value = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<ReviewState>;
    return {
      schemaVersion: 1,
      lastScheduledUserEntryId: typeof value.lastScheduledUserEntryId === "string"
        ? value.lastScheduledUserEntryId || undefined
        : undefined,
      lastHandledReviewRequestId: typeof value.lastHandledReviewRequestId === "string"
        ? value.lastHandledReviewRequestId || undefined
        : undefined,
      lastScheduledAt: typeof value.lastScheduledAt === "string" && Number.isFinite(Date.parse(value.lastScheduledAt))
        ? value.lastScheduledAt
        : undefined,
      lastDeliveryThreadId: typeof value.lastDeliveryThreadId === "string"
        ? value.lastDeliveryThreadId || undefined
        : undefined,
      lastDeliveryThreadName: typeof value.lastDeliveryThreadName === "string"
        ? value.lastDeliveryThreadName || undefined
        : undefined,
      lastDeliveryKind: value.lastDeliveryKind === "manual"
        || value.lastDeliveryKind === "automatic"
        || value.lastDeliveryKind === "reflection"
        ? value.lastDeliveryKind
        : undefined
    };
  } catch {
    return { schemaVersion: 1 };
  }
}

function writeReviewState(dataDir: string, state: ReviewState): void {
  const filePath = reviewStatePath(dataDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    fs.renameSync(temporaryPath, filePath);
  } finally {
    try {
      fs.unlinkSync(temporaryPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

function entriesAfter(entries: RabiLinkConversationEntry[], entryId: string | undefined): RabiLinkConversationEntry[] {
  if (!entryId) return entries;
  const index = entries.findIndex((entry) => entry.entryId === entryId);
  return index >= 0 ? entries.slice(index + 1) : entries;
}

function latestEntry(entries: RabiLinkConversationEntry[]): RabiLinkConversationEntry | undefined {
  return entries.length ? entries[entries.length - 1] : undefined;
}

function routeProfileIds(entries: RabiLinkConversationEntry[]): string[] {
  return [...new Set(entries.flatMap(entry => entry.routeProfileId?.trim() ? [entry.routeProfileId.trim()] : []))];
}

function deliveredThread(value: unknown): CodexMonitorThread | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const candidate = value as Partial<CodexMonitorThread>;
  if (typeof candidate.id !== "string" || !candidate.id.trim()) return undefined;
  if (typeof candidate.threadName !== "string" || !candidate.threadName.trim()) return undefined;
  return candidate as CodexMonitorThread;
}

function roleResourcePath(agentRolePath: string | undefined, ...relativeParts: string[]): string {
  if (!agentRolePath) return "";
  const candidate = path.join(path.dirname(path.resolve(agentRolePath)), ...relativeParts);
  return fs.existsSync(candidate) ? candidate : "";
}

function resolveReviewPolicyPath(agentRolePath: string | undefined): string {
  return roleResourcePath(agentRolePath, "prompts", "rabilink-proactive-review.md")
    || roleResourcePath(agentRolePath, "prompts", "proactive-review.md");
}

function localEvidenceToolPath(agentRolePath: string | undefined): string {
  return roleResourcePath(agentRolePath, "tools", "collect-heartbeat-evidence.ps1");
}

export function buildRabiLinkConversationReviewPrompt(input: {
  ledgerPath: string;
  archiveDir: string;
  archiveIndexPath: string;
  routeProfileId: string;
  gatewayManagerUrl: string;
  agentRolePath?: string;
  reviewPolicyPath?: string;
  pendingUserEntries: RabiLinkConversationEntry[];
  pendingRouteProfileIds?: string[];
  identityLines?: string[];
  identityObservationUrl?: string;
  manual: boolean;
  reflection?: boolean;
}): string {
  const first = input.pendingUserEntries[0];
  const last = latestEntry(input.pendingUserEntries);
  const sendApiUrl = `${input.gatewayManagerUrl.replace(/\/+$/, "")}/api/agent/send`;
  const resolvedReviewPolicyPath = input.reviewPolicyPath || resolveReviewPolicyPath(input.agentRolePath);
  const evidenceToolPath = input.reflection ? localEvidenceToolPath(input.agentRolePath) : "";
  const localEvidenceLines = evidenceToolPath
    ? [
      "\n### 本机现场取证\n",
      "先用事件和已授权的低敏摘要判断。仅当补查会改变本轮行动、已有授权覆盖所需来源时，运行一次对应探针。",
      `\`${evidenceToolPath}\` 只启用本轮需要的采集选项。使用本机临时目录，原始材料只供本轮查看。`,
      "查看成功采样的一帧，记录来源、时间、事实与未知；前台窗口或探针活动不能证明用户正在操作，摄像头画面不用于身份、健康或情绪诊断。",
      "本机语音只读取已运行的 RabiRoute speech/RabiLink 摘要；不启动第二个常驻录音器。探针失败时回退到低敏元数据并保留未知，不因单个传感器失败结束本轮。",
      "查看后删除 manifest、屏幕图、摄像头图和证据临时目录，并核对已不存在；原始图像、音频和完整转写不得写入日记、记忆或任何外发消息。"
    ]
    : [];
  const proactiveSendBody = JSON.stringify({
    deliveryId: "<为本次发送生成稳定 ID；重试时保持不变>",
    sender: { agentType: "codex", sessionId: "<当前 Codex 会话的完整 ID>" },
    routeId: input.routeProfileId,
    channel: "rabilink",
    params: {
      proactive: true,
      source: "RabiLink active intelligence",
      targetDeviceIds: ["<当前 Route 已核对并获授权的手机设备 ID>"],
      presentation: ["text", "notification"]
    },
    payload: {
      type: "text",
      text: "<给用户的一句简短自然文本>"
    }
  });
  return [
    "### RabiLink 主动智能会话审阅\n",
    input.manual
      ? "用户刚刚在眼镜连接会话模式单击触摸板，要求你现在查看会话账本。若当前 turn 正在执行，这是一条引导：不要丢弃当前任务，在本轮下一个安全点完成审阅。"
      : input.reflection
        ? "固定 Codex 线程当前空闲。这是一次主动智能连续反思：即使没有新语音，也要结合账本、计划、承诺和本地工作状态，重新判断用户正在做什么、接下来可能需要什么。"
        : "RabiRoute 检测到固定 Codex 线程空闲，并发现尚未审阅的设备观察记录。",
    "这不是一条可直接回答的转写正文。不要只根据本提示猜测用户说了什么。",
    "",
    `\n- 统一会话账本：${input.ledgerPath}`,
    `- 历史会话索引：${input.archiveIndexPath}`,
    `- 历史会话目录：${input.archiveDir}`,
    `- 本次新增用户记录：${input.pendingUserEntries.length}`,
    `- 新增范围：${first?.entryId || "无新增用户记录"} -> ${last?.entryId || "无新增用户记录"}`,
    `- 记录时间：${first?.recordedAt || "无新增记录"} -> ${last?.recordedAt || "无新增记录"}`,
    `- 本次涉及 Route：${input.pendingRouteProfileIds?.join(", ") || input.routeProfileId}`,
    `- 当前角色：${input.agentRolePath || "使用当前线程已绑定角色"}`,
    input.identityLines?.length ? `\n### 身份定位\n\n${input.identityLines.join("\n")}` : "",
    input.identityObservationUrl
      ? `本次若出现新的、可核对身份线索，只能 POST ${input.identityObservationUrl} 追加候选观察；说话习惯一致性可以辅助共用账号的本条消息归因，但不能单独确认身份。`
      : "",
    resolvedReviewPolicyPath ? `先完整读取并遵循主动审阅策略：${resolvedReviewPolicyPath}` : "主动审阅策略：使用本提示中的默认策略",
    "",
    "\n### 审阅范围\n",
    "1. 用结构化方式读取当前 JSONL。每行是一条 JSON；用户观察、Agent 已投递消息和手动审阅请求都在同一条时间线上。新增范围可能跨分卷；当前文件找不到起始 entryId 时，必须读取历史索引并在归档中找到它。",
    input.reflection
      ? "2. 本次可能没有新增用户记录。回看当前账本中足够的用户与 Agent 消息，并检查当前角色目录内相关计划、任务、记忆或最近工具结果；需要跨会话恢复语境时，先读历史索引，再按文件名读取日期归档。"
      : "2. 阅读全部本次新增用户记录，并回看当前账本中足够的先前用户与 Agent 消息；需要跨会话恢复语境时，先读历史索引，再按文件名读取日期归档。归档只分割原始数据，没有摘要。",
    "3. 区分明确对你说的话、环境交谈、媒体声音、半句话和 ASR 噪声。不要把持续录音中的每句话都当成命令。",
    "4. 结合记录判断当前意图、阻碍和下一步；区分事实、推断与未知。",
    "5. 根据当前情景、用户偏好和人格判断是否开口。合适时可以先发一条有具体由来的日常分享、共同话题或关心，也可以回复请求、提醒重要变化或推进已承担的事。背景音、重复记录和低置信片段用于理解情景，需有新的可靠线索才能据此开场。",
    "6. 任何外发、删除、购买、设备控制或配置高风险动作仍需遵守 RabiRoute 安全门；不要因为旁听到一句话就擅自执行。",
    ...localEvidenceLines,
    `\n### 回传参数\n\nPOST ${sendApiUrl}\n\n下例为手机文字。先核对当前会话、发送能力和获授权目标。眼镜被明确选作当前接收端且适合听时，使用相应眼镜目标和语音呈现。多个 Route 按记录的 routeProfileId 分别投递。\n\n\`\`\`json\n${proactiveSendBody}\n\`\`\``,
    "RabiLink 的 ok=true 且 status=sent 表示中转接受。按原 deliveryId 核对目标设备的接收回执；结果不明时保留原请求和目标。用户只看自然的消息正文，内部判断和诊断留在工作会话。",
    input.manual
      ? "这是用户手动要求审阅：在原会话与接收端简短确认，给出眼下最有用的一点。"
      : "有合适的话要说时，通过已授权的目标消息端实际发出。场景或话题还不合适时，可以静默准备，在 Codex 线程内简短记录判断。"
  ].filter(Boolean).join("\n");
}

export class RabiLinkConversationReviewer {
  private readonly dataDir: string;
  private readonly routeProfileId: string;
  private readonly gatewayManagerUrl: string;
  private readonly agentRolePath: string;
  private readonly agentRoleId: string;
  private readonly autoReviewEnabled: boolean;
  private readonly continuousReflectionEnabled: boolean;
  private readonly intervalMs: number;
  private readonly settleMs: number;
  private readonly reflectionIntervalMs: number;
  private readonly reflectionTurnOptions?: CodexNotificationTurnOptions;
  private readonly now: () => number;
  private readonly notifyWhenIdle: NonNullable<RabiLinkConversationReviewerOptions["notifyWhenIdle"]>;
  private readonly notifyNow: (message: string) => Promise<unknown>;
  private readonly onBackgroundError: (error: unknown, trigger: string) => void;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private reflectionTimer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<RabiLinkConversationReviewResult> | null = null;
  private wakeQueued = false;

  constructor(options: RabiLinkConversationReviewerOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.routeProfileId = options.routeProfileId;
    this.gatewayManagerUrl = options.gatewayManagerUrl.replace(/\/+$/, "");
    this.agentRolePath = options.agentRolePath ? path.resolve(options.agentRolePath) : "";
    this.agentRoleId = options.agentRoleId?.trim() || "";
    this.autoReviewEnabled = options.autoReviewEnabled !== false;
    this.continuousReflectionEnabled = options.continuousReflectionEnabled !== false;
    this.reflectionTurnOptions = options.reflectionTurnOptions && Object.freeze({ ...options.reflectionTurnOptions });
    this.intervalMs = boundedNumber(options.intervalMs, DEFAULT_REVIEW_INTERVAL_MS, 1000, 60000);
    this.settleMs = boundedNumber(options.settleMs, DEFAULT_REVIEW_SETTLE_MS, 0, 60000);
    this.reflectionIntervalMs = boundedNumber(
      options.reflectionIntervalMs,
      DEFAULT_REFLECTION_INTERVAL_MS,
      60 * 1000,
      24 * 60 * 60 * 1000
    );
    this.now = options.now ?? Date.now;
    this.notifyWhenIdle = options.notifyWhenIdle ?? notifyCodexWhenIdle;
    this.notifyNow = options.notifyNow ?? notifyCodex;
    this.onBackgroundError = options.onBackgroundError ?? ((error, trigger) => {
      appendAdapterLog("rabilink", {
        level: "warning",
        event: "conversation_review_deferred",
        message: "RabiLink conversation review was deferred because the Codex runtime is temporarily unavailable.",
        data: {
          trigger,
          error: error instanceof Error ? error.message : String(error)
        }
      });
    });
  }

  start(): void {
    if (this.retryTimer || this.reflectionTimer) return;
    this.checkInBackground("startup");
    this.armReflection();
  }

  stop(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.reflectionTimer) clearTimeout(this.reflectionTimer);
    this.retryTimer = null;
    this.reflectionTimer = null;
  }

  wake(): void {
    if (this.reflectionTimer) {
      clearTimeout(this.reflectionTimer);
      this.reflectionTimer = null;
    }
    if (this.running) {
      this.wakeQueued = true;
      return;
    }
    this.checkInBackground("wake");
  }

  check(): Promise<RabiLinkConversationReviewResult> {
    if (this.running) return this.running;
    const run = this.checkInternal().finally(() => {
      if (this.running === run) this.running = null;
      if (this.wakeQueued) {
        this.wakeQueued = false;
        queueMicrotask(() => { this.checkInBackground("queued_wake"); });
      }
    });
    this.running = run;
    return run;
  }

  private checkInBackground(trigger: string): void {
    void this.check()
      .then(result => {
        if (result.status === "settling" || result.status === "busy") {
          this.scheduleRetry(result.status);
        } else {
          this.armReflection();
        }
      })
      .catch((error) => {
        this.scheduleRetry("error");
        try {
          this.onBackgroundError(error, trigger);
        } catch (reportError) {
          console.error(
            `RabiLink conversation review error reporting failed: ${reportError instanceof Error ? reportError.message : String(reportError)}`
          );
        }
      });
  }

  private scheduleRetry(reason: string): void {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.checkInBackground(`retry_${reason}`);
    }, this.intervalMs);
    this.retryTimer.unref?.();
  }

  private armReflection(): void {
    if (!this.continuousReflectionEnabled || this.reflectionTimer) return;
    const entries = readRabiLinkConversationTimeline(this.dataDir);
    if (entries.length === 0) return;
    const state = readReviewState(this.dataDir);
    const lastScheduledAt = Date.parse(state.lastScheduledAt || "");
    const latestLedgerAt = Date.parse(latestEntry(entries)?.recordedAt || "");
    const baseline = Number.isFinite(lastScheduledAt) ? lastScheduledAt : latestLedgerAt;
    const delayMs = Number.isFinite(baseline)
      ? Math.max(0, baseline + this.reflectionIntervalMs - this.now())
      : this.reflectionIntervalMs;
    this.reflectionTimer = setTimeout(() => {
      this.reflectionTimer = null;
      this.checkInBackground("reflection_timer");
    }, Math.min(2_147_000_000, delayMs));
    this.reflectionTimer.unref?.();
  }

  private async checkInternal(): Promise<RabiLinkConversationReviewResult> {
    const entries = readRabiLinkConversationTimeline(this.dataDir);
    const state = readReviewState(this.dataDir);
    const pendingUserEntries = entriesAfter(entries, state.lastScheduledUserEntryId)
      .filter((entry) => entry.direction === "user_to_agent" && entry.requiresReview === true);
    const pendingReviewRequests = entriesAfter(entries, state.lastHandledReviewRequestId)
      .filter((entry) => entry.kind === "review_request" && entry.reviewRequested === true);
    const manual = pendingReviewRequests.length > 0;
    const lastScheduledAt = Date.parse(state.lastScheduledAt || "");
    const latestLedgerAt = Date.parse(latestEntry(entries)?.recordedAt || "");
    const reflectionBaseline = Number.isFinite(lastScheduledAt) ? lastScheduledAt : latestLedgerAt;
    const reflectionDue = !manual
      && this.continuousReflectionEnabled
      && entries.length > 0
      && Number.isFinite(reflectionBaseline)
      && this.now() - reflectionBaseline >= this.reflectionIntervalMs;
    const reflection = reflectionDue
      && (pendingUserEntries.length === 0 || !this.autoReviewEnabled);

    if (!manual && pendingUserEntries.length === 0 && !reflection) {
      return { status: "idle", pendingUserCount: 0, manual: false, reflection: false };
    }
    if (!manual && pendingUserEntries.length > 0 && !this.autoReviewEnabled && !reflection) {
      return { status: "disabled", pendingUserCount: pendingUserEntries.length, manual: false, reflection };
    }
    const newestUser = latestEntry(pendingUserEntries);
    const newestUserTime = newestUser ? Date.parse(newestUser.recordedAt) : 0;
    if (!manual && newestUserTime > 0 && this.now() - newestUserTime < this.settleMs) {
      return { status: "settling", pendingUserCount: pendingUserEntries.length, manual: false, reflection: false };
    }

    const identityEndpoints = new Map<string, IdentityEndpointLookup>();
    for (const entry of pendingUserEntries) for (const endpoint of entry.identityEndpoints ?? []) {
      identityEndpoints.set(`${endpoint.platform}\0${endpoint.endpointIdentityNamespace}\0${endpoint.senderStableId}`, endpoint);
    }
    const identityLines: string[] = [];
    if (this.agentRolePath && identityEndpoints.size > 0) {
      const roleDir = path.dirname(this.agentRolePath);
      let index = 0;
      for (const endpoint of identityEndpoints.values()) {
        observeIdentityEndpoint(roleDir, endpoint);
        const context = resolveIdentityRelationContext(roleDir, endpoint);
        if (!context) continue;
        index += 1;
        if (identityEndpoints.size > 1) identityLines.push(`消息端账号 ${index}：`);
        identityLines.push(...identityContextLines(context));
      }
    }

    const reviewPolicyPath = resolveReviewPolicyPath(this.agentRolePath);
    const requestedRouteProfileId = [...(manual ? pendingReviewRequests : pendingUserEntries)].reverse()
      .map((entry) => entry.routeProfileId?.trim())
      .find((value): value is string => Boolean(value));
    const pendingRouteProfileIds = routeProfileIds([...pendingUserEntries, ...pendingReviewRequests]);
    const reviewContent = buildRabiLinkConversationReviewPrompt({
      ledgerPath: rabiLinkConversationLedgerPath(this.dataDir),
      archiveDir: rabiLinkConversationArchiveDir(this.dataDir),
      archiveIndexPath: rabiLinkConversationArchiveIndexPath(this.dataDir),
      routeProfileId: requestedRouteProfileId || this.routeProfileId,
      gatewayManagerUrl: this.gatewayManagerUrl,
      agentRolePath: this.agentRolePath,
      reviewPolicyPath: reviewPolicyPath && fs.existsSync(reviewPolicyPath) ? reviewPolicyPath : undefined,
      pendingUserEntries,
      pendingRouteProfileIds,
      identityLines,
      identityObservationUrl: this.agentRoleId
        ? `${this.gatewayManagerUrl}/api/roles/${encodeURIComponent(this.agentRoleId)}/identity-relations/observations`
        : undefined,
      manual,
      reflection
    });
    const prompt = renderRabiDelivery({
      messageSource: {
        type: "system",
        eventType: manual ? "rabilink_review_request" : reflection ? "rabilink_reflection" : "rabilink_auto_review",
        eventName: manual ? "RabiLink 手动复盘" : reflection ? "RabiLink 定期复盘" : "RabiLink 自动复盘",
        eventId: randomUUID(),
        routeId: requestedRouteProfileId || this.routeProfileId
      },
      messageContent: reviewContent,
      escapeMessageContentHeaders: false
    });

    let deliveryThread: CodexMonitorThread | undefined;
    if (manual) {
      deliveryThread = deliveredThread(await this.notifyNow(prompt));
    } else {
      const delivery = await this.notifyWhenIdle(prompt, reflection ? this.reflectionTurnOptions : undefined);
      if (delivery.status === "busy") {
        return { status: "busy", pendingUserCount: pendingUserEntries.length, manual: false, reflection };
      }
      deliveryThread = delivery.thread;
    }

    writeReviewState(this.dataDir, {
      schemaVersion: 1,
      lastScheduledUserEntryId: latestEntry(pendingUserEntries)?.entryId ?? state.lastScheduledUserEntryId,
      lastHandledReviewRequestId: latestEntry(pendingReviewRequests)?.entryId ?? state.lastHandledReviewRequestId,
      lastScheduledAt: new Date(this.now()).toISOString(),
      lastDeliveryThreadId: deliveryThread?.id,
      lastDeliveryThreadName: deliveryThread?.threadName,
      lastDeliveryKind: manual ? "manual" : reflection ? "reflection" : "automatic"
    });
    appendAdapterLog("rabilink", {
      event: manual
        ? "conversation_review_guided"
        : reflection
          ? "conversation_reflection_scheduled"
          : "conversation_review_scheduled",
      message: manual
        ? "Touchpad review request was delivered to the current Codex turn or started as a new turn."
        : reflection
          ? "A periodic active-intelligence reflection was delivered after the Codex thread became idle."
          : "Unreviewed RabiLink observations were delivered after the Codex thread became idle.",
      data: {
        ledgerPath: rabiLinkConversationLedgerPath(this.dataDir),
        pendingUserCount: pendingUserEntries.length,
        manual,
        reflection,
        deliveryThreadId: deliveryThread?.id,
        deliveryThreadName: deliveryThread?.threadName
      }
    });
    return { status: "delivered", pendingUserCount: pendingUserEntries.length, manual, reflection, prompt };
  }
}

let defaultReviewer: RabiLinkConversationReviewer | null = null;

export function startDefaultRabiLinkConversationReviewer(): RabiLinkConversationReviewer | null {
  if (config.primaryAgentAdapter !== "codex") {
    appendAdapterLog("rabilink", {
      level: "warning",
      event: "conversation_reviewer_disabled",
      message: "RabiLink conversation review currently requires Codex Desktop as the primary Agent."
    });
    return null;
  }
  if (defaultReviewer) return defaultReviewer;
  const variables = config.routeVariables;
  const autoReviewEnabled = optionalBoolean(variables.rabilinkAutoReview, true);
  const gatewayManagerUrl = process.env.GATEWAY_MANAGER_URL?.trim() || process.env.RABIROUTE_MANAGER_URL?.trim();
  if (!gatewayManagerUrl) {
    throw new Error("GATEWAY_MANAGER_URL or RABIROUTE_MANAGER_URL is required for RabiLink conversation review.");
  }
  defaultReviewer = new RabiLinkConversationReviewer({
    dataDir: config.memoryDataDir,
    routeProfileId: process.env.GATEWAY_ID?.trim() || config.routeProfiles[0]?.id || "rabilink",
    gatewayManagerUrl,
    agentRolePath: config.agentRolePath,
    agentRoleId: config.agentRoleId,
    autoReviewEnabled,
    continuousReflectionEnabled: optionalBoolean(variables.rabilinkContinuousReflection, autoReviewEnabled),
    reflectionTurnOptions: resolveRabiLinkReflectionTurnOptions(variables),
    intervalMs: boundedNumber(variables.rabilinkReviewIntervalMs, DEFAULT_REVIEW_INTERVAL_MS, 1000, 60000),
    settleMs: boundedNumber(variables.rabilinkReviewSettleMs, DEFAULT_REVIEW_SETTLE_MS, 0, 60000),
    reflectionIntervalMs: boundedNumber(
      variables.rabilinkReflectionIntervalMinutes == null
        ? DEFAULT_REFLECTION_INTERVAL_MS
        : Number(variables.rabilinkReflectionIntervalMinutes) * 60 * 1000,
      DEFAULT_REFLECTION_INTERVAL_MS,
      60 * 1000,
      24 * 60 * 60 * 1000
    )
  });
  defaultReviewer.start();
  return defaultReviewer;
}

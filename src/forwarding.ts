import path from "node:path";
import { beginRoleWork, RoleLifecycleError } from "./roleLifecycle.js";
import { getTimeoutMs } from "./shared/timeoutSettings.js";
import { executeAgentDelivery } from "./automation/agentDelivery.js";
import { deliverSessionOnce, pendingSessionReceiptId, resolvePrimarySessionOnce, sessionDeliveryWasNotStarted, SessionDeliveryStateUnavailableError, type SessionDeliveryTurnOptions } from "./automation/sessionDelivery.js";
import { resolveAgentDeliveryExecutor, type AgentSessionDestination, type AgentDsBotDestination } from "./shared/agentDeliveryTarget.js";
import { getPlan } from "./roleKnowledge.js";
import { createAgentAdapter } from "./agentAdapters/agentAdapter.js";
import { requestInstanceThread, instanceWorkerStateDirectory } from "./agentAdapters/instanceClient.js";
import { isRouteAgentTargetEnabled, resolvePrimaryAgentTarget, peerRouteAgentSession, type RouteAgentTarget } from "./shared/routeAgentTargets.js";
import { createHash } from "node:crypto";
import fs from "node:fs";
import type { AgentAdapterType } from "./agentAdapters/types.js";
import { agentAdapterManifest, agentAdapterSupportsLifecycleHooks, agentAdapterSupportsManagedTaskFeature, isPlanAssistantAgentType, type PlanAssistantAgentType } from "./shared/agentAdapterCapabilities.js";
import {
  measurePerformanceOperation,
  measureSyncPerformanceOperation
} from "./performance/performanceInstrumentation.js";
import { PERFORMANCE_OPERATIONS } from "./shared/performanceOperations.js";
import { currentAgentAdapterGeneration, publishedAgentAdapterProviders } from "./runtime/agentAdapterProviders.js";
import { config, rolePathsForRoute, runtimeLayout, type NotificationRule, type RouteProfile } from "./config.js";
import { originalChatFromIngress, registerOriginalChat, registerRabiLinkMessageSource, type OriginalChat } from "./automation/originalChat.js";
import { prepareMobileDsBotReply } from "./automation/mobileDsBotReply.js";
import { renderPeerRouteSourceContext } from "./shared/rabiMessage.js";
import {
  appendAgentPacketToDir,
  appendFeishuMessageToDir,
  appendQqBotMessageToDir,
  appendAdapterLogToDir,
  appendGroupMessageToDir,
  appendHeartbeatEventToDir,
  appendManualTriggerEventToDir,
  appendPrivateMessageToDir,
  appendVoiceTranscriptEventToDir,
  appendWeComMessageToDir,
  appendWeixinMessageToDir
} from "./history.js";
import {
  automationRunId,
  claimAutomationRun,
  executeScriptAutomation,
  finishAutomationRun,
  matchingMessageScriptAutomations,
  matchingRecordOnlyAutomations
} from "./automation/personaAutomationRuntime.js";
import { recordPersonaAutomationMessage, type AutomationMessage } from "./automation/personaAutomationHistory.js";
import { buildAgentPacket } from "./routing/agentPacket.js";
import { fetchPrimaryAgentSession, fetchRoleContextProjection, RoleContextProjectionError } from "./manager/roleContextProjection.js";
import { projectAllDayMessage } from "./manager/allDayMessageIngress.js";
import { requiresExplicitEventRule, messageEventCategory } from "./shared/personaEventTypes.js";
import { fetchRemotePersonaSnapshot, routeWithRemotePersonaConfig, type RemotePersonaSnapshot } from "./routing/remotePersonaClient.js";
import { renderRabiDelivery, type RabiDeliveryEnvelope, type RabiMessageSource } from "./shared/rabiMessage.js";
import { observeIdentityEndpoint } from "./identityRelations.js";
import { identityEndpointsForForward } from "./routing/identityContext.js";
import { recordConversationSituation } from "./conversationSituationStore.js";
import {
  createRouteDecision,
  isGroupRecord,
  isHeartbeatRecord,
  isManualTriggerRecord,
  isWeComRecord,
  isFeishuRecord,
  isQqBotRecord,
  isWeixinRecord,
  isVoiceTranscriptRecord
} from "./routing/routeDecision.js";
import type {
  ForwardLogKind,
  ForwardRecord,
  ForwardRouteKind,
  ForwardTemplateValues
} from "./routing/types.js";
import {
  appendDeliveryReplayAttempt,
  createDeliveryReplayAttemptId,
  type DeliveryReplayPacket
} from "./deliveryReplayLedger.js";
import {
  appendMessageContextToDir,
} from "./messageContextStore.js";
import { messageContextScopeForForward } from "./routing/messageContextScope.js";
import { logicalMessageAdapterForRecord } from "./routing/messageContextScope.js";
import {
  MessageGroupDeliveryNotReplayableError,
  MessageGroupingQueue,
  messageGroupingStatePath,
  type PendingMessageGroup
} from "./messageGrouping.js";
import {
  mergePendingMessageGroup,
  messageGroupEnqueueInputForForward
} from "./routing/messageGroupingForward.js";
import { createMessageAgentPoolOwner, MessageAgentPool, messageAgentPoolStatePath, requestMessageAgentManager } from "./messageAgentPool.js";
import { MemoryConsolidationAgent, memoryConsolidationAgentStatePath } from "./memoryConsolidationAgent.js";
import {
  findReferencedAgentSenders,
  sendMessageProcessingManagerCommand
} from "./messageProcessing/managerClient.js";
import type { MessageAgentReferencedSender } from "./messageProcessing/referencedAgentSender.js";
import { collectMessageGroupSourceEvidence, type MessageGroupSourceEvidence } from "./messageProcessing/sourceEvidence.js";
import {
  DEFAULT_MESSAGE_PROCESSING_AGENT_MODEL,
  DEFAULT_MESSAGE_PROCESSING_AGENT_REASONING_EFFORT,
  primaryMessageProcessingAgentAdapter,
  routePrimaryDsBot,
  normalizeMessageGroupingPolicy,
  type NormalizedMessageGroupingPolicy,
  type RecentMessageEndpoint
} from "./shared/gatewayConfigModel.js";

export type {
  ForwardRouteKind,
  ForwardTemplateValues
} from "./routing/types.js";

export type ForwardDeliveryStatus = "delivered" | "routed" | "missed" | "failed" | "skipped";
export type ForwardDeliveryReason = "role_archived" | "role_unavailable" | "no_active_route_profile" | "no_matching_rule" | "record_only" | "low_signal_voice_transcript" | "no_agent_adapter" | "agent_busy" | "remote_persona_unavailable" | "remote_persona_automation_remote_only";

export type ForwardAdapterOutcome = {
  routeId: string;
  ruleId: string;
  adapter: AgentAdapterType;
  status: "delivered" | "handed_off" | "failed";
  error?: string;
  deliveryWasNotStarted?: boolean;
  pendingReceiptId?: string;
  deliveryNeedsConfirmation?: true;
};

export type ForwardRouteDeliveryResult = {
  routeId: string;
  routeName: string;
  status: ForwardDeliveryStatus;
  matchedRuleIds: string[];
  matchedRuleCount: number;
  sentPacketCount: number;
  adapterOutcomes: ForwardAdapterOutcome[];
  reason?: ForwardDeliveryReason;
};

export type ForwardDeliveryResult = {
  routeKind: ForwardRouteKind;
  messageId: string;
  status: ForwardDeliveryStatus;
  matchedRuleIds: string[];
  matchedRuleCount: number;
  sentPacketCount: number;
  adapterOutcomes: ForwardAdapterOutcome[];
  routes: ForwardRouteDeliveryResult[];
  reason?: ForwardDeliveryReason;
};

function agentDeliveryNeedsConfirmation(error: unknown): boolean {
  return (error as { code?: unknown } | undefined)?.code === "AGENT_DELIVERY_UNCONFIRMED";
}

export function assertMessageGroupDeliveryResult(
  groupId: string,
  result: Pick<ForwardDeliveryResult, "status" | "adapterOutcomes">
): void {
  if (result.status !== "failed") return;
  const errors = result.adapterOutcomes.map(outcome => outcome.error).filter(Boolean).join("; ");
  const message = `Message group ${groupId}: ${errors || "delivery failed"}`;
  if (result.adapterOutcomes.some(outcome => outcome.deliveryNeedsConfirmation || outcome.status !== "failed")) {
    throw new MessageGroupDeliveryNotReplayableError(message);
  }
  throw new Error(message);
}

export type ForwardMessageOptions = {
  appendRoleRecord?: boolean;
  logReplayAttempt?: boolean;
  replayOfAttemptId?: string;
  replayPackets?: DeliveryReplayPacket[];
  requireStoredReplayState?: boolean;
  recordInbound?: boolean;
  messageGroup?: PendingMessageGroup;
  signal?: AbortSignal;
  builtinRabiLinkChat?: boolean;
  builtinRoleChat?: boolean;
  onRabiLinkChatDelivered?: () => void;
  rabiLinkAnswerTarget?: AgentSessionDestination;
  scheduledAutomation?: Readonly<{ route: RouteProfile; skipWhenAgentBusy: boolean; scheduledAt?: string }>;
};

const builtinRabiLinkChatRule: NotificationRule = {
  id: "rabilink-mobile-chat",
  name: "RabiLink 手机聊天",
  enabled: true,
  routeKinds: ["rabilink"],
  agentTarget: { kind: "recipient", recipientId: "primary" },
  template: ""
};

const messageAgentPool = createMessageAgentPoolOwner();
let memoryConsolidationAgent: MemoryConsolidationAgent | undefined;
let messageGroupingQueue: MessageGroupingQueue | undefined;
let memoryConsolidationAgentScope = "";

/** Clears process-local grouping workers so tests and runtime reconfiguration do not reuse stale gateway settings. */
export function resetMessageProcessingRuntime(): void {
  messageGroupingQueue?.close();
  messageGroupingQueue = undefined;
  messageAgentPool.reset();
  memoryConsolidationAgent = undefined;
  memoryConsolidationAgentScope = "";
}

function primaryManagedAgentBinding(): {
  agentAdapter: PlanAssistantAgentType;
  sessionId: string;
  sessionName: string;
  workspace: string;
} | undefined {
  const target = resolvePrimaryAgentTarget(config);
  const peer = peerRouteAgentSession(config);
  if (peer && target && isPlanAssistantAgentType(target.provider)) {
    return peer.sessionId && peer.workspace ? {
      agentAdapter: target.provider, sessionId: peer.sessionId,
      sessionName: peer.sessionName || peer.sessionId, workspace: peer.workspace
    } : undefined;
  }
  if (target?.binding) return undefined;
  const provider = target && publishedAgentAdapterProviders(currentAgentAdapterGeneration()).get(target.provider);
  const port = provider?.serviceEndpoint as { configuredSession?(): {agentAdapter: string; sessionId: string; sessionName: string; workspace: string} | undefined } | undefined;
  const binding = port?.configuredSession?.();
  if (binding && isPlanAssistantAgentType(binding.agentAdapter)) return binding;
  return undefined;
}

function managedAgentExecution() {
  const target = resolvePrimaryAgentTarget(config);
  const instanceBinding = target?.binding;
  const binding = primaryManagedAgentBinding();
  if (!instanceBinding) return { binding, dataDir: config.dataDir, dependencies: {} };
  if (!binding || binding.agentAdapter !== target.provider) throw new Error("Explicit Route target type, full session ID and workspace are required.");
  return { binding, dataDir: instanceWorkerStateDirectory(config.dataDir, instanceBinding, binding.sessionId),
    dependencies: { request: (payload: Record<string, unknown>) => requestInstanceThread(instanceBinding, { ...payload, agentAdapter: binding.agentAdapter }) } };
}

function primaryAgentTurnOptions(): SessionDeliveryTurnOptions {
  const target = resolvePrimaryAgentTarget(config);
  if (target?.provider !== "codex") return {};
  if (!target.binding) {
    const provider = publishedAgentAdapterProviders(currentAgentAdapterGeneration()).get("codex");
    const port = provider?.serviceEndpoint as { configuredTurnOptions?(): SessionDeliveryTurnOptions } | undefined;
    if (port?.configuredTurnOptions) return port.configuredTurnOptions();
  }
  return { model: config.agentModel };
}

function messageAgentPoolBinding() {
  const adapter = primaryMessageProcessingAgentAdapter(config);
  const policy = adapter ? config.messageProcessingAgents[adapter] : undefined;
  if (!adapter || !policy) throw new Error("Message processing Agent is not configured for the primary Agent.");
  const execution = managedAgentExecution();
  const { binding } = execution;
  if (binding?.agentAdapter !== adapter) throw new Error("Message processing Agent has no primary session binding.");
  const key = JSON.stringify([execution.dataDir, adapter, binding.sessionId, binding.sessionName, binding.workspace, policy]);
  return { key, create: () => new MessageAgentPool({
    statePath: messageAgentPoolStatePath(execution.dataDir),
    managerBaseUrl: managerBaseUrl(),
    sourceThreadName: binding.sessionName,
    sourceThreadId: binding.sessionId,
    agentAdapter: binding.agentAdapter,
    workspace: binding.workspace,
    roleId: config.agentRoleId,
    roleDeviceId: config.agentRoleDeviceId,
    rolePath: config.agentRolePath,
    model: policy.model || DEFAULT_MESSAGE_PROCESSING_AGENT_MODEL,
    reasoningEffort: policy.reasoningEffort || DEFAULT_MESSAGE_PROCESSING_AGENT_REASONING_EFFORT,
    maxAgents: policy.maxAgents
  }, execution.dependencies) };
}

async function activeMemoryConsolidationAgent(): Promise<MemoryConsolidationAgent> {
  const execution = await managedAgentExecution();
  const { binding } = execution;
  if (memoryConsolidationAgent && memoryConsolidationAgentScope === execution.dataDir) return memoryConsolidationAgent;
  if (!binding) {
    throw new Error("Primary Agent session id and workspace are required for the dedicated memory consolidation Agent.");
  }
  memoryConsolidationAgent = new MemoryConsolidationAgent({
    statePath: memoryConsolidationAgentStatePath(execution.dataDir),
    managerBaseUrl: managerBaseUrl(),
    sourceThreadName: binding.sessionName,
    sourceThreadId: binding.sessionId,
    agentAdapter: binding.agentAdapter,
    workspace: binding.workspace,
    roleId: config.agentRoleId,
    model: config.codexMemoryConsolidationAgentModel
  }, execution.dependencies);
  memoryConsolidationAgentScope = execution.dataDir;
  return memoryConsolidationAgent;
}

function managerBaseUrl(): string {
  const value = process.env.GATEWAY_MANAGER_URL?.trim();
  if (!value) {
    throw new Error("GATEWAY_MANAGER_URL was not supplied by the owning RabiRoute Manager.");
  }
  return value.replace(/\/+$/, "");
}

async function recoverMobileCodexDesktop(signal: AbortSignal): Promise<void> {
  const manager = new URL(managerBaseUrl());
  if (manager.protocol !== "http:" || !["127.0.0.1", "[::1]", "localhost"].includes(manager.hostname)) return;
  try {
    const meta = await fetch(new URL("/meta", manager), {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]), redirect: "error"
    });
    if (!meta.ok) return;
    const identity = await meta.json();
    if (identity.health?.live !== true || !identity.applicationGenerationId || !identity.managerInstanceId) return;
    // The repair owner continues once it has admitted the restart. Keep Relay's claim
    // available for the original receipt while the Desktop process comes back.
    const response = await fetch(new URL("/api/agent-adapters/codex-desktop-repair/before-delivery", manager), {
      method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
      headers: { "content-type": "application/json",
        "x-rabiroute-expected-application-generation-id": identity.applicationGenerationId,
        "x-rabiroute-expected-manager-instance-id": identity.managerInstanceId },
      body: JSON.stringify({ automatic: true })
    });
    await response.body?.cancel();
  } catch {
    // Check the original delivery on the same Manager. A lost repair response
    // does not authorize another restart.
  }
}

async function referencedAgentSendersForMessageGroup(
  routeId: string,
  group: PendingMessageGroup
): Promise<MessageAgentReferencedSender[]> {
  if (group.endpoint !== "napcat" || !group.replyToMessageId) return [];
  try {
    const senders = await findReferencedAgentSenders(managerBaseUrl(), {
      channel: "napcat",
      sentMessageId: group.replyToMessageId,
      routeId
    });
    appendAdapterLogToDir("router", {
      event: "message_processing_reply_sender_lookup_completed",
      level: "info",
      message: `Referenced message sender lookup completed with ${senders.length} Agent session match(es).`,
      data: {
        routeId,
        replyToMessageId: group.replyToMessageId,
        referencedSenders: senders
      }
    }, config.dataDir);
    return senders;
  } catch (error) {
    appendAdapterLogToDir("router", {
      event: "message_processing_reply_sender_lookup_failed",
      level: "warning",
      message: `Could not resolve the Agent sender for referenced message ${group.replyToMessageId}; routing continues without that preference.`,
      error,
      data: {
        routeId,
        replyToMessageId: group.replyToMessageId,
        error: error instanceof Error ? error.message : String(error)
      }
    }, config.dataDir);
    return [];
  }
}

function messageProcessingRequirementId(group: PendingMessageGroup, routeId: string): string {
  const deliveryFingerprint = createHash("sha256")
    .update(group.items.map((item) => item.identity).join("\n"))
    .digest("hex")
    .slice(0, 16);
  return `${group.groupId}:${routeId}:${deliveryFingerprint}`;
}

function messageGroupSummary(group: PendingMessageGroup): string {
  return group.items
    .map((item) => String(item.payload.record.rawMessage ?? item.payload.record.message ?? "").trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, 4_000);
}

function messageGroupIds(group: PendingMessageGroup): string[] {
  return group.items
    .map((item) => String(item.payload.record.messageId ?? "").trim())
    .filter(Boolean)
    .slice(-100);
}

function messageGroupPrompt(
  group: PendingMessageGroup,
  packetContent: string,
  requirementId?: string,
  evidence?: MessageGroupSourceEvidence
): string {
  const evidenceLines = evidence ? [
    "[本轮必须核对的原始证据]",
    `本组原消息 ID：${messageGroupIds(group).join(", ") || "无"}`,
    `直接和递归引用链 ID：${evidence.replyChainMessageIds.join(", ") || "无"}`,
    ...(evidence.attachments.length ? evidence.attachments.map((attachment) =>
      `附件 ${attachment.id}｜消息 ${attachment.messageId}｜${attachment.status}｜${attachment.name}${attachment.path ? `｜本地文件 ${attachment.path}` : `｜${attachment.error || "不可读"}`}`
    ) : ["附件：无"]),
    "先围绕上面这组原消息、引用链和附件理解当前讨论；不要让较早的最近消息覆盖它。聚合需求保留全部证据；准备回复时，sourceEvidenceReview 和 projectFactAssessment 只声明本次 sourceMessageId、它的明确回复链和正文实际引用的附件。图片已作为本轮 Desktop 图片输入附带时，必须实际查看；引用含图片的 QQ 消息回复时，还要按图片顺序填写 params.replyImageDescriptions。"
  ] : [];
  return [
    requirementId ? `[消息处理要求]\n消息处理需求 ID：${requirementId}` : "",
    ...evidenceLines,
    packetContent
  ].filter(Boolean).join("\n\n");
}

async function deliverPacketToMessageAgent(
  routeId: string,
  ruleId: string,
  packetContent: string,
  messageSource: RabiMessageSource,
  replyContextJson: string,
  roleId: string,
  group: PendingMessageGroup
): Promise<ForwardAdapterOutcome[]> {
  const target = resolvePrimaryAgentTarget(config);
  if (!target) throw new Error("Primary Agent target is not configured.");
  const adapter = target.provider;
  if (group.endpoint === "heartbeat") {
    try {
      await measurePerformanceOperation(
        `${PERFORMANCE_OPERATIONS.gatewayAgentDeliver}.message_agent`,
        () => messageAgentPool.run(messageAgentPoolBinding, pool => pool.deliver(group, messageGroupPrompt(group, packetContent), { messageSource }))
      );
      return [{ routeId, ruleId, adapter, status: "delivered" }];
    } catch (error) {
      return [{
        routeId,
        ruleId,
        adapter,
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
        ...(agentDeliveryNeedsConfirmation(error) ? { deliveryNeedsConfirmation: true } : {})
      }];
    }
  }
  const requirementId = messageProcessingRequirementId(group, routeId);
  let canonicalRequirementId = requirementId;
  const sourceEvidence = collectMessageGroupSourceEvidence(group, config.memoryDataDir);
  let replyContext: Record<string, unknown> | undefined;
  try {
    const parsed = JSON.parse(replyContextJson) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      replyContext = parsed as Record<string, unknown>;
    }
  } catch {
    // AgentPacket will expose the malformed context; board registration can still retain the source metadata.
  }
  try {
    const registration = await measurePerformanceOperation(
      PERFORMANCE_OPERATIONS.gatewayMessageRegister,
      () => sendMessageProcessingManagerCommand(managerBaseUrl(), {
        action: "register_group",
      requirementId,
      messageGroupId: group.groupId,
      source: {
        routeId: process.env.GATEWAY_ID || routeId,
        routeProfileId: routeId,
        roleId,
        endpoint: group.endpoint,
        conversationKey: group.conversationKey,
        sender: group.sender,
        routeKinds: [...new Set(group.items.map((item) => item.payload.routeKind))],
        messageIds: messageGroupIds(group),
        evidenceReviewRequired: true,
        replyChainMessageIds: sourceEvidence.replyChainMessageIds,
        attachments: sourceEvidence.attachments,
        summary: messageGroupSummary(group),
        replyContext
        }
      })
    );
    const registrationData = registration.data && typeof registration.data === "object"
      ? registration.data as Record<string, unknown>
      : {};
    const registered = registrationData.requirement && typeof registrationData.requirement === "object"
      ? registrationData.requirement as Record<string, unknown>
      : registrationData;
    const registrationOutcome = String(registrationData.outcome || "");
    canonicalRequirementId = String(registered.id || requirementId);
    const registeredStatus = String(registered.status || (registrationOutcome === "replay_suppressed" ? "not_required" : "pending_dispatch"));
    if (registeredStatus === "dispatch_unconfirmed") {
      return [{ routeId, ruleId, adapter, status: "failed", deliveryNeedsConfirmation: true,
        error: `Message processing requirement ${canonicalRequirementId} is awaiting Agent confirmation. ${registered.lastError ?? ""}`.trim() }];
    }
    if (registeredStatus !== "pending_dispatch" && registeredStatus !== "send_failed") {
      appendAdapterLogToDir("router", {
        event: "message_processing_duplicate_suppressed",
        level: "info",
        message: `Duplicate message group reused requirementId=${canonicalRequirementId}; no second Agent delivery was created.`,
        data: { requestedRequirementId: requirementId, canonicalRequirementId, status: registeredStatus }
      }, config.dataDir);
      return [{ routeId, ruleId, adapter, status: "delivered" }];
    }
    const referencedSenders = await referencedAgentSendersForMessageGroup(routeId, group);
    const worker = await measurePerformanceOperation(
      `${PERFORMANCE_OPERATIONS.gatewayAgentDeliver}.message_agent`,
      () => messageAgentPool.run(messageAgentPoolBinding, pool => pool.deliver(
        group,
        messageGroupPrompt(group, packetContent, canonicalRequirementId, sourceEvidence),
        {
          messageSource,
          requirementId: canonicalRequirementId,
          referencedSenders,
          imageAttachments: sourceEvidence.attachments
            .filter((attachment) => attachment.kind === "image" && attachment.status === "ready" && attachment.path)
            .map((attachment) => ({ id: attachment.id, path: attachment.path! }))
        }
      ))
    );
    if (referencedSenders.length > 0) {
      appendAdapterLogToDir("router", {
        event: "message_processing_reply_sender_weight_applied",
        level: "info",
        message: `Referenced Agent sender preference was included when selecting a Message Agent requirementId=${canonicalRequirementId}`,
        data: {
          requirementId: canonicalRequirementId,
          routeId,
          replyToMessageId: group.replyToMessageId,
          referencedSenders,
          selectedThreadId: worker.threadId,
          selectedReferencedSession: referencedSenders.some((sender) => sender.sessionId === worker.threadId)
        }
      }, config.dataDir);
    }
    try {
      await sendMessageProcessingManagerCommand(managerBaseUrl(), {
        action: "dispatch",
        requirementId: canonicalRequirementId,
        worker: {
          threadId: worker.threadId,
          threadName: worker.threadName,
          workspace: worker.workspace
        }
      });
    } catch (error) {
      appendAdapterLogToDir("router", {
        event: "message_processing_board_update_failed",
        level: "warning",
        message: `Message group reached the Agent but its board dispatch state could not be updated requirementId=${canonicalRequirementId}`,
        error,
        data: { requirementId: canonicalRequirementId, error: error instanceof Error ? error.message : String(error) }
      }, config.dataDir);
    }
    return [{ routeId, ruleId, adapter, status: "delivered" }];
  } catch (error) {
    const deliveryNeedsConfirmation = agentDeliveryNeedsConfirmation(error);
    const message = error instanceof Error ? error.message : String(error);
    const boardUpdate = sendMessageProcessingManagerCommand(managerBaseUrl(), {
      action: deliveryNeedsConfirmation ? "dispatch_unconfirmed" : "dispatch_failed",
      requirementId: canonicalRequirementId,
      error: message
    });
    if (deliveryNeedsConfirmation) {
      await boardUpdate.catch(boardError => {
        appendAdapterLogToDir("router", {
          event: "message_processing_confirmation_state_write_failed",
          level: "warning",
          message: `Unable to record the unconfirmed Agent receipt for requirementId=${canonicalRequirementId}.`,
          error: boardError,
          data: { requirementId: canonicalRequirementId, deliveryError: message }
        }, config.dataDir);
      });
    } else {
      void boardUpdate.catch(() => undefined);
    }
    return [{
      routeId,
      ruleId,
      adapter,
      status: "failed",
      error: message,
      ...(deliveryNeedsConfirmation ? { deliveryNeedsConfirmation: true } : {})
    }];
  }
}

function activeMessageGroupingQueue(): MessageGroupingQueue {
  if (messageGroupingQueue) return messageGroupingQueue;
  messageGroupingQueue = new MessageGroupingQueue(
    messageGroupingStatePath(config.dataDir),
    async (group) => {
      const merged = mergePendingMessageGroup(group);
      const result = await forwardMessageAndWait(
        merged.routeKind,
        merged.record,
        merged.extraValues,
        { appendRoleRecord: false, recordInbound: false, messageGroup: group }
      );
      assertMessageGroupDeliveryResult(group.groupId, result);
    }
  );
  return messageGroupingQueue;
}

const automaticMessageGroupingRouteKinds = new Set<ForwardRouteKind>([
  "qqbot_private",
  "qqbot_group",
  "qqbot_channel",
  "qqbot_dm",
  "private",
  "group_message",
  "direct_at",
  "direct_reply",
  "indirect_reply",
  "role_panel_message",
  "rabilink",
  "wecom_message",
  "weixin_message",
  "feishu_message"
]);

export function routeKindUsesAutomaticMessageGrouping(routeKind: ForwardRouteKind): boolean {
  return automaticMessageGroupingRouteKinds.has(routeKind);
}

function groupingPolicyForRecord(routeKind: ForwardRouteKind, record: ForwardRecord): NormalizedMessageGroupingPolicy | undefined {
  if (!routeKindUsesAutomaticMessageGrouping(routeKind)) {
    return undefined;
  }
  const endpoint = logicalMessageAdapterForRecord(routeKind, record) as RecentMessageEndpoint | undefined;
  if (!endpoint) return undefined;
  const configured = config.messageAdapterPolicies[endpoint]?.messageGrouping;
  return configured ? normalizeMessageGroupingPolicy(configured, endpoint) : undefined;
}

function logDeliveryResult(result: ForwardDeliveryResult): void {
  const failed = result.status === "failed";
  const missed = result.status === "missed" || result.status === "skipped";
  appendAdapterLogToDir("router", {
    event: "delivery_result",
    level: failed ? "error" : missed ? "warning" : "info",
    message: `Delivery ${result.status} routeKind=${result.routeKind} messageId=${result.messageId} matched=${result.matchedRuleCount} sent=${result.sentPacketCount}`,
    data: result
  }, config.dataDir);
}

function configuredPrimaryAgentAdapter(): AgentAdapterType | undefined {
  return resolvePrimaryAgentTarget(config)?.provider;
}

function deliveryOwnerFingerprint(): string {
  const bot = routePrimaryDsBot(config);
  return createHash("sha256").update(JSON.stringify({ target: resolvePrimaryAgentTarget(config),
    binding: primaryManagedAgentBinding(), secretary: config.codexPlanAssistantSessions,
    ...(bot ? { bot } : {}) })).digest("hex");
}

export function shouldSkipHeartbeatDelivery(
  routeKind: ForwardRouteKind,
  skipWhenAgentBusy: boolean,
  agentAdapters: AgentAdapterType[],
  codexThreadActive: boolean,
  messageProcessingAgentEnabled = false
): boolean {
  return routeKind === "heartbeat"
    && skipWhenAgentBusy
    && !messageProcessingAgentEnabled
    && agentAdapters.includes("codex")
    && codexThreadActive;
}

export function scheduledAutomationBusyPolicy(
  route: Pick<RouteProfile, "automationRules">,
  automationRuleId: unknown,
  legacyPolicy: boolean
): boolean {
  const rule = route.automationRules?.find(item => item.id === automationRuleId);
  return rule?.trigger.type === "schedule"
    ? rule.trigger.schedule.skipWhenAgentBusy ?? legacyPolicy
    : legacyPolicy;
}

async function heartbeatShouldSkipForBusyAgent(routeKind: ForwardRouteKind, skipWhenAgentBusy = config.heartbeatSkipWhenAgentBusy): Promise<boolean> {
  // A remote task owner cannot be inferred from this computer's Desktop state.
  if (resolvePrimaryAgentTarget(config)?.binding) return false;
  const primary = configuredPrimaryAgentAdapter();
  const adapters = primary ? [primary] : [];
  if (!shouldSkipHeartbeatDelivery(
    routeKind,
    skipWhenAgentBusy,
    adapters,
    true,
    false
  )) {
    return false;
  }
  try {
    const owner = publishedAgentAdapterProviders(currentAgentAdapterGeneration()).get("codex");
    if (!owner) throw new Error("The Codex Agent plugin is unavailable.");
    return await owner.invoke<boolean>("isBusy", {});
  } catch (error) {
    appendAdapterLogToDir("router", {
      event: "heartbeat_agent_busy_check_failed",
      level: "warning",
      message: `Heartbeat busy check failed; delivery will continue: ${error instanceof Error ? error.message : String(error)}`,
      error,
      data: { routeKind }
    }, config.dataDir);
    return false;
  }
}

/** Agent packet logs keep the historical coarse kinds; new endpoint traffic groups as a mention. */
type AgentPacketLogKind = "private" | "group_mention" | "heartbeat" | "manual_trigger" | "role_panel_message" | "plan_feedback" | "voice_transcript" | "rabilink" | "wearable_health_alert" | "wecom_message" | "weixin_message" | "feishu_message" | "xiaomi_home_event";

function logKindForRoute(routeKind: ForwardRouteKind): AgentPacketLogKind {
  if (routeKind === "heartbeat") {
    return "heartbeat";
  }
  if (routeKind === "manual_trigger") {
    return "manual_trigger";
  }
  if (routeKind === "role_panel_message") {
    return "role_panel_message";
  }
  if (routeKind === "plan_feedback") {
    return "plan_feedback";
  }
  if (routeKind === "voice_transcript") {
    return "voice_transcript";
  }
  if (routeKind === "rabilink") {
    return "rabilink";
  }
  if (routeKind === "wearable_health_alert") {
    return "wearable_health_alert";
  }
  if (routeKind === "wecom_message") {
    return "wecom_message";
  }
  if (routeKind === "weixin_message") {
    return "weixin_message";
  }
  if (routeKind === "feishu_message") return "feishu_message";
  if (routeKind === "endpoint_message") return "group_mention";
  if (routeKind === "xiaomi_home_event") return "xiaomi_home_event";
  return routeKind === "private" || routeKind === "qqbot_private" ? "private" : "group_mention";
}

export async function dispatchToAgentAdapter(type: AgentAdapterType, envelope: RabiDeliveryEnvelope, imagePaths: string[] = [], target?: RouteAgentTarget,
  createAdapter: typeof createAgentAdapter = createAgentAdapter): Promise<void> {
  if (!target || target.provider !== type) throw new Error("Primary Agent target is missing or mismatched.");
  const adapter = await createAdapter(type, target.binding ? { binding: target.binding } : "local");
  const peer = target.binding?.ownerDeviceId ? target : undefined;
  return measurePerformanceOperation(
    `${PERFORMANCE_OPERATIONS.gatewayAgentDeliver}.${type}`,
    () => adapter.deliver(envelope, { imagePaths,
      ...(peer ? { threadId: peer.sessionId, workspace: peer.workspace } : {}) })
  );
}

function imagePathsForRecord(record: ForwardRecord): string[] {
  if (!("attachments" in record) || !Array.isArray(record.attachments)) return [];
  return [...new Set(record.attachments.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const attachment = item as { kind?: unknown; path?: unknown };
    if (attachment.kind !== "image" || typeof attachment.path !== "string") return [];
    const imagePath = attachment.path.trim();
    if (!path.isAbsolute(imagePath) || !fs.existsSync(imagePath) || !/\.(?:png|jpe?g|gif|webp|bmp)$/i.test(imagePath)) return [];
    return [path.resolve(imagePath)];
  }))];
}

export async function deliverPacketToPrimaryAgentAdapter(
  routeId: string,
  ruleId: string,
  envelope: RabiDeliveryEnvelope,
  dispatch: (type: AgentAdapterType, envelope: RabiDeliveryEnvelope, imagePaths?: string[], target?: RouteAgentTarget) => Promise<void> = dispatchToAgentAdapter,
  imagePaths: string[] = []
): Promise<ForwardAdapterOutcome[]> {
  const target = resolvePrimaryAgentTarget(config);
  if (!target) return [];
  const adapter = target.provider;
  try {
    const bot = routePrimaryDsBot(config);
    if (bot) return await deliverPacketToPrimaryDsBot(bot, routeId, ruleId, envelope, imagePaths);
    await dispatch(adapter, envelope, imagePaths, target);
    const manifest = agentAdapterManifest(adapter);
    return [{
      routeId,
      ruleId,
      adapter,
      status: manifest.maturity === "stub" && manifest.transport.protocol === "manual" ? "handed_off" : "delivered"
    }];
  } catch (error) {
    return [{
      routeId,
      ruleId,
      adapter,
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
      ...(agentDeliveryNeedsConfirmation(error) ? { deliveryNeedsConfirmation: true } : {})
    }];
  }
}

export function deliverPacketToPrimaryDsBot(
  bot: AgentDsBotDestination, routeId: string, ruleId: string, envelope: RabiDeliveryEnvelope, imagePaths: string[] = []
): Promise<ForwardAdapterOutcome[]> {
  if (!envelope.deliveryId) throw new Error("主控 DSBot 投递需要原始消息 ID。");
  return deliverPacketToSession(routeId, ruleId, bot, primaryDsBotEnvelope(envelope, imagePaths), envelope.deliveryId, []);
}

function primaryDsBotEnvelope(envelope: RabiDeliveryEnvelope, imagePaths: string[], text = renderRabiDelivery(envelope)): RabiDeliveryEnvelope {
  const imageReferences = imagePaths.filter(file => !text.includes(file));
  return {
    messageSource: envelope.messageSource, sentAt: envelope.sentAt, deliveryId: envelope.deliveryId,
    messageContent: imageReferences.length ? `${text}\n\n本机图片路径：\n${imageReferences.join("\n")}` : text
  };
}

async function deliverPacketToSession(
  routeId: string, ruleId: string, target: AgentSessionDestination | AgentDsBotDestination,
  envelope: RabiDeliveryEnvelope, messageId: string, imagePaths: string[], turnOptions?: SessionDeliveryTurnOptions, originalChat?: OriginalChat, replay = false,
  scheduledAt?: string, recoverySignal?: AbortSignal, requireStoredState?: boolean, mobileReplyReadIndex?: string
): Promise<ForwardAdapterOutcome[]> {
  if (target.kind === "session" && !isRouteAgentTargetEnabled(config, target.agentTargetId)) throw new Error("The selected Agent is disabled for this route.");
  const configuredRemote = config.remoteAgentTargets.find(item => item.id === target.agentTargetId);
  if (target.kind === "session" && !target.instanceBinding && (configuredRemote ? configuredRemote.provider !== target.agentAdapter : target.agentTargetId !== `local:${target.agentAdapter}`
    || !config.agentAdapters.includes(target.agentAdapter))) throw new Error("The selected Agent instance is unavailable or mismatched.");
  if (target.kind === "session" && configuredRemote && configuredRemote.provider !== target.agentAdapter) throw new Error("The selected Agent instance is unavailable or mismatched.");
  const remote = target.instanceBinding ?? (target.kind === "session" ? configuredRemote : undefined);
  const deliveryId = `automation-${createHash("sha256").update(JSON.stringify([routeId, ruleId, envelope.deliveryId ?? messageId, target])).digest("hex")}`;
  const statePath = path.join(config.dataDir, "automation-deliveries", `${deliveryId}.json`);
  const originalChatDirectory = path.join(runtimeLayout.stateRoot, "data", "automation-original-chat");
  const messageSource = envelope.messageSource;
  if (!remote && target.kind === "ds_bot" && ruleId === builtinRabiLinkChatRule.id
    && messageSource.type === "message_adapter" && messageSource.messageAdapter === "rabilink"
    && /^rabilink-relay-chat-[a-f0-9]{64}$/.test(messageSource.messageId)
    && messageSource.routeId && /^rabi-phone-[a-z0-9._-]{1,89}$/.test(messageSource.senderId ?? "")
    && /^automation-[a-f0-9]{64}$/.test(envelope.deliveryId ?? "")) {
    prepareMobileDsBotReply(originalChatDirectory, {
      deliveryId, replyDeliveryId: `reply-${envelope.deliveryId}`, source: messageSource, target,
      ...(mobileReplyReadIndex ? { lastReadMessageIndex: mobileReplyReadIndex } : {})
    }, replay || fs.existsSync(statePath));
  }
  if (!replay && !remote && ruleId === builtinRabiLinkChatRule.id && target.kind === "session"
    && messageSource.type === "message_adapter" && messageSource.messageAdapter === "rabilink"
    && /^rabilink-relay-chat-[a-f0-9]{64}$/.test(messageSource.messageId)) {
    registerRabiLinkMessageSource(originalChatDirectory, deliveryId, messageSource,
      { agentType: target.agentAdapter, sessionId: target.sessionId }, envelope.messageContent);
  }
  const instance = remote ? { instanceId: remote.instanceId, agentId: remote.agentId,
    ...(remote.ownerDeviceId ? { ownerDeviceId: remote.ownerDeviceId } : {}) } : undefined;
  const originalBlock = target.kind === "session" && agentAdapterSupportsLifecycleHooks(target.agentAdapter)
    ? registerOriginalChat(originalChatDirectory, deliveryId,
      originalChat, { agentType: target.agentAdapter, sessionId: target.sessionId, instance }, replay || fs.existsSync(statePath))
    : undefined;
  const sourceDeviceId = instance?.ownerDeviceId && process.env.GATEWAY_MANAGER_DEVICE_ID;
  const delivery = originalBlock ? { ...envelope, controlBlocks: [
    ...(envelope.controlBlocks ?? []), originalBlock,
    ...(sourceDeviceId ? [renderPeerRouteSourceContext(sourceDeviceId)] : [])
  ] } : envelope;
  await deliverSessionOnce(statePath, target, delivery, deliveryId,
    payload => remote && !originalBlock ? requestInstanceThread(remote, payload)
      : requestMessageAgentManager(managerBaseUrl(), instance ? { ...payload, instanceBinding: instance } : payload),
    { remote: Boolean(remote), imagePaths, scheduledAt, recoverySignal, requireStoredState,
      recoverLocalDesktop: recoverySignal ? recoverMobileCodexDesktop : undefined, ...turnOptions });
  appendAdapterLogToDir("router", { event: "automation_agent_delivered", message: `Automation delivered to ${target.kind === "ds_bot" ? target.botId : target.sessionId}`,
    data: { routeId, ruleId, deliveryId, agentTargetId: target.agentTargetId, ...(target.kind === "ds_bot" ? { botScopeId: target.botScopeId, botId: target.botId } : { sessionId: target.sessionId }) } }, config.dataDir);
  return [{ routeId, ruleId, adapter: target.agentAdapter, status: "delivered" }];
}

async function deliverPacketToMemoryConsolidationAgent(
  routeId: string,
  ruleId: string,
  content: string,
  messageSource: RabiMessageSource
): Promise<ForwardAdapterOutcome[]> {
  const adapter = primaryManagedAgentBinding()?.agentAdapter ?? configuredPrimaryAgentAdapter() ?? "codex";
  try {
    const binding = await measurePerformanceOperation(
      `${PERFORMANCE_OPERATIONS.gatewayAgentDeliver}.memory_agent`,
      async () => (await activeMemoryConsolidationAgent()).deliver(content, messageSource)
    );
    return [{ routeId, ruleId, adapter: binding.agentAdapter, status: "delivered" }];
  } catch (error) {
    return [{
      routeId,
      ruleId,
      adapter,
      status: "failed",
      error: error instanceof Error ? error.message : String(error)
    }];
  }
}

function immediateMessageAgentGroup(
  routeKind: ForwardRouteKind,
  record: ForwardRecord,
  extraValues: ForwardTemplateValues
): PendingMessageGroup {
  const now = Date.now();
  const scope = messageContextScopeForForward(routeKind, record, {
    gatewayId: process.env.GATEWAY_ID
  });
  const endpoint = scope?.endpoint || routeKind;
  const conversationKey = scope?.record.conversationKey || `${endpoint}:internal`;
  const sender = String(scope?.record.sender || "RabiRoute");
  const messageId = recordId(record);
  const groupId = `message-group-${createHash("sha256")
    .update(`${routeKind}|${messageId}`)
    .digest("hex")
    .slice(0, 24)}`;
  const baseKey = `${endpoint}|${conversationKey}|sender:${sender}`;
  return {
    groupId,
    key: `${baseKey}|message:${messageId}`,
    baseKey,
    endpoint,
    conversationKey,
    sender,
    createdAt: now,
    updatedAt: now,
    deadlineAt: now,
    maxDeadlineAt: now,
    status: "pending",
    attempts: 0,
    items: [{
      identity: `${endpoint}|${conversationKey}|message:${messageId}`,
      receivedAt: now,
      incomplete: false,
      payload: {
        routeKind,
        record: record as unknown as Record<string, unknown>,
        extraValues
      }
    }]
  };
}

function activeRouteProfiles(): RouteProfile[] {
  return config.routeProfiles.filter((route) => route.enabled !== false);
}

function routeProfilesForRecord(record: ForwardRecord): RouteProfile[] {
  const requestedRoute = "routeProfileId" in record ? String(record.routeProfileId || "").trim().toLowerCase() : "";
  return activeRouteProfiles().filter((route) => !requestedRoute || [route.id, route.name, route.agentRoleId]
    .some((value) => String(value || "").trim().toLowerCase() === requestedRoute));
}

function recordId(record: ForwardRecord): string {
  return String(record.messageId ?? record.time ?? "unknown");
}

function previewMessage(record: ForwardRecord): string {
  return record.rawMessage.replace(/\s+/g, " ").trim().slice(0, 120);
}

function logRouteMiss(routeKind: ForwardRouteKind, record: ForwardRecord, reason: string, route?: RouteProfile): void {
  const message = route
    ? `No route rule matched routeKind=${routeKind} route=${route.id} rules=${route.notificationRules.length} messageId=${recordId(record)} message="${previewMessage(record)}"`
    : `No active route profile for routeKind=${routeKind} messageId=${recordId(record)} message="${previewMessage(record)}"`;
  appendAdapterLogToDir("router", {
    event: "route_miss",
    level: "warning",
    message,
    data: {
      reason,
      routeKind,
      routeId: route?.id,
      routeName: route?.name,
      ruleCount: route?.notificationRules.length ?? 0,
      messageId: record.messageId,
      preview: previewMessage(record)
    }
  }, config.dataDir);
  console.warn(message);
}

function routeResult(
  route: RouteProfile,
  status: ForwardDeliveryStatus,
  patch: Partial<Omit<ForwardRouteDeliveryResult, "routeId" | "routeName" | "status">> = {}
): ForwardRouteDeliveryResult {
  const matchedRuleIds = patch.matchedRuleIds ?? [];
  const adapterOutcomes = patch.adapterOutcomes ?? [];
  return {
    routeId: route.id,
    routeName: route.name,
    status,
    matchedRuleIds,
    matchedRuleCount: patch.matchedRuleCount ?? matchedRuleIds.length,
    sentPacketCount: patch.sentPacketCount ?? 0,
    adapterOutcomes,
    reason: patch.reason
  };
}

function summarizeDeliveryResult(routeKind: ForwardRouteKind, record: ForwardRecord, routes: ForwardRouteDeliveryResult[], fallbackReason?: ForwardDeliveryReason): ForwardDeliveryResult {
  const adapterOutcomes = routes.flatMap((route) => route.adapterOutcomes);
  const matchedRuleIds = routes.flatMap((route) => route.matchedRuleIds);
  const sentPacketCount = routes.reduce((sum, route) => sum + route.sentPacketCount, 0);
  const matchedRuleCount = routes.reduce((sum, route) => sum + route.matchedRuleCount, 0);
  const failed = routes.some((route) => route.status === "failed") || adapterOutcomes.some((outcome) => outcome.status === "failed");
  const delivered = adapterOutcomes.some((outcome) => outcome.status === "delivered");
  const routed = routes.some((route) => route.status === "routed" || route.status === "delivered" || route.status === "failed");
  const skipped = routes.length > 0 && routes.every((route) => route.status === "skipped");
  const missed = routes.length === 0 || routes.every((route) => route.status === "missed" || route.status === "skipped");
  const status: ForwardDeliveryStatus = failed
    ? "failed"
    : delivered
      ? "delivered"
      : routed
        ? "routed"
        : skipped
          ? "skipped"
          : missed
            ? "missed"
            : "routed";
  const reasons = [...new Set(routes.map((route) => route.reason).filter((reason): reason is ForwardDeliveryReason => Boolean(reason)))];
  const reason = fallbackReason ?? (reasons.length === 1 ? reasons[0] : undefined);

  return {
    routeKind,
    messageId: recordId(record),
    status,
    matchedRuleIds,
    matchedRuleCount,
    sentPacketCount,
    adapterOutcomes,
    routes,
    reason
  };
}

function appendRecordToRoleDataDir(record: ForwardRecord, dataDir: string): void {
  if (isWeComRecord(record)) {
    appendWeComMessageToDir(record, dataDir);
  } else if (isFeishuRecord(record)) {
    appendFeishuMessageToDir(record, dataDir);
  } else if (isQqBotRecord(record)) {
    appendQqBotMessageToDir(record, dataDir);
  } else if (isWeixinRecord(record)) {
    appendWeixinMessageToDir(record, dataDir);
  } else if (isGroupRecord(record)) {
    appendGroupMessageToDir(record, dataDir);
  } else if (isHeartbeatRecord(record)) {
    appendHeartbeatEventToDir(record, dataDir);
  } else if (isManualTriggerRecord(record)) {
    appendManualTriggerEventToDir(record, dataDir);
  } else if (isVoiceTranscriptRecord(record)) {
    appendVoiceTranscriptEventToDir(record, dataDir);
  } else {
    appendPrivateMessageToDir(record, dataDir);
  }
}

function messageRuleHistory(routeId: string, rule: { id: string; name?: string }, routeKind: ForwardRouteKind, record: ForwardRecord): AutomationMessage {
  return {
    adapter: "automation-message", ruleId: rule.id, ruleName: rule.name, routeId,
    eventId: JSON.stringify([routeKind, recordId(record), record.time]),
    kind: routeKind, text: record.rawMessage, time: record.time
  };
}

function recordMessageRuleTrigger(route: RouteProfile, rule: { id: string; name?: string }, routeKind: ForwardRouteKind, record: ForwardRecord): void {
  if (route.agentRoleDeviceId) return;
  recordPersonaAutomationMessage(rolePathsForRoute(route).roleDir, messageRuleHistory(route.id, rule, routeKind, record));
}

function appendRecordToPersonaConversation(route: RouteProfile, routeKind: ForwardRouteKind, record: ForwardRecord): boolean {
  const roleContext = rolePathsForRoute(route);
  const dataDir = roleContext.personaDataDir;
  const scope = messageContextScopeForForward(routeKind, record, { gatewayId: process.env.GATEWAY_ID, routeProfileId: route.id });
  if (!scope) return false;
  try {
    const saved = appendMessageContextToDir(dataDir, scope.record);
    if (saved?.appended && saved.record.id && saved.record.direction !== "outbound" && roleContext.roleId && !route.agentRoleDeviceId) {
      const { id, adapter, time, text } = saved.record;
      const category = messageEventCategory(routeKind, adapter);
      if (category && text.trim()) void projectAllDayMessage({ roleId: roleContext.roleId, category, id, time: time * 1000, text }).catch(error => {
        appendAdapterLogToDir("router", { event: "recording_message_projection_failed", level: "warning", message: String(error.message), data: { routeId: route.id, messageId: id } }, config.dataDir);
      });
    }
    return Boolean(saved);
  } catch (error) {
    appendAdapterLogToDir("router", {
      event: "message_context_append_failed",
      level: "warning",
      message: `Failed to append persona conversation context route=${route.id}: ${error instanceof Error ? error.message : String(error)}`,
      error,
      data: { routeKind, routeId: route.id, messageId: record.messageId }
    }, config.dataDir);
    return false;
  }
}

async function projectDesktopPetAsr(routeId: string, personaId: string, record: ForwardRecord): Promise<void> {
  if (!isVoiceTranscriptRecord(record)) return;
  let reason = "manager-unavailable";
  try {
    const base = process.env.GATEWAY_MANAGER_URL?.trim();
    if (!base) throw new Error(reason);
    const response = await fetch(new URL(`/api/desktop-pet/roles/${encodeURIComponent(personaId)}/transcripts`, base), {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ personaId, kind: "asr", id: String(record.messageId), text: record.rawMessage,
        time: record.time, source: record.adapterType ?? "voice" }),
      signal: AbortSignal.timeout(getTimeoutMs("backend.forwarding.desktopPetTranscript.timeoutMs", 5000))
    });
    reason = `http-${response.status}`;
    const receipt = await response.json() as { code?: number; data?: { appended?: boolean } };
    if (!response.ok || receipt.code !== 0 || typeof receipt.data?.appended !== "boolean") throw new Error(reason);
    return;
  } catch {
    // The raw event and canonical context are already durable. This optional view has one plugin owner.
    try {
      appendAdapterLogToDir("router", { event: "desktop_pet_asr_projection_unavailable", level: "warning",
        message: "Desktop pet ASR display is unavailable; original raw history and conversation context are retained.",
        data: { routeId, personaId, messageId: record.messageId, reason } }, config.dataDir);
    } catch { console.warn("Desktop pet ASR display unavailable; original raw history is retained."); }
  }
}

function recordInboundForRoutes(
  routes: RouteProfile[],
  routeKind: ForwardRouteKind,
  record: ForwardRecord,
  options: ForwardMessageOptions
): Promise<number> {
  // Plan feedback already has a dedicated JSONL audit record. Do not duplicate
  // it into chat history or the persona conversation ledger.
  if (routeKind === "plan_feedback") return Promise.resolve(0);
  const recordedRawDirs = new Set<string>();
  const recordedConversationDirs = new Set<string>();
  let conversationRecordCount = 0;
  const projections: Array<{ routeId: string; personaId: string }> = [];
  for (const route of routes) {
    const roleContext = rolePathsForRoute(route);
    const resolvedDataDir = path.resolve(roleContext.personaDataDir);
    // Initialize/append the canonical conversation ledger before writing the
    // compatibility raw-history file. Otherwise a first write can be imported
    // immediately as legacy history and then appended again as the current event.
    if (!recordedConversationDirs.has(resolvedDataDir)) {
      if (appendRecordToPersonaConversation(route, routeKind, record)) conversationRecordCount += 1;
      recordedConversationDirs.add(resolvedDataDir);
    }
    if (options.appendRoleRecord !== false
      && resolvedDataDir !== path.resolve(config.memoryDataDir)
      && !recordedRawDirs.has(resolvedDataDir)) {
      appendRecordToRoleDataDir(record, roleContext.personaDataDir);
      if (isVoiceTranscriptRecord(record) && roleContext.roleId && roleContext.roleDir) {
        projections.push({ routeId: route.id, personaId: roleContext.roleId });
      }
      recordedRawDirs.add(resolvedDataDir);
    }
  }
  // Save every selected persona before any optional Manager request can yield or fail.
  return Promise.all(projections.map(item => projectDesktopPetAsr(item.routeId, item.personaId, record))).then(() => conversationRecordCount);
}

/** Record an endpoint message in persona-scoped raw history and the canonical conversation ledger without notifying an Agent. */
export async function recordMessageContextOnly(
  routeKind: ForwardRouteKind,
  record: ForwardRecord,
  options: ForwardMessageOptions = {}
): Promise<number> {
  const routes = routeProfilesForRecord(record);
  return recordInboundForRoutes(routes, routeKind, record, options);
}

function isLowSignalVoiceTranscript(record: ForwardRecord): boolean {
  if (!isVoiceTranscriptRecord(record)) {
    return false;
  }

  // RabiSpeech has already applied its explicit hot/keyword push policy before
  // entering forwarding. A selected hot transcript must not be silently
  // discarded by the legacy webhook/FenneNote filler filter here.
  if (record.adapterType === "speech") {
    return false;
  }

  const text = record.rawMessage
    .replace(/[\s，。！？!?、,.~…]+/g, "")
    .trim();
  if (!text) {
    return true;
  }

  const fillerOnly = /^(嗯+|呃+|啊+|唔+|哦+|咳+|咳咳|哼+)$/.test(text);
  if (!fillerOnly) {
    return false;
  }

  const speakerName = record.speakerName ?? "";
  const likelyUnstableSpeaker = record.speakerDecision === "auto_enrolled"
    || record.speakerKind === "unknown"
    || speakerName.startsWith("unknown_");
  return likelyUnstableSpeaker || text.length <= 2;
}

async function forwardMessageToRouteInternal(
  route: RouteProfile,
  routeKind: ForwardRouteKind,
  record: ForwardRecord,
  extraValues: ForwardTemplateValues = {},
  options: ForwardMessageOptions = {},
  packets: DeliveryReplayPacket[] = []
): Promise<ForwardRouteDeliveryResult> {
  if (routeKind === "voice_transcript" && isLowSignalVoiceTranscript(record)) {
    return routeResult(route, "skipped", { reason: "low_signal_voice_transcript" });
  }

  const projectionIdentity = {
    managerBaseUrl: String(process.env.GATEWAY_MANAGER_URL || "").trim(),
    routeId: String(process.env.GATEWAY_ID || "").trim(),
    capability: String(process.env.PERSONA_MESSAGING_CAPABILITY || "").trim(),
    applicationGenerationId: String(process.env.RABIROUTE_APPLICATION_GENERATION_ID || "").trim(),
    managerInstanceId: String(process.env.RABIROUTE_MANAGER_INSTANCE_ID || "").trim()
  };
  let remotePersona: RemotePersonaSnapshot | undefined;
  if (route.agentRoleDeviceId) {
    try {
      remotePersona = await fetchRemotePersonaSnapshot({
        ...projectionIdentity,
        deviceId: route.agentRoleDeviceId,
        roleId: String(route.agentRoleId || ""),
        file: route.agentRoleFile,
        signal: options.signal
      });
      // Resolve the authoritative remote rules before matching. Never mutate the Gateway's stored profile.
      route = routeWithRemotePersonaConfig(route, remotePersona);
      if (routeKind === "manual_trigger" && isManualTriggerRecord(record)
        && (record.triggerSource === "auto" || record.triggerId === "memory-consolidation")) {
        appendAdapterLogToDir("router", {
          event: "remote_persona_automation_remote_only", level: "warning",
          message: `Remote persona automation belongs to the target PC route=${route.id}`,
          data: { routeId: route.id, deviceId: remotePersona.deviceId, roleId: remotePersona.roleId, routeKind, messageId: recordId(record) }
        }, route.dataDir || config.dataDir);
        return routeResult(route, "skipped", { reason: "remote_persona_automation_remote_only" });
      }
    } catch (error) {
      appendAdapterLogToDir("router", {
        event: "remote_persona_resolve_failed", level: "error",
        message: `Remote persona is unavailable; Agent delivery stopped route=${route.id}`,
        error,
        data: {
          routeId: route.id, deviceId: route.agentRoleDeviceId, roleId: route.agentRoleId,
          routeKind, messageId: recordId(record),
          errorCode: (error as { code?: string }).code || "REMOTE_PERSONA_UNAVAILABLE",
          error: error instanceof Error ? error.message : String(error)
        }
      }, route.dataDir || config.dataDir);
      return routeResult(route, "failed", { reason: "remote_persona_unavailable" });
    }
  }

  const builtinChat = options.builtinRabiLinkChat === true && routeKind === "rabilink";
  const roleChat = options.builtinRoleChat === true && routeKind === "role_panel_message";
  if (builtinChat) route = { ...route, notificationRules: [options.rabiLinkAnswerTarget
    ? { ...builtinRabiLinkChatRule, agentTarget: options.rabiLinkAnswerTarget }
    : builtinRabiLinkChatRule] };
  if (roleChat) route = { ...route, notificationRules: [{
    ...builtinRabiLinkChatRule, id: "role-chat", name: "角色聊天", routeKinds: ["role_panel_message"]
  }] };
  const recordOnlyRules = builtinChat || roleChat || options.replayPackets ? [] : matchingRecordOnlyAutomations(route, routeKind, record, extraValues);
  const recordOnly = recordOnlyRules.length > 0;
  if (recordOnly) {
    for (const rule of recordOnlyRules) recordMessageRuleTrigger(route, rule, routeKind, record);
    if (routeKind === "voice_received") {
      appendRecordToPersonaConversation(route, routeKind, { ...record, messageId: `${recordId(record)}:received` });
    }
    route = { ...route, notificationRules: route.notificationRules.filter(rule => !rule.id.startsWith("default-")) };
  }
  const processingRequirementId = options.messageGroup && options.messageGroup.endpoint !== "heartbeat"
    ? messageProcessingRequirementId(options.messageGroup, route.id)
    : undefined;
  let decision = measureSyncPerformanceOperation(
    PERFORMANCE_OPERATIONS.gatewayRouteDecision,
    () => createRouteDecision(route, routeKind, record, processingRequirementId
      ? { ...extraValues, messageProcessingRequirementId: processingRequirementId }
      : extraValues)
  );
  const replayPackets = options.replayPackets?.filter(packet => packet.routeId === route.id);
  if (replayPackets) {
    if (!replayPackets.length) return routeResult(route, "skipped");
    const rules = replayPackets.map(packet => packet.rule!);
    // Original rules remain the authority even after a user edits or removes a rule.
    const original = { ...route, notificationRules: rules.map(rule => ({ ...rule, enabled: true,
      routeKinds: [], regex: "", sourceRouteIds: undefined })) };
    decision = createRouteDecision(original, routeKind, record, { ...extraValues, automationRuleId: undefined });
    if (decision) decision.matchedRules = rules;
  }
  if (!decision) {
    if (recordOnly) return routeResult(route, "skipped", { reason: "record_only" });
    logRouteMiss(routeKind, record, "no_matching_rule", route);
    return routeResult(route, "missed", { reason: "no_matching_rule" });
  }

  const onlyPrimaryTargets = decision.matchedRules.every(rule => {
    try { return rule.agentTarget && resolveAgentDeliveryExecutor(rule.agentTarget, config.agentRecipients) === "primary"; }
    catch { return false; }
  });
  const scheduledBusyPolicy = scheduledAutomationBusyPolicy(route, extraValues.automationRuleId,
    options.scheduledAutomation?.skipWhenAgentBusy ?? config.heartbeatSkipWhenAgentBusy);
  if (onlyPrimaryTargets && !routePrimaryDsBot(config) && await heartbeatShouldSkipForBusyAgent(routeKind, scheduledBusyPolicy)) {
    appendAdapterLogToDir("router", {
      event: "heartbeat_skipped_agent_busy",
      level: "info",
      message: `Heartbeat skipped because the Codex thread is active route=${route.id} messageId=${recordId(record)}`,
      data: {
        routeKind,
        routeId: route.id,
        routeName: route.name,
        messageId: recordId(record),
        reason: "agent_busy"
      }
    }, config.dataDir);
    return routeResult(route, "skipped", { reason: "agent_busy" });
  }

  const roleContext = rolePathsForRoute(route);
  const projectionRequired = Boolean(
    projectionIdentity.capability
    || projectionIdentity.applicationGenerationId
    || projectionIdentity.managerInstanceId
  );
  const roleKnowledge = !remotePersona && roleContext.roleDir && projectionRequired
    ? await fetchRoleContextProjection({
        ...projectionIdentity,
        roleId: roleContext.roleId,
        signalText: String(extraValues.message || record.rawMessage || ""),
        includePendingConsolidation: routeKind === "manual_trigger"
          && String(extraValues.triggerId || "") === "memory-consolidation",
        consolidationTrigger: routeKind === "manual_trigger" ? "manual" : undefined,
        ...(builtinChat ? { waitForReady: true, timeoutMs: getTimeoutMs("persona.mobileChat.contextReady", 8_000) } : {}),
        signal: options.signal
      }).catch(error => {
        if (builtinChat && error instanceof RoleContextProjectionError && error.code === "ROLE_CONTEXT_WARMING") return null;
        throw error;
      })
    : undefined;
  if (!remotePersona && roleContext.roleDir) {
    const identityEndpoints = identityEndpointsForForward(routeKind, record, {
      gatewayId: process.env.GATEWAY_ID,
      routeProfileId: route.id
    });
    for (const identityEndpoint of identityEndpoints) {
      try {
        observeIdentityEndpoint(roleContext.roleDir, identityEndpoint);
      } catch (error) {
        appendAdapterLogToDir("router", {
          event: "identity_endpoint_observation_failed",
          level: "warning",
          message: `Could not retain the stable sender as a candidate identity for route=${route.id}`,
          error,
          data: {
            routeId: route.id,
            routeKind,
            platform: identityEndpoint.platform,
            endpointIdentityNamespace: identityEndpoint.endpointIdentityNamespace,
            error: error instanceof Error ? error.message : String(error)
          }
        }, roleContext.personaDataDir);
      }
    }
  }
  const adapterOutcomes: ForwardAdapterOutcome[] = [];
  const imagePaths = imagePathsForRecord(record);
  let sentPacketCount = 0;
  let situationRecorded = false;
  const messageRules = new Map(route.automationRules?.filter(rule => rule.trigger.type === "message").map(rule => [rule.id, rule]));
  for (const rule of decision.matchedRules) {
    const messageRule = messageRules.get(rule.id);
    if (messageRule && !builtinChat && !replayPackets && !options.scheduledAutomation) {
      recordMessageRuleTrigger(route, messageRule, routeKind, record);
    }
    const deliveryId = `automation-${createHash("sha256").update(JSON.stringify([route.id, rule.id, routeKind, recordId(record)])).digest("hex")}`;
    const mobilePrimaryBot = builtinChat && !replayPackets && rule.id === builtinRabiLinkChatRule.id && !options.rabiLinkAnswerTarget
      && options.onRabiLinkChatDelivered && isVoiceTranscriptRecord(record) && record.sourceDeviceKind === "phone"
      ? routePrimaryDsBot(config) : undefined;
    const packet = measureSyncPerformanceOperation(
      PERFORMANCE_OPERATIONS.gatewayPacketBuild,
      () => buildAgentPacket(decision, rule, roleContext, { roleKnowledge, remotePersona, mobileChatDeliveryId: mobilePrimaryBot ? deliveryId : undefined })
    );
    if (packet.conversationSituation && !situationRecorded) {
      try {
        recordConversationSituation(roleContext.personaDataDir, route.id, routeKind, packet.conversationSituation);
        situationRecorded = true;
      } catch (error) {
        appendAdapterLogToDir("router", {
          event: "conversation_situation_record_failed",
          level: "warning",
          message: `Could not retain a conversation situation for route=${route.id}`,
          error,
          data: { routeId: route.id, routeKind, error: error instanceof Error ? error.message : String(error) }
        }, roleContext.personaDataDir);
      }
    }
    const replayPacket: DeliveryReplayPacket = {
      routeId: route.id,
      ruleId: rule.id,
      message: packet.message,
      messageSource: packet.messageSource,
      content: packet.content,
      rule: structuredClone(rule),
      recipients: structuredClone(replayPackets?.find(item => item.ruleId === rule.id)?.recipients ?? config.agentRecipients),
      ownerFingerprint: replayPackets?.find(item => item.ruleId === rule.id)?.ownerFingerprint ?? deliveryOwnerFingerprint()
    };
    packets.push(replayPacket);

    appendAgentPacketToDir({
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      time: Math.floor(Date.now() / 1000),
      kind: logKindForRoute(routeKind),
      text: packet.message
    }, roleContext.personaDataDir);

    sentPacketCount += 1;
    try {
      const original = replayPackets?.find(item => item.ruleId === rule.id);
      if (original && rule.agentTarget?.kind !== "session" && original.ownerFingerprint !== deliveryOwnerFingerprint()) {
        throw new Error("The original Agent binding changed; replay cannot substitute the current recipient.");
      }
      packet.delivery.deliveryId = deliveryId;
      if (original?.delivery) packet.delivery = structuredClone(original.delivery);
      let selectedTarget = rule.agentTarget;
      const executor = selectedTarget && resolveAgentDeliveryExecutor(selectedTarget, original?.recipients ?? config.agentRecipients);
      const primaryProvider = executor === "primary" ? configuredPrimaryAgentAdapter() : undefined;
      const ownsRecovery = Boolean(primaryProvider && agentAdapterSupportsManagedTaskFeature(primaryProvider, "configuredSessionRecovery"));
      const primaryBot = !original && executor === "primary" ? mobilePrimaryBot ?? routePrimaryDsBot(config) : undefined;
      const turnOptions: SessionDeliveryTurnOptions = original ? { model: original.model, reasoningEffort: original.reasoningEffort }
        : executor === "plan_secretary" ? { model: config.codexPlanAssistantModel }
          : executor === "primary" ? primaryAgentTurnOptions() : {};
      if (primaryBot) {
        selectedTarget = primaryBot;
        const text = packet.messageSource.type === "message_adapter" ? packet.message : undefined;
        packet.delivery = primaryDsBotEnvelope(packet.delivery, imagePaths, text);
      } else if (!original && executor === "primary" && (ownsRecovery || isPlanAssistantAgentType(primaryProvider))) {
        const { binding } = managedAgentExecution();
        const configuredSession: AgentSessionDestination | undefined = binding ? { kind: "session", agentTargetId: config.primaryAgentTarget,
          agentAdapter: binding.agentAdapter, sessionId: binding.sessionId, sessionName: binding.sessionName, workspace: binding.workspace } : undefined;
        const primary = resolvePrimaryAgentTarget(config);
        const resolved = primary && !primary.binding && projectionIdentity.capability
          ? await resolvePrimarySessionOnce(path.join(config.dataDir, "automation-deliveries", "primary-sessions", `${deliveryId}.json`), async () => {
              try {
                return await fetchPrimaryAgentSession({ ...projectionIdentity, signal: options.signal,
                  ...(ownsRecovery ? { timeoutMs: getTimeoutMs("agent.configuredSessionRecovery", 120_000) } : {}) }) ?? configuredSession;
              } catch (error) {
                options.signal?.throwIfAborted();
                if (ownsRecovery || !configuredSession) throw error;
                // Keep the configured identity available for the original reservation during an outage.
                return configuredSession;
              }
            })
          : configuredSession;
        if (resolved) selectedTarget = resolved;
      }
      if (!original && executor === "plan_secretary") {
        const reply = "replyContext" in record ? record.replyContext as Record<string, unknown> | undefined : undefined;
        const planId = String(extraValues.planId || reply?.planId || (packet.messageSource.type === "plan" ? packet.messageSource.planId : ""));
        if (!planId || !roleContext.roleDir) throw new Error("Plan secretary delivery requires an associated local plan.");
        const binding = getPlan(roleContext.roleDir, planId)?.secretaryBinding;
        if (!binding) throw new Error("The associated plan has no secretary binding.");
        const configured = config.codexPlanAssistantSessions?.find(item => item.threadId === binding.sessionId && item.workspace === binding.workspace);
        const agentTargetId = binding.agentTargetId || configured?.agentTargetId || `local:${binding.agentType}`;
        selectedTarget = { kind: "session", agentTargetId, agentAdapter: binding.agentType,
          sessionId: binding.sessionId, sessionName: binding.sessionTitle || binding.sessionId, workspace: binding.workspace };
      }
      if (!original && executor === "ds_bot" && packet.messageSource.type === "message_adapter") {
        // DSBot accepts one text field. Keep the existing source and reply locator in that field.
        packet.delivery = {
          messageSource: packet.delivery.messageSource,
          sentAt: packet.delivery.sentAt,
          deliveryId: packet.delivery.deliveryId,
          messageContent: packet.message
        };
      }
      replayPacket.rule = { ...rule, agentTarget: selectedTarget };
      replayPacket.delivery = structuredClone(packet.delivery);
      if (original?.usesPrimaryBot || primaryBot) replayPacket.usesPrimaryBot = true;
      replayPacket.scheduledAt = original ? original.scheduledAt : primaryBot ? options.scheduledAutomation?.scheduledAt : undefined;
      replayPacket.model = turnOptions.model;
      replayPacket.reasoningEffort = turnOptions.reasoningEffort;
      const outcomes = await executeAgentDelivery(selectedTarget, original?.recipients ?? config.agentRecipients, {
        primary: () => deliverPacketToPrimaryAgentAdapter(route.id, rule.id, packet.delivery, undefined, imagePaths),
        memory_consolidation: () => deliverPacketToMemoryConsolidationAgent(route.id, rule.id, packet.content, packet.messageSource),
        message_pool: () => deliverPacketToMessageAgent(route.id, rule.id, packet.content, packet.messageSource,
          String(packet.templateValues.replyContextJson || "{}"), roleContext.roleId,
          options.messageGroup ?? immediateMessageAgentGroup(routeKind, record, extraValues)),
        ds_bot: target => deliverPacketToSession(route.id, rule.id, target, packet.delivery, recordId(record),
          replayPacket.usesPrimaryBot ? [] : imagePaths, undefined, undefined, Boolean(original), replayPacket.scheduledAt,
          undefined, options.requireStoredReplayState, mobilePrimaryBot ? String(packet.templateValues.lastReadMessageIndex ?? "") : undefined),
        session: target => deliverPacketToSession(route.id, rule.id, target, packet.delivery, recordId(record), imagePaths,
          turnOptions, !route.agentRoleDeviceId
            ? originalChatFromIngress({ ...JSON.parse(String(packet.templateValues.replyContextJson || "{}")), roleId: roleContext.roleId },
              "identityNamespace" in record ? record.identityNamespace : undefined)
            : undefined, Boolean(original), undefined,
          builtinChat && !replayPackets ? options.signal : undefined, options.requireStoredReplayState),
        plan_secretary: async () => { throw new Error("The original secretary target was not resolved; replay cannot choose a different secretary."); }
      });
      adapterOutcomes.push(...outcomes);
      if (builtinChat && rule.id === builtinRabiLinkChatRule.id &&
          (selectedTarget?.kind === "session" || selectedTarget?.kind === "ds_bot") &&
          outcomes.some(outcome => outcome.status === "delivered")) {
        options.onRabiLinkChatDelivered?.();
      }
    } catch (error) {
      const deliveryWasNotStarted = sessionDeliveryWasNotStarted(error);
      const pendingReceiptId = pendingSessionReceiptId(error);
      adapterOutcomes.push({ routeId: route.id, ruleId: rule.id, adapter: (rule.agentTarget?.kind === "session" || rule.agentTarget?.kind === "ds_bot") ? rule.agentTarget.agentAdapter : configuredPrimaryAgentAdapter() || "codex",
        status: "failed", error: error instanceof Error ? error.message : String(error),
        ...(builtinChat || deliveryWasNotStarted ? { deliveryWasNotStarted } : {}),
        ...(builtinChat || pendingReceiptId ? { pendingReceiptId } : {}),
        ...(error instanceof SessionDeliveryStateUnavailableError ? { deliveryNeedsConfirmation: true } : {}) });
    }
  }

  const failed = adapterOutcomes.some((outcome) => outcome.status === "failed");
  const delivered = adapterOutcomes.some((outcome) => outcome.status === "delivered");
  return routeResult(route, failed ? "failed" : delivered ? "delivered" : "routed", {
    matchedRuleIds: decision.matchedRules.map((rule) => rule.id),
    sentPacketCount,
    adapterOutcomes,
    reason: adapterOutcomes.length === 0 ? "no_agent_adapter" : undefined
  });
}

async function forwardMessageToRoute(
  route: RouteProfile,
  routeKind: ForwardRouteKind,
  record: ForwardRecord,
  extraValues: ForwardTemplateValues = {},
  options: ForwardMessageOptions = {},
  packets: DeliveryReplayPacket[] = []
): Promise<ForwardRouteDeliveryResult> {
  const directory = route.agentRoleDeviceId ? "" : rolePathsForRoute(route).roleDir;
  let release: (() => Promise<void>) | undefined;
  try {
    if (directory) release = await beginRoleWork(directory);
  } catch (error) {
    return routeResult(route, "skipped", { reason: error instanceof RoleLifecycleError && error.code === "ROLE_ARCHIVED" ? "role_archived" : "role_unavailable" });
  }
  try { return await forwardMessageToRouteInternal(route, routeKind, record, extraValues, options, packets); }
  finally { await release?.(); }
}

async function forwardMessageAndWaitInternal(
  routeKind: ForwardRouteKind,
  record: ForwardRecord,
  extraValues: ForwardTemplateValues = {},
  options: ForwardMessageOptions = {}
): Promise<ForwardDeliveryResult> {
  const builtinChat = options.builtinRabiLinkChat === true && routeKind === "rabilink";
  const roleChat = options.builtinRoleChat === true && routeKind === "role_panel_message";
  const candidates = builtinChat || roleChat
    ? activeRouteProfiles().filter(route => "routeProfileId" in record && route.id.toLowerCase() === record.routeProfileId?.trim().toLowerCase())
    : routeProfilesForRecord(record);
  const routes = options.scheduledAutomation ? [options.scheduledAutomation.route] : roleChat
    ? candidates.filter(route => !route.agentRoleDeviceId && "roleId" in record && rolePathsForRoute(route).roleId === record.roleId)
    : requiresExplicitEventRule(routeKind)
    ? candidates.filter(route => !route.agentRoleDeviceId && "routeProfileId" in record && rolePathsForRoute(route).roleId === record.routeProfileId)
    : candidates;
  const packets: DeliveryReplayPacket[] = [];
  if (routes.length === 0) {
    logRouteMiss(routeKind, record, "no_active_route_profile");
    const result = summarizeDeliveryResult(routeKind, record, [], "no_active_route_profile");
    logDeliveryResult(result);
    if (options.logReplayAttempt !== false) {
      logDeliveryReplayAttempt(routeKind, record, extraValues, result, packets, options);
    }
    return result;
  }
  if (!options.replayOfAttemptId && !builtinChat) {
    for (const route of routes) {
      // Remote persona scripts are never executable on this PC, including stale local projections.
      if (route.agentRoleDeviceId) continue;
      for (const task of matchingMessageScriptAutomations(route, routeKind, record, extraValues)) {
        const runId = automationRunId(route.id, task.rule.id, { record });
        if (!claimAutomationRun(runId, {
          routeId: route.id,
          automationRuleId: task.rule.id,
          triggerType: "message",
          routeKind,
          messageId: recordId(record)
        })) continue;
        appendAdapterLogToDir("automation", {
          event: "script_started",
          message: `Persona automation script started route=${route.id} rule=${task.rule.id}`,
          data: { runId, routeId: route.id, automationRuleId: task.rule.id, routeKind, messageId: recordId(record) }
        }, config.dataDir);
        void executeScriptAutomation(task, messageRuleHistory(route.id, task.rule, routeKind, record)).then((result) => {
          finishAutomationRun(runId, result.status, {
            routeId: route.id,
            automationRuleId: task.rule.id,
            reason: result.reason,
            exitCode: result.exitCode,
            durationMs: result.durationMs
          });
          appendAdapterLogToDir("automation", {
            event: "script_result",
            level: result.status === "completed" ? "info" : result.status === "skipped" ? "warning" : "error",
            message: `Persona automation script ${result.status} route=${route.id} rule=${task.rule.id}`,
            data: { runId, routeId: route.id, automationRuleId: task.rule.id, routeKind, ...result }
          }, config.dataDir);
        });
      }
    }
  }
  const inboundRecording = options.recordInbound !== false ? recordInboundForRoutes(routes, routeKind, record, options) : undefined;
  const results: ForwardRouteDeliveryResult[] = [];
  try {
    for (const route of routes) {
      results.push(await forwardMessageToRoute(route, routeKind, record, extraValues, options, packets));
    }
  } finally { await inboundRecording; }
  const result = summarizeDeliveryResult(routeKind, record, results);
  logDeliveryResult(result);
  if (options.logReplayAttempt !== false) {
    logDeliveryReplayAttempt(routeKind, record, extraValues, result, packets, options);
  }
  return result;
}

export function forwardMessageAndWait(
  routeKind: ForwardRouteKind,
  record: ForwardRecord,
  extraValues: ForwardTemplateValues = {},
  options: ForwardMessageOptions = {}
): Promise<ForwardDeliveryResult> {
  return measurePerformanceOperation(
    PERFORMANCE_OPERATIONS.gatewayForwardTotal,
    () => forwardMessageAndWaitInternal(routeKind, record, extraValues, options)
  );
}

function logDeliveryReplayAttempt(
  routeKind: ForwardRouteKind,
  record: ForwardRecord,
  extraValues: ForwardTemplateValues,
  result: ForwardDeliveryResult,
  packets: DeliveryReplayPacket[],
  options: ForwardMessageOptions
): void {
  appendDeliveryReplayAttempt(config.dataDir, {
    attemptId: createDeliveryReplayAttemptId(routeKind, result.messageId),
    time: Math.floor(Date.now() / 1000),
    routeKind,
    messageId: result.messageId,
    record,
    extraValues,
    packets,
    result,
    replayOfAttemptId: options.replayOfAttemptId
  });
}

export function forwardMessage(
  routeKind: ForwardRouteKind,
  record: ForwardRecord,
  extraValues: ForwardTemplateValues = {},
  options: Pick<ForwardMessageOptions, "builtinRabiLinkChat"> = {}
): void {
  void forwardMessageWithCompletion(routeKind, record, extraValues, options);
}

/** Resolves after a direct delivery finishes or a grouped message reaches its host owner. */
export function forwardMessageWithCompletion(
  routeKind: ForwardRouteKind,
  record: ForwardRecord,
  extraValues: ForwardTemplateValues = {},
  options: Pick<ForwardMessageOptions, "builtinRabiLinkChat"> = {}
): Promise<void> {
  const groupingPolicy = options.builtinRabiLinkChat ? undefined : groupingPolicyForRecord(routeKind, record);
  const matchingRules = groupingPolicy
    ? routeProfilesForRecord(record).flatMap(route => createRouteDecision(route, routeKind, record, extraValues)?.matchedRules ?? [])
    : [];
  const groupSelected = groupingPolicy?.mode === "all" || (matchingRules.length > 0 && matchingRules.every(rule => {
    try { return rule.agentTarget && resolveAgentDeliveryExecutor(rule.agentTarget, config.agentRecipients) === "message_pool"; }
    catch { return false; }
  }));
  if (groupingPolicy && groupSelected) {
    const input = messageGroupEnqueueInputForForward(
      routeKind,
      record,
      extraValues,
      groupingPolicy,
      process.env.GATEWAY_ID
    );
    if (input) {
      return recordMessageContextOnly(routeKind, record).then(() => {
        const queued = activeMessageGroupingQueue().enqueue(input);
        appendAdapterLogToDir("router", {
          event: queued.accepted ? "message_group_queued" : "message_group_duplicate",
          level: "info",
          message: queued.accepted
            ? `Queued messageId=${recordId(record)} in ${queued.groupId} items=${queued.itemCount}`
            : `Ignored duplicate grouped messageId=${recordId(record)}`,
          data: {
            routeKind,
            messageId: recordId(record),
            groupId: queued.groupId,
            itemCount: queued.itemCount,
            endpoint: input.endpoint,
            conversationKey: input.conversationKey
          }
        }, config.dataDir);
      }).catch(error => {
        appendAdapterLogToDir("router", { event: "message_group_record_failed", level: "error",
          message: "Failed to record the grouped message before enqueueing.",
          data: { routeKind, messageId: recordId(record), error: error instanceof Error ? error.message : String(error) } }, config.dataDir);
      });
    }
  }
  return forwardMessageAndWait(routeKind, record, extraValues, options)
    .then(() => {}, error => {
      appendAdapterLogToDir("router", {
        event: "delivery_error",
        level: "error",
        message: `Failed to deliver routed message routeKind=${routeKind} messageId=${recordId(record)}`,
        error,
        data: {
          routeKind,
          messageId: recordId(record),
          error: error instanceof Error ? error.message : String(error)
        }
      }, config.dataDir);
      console.error("Failed to deliver routed message", error);
    });
}

import { normalizeDailyScheduleTimes } from "./dailyScheduleTimes.js";
export { normalizeDailyScheduleTimes } from "./dailyScheduleTimes.js";
import { type AgentInstanceBinding } from "./agentInstance.js";
import { normalizeAgentDeliveryTarget, normalizeAgentRecipients, type AgentDeliveryTarget, type AgentDsBotDestination, type AgentRecipientDefinition } from "./agentDeliveryTarget.js";
import { normalizeRemotePersonaReference } from "./remotePersonaReference.js";
import { hasUnresolvedRoleProjection } from "./legacyRoleProjection.js";
import { requiresExplicitEventRule } from "./personaEventTypes.js";
import { hasMalformedMessageFilter, messageFilterValues } from "./messageRuleFilters.js";
import { configuredRouteAgentTarget, normalizeRouteAgentTargets, resolvePrimaryAgentTarget, type RemoteAgentTarget } from "./routeAgentTargets.js";
import { normalizeAgentCompletionDeliveries, type AgentCompletionDeliveryRule } from "./agentHookAutomation.js";
export { normalizeAgentCompletionDeliveries, type AgentCompletionDeliveryRule } from "./agentHookAutomation.js";
import {
  resolveRouteIdentity,
  sanitizeRoleId
} from "./routeIdentity.js";

export {
  routeRuntimeId,
  routeRuntimeParts,
  sanitizeConfigName,
  sanitizeRoleId
} from "./routeIdentity.js";

import {
  builtinRolePanelRouteKind,
  createBuiltinRolePanelRule,
  ensureBuiltinPersonaRules,
  isBuiltinRolePanelRule as sharedIsBuiltinRolePanelRule
} from "./personaRulePolicy.js";
import { isCodexTaskId } from "./codexTaskId.js";
import { sameCodexWorkspaceSyntax } from "./codexWorkspaceIdentity.js";
import {
  normalizeCodexPlanAssistantModel,
  normalizeCodexPlanAssistantSessions,
  planAssistantSessionAgentAdapter,
  type CodexPlanAssistantSession
} from "./codexPlanAssistantSessions.js";
import { normalizeCodexMemoryConsolidationAgentModel } from "./codexMemoryConsolidationAgent.js";
import { applySpeechRouteVariableDefaults } from "./speechControlContract.js";
import {
  agentAdapterSupportsManagedTaskFeature,
  agentAdapterTypes,
  type AgentAdapterType
} from "./agentAdapterCapabilities.js";
import {
  normalizeLanguageStyleBinding,
  type LanguageStyleBinding
} from "./languageStyle.js";
import {
  isMessageEndpointType,
  selectGatewayMessageAdapterTypes,
  type GatewayMessageAdapterType,
  type LegacyMessageAdapterType,
  type MessageEndpointType
} from "./messageEndpointTypes.js";

export type { CodexPlanAssistantSession } from "./codexPlanAssistantSessions.js";
export {
  agentAdapterCapabilities,
  agentAdapterManifest,
  agentAdapterSupportsManagedTaskFeature,
  agentAdapterTypes,
  type AgentAdapterCapabilities,
  type AgentAdapterManifest,
  type AgentAdapterType,
  type ManagedTaskAgentFeature
} from "./agentAdapterCapabilities.js";

export {
  builtinRolePanelRouteKind,
  builtinRolePanelRuleId,
  builtinRolePanelRuleName,
  canonicalizeBuiltinRolePanelRule,
  createBuiltinRolePanelRule,
  ensureBuiltinPersonaRules,
  isBuiltinRolePanelRule,
  rolePanelPersonaRulePolicy,
  type BuiltinPersonaRulePolicy
} from "./personaRulePolicy.js";

export {
  GATEWAY_MESSAGE_ADAPTER_TYPES,
  MESSAGE_ENDPOINT_TYPES,
  isGatewayMessageAdapterType,
  isMessageEndpointType,
  selectGatewayMessageAdapterTypes,
  type GatewayMessageAdapterType,
  type LegacyMessageAdapterType,
  type MessageEndpointType
} from "./messageEndpointTypes.js";

/** @deprecated Use MessageEndpointType; `disabled` is accepted only for legacy configuration reads. */
export type MessageAdapterType = LegacyMessageAdapterType;
export type OutputAdapterType = "qq" | "agent" | "file" | "console" | "tts" | "webhook" | "fennenote" | "wecom" | "weixin" | "feishu" | "none";
export type PipelineOutputAdapterInput = OutputAdapterType | "codex";
export type PromptOutputMode = "qq_text" | "voice_short" | "markdown" | "json" | "plain_text";
export type MessagePayloadKind = "text" | "image" | "voice" | "file";
export type CodexReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra";
export type SpeechPushMode = "hot" | "keyword";
import { normalizePlanFollowup } from "./planFollowup.js";

export type CodexHookSettings = {
  /** Persona-owned overrides, resolved using the lifecycle event's producer. */
  byAgent?: Partial<Record<AgentAdapterType, Omit<CodexHookSettings, "byAgent">>>;
  planFollowup?: import("./planFollowup.js").PlanFollowupSettings;
  sessionContextEnabled: boolean;
  reasoningContextEnabled: boolean;
  planTaskCompletionEnabled: boolean;
  /** @deprecated Ignored since 0.3.22, normalized to false; remove in 0.4.0. */
  onlyPrimaryPersonaCanSendMessages?: boolean;
  completionDeliveries?: AgentCompletionDeliveryRule[];
};
export const DEFAULT_CODEX_HOOK_SETTINGS: CodexHookSettings = {
  sessionContextEnabled: true,
  reasoningContextEnabled: true,
  planTaskCompletionEnabled: true,
  onlyPrimaryPersonaCanSendMessages: false
};
export type RecentMessageEndpoint = MessageEndpointType;
export type RecentMessageLimits = Partial<Record<RecentMessageEndpoint, number>>;
export const RECENT_MESSAGE_ENDPOINTS: readonly RecentMessageEndpoint[] = [
  "napcat",
  "qqbot",
  "remoteAgent",
  "heartbeat",
  "rolePanel",
  "speech",
  "fennenote",
  "xiaoai",
  "rabilink",
  "wearable",
  "webhook",
  "wecom",
  "weixin",
  "feishu",
  "xiaomiHome"
];
export const DEFAULT_RECENT_MESSAGE_LIMIT = 12;
export const MAX_RECENT_MESSAGE_LIMIT = 200;

export const DEFAULT_MESSAGE_PROCESSING_AGENT_MODEL = "gpt-5.6-luna";
export const DEFAULT_MESSAGE_PROCESSING_AGENT_REASONING_EFFORT: CodexReasoningEffort = "medium";
export const DEFAULT_MESSAGE_PROCESSING_AGENT_MAX_AGENTS = 1;
export const MAX_MESSAGE_PROCESSING_AGENTS = 32;

export type MessageGroupingMode = "off" | "pool" | "all";
export type MessageGroupingPolicy = {
  mode?: MessageGroupingMode;
  enabled?: boolean;
  settleSeconds?: number;
  incompleteSettleSeconds?: number;
  maxWaitSeconds?: number;
};

export type NormalizedMessageGroupingPolicy = Required<Omit<MessageGroupingPolicy, "mode">> & Pick<MessageGroupingPolicy, "mode">;

export type MessageAdapterPolicy = {
  inputEnabled?: boolean;
  outputEnabled?: boolean;
  supportedOutputs?: MessagePayloadKind[];
  /** Omitted permits all groups; an explicit list restricts metadata reads, and [] disables them. */
  readableGroupFileIds?: string[];
  messageGrouping?: MessageGroupingPolicy;
  /** Visible text characters requiring a second Agent send call; 0 disables the check. */
  textConfirmationThreshold?: number;
  /** Conversation freshness response budgets; applies to every chat endpoint. */
  conversationReview?: { enabled?: boolean; initialMessageCount?: number; maxIncrementalMessages?: number };
};

export type MessageAdapterPolicies = Partial<Record<MessageEndpointType, MessageAdapterPolicy>>;

export type NormalizedMessageAdapterPolicy = Required<Omit<MessageAdapterPolicy, "readableGroupFileIds">>
  & Pick<MessageAdapterPolicy, "readableGroupFileIds">;

export type MessageProcessingAgentPolicy = {
  enabled?: boolean;
  model?: string;
  reasoningEffort?: CodexReasoningEffort;
  maxAgents?: number;
};

export type MessageProcessingAgentPolicies = Partial<Record<AgentAdapterType, MessageProcessingAgentPolicy>>;

export function normalizeCodexHookSettings(value: unknown): CodexHookSettings {
  const raw = value && typeof value === "object" && !Array.isArray(value)
    ? value as Partial<CodexHookSettings>
    : {};
  const byAgent: CodexHookSettings["byAgent"] = {};
  for (const type of agentAdapterTypes) {
    const scoped = raw.byAgent?.[type];
    if (scoped && typeof scoped === "object" && !Array.isArray(scoped)) {
      const { byAgent: _nested, ...settings } = normalizeCodexHookSettings({ ...scoped, byAgent: undefined });
      byAgent[type] = settings;
    }
  }
  return {
    ...(Object.keys(byAgent).length ? { byAgent } : {}),
    sessionContextEnabled: raw.sessionContextEnabled !== false,
    reasoningContextEnabled: raw.reasoningContextEnabled !== false,
    planTaskCompletionEnabled: raw.planTaskCompletionEnabled !== false,
    onlyPrimaryPersonaCanSendMessages: false,
    completionDeliveries: normalizeAgentCompletionDeliveries(raw.completionDeliveries),
    planFollowup: normalizePlanFollowup(raw.planFollowup)
  };
}

/** Old persona settings remain the default until an end receives its own settings. */
export function agentHookSettingsFor(value: unknown, agentType = "codex"): Omit<CodexHookSettings, "byAgent"> {
  const normalized = normalizeCodexHookSettings(value);
  const { byAgent, ...defaults } = normalized;
  return byAgent?.[agentType as AgentAdapterType] ?? defaults;
}

export type PipelineDefinition = {
  id?: string;
  name?: string;
  inputAdapter?: MessageEndpointType;
  /** `codex` is accepted only as a legacy input and normalizes to `agent`. */
  outputAdapter?: PipelineOutputAdapterInput;
  outputPipeline?: string;
  promptOutputMode?: PromptOutputMode;
  ttsProvider?: string;
  ttsVoice?: string;
  ttsWorkerUrl?: string;
  ttsPlay?: boolean;
  preventFeedbackLoop?: boolean;
  replyToSource?: boolean;
};

export type NotificationRuleDefinition = {
  recentMessageLimit?: number;
  agentTarget?: AgentDeliveryTarget;
  sourceRouteIds?: string[];
  triggerIds?: string[];
  id: string;
  name?: string;
  enabled?: boolean;
  routeKinds?: string[];
  targetGroupId?: string;
  /** Optional exact QQ user ID for private messages; empty values match every private sender. */
  targetUserId?: string;
  allowedSpeakerNames?: string[];
  regex?: string;
  schedules?: NotificationScheduleDefinition[];
  template: string;
};

export type NotificationScheduleType = "interval" | "daily_time" | "once_at";

export type NotificationScheduleDefinition = {
  id: string;
  name?: string;
  enabled?: boolean;
  type: NotificationScheduleType;
  intervalSeconds?: number;
  windowStartTime?: string;
  windowEndTime?: string;
  timeOfDay?: string;
  /** Daily local times; an explicit list takes precedence over the legacy single time. */
  timeOfDays?: string[];
  onceAt?: string;
  /** Skip this scheduled delivery while its primary Agent is busy; absent values inherit legacy Route settings. */
  skipWhenAgentBusy?: boolean;
};

export type PersonaAutomationTriggerDefinition =
  | {
    type: "message";
    triggerIds?: string[];
    routeKinds?: string[];
    targetGroupId?: string;
    targetUserId?: string;
    allowedSpeakerNames?: string[];
    regex?: string;
  }
  | {
    type: "schedule";
    schedule: NotificationScheduleDefinition;
  };

export type PersonaAutomationActionDefinition =
  | {
    type: "deliver_agent";
    /** 0 disables recent chat injection; absent values inherit legacy endpoint settings. */
    recentMessageLimit?: number;
    target?: AgentDeliveryTarget;
    message?: string;
    template?: string;
  }
  | {
    type: "run_script";
    scriptPath?: string;
    arguments?: string[];
    timeoutSeconds?: number;
  }
  | { type: "run_workflow"; projectId: string; canvasId: string }
  | { type: "record_history" };

export function hasWorkflowAutomationTarget(action: Extract<PersonaAutomationActionDefinition, { type: "run_workflow" }>): boolean {
  const id = /^[a-f0-9-]{36}$/;
  return typeof action.projectId === "string" && id.test(action.projectId)
    && typeof action.canvasId === "string" && id.test(action.canvasId);
}

export type PersonaAutomationRuleDefinition = {
  id: string;
  sourceRouteIds?: string[];
  name?: string;
  enabled?: boolean;
  trigger: PersonaAutomationTriggerDefinition;
  action: PersonaAutomationActionDefinition;
};

export type RouteProfileDefinition = {
  id: string;
  messageServiceConnection?: boolean;
  name?: string;
  enabled?: boolean;
  recentMessageLimit?: number;
  recentMessageLimits?: RecentMessageLimits;
  speechPushMode?: SpeechPushMode;
  speechTriggerKeywords?: string[];
  languageStyle?: LanguageStyleBinding;
  pipelinePreset?: string;
  pipeline?: PipelineDefinition;
  agentRoleId?: string;
  agentRoleDeviceId?: string;
  agentRoleFile?: string;
  rolesDir?: string;
  dataDir?: string;
  routeVariables?: Record<string, string>;
  automationScheduleSchemaVersion?: 1;
  automationRules?: PersonaAutomationRuleDefinition[];
  personaAutomationScriptsEnabled?: boolean;
  notificationRules?: NotificationRuleDefinition[];
};

export type NapCatInstanceDefinition = {
  id: string;
  name?: string;
  enabled?: boolean;
  autoLoginOnRabiStart?: boolean;
  gatewayPort: number;
  httpUrl: string;
  webuiUrl?: string;
  accessToken?: string;
  webuiToken?: string;
  launchCommand?: string;
  workingDir?: string;
  botUserId?: string | number;
  botNickname?: string;
  connected?: boolean;
  remoteAddress?: string;
  lastConnectedAt?: string;
  lastDisconnectedAt?: string;
  loginInfoError?: string;
};

export type ResolvedNapCatInstances = {
  instances: NapCatInstanceDefinition[];
  primary?: NapCatInstanceDefinition;
  primaryIndex: number;
};

export type GatewayDefinition = {
  /** Derived from the stored connector, never accepted from a connector draft. */
  roleBindingConstraint?: "account" | "legacy";
  agentRecipients?: AgentRecipientDefinition[];
  id: string;
  roleConnection?: boolean;
  messageServiceConnection?: boolean;
  name?: string;
  enabled?: boolean;
  messageAdapterType?: MessageAdapterType;
  messageAdapters?: MessageAdapterType[];
  messageAdaptersDisabled?: MessageAdapterType[];
  messageInputsDisabled?: boolean;
  messageAdapterPolicies?: MessageAdapterPolicies;
  gatewayPort: number;
  webhookPort?: number;
  webhookPath?: string;
  fenneNoteWebhookPort?: number;
  fenneNoteWebhookPath?: string;
  xiaoaiWebhookPort?: number;
  xiaoaiWebhookPath?: string;
  rabiLinkWebhookPort?: number;
  rabiLinkWebhookPath?: string;
  rabiLinkWebhookHost?: string;
  rabiLinkRelayEnabled?: boolean;
  rabiLinkRelayUrl?: string;
  rabiLinkRelayToken?: string;
  rabiLinkRelayDeviceId?: string;
  rabiLinkRelayClaimWaitMs?: number;
  rabiLinkRelayReplyIdleTimeoutMs?: number;
  wecomBotId?: string;
  wecomBotSecret?: string;
  wecomWsUrl?: string;
  weixinBaseUrl?: string;
  weixinBotType?: string;
  feishuAppId?: string;
  feishuAppSecret?: string;
  feishuVerificationToken?: string;
  feishuEncryptKey?: string;
  feishuEventSubscriptionEnabled?: boolean;
  feishuWebhookPort?: number;
  feishuWebhookPath?: string;
  qqbotAccountId?: string;
  qqbotCallbackPort?: number;
  qqbotTransport?: "webhook" | "websocket";
  qqbotIntents?: number;
  qqbotManagementEnabled?: boolean;
  heartbeatIntervalSeconds?: number;
  heartbeatMessage?: string;
  heartbeatSkipWhenAgentBusy?: boolean;
  personaAutomationScriptsEnabled?: boolean;
  remoteAgentDefaultDeviceId?: string;
  remoteAgentDefaultCwd?: string;
  remoteAgentDefaultThreadName?: string;
  napcatHttpUrl?: string;
  napcatWebuiUrl?: string;
  napcatAccessToken?: string;
  napcatWebuiToken?: string;
  napcatInstances?: NapCatInstanceDefinition[];
  ignoredNapcatInstanceIds?: string[];
  targetGroupId?: string;
  pipelinePreset?: string;
  pipeline?: PipelineDefinition;
  routeVariables?: Record<string, string>;
  routeName?: string;
  agentModel?: string;
  agentReasoningEffort?: CodexReasoningEffort;
  codexThreadId?: string;
  codexThreadName?: string;
  codexCwd?: string;
  dshSessionId?: string;
  dshPrimaryBot?: AgentDsBotDestination;
  dshSessionName?: string;
  dshCwd?: string;
  dshBaseUrl?: string;
  dshAgentPreset?: string;
  dshModelProvider?: string;
  dshModel?: string;
  dshReasoningEffort?: string;
  workbuddySessionId?: string;
  workbuddySessionName?: string;
  workbuddyCwd?: string;
  /**
   * Last-known loopback gateway address. The desktop port changes on every
   * launch, so this is a display/fallback value only: delivery always prefers
   * the live address published in the session descriptor.
   */
  workbuddyEndpoint?: string;
  /**
   * Antigravity conversation the route posts into. When unset, a delivery
   * starts a new conversation instead of reusing an existing one.
   */
  antigravityConversationId?: string;
  antigravityConversationName?: string;
  antigravityCwd?: string;
  codexPlanAssistantEnabled?: boolean;
  codexPlanAssistantModel?: string;
  codexPlanAssistantSessions?: CodexPlanAssistantSession[];
  codexMemoryConsolidationAgentEnabled?: boolean;
  codexMemoryConsolidationAgentModel?: string;
  codexHooks?: CodexHookSettings;
  copilotThreadName?: string;
  copilotSessionId?: string;
  copilotCwd?: string;
  copilotCliBin?: string;
  /**
   * Per-adapter Route fields below. `normalizeGatewayDefinition` spreads
   * `...cleanDefinition`, so these keys already survive save/load at runtime;
   * declaring them here is what gives the WebGUI cards, quick setup and
   * config import/export compile-time field checking instead of forcing every
   * adapter to cast `GatewayDefinition` locally.
   */
  claudeSessionId?: string;
  claudeSessionName?: string;
  claudeCwd?: string;
  claudeBin?: string;
  claudePermissionMode?: string;
  claudeModel?: string;
  codebuddySessionId?: string;
  codebuddySessionName?: string;
  codebuddyCwd?: string;
  codebuddyCliBin?: string;
  codebuddyPermissionMode?: string;
  openclawAgentId?: string;
  openclawSessionId?: string;
  openclawSessionName?: string;
  openclawGatewayUrl?: string;
  openclawRuntimeRoot?: string;
  openclawTimeoutMs?: number | string;
  opencodeThreadId?: string;
  opencodeThreadName?: string;
  opencodeCwd?: string;
  opencodeCliBin?: string;
  opencodeModel?: string;
  qoderVariant?: string;
  qoderHome?: string;
  qoderCliBin?: string;
  qoderCwd?: string;
  qoderSessionId?: string;
  qoderSessionName?: string;
  qoderResumeArgs?: string;
  cursorThreadName?: string;
  cursorChatId?: string;
  cursorCwd?: string;
  cursorCliBin?: string;
  geminiSessionId?: string;
  geminiSessionName?: string;
  geminiCwd?: string;
  geminiCliBin?: string;
  geminiModel?: string;
  geminiApprovalMode?: string;
  geminiTimeoutMs?: number | string;
  traeCwd?: string;
  traeBin?: string;
  traeProfile?: string;
  traeModel?: string;
  traeArgs?: string;
  aiderBin?: string;
  aiderCwd?: string;
  aiderModel?: string;
  aiderGitMode?: string;
  aiderExtraArgs?: string;
  aiderTimeoutMs?: number | string;
  openhandsBaseUrl?: string;
  openhandsConversationId?: string;
  openhandsConversationName?: string;
  openhandsWorkspace?: string;
  openhandsSessionApiKey?: string;
  openhandsTimeoutMs?: number | string;
  clineBin?: string;
  clineCwd?: string;
  clineSessionId?: string;
  clineSessionName?: string;
  clineModel?: string;
  clineDataDir?: string;
  clineArgs?: string;
  qwenSessionId?: string;
  qwenSessionName?: string;
  qwenCwd?: string;
  qwenCliBin?: string;
  qwenModel?: string;
  qwenApprovalMode?: string;
  qwenTimeoutMs?: number | string;
  iflowCliBin?: string;
  iflowHome?: string;
  iflowCwd?: string;
  iflowSessionId?: string;
  iflowSessionName?: string;
  iflowResumeArgs?: string;
  iflowPromptArgs?: string;
  iflowApprovalMode?: string;
  iflowModel?: string;
  iflowTimeoutMs?: number | string;
  windsurfCwd?: string;
  windsurfExe?: string;
  windsurfOpenOnNotify?: boolean;
  windsurfCopyToClipboard?: boolean;
  kimiSessionId?: string;
  kimiSessionName?: string;
  kimiCwd?: string;
  kimiCliBin?: string;
  kimiModel?: string;
  kimiTimeoutMs?: number | string;
  gooseSessionId?: string;
  gooseSessionName?: string;
  gooseCwd?: string;
  gooseBin?: string;
  gooseProvider?: string;
  gooseModel?: string;
  gooseMode?: string;
  gooseTimeoutMs?: number | string;
  crushCliBin?: string;
  crushCwd?: string;
  crushSessionId?: string;
  crushSessionName?: string;
  crushModel?: string;
  crushDataDir?: string;
  ampThreadName?: string;
  ampThreadId?: string;
  ampCwd?: string;
  ampCliBin?: string;
  ampMode?: string;
  ampModel?: string;
  ampVisibility?: string;
  ampAllowAllTools?: boolean;
  ampTimeoutMs?: number | string;
  marvisAppId?: string;
  /** Input-only legacy migration. Normalized output omits this field. */
  agentInstanceBindings?: Record<string, AgentInstanceBinding>;
  remoteAgentTargets?: RemoteAgentTarget[];
  disabledAgentTargets?: string[];
  primaryAgentTarget?: string;
  astrbotUrl?: string;
  astrbotUsername?: string;
  astrbotPassword?: string;
  astrbotProjectId?: string;
  astrbotSessionId?: string;
  grokBotProfilePath?: string;
  grokBotBackendUrl?: string;
  grokBotAgentId?: string;
  grokBotSessionId?: string;
  grokBotSessionName?: string;
  rolesDir?: string;
  routesDir?: string;
  configName?: string;
  agentRoleId?: string;
  agentRoleDeviceId?: string;
  agentRoleFile?: string;
  agentAdapters?: AgentAdapterType[];
  primaryAgentAdapter?: AgentAdapterType;
  messageProcessingAgents?: MessageProcessingAgentPolicies;
  routeProfiles?: RouteProfileDefinition[];
  dataDir?: string;
  groupNotificationTemplate?: string;
  groupAtNotificationTemplate?: string;
  groupDirectReplyNotificationTemplate?: string;
  groupIndirectReplyNotificationTemplate?: string;
  groupReplyNotificationTemplate?: string;
  groupNicknameNotificationTemplate?: string;
  privateNotificationTemplate?: string;
  heartbeatNotificationTemplate?: string;
  voiceTranscriptNotificationTemplate?: string;
  recentMessageLimit?: number;
  recentMessageLimits?: RecentMessageLimits;
  speechPushMode?: SpeechPushMode;
  speechTriggerKeywords?: string[];
  languageStyle?: LanguageStyleBinding;
  automationScheduleSchemaVersion?: 1;
  automationRules?: PersonaAutomationRuleDefinition[];
  notificationRules?: NotificationRuleDefinition[];
  roleNotificationRules?: Record<string, NotificationRuleDefinition[]>;
  roleRouteNames?: Record<string, string>;
};

export type GatewayConfigFile = {
  gateways: GatewayDefinition[];
};

export type GatewayPortClaimKind =
  | "manager"
  | "gateway-ws"
  | "napcat-ws"
  | "napcat-http"
  | "webhook"
  | "fennenote-webhook"
  | "xiaoai-webhook"
  | "rabilink-webhook"
  | "qqbot-webhook"
  | "feishu-webhook";

export type GatewayPortClaim = {
  port: number;
  label: string;
  kind: GatewayPortClaimKind;
  gatewayId?: string;
  instanceId?: string;
};

export type GatewayConfigModelOptions = {
  managerPort?: number;
  routeDataDir?: (configName: string) => string;
  rolesDir?: string;
  normalizePipeline?: (pipeline: PipelineDefinition | undefined) => PipelineDefinition | undefined;
  normalizeAgentAdapters?: (adapters: AgentAdapterType[] | undefined) => AgentAdapterType[];
};

export const agentAdapterValues: ReadonlySet<AgentAdapterType> = new Set(agentAdapterTypes);
const messagePayloadKindValues = new Set<MessagePayloadKind>(["text", "image", "voice", "file"]);
const defaultSupportedOutputs: MessagePayloadKind[] = ["text", "image", "voice", "file"];
const codexReasoningEffortValues = new Set<CodexReasoningEffort>(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);
const dshSessionIdPattern = /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function normalizeDshPrimaryBot(value: unknown): AgentDsBotDestination | undefined {
  if (value === undefined || value === null) return undefined;
  const target = normalizeAgentDeliveryTarget(value);
  if (target.kind !== "ds_bot" || target.agentTargetId !== "local:dsh") {
    throw new Error("请选择本机 DSH 上的 DSBot 作为主控接收对象。");
  }
  return target;
}

export function routePrimaryDsBot(route: Parameters<typeof resolvePrimaryAgentTarget>[0] & Pick<GatewayDefinition, "dshPrimaryBot">) {
  return resolvePrimaryAgentTarget(route)?.id === "local:dsh" ? route.dshPrimaryBot : undefined;
}

function normalizeDshSessionId(value: unknown): string | undefined {
  const raw = String(value || "").trim();
  return raw && dshSessionIdPattern.test(raw) ? raw : undefined;
}

/**
 * WorkBuddy task ids are UUIDs from the desktop `sessions` table. Keep the
 * check permissive (any non-empty, path-safe token) because the desktop also
 * issues `interactive-<pid>` style ids for host sessions, and rejecting a
 * valid id would silently unbind a route.
 */
function normalizeWorkbuddySessionId(value: unknown): string | undefined {
  const raw = String(value || "").trim();
  if (!raw || raw.length > 200) return undefined;
  return /^[A-Za-z0-9._-]+$/.test(raw) ? raw : undefined;
}

/**
 * Antigravity conversation ids are UUIDs issued by the host. Rejecting a valid
 * id would silently make deliveries fall back to starting a new conversation,
 * so the shape check stays narrow but the failure is at least not silent.
 */
function normalizeAntigravityConversationId(value: unknown): string | undefined {
  const raw = String(value || "").trim();
  if (!raw || raw.length > 200) return undefined;
  return /^[A-Za-z0-9._-]+$/.test(raw) ? raw : undefined;
}

/** Only loopback http origins are accepted; the credential must never travel. */
function normalizeWorkbuddyEndpoint(value: unknown): string | undefined {
  const raw = String(value || "").trim().replace(/\/+$/, "");
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" || url.username || url.password) return undefined;
    if (!["127.0.0.1", "localhost", "[::1]", "::1"].includes(url.hostname)) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

export function normalizeCodexReasoningEffort(value: unknown): CodexReasoningEffort | undefined {
  return codexReasoningEffortValues.has(value as CodexReasoningEffort)
    ? value as CodexReasoningEffort
    : undefined;
}

export function messageAdapterUsesAutomaticGrouping(adapterType: MessageEndpointType): boolean {
  return adapterType === "qqbot" || adapterType === "napcat"
    || adapterType === "rolePanel"
    || adapterType === "rabilink"
    || adapterType === "wecom"
    || adapterType === "weixin"
    || adapterType === "feishu";
}

function defaultMessageGroupingPolicy(adapterType: MessageEndpointType): NormalizedMessageGroupingPolicy {
  const speechLike = adapterType === "speech"
    || adapterType === "fennenote"
    || adapterType === "xiaoai";
  const conversational = adapterType !== "qqbot" && messageAdapterUsesAutomaticGrouping(adapterType);
  return speechLike
    ? { enabled: conversational, settleSeconds: 3, incompleteSettleSeconds: 8, maxWaitSeconds: 15 }
    : { enabled: conversational, settleSeconds: 6, incompleteSettleSeconds: 12, maxWaitSeconds: 20 };
}

export function normalizeMessageGroupingPolicy(
  value: unknown,
  adapterType: MessageEndpointType
): NormalizedMessageGroupingPolicy {
  const defaults = defaultMessageGroupingPolicy(adapterType);
  const raw = value && typeof value === "object" && !Array.isArray(value)
    ? value as MessageGroupingPolicy
    : {};
  const positive = (candidate: unknown, fallback: number): number => {
    const number = Number(candidate);
    return Number.isFinite(number) && number > 0 ? Math.min(300, Math.max(1, number)) : fallback;
  };
  const settleSeconds = positive(raw.settleSeconds, defaults.settleSeconds);
  const incompleteSettleSeconds = Math.max(
    settleSeconds,
    positive(raw.incompleteSettleSeconds, defaults.incompleteSettleSeconds)
  );
  const maxWaitSeconds = Math.max(
    incompleteSettleSeconds,
    positive(raw.maxWaitSeconds, defaults.maxWaitSeconds)
  );
  const mode = messageAdapterUsesAutomaticGrouping(adapterType)
    && (raw.mode === "all" || raw.mode === "pool" || raw.mode === "off") ? raw.mode : undefined;
  return {
    // Existing files without a mode keep endpoint defaults and the message-pool scope.
    ...(mode ? { mode } : {}),
    enabled: mode ? mode !== "off" : defaults.enabled,
    settleSeconds,
    incompleteSettleSeconds,
    maxWaitSeconds
  };
}

export function normalizeMessageProcessingAgentPolicies(
  value: unknown,
  adapters: readonly AgentAdapterType[]
): MessageProcessingAgentPolicies {
  const raw = value && typeof value === "object" && !Array.isArray(value)
    ? value as MessageProcessingAgentPolicies
    : {};
  const result: MessageProcessingAgentPolicies = {};
  for (const adapter of adapters) {
    if (!agentAdapterSupportsManagedTaskFeature(adapter, "messageProcessingAgent")) continue;
    const policy = raw[adapter];
    const model = typeof policy?.model === "string" && policy.model.trim()
      ? policy.model.trim()
      : DEFAULT_MESSAGE_PROCESSING_AGENT_MODEL;
    const reasoningEffort = normalizeCodexReasoningEffort(policy?.reasoningEffort)
      ?? DEFAULT_MESSAGE_PROCESSING_AGENT_REASONING_EFFORT;
    const parsedMaxAgents = Math.floor(Number(policy?.maxAgents));
    const maxAgents = Number.isFinite(parsedMaxAgents) && parsedMaxAgents > 0
      ? Math.min(MAX_MESSAGE_PROCESSING_AGENTS, parsedMaxAgents)
      : DEFAULT_MESSAGE_PROCESSING_AGENT_MAX_AGENTS;
    result[adapter] = {
      enabled: policy?.enabled === true,
      model,
      reasoningEffort,
      maxAgents
    };
  }
  return result;
}

export function normalizeTemplateText(value: unknown): string {
  return String(value || "")
    .replace(/\\r\\n/g, "\n")
    .replace(/\\n/g, "\n");
}

export function normalizeOptionalTemplate(value: unknown): string | undefined {
  return typeof value === "string" ? normalizeTemplateText(value) : undefined;
}

function notificationRuleExtensions(raw: Partial<NotificationRuleDefinition>) {
  const {
    id: _id, recentMessageLimit: _recentMessageLimit, agentTarget: _agentTarget, sourceRouteIds: _sourceRouteIds,
    triggerIds: _triggerIds, name: _name, enabled: _enabled, routeKinds: _routeKinds,
    targetGroupId: _targetGroupId, targetUserId: _targetUserId, allowedSpeakerNames: _allowedSpeakerNames, regex: _regex,
    schedules: _schedules, template: _template,
    ...extensions
  } = raw;
  return copyRuleFields(extensions);
}

export function normalizeRuleDefinitions(rules: unknown): NotificationRuleDefinition[] | undefined {
  if (!Array.isArray(rules)) {
    return undefined;
  }

  return rules.map((rule, index) => {
    const isRecord = !!rule && typeof rule === "object" && !Array.isArray(rule);
    const raw = isRecord ? rule as Partial<NotificationRuleDefinition> : {};
    return {
      ...notificationRuleExtensions(raw),
      id: typeof raw.id === "string" && raw.id.trim() ? raw.id : `rule-${index + 1}`,
      ...(raw.recentMessageLimit == null ? {} : { recentMessageLimit: normalizeRecentMessageLimit(raw.recentMessageLimit) }),
      ...(raw.agentTarget === undefined ? {} : { agentTarget: normalizeAgentDeliveryTarget(raw.agentTarget) }),
      ...(raw.sourceRouteIds ? { sourceRouteIds: messageFilterValues(raw.sourceRouteIds) } : {}),
      ...(raw.triggerIds ? { triggerIds: messageFilterValues(raw.triggerIds) } : {}),
      name: raw.name,
      enabled: isRecord && raw.enabled !== false && !hasMalformedMessageFilter(raw),
      routeKinds: messageFilterValues(raw.routeKinds),
      targetGroupId: typeof raw.targetGroupId === "string" ? raw.targetGroupId : "",
      targetUserId: typeof raw.targetUserId === "string" ? raw.targetUserId.trim() : "",
      allowedSpeakerNames: Array.isArray(raw.allowedSpeakerNames)
        ? raw.allowedSpeakerNames.map((item) => String(item).trim()).filter(Boolean)
        : [],
      regex: typeof raw.regex === "string" ? raw.regex : "",
      schedules: normalizeScheduleDefinitions(raw.schedules),
      template: normalizeTemplateText(typeof raw.template === "string" && raw.template.trim() ? raw.template : "")
    };
  });
}

export function defaultRolePanelNotificationRule(): NotificationRuleDefinition {
  return { ...createBuiltinRolePanelRule(), agentTarget: { kind: "recipient", recipientId: "primary" } };
}

function defaultRouteKindsForMessageAdapter(adapter: MessageEndpointType): string[] {
  if (adapter === "qqbot") return ["qqbot_private", "qqbot_group", "qqbot_channel", "qqbot_dm"];
  if (adapter === "napcat") return ["private", "direct_at", "direct_reply", "indirect_reply"];
  if (adapter === "remoteAgent") return ["manual_trigger"];
  if (adapter === "heartbeat") return ["heartbeat"];
  if (adapter === "rolePanel") return ["role_panel_message", "manual_trigger"];
  if (adapter === "speech") return ["voice_transcript"];
  if (adapter === "fennenote" || adapter === "xiaoai" || adapter === "webhook") return ["voice_transcript"];
  if (adapter === "rabilink") return ["rabilink"];
  if (adapter === "wearable") return ["wearable_health_alert"];
  if (adapter === "wecom") return ["wecom_message"];
  if (adapter === "weixin") return ["weixin_message"];
  if (adapter === "feishu") return ["feishu_message"];
  if (adapter === "xiaomiHome") return ["xiaomi_home_event"];
  // A message endpoint package that is not one of the host's built-in adapters
  // shares the generic endpoint route kind. This keeps a newly installed
  // endpoint usable without extending the host's route enumeration.
  return ["endpoint_message"];
}

function defaultRuleNameForMessageAdapter(adapter: MessageEndpointType): string {
  if (adapter === "qqbot") return "QQ 机器人默认消息";
  if (adapter === "napcat") return "QQ 默认消息";
  if (adapter === "heartbeat") return "定时默认消息";
  if (adapter === "rolePanel") return "面板默认消息";
  if (adapter === "speech") return "语音消息端默认消息";
  if (adapter === "fennenote") return "FenneNote 默认语音";
  if (adapter === "xiaoai") return "小爱默认语音";
  if (adapter === "rabilink") return "RabiLink 默认消息";
  if (adapter === "wearable") return "智能手表/手环健康告警";
  if (adapter === "wecom") return "企业微信默认消息";
  if (adapter === "weixin") return "微信机器人默认消息";
  if (adapter === "feishu") return "飞书默认消息";
  if (adapter === "xiaomiHome") return "米家设备事件";
  if (adapter === "webhook") return "Webhook 默认消息";
  return "默认消息";
}

export function defaultMessageAdapterNotificationRules(adapters: MessageEndpointType[]): NotificationRuleDefinition[] {
  return adapters.flatMap((adapter) => {
    const routeKinds = defaultRouteKindsForMessageAdapter(adapter);
    if (routeKinds.length === 0) return [];
    return [{
      id: `default-${adapter}`,
      agentTarget: { kind: "recipient" as const, recipientId: "primary" },
      name: defaultRuleNameForMessageAdapter(adapter),
      enabled: true,
      routeKinds,
      targetGroupId: "",
      allowedSpeakerNames: [],
      regex: "",
      template: ""
    }];
  });
}

export function ensureMessageAdapterNotificationRules(
  rules: NotificationRuleDefinition[] | undefined,
  adapters: MessageEndpointType[]
): NotificationRuleDefinition[] {
  const next = normalizeRuleDefinitions(rules) ?? [];
  // A paused or restricted wildcard still owns the events it covers. Creating
  // an unrestricted fallback would bypass both its filters and its pause.
  const coversOrdinaryMessages = next.some(rule => !rule.routeKinds?.length);
  const coveredRouteKinds = new Set(next.flatMap((rule) => rule.routeKinds ?? []));
  const existingRuleIds = new Set(next.map((rule) => rule.id));

  for (const fallback of defaultMessageAdapterNotificationRules(adapters)) {
    if (existingRuleIds.has(fallback.id)) continue;
    const missingRouteKinds = (fallback.routeKinds ?? []).filter(kind =>
      !coveredRouteKinds.has(kind) && (!coversOrdinaryMessages || requiresExplicitEventRule(kind)));
    if (missingRouteKinds.length === 0) continue;
    next.push({ ...fallback, routeKinds: missingRouteKinds });
    existingRuleIds.add(fallback.id);
    for (const routeKind of missingRouteKinds) coveredRouteKinds.add(routeKind);
  }
  return next;
}

export function ensureDefaultPersonaRules(rules: NotificationRuleDefinition[] | undefined): NotificationRuleDefinition[] {
  const normalized = normalizeRuleDefinitions(rules) ?? [];
  return ensureBuiltinPersonaRules(normalized);
}

export function isBuiltinRolePanelNotificationRule(rule: NotificationRuleDefinition | null | undefined): boolean {
  return sharedIsBuiltinRolePanelRule(rule);
}

function normalizeScheduleType(value: unknown): NotificationScheduleType {
  return value === "daily_time" || value === "once_at" || value === "interval" ? value : "interval";
}

function normalizeOptionalTimeString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function normalizeScheduleDefinitions(schedules: unknown): NotificationScheduleDefinition[] | undefined {
  if (!Array.isArray(schedules)) {
    return undefined;
  }

  return schedules.map((schedule, index) => {
    const raw = schedule && typeof schedule === "object" ? schedule as Partial<NotificationScheduleDefinition> : {};
    const type = normalizeScheduleType(raw.type);
    const {
      id: _id, name: _name, enabled: _enabled, type: _type,
      intervalSeconds: _intervalSeconds, windowStartTime: _windowStartTime, windowEndTime: _windowEndTime, timeOfDay: _timeOfDay, timeOfDays: _timeOfDays,
      onceAt: _onceAt, skipWhenAgentBusy: _skipWhenAgentBusy,
      ...extensions
    } = raw;
    return {
      ...copyRuleFields(extensions),
      id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `schedule-${index + 1}`,
      name: typeof raw.name === "string" ? raw.name : undefined,
      enabled: raw.enabled !== false,
      type,
      intervalSeconds: type === "interval" ? normalizePositiveNumber(raw.intervalSeconds, 900) : undefined,
      windowStartTime: type === "interval" ? normalizeOptionalTimeString(raw.windowStartTime) : undefined,
      windowEndTime: type === "interval" ? normalizeOptionalTimeString(raw.windowEndTime) : undefined,
      timeOfDay: type === "daily_time" ? normalizeOptionalTimeString(raw.timeOfDay) : undefined,
      ...(type === "daily_time" && Object.hasOwn(raw, "timeOfDays") ? { timeOfDays: normalizeDailyScheduleTimes(raw) ?? [] } : {}),
      onceAt: type === "once_at" ? normalizeOptionalTimeString(raw.onceAt) : undefined,
      ...(typeof raw.skipWhenAgentBusy === "boolean" ? { skipWhenAgentBusy: raw.skipWhenAgentBusy } : {})
    };
  });
}

function normalizeAutomationAction(value: unknown): PersonaAutomationActionDefinition {
  const raw = value && typeof value === "object"
    ? value as Partial<PersonaAutomationActionDefinition> & Record<string, unknown>
    : {};
  const {
    type: _type, scriptPath: _scriptPath, arguments: _arguments, timeoutSeconds: _timeoutSeconds,
    target: _target, recentMessageLimit: _recentMessageLimit, message: _message, template: _template,
    ...extensions
  } = raw;
  if (raw.type === "record_history") return { ...copyRuleFields(extensions), type: "record_history" };
  if (raw.type === "run_workflow") {
    const { projectId, canvasId, ...metadata } = extensions;
    return {
      ...metadata, type: "run_workflow",
      projectId: typeof projectId === "string" ? projectId.trim() : "",
      canvasId: typeof canvasId === "string" ? canvasId.trim() : ""
    };
  }
  if (raw.type === "run_script") {
    return {
      ...copyRuleFields(extensions),
      type: "run_script",
      scriptPath: typeof raw.scriptPath === "string" ? raw.scriptPath.trim() : "",
      arguments: Array.isArray(raw.arguments) ? raw.arguments.map(String) : [],
      timeoutSeconds: Math.min(3600, Math.max(5, normalizePositiveNumber(raw.timeoutSeconds, 300)))
    };
  }
  return {
    ...copyRuleFields(extensions),
    type: "deliver_agent",
    target: raw.target === undefined ? undefined : normalizeAgentDeliveryTarget(raw.target),
    ...(raw.recentMessageLimit == null ? {} : { recentMessageLimit: normalizeRecentMessageLimit(raw.recentMessageLimit) }),
    message: typeof raw.message === "string" ? normalizeTemplateText(raw.message) : "",
    template: typeof raw.template === "string" ? normalizeTemplateText(raw.template) : ""
  };
}

function normalizeAutomationTrigger(value: unknown, index: number): PersonaAutomationTriggerDefinition {
  const raw = value && typeof value === "object"
    ? value as Record<string, unknown>
    : {};
  const {
    type: _type, schedule: _schedule, triggerIds: _triggerIds, routeKinds: _routeKinds,
    targetGroupId: _targetGroupId, targetUserId: _targetUserId, allowedSpeakerNames: _allowedSpeakerNames, regex: _regex,
    ...extensions
  } = raw;
  if (raw.type === "schedule") {
    const schedule = normalizeScheduleDefinitions([raw.schedule])?.[0];
    return {
      ...copyRuleFields(extensions),
      type: "schedule",
      schedule: schedule ?? {
        id: `schedule-${index + 1}`,
        enabled: true,
        type: "interval",
        intervalSeconds: 900
      }
    };
  }
  return {
    ...copyRuleFields(extensions),
    type: "message",
    ...(raw.triggerIds ? { triggerIds: messageFilterValues(raw.triggerIds) } : {}),
    routeKinds: messageFilterValues(raw.routeKinds),
    targetGroupId: typeof raw.targetGroupId === "string" ? raw.targetGroupId : "",
    targetUserId: typeof raw.targetUserId === "string" ? raw.targetUserId.trim() : "",
    allowedSpeakerNames: Array.isArray(raw.allowedSpeakerNames)
      ? raw.allowedSpeakerNames.map((item) => String(item).trim()).filter(Boolean)
      : [],
    regex: typeof raw.regex === "string" ? raw.regex : ""
  };
}

function personaAutomationRuleExtensions(raw: Partial<PersonaAutomationRuleDefinition>) {
  const {
    id: _id, sourceRouteIds: _sourceRouteIds, name: _name, enabled: _enabled,
    trigger: _trigger, action: _action,
    ...extensions
  } = raw;
  return copyRuleFields(extensions);
}

/** The Manager role scheduler owns Workbench runs and scheduled DSBot deliveries. */
export function projectGatewayAutomationRules(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.filter((item: unknown) => {
    const rule = item && typeof item === "object" ? item as Partial<PersonaAutomationRuleDefinition> : undefined;
    return rule?.action?.type !== "run_workflow" && !(rule?.trigger?.type === "schedule"
      && rule.action?.type === "deliver_agent"
      && rule.action.target?.kind === "ds_bot");
  });
}

export function normalizePersonaAutomationRules(value: unknown): PersonaAutomationRuleDefinition[] {
  if (!Array.isArray(value)) return [];
  return value.map((item, index) => {
    const raw = item && typeof item === "object"
      ? item as Partial<PersonaAutomationRuleDefinition>
      : {};
    return {
      ...personaAutomationRuleExtensions(raw),
      id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `automation-${index + 1}`,
      ...(raw.sourceRouteIds ? { sourceRouteIds: messageFilterValues(raw.sourceRouteIds) } : {}),
      name: typeof raw.name === "string" ? raw.name : undefined,
      enabled: raw.enabled !== false && !hasMalformedMessageFilter(raw)
        && (raw.trigger?.type === "schedule" || (raw.trigger?.type === "message" && !hasMalformedMessageFilter(raw.trigger)))
        && (raw.action?.type === "deliver_agent" || raw.action?.type === "run_script"
          || raw.action?.type === "run_workflow" || raw.action?.type === "record_history"),
      trigger: normalizeAutomationTrigger(raw.trigger, index),
      action: normalizeAutomationAction(raw.action)
    };
  });
}

export function mergePersonaAutomationRules(
  ...ruleSets: Array<PersonaAutomationRuleDefinition[] | undefined>
): PersonaAutomationRuleDefinition[] {
  const merged: PersonaAutomationRuleDefinition[] = [];
  const seen = new Set<string>();
  for (const rules of ruleSets) {
    for (const rule of rules ?? []) {
      if (seen.has(rule.id)) continue;
      seen.add(rule.id);
      merged.push(rule);
    }
  }
  return merged;
}

function notificationRuleAutomation(rule: NotificationRuleDefinition): PersonaAutomationRuleDefinition {
  return {
    ...notificationRuleExtensions(rule),
    id: rule.id,
    name: rule.name,
    enabled: rule.enabled !== false,
    ...(rule.sourceRouteIds ? { sourceRouteIds: [...rule.sourceRouteIds] } : {}),
    trigger: {
      type: "message",
      triggerIds: rule.triggerIds,
      routeKinds: rule.routeKinds ?? [],
      targetGroupId: rule.targetGroupId ?? "",
      targetUserId: rule.targetUserId ?? "",
      allowedSpeakerNames: rule.allowedSpeakerNames ?? [],
      regex: rule.regex ?? ""
    },
    action: {
      type: "deliver_agent",
      target: rule.agentTarget === undefined ? undefined : normalizeAgentDeliveryTarget(rule.agentTarget),
      ...(rule.recentMessageLimit == null ? {} : { recentMessageLimit: rule.recentMessageLimit }),
      template: rule.template ?? ""
    }
  };
}

export function personaAutomationRulesFromNotificationRules(
  rules: NotificationRuleDefinition[] | undefined,
  legacyIntervalSeconds = 900,
  options: { includeSchedules?: boolean } = {}
): PersonaAutomationRuleDefinition[] {
  const normalizedRules = normalizeRuleDefinitions(rules) ?? [];
  const automations = normalizedRules.map(notificationRuleAutomation);
  if (options.includeSchedules === false) return automations;

  for (const rule of normalizedRules) {
    if (rule.enabled === false || !(rule.routeKinds ?? []).includes("heartbeat")) continue;
    const schedules = rule.schedules?.length
      ? rule.schedules
      : [{
        id: "legacy-interval",
        name: rule.name || rule.id,
        enabled: true,
        type: "interval" as const,
        intervalSeconds: normalizePositiveNumber(legacyIntervalSeconds, 900)
      }];
    for (const schedule of schedules) {
      automations.push({
        id: `scheduled-${rule.id}-${schedule.id}`,
        name: schedule.name || rule.name || rule.id,
        ...(rule.sourceRouteIds ? { sourceRouteIds: [...rule.sourceRouteIds] } : {}),
        enabled: schedule.enabled !== false,
        trigger: { type: "schedule", schedule },
        action: {
          type: "deliver_agent",
          target: rule.agentTarget,
          message: `定时计划触发：${rule.name || rule.id} / ${schedule.name || schedule.id}`,
          template: rule.template ?? ""
        }
      });
    }
  }
  return automations;
}

export function notificationRulesFromPersonaAutomations(
  automations: PersonaAutomationRuleDefinition[] | undefined
): NotificationRuleDefinition[] {
  return projectNormalizedNotifications(normalizePersonaAutomationRules(automations));
}

// These JSON records may originate in reactive drafts. Keep edits to a
// compatibility view local, including fields owned by extension packages.
function copyRuleData<T>(value: T): T {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(copyRuleData) as T;
  return copyRuleFields({ ...value });
}

// The caller supplies a fresh rest or spread object. Copy mutable fields only.
function copyRuleFields<T extends object>(copy: T): T {
  for (const key of Object.keys(copy) as Array<keyof T>) {
    if (typeof copy[key] === "object") copy[key] = copyRuleData(copy[key]);
  }
  return copy;
}

function projectNormalizedNotifications(automations: PersonaAutomationRuleDefinition[]): NotificationRuleDefinition[] {
  const rules: NotificationRuleDefinition[] = [];
  for (const automation of automations) {
    if (automation.trigger.type !== "message" || automation.action.type !== "deliver_agent") continue;
    rules.push({
      ...personaAutomationRuleExtensions(automation),
      id: automation.id,
      name: automation.name,
      enabled: automation.enabled !== false,
      routeKinds: automation.trigger.routeKinds?.slice() ?? [],
      targetGroupId: automation.trigger.targetGroupId ?? "",
      targetUserId: automation.trigger.targetUserId ?? "",
      allowedSpeakerNames: automation.trigger.allowedSpeakerNames?.slice() ?? [],
      regex: automation.trigger.regex ?? "",
      triggerIds: automation.trigger.triggerIds?.slice(),
      template: automation.action.template ?? "",
      agentTarget: automation.action.target === undefined ? undefined : normalizeAgentDeliveryTarget(automation.action.target),
      ...(automation.action.recentMessageLimit == null ? {} : { recentMessageLimit: automation.action.recentMessageLimit }),
      sourceRouteIds: automation.sourceRouteIds?.slice()
    });
  }
  return rules;
}

export function ensureDefaultPersonaAutomations(
  automations: PersonaAutomationRuleDefinition[] | undefined
): PersonaAutomationRuleDefinition[] {
  const normalized = normalizePersonaAutomationRules(automations);
  if (automations === undefined && !normalized.some((rule) => rule.id === "role-panel-message")) {
    normalized.push(notificationRuleAutomation(defaultRolePanelNotificationRule()));
  }
  const rolePanelIndex = normalized.findIndex((rule) => rule.id === "role-panel-message");
  if (rolePanelIndex >= 0 && rolePanelIndex < normalized.length - 1) {
    const [rolePanelRule] = normalized.splice(rolePanelIndex, 1);
    normalized.push(rolePanelRule);
  }
  return normalized;
}

export function ensureMessageAdapterAutomationRules(
  automations: PersonaAutomationRuleDefinition[] | undefined,
  adapters: MessageEndpointType[],
  options: { includeRolePanel?: boolean } = {}
): PersonaAutomationRuleDefinition[] {
  const normalized = options.includeRolePanel === false
    ? normalizePersonaAutomationRules(automations)
    : ensureDefaultPersonaAutomations(automations);
  const currentMessageRules = notificationRulesFromPersonaAutomations(normalized);
  const ensuredMessageRules = ensureMessageAdapterNotificationRules(currentMessageRules, adapters);
  const missing = ensuredMessageRules.filter((rule) => !currentMessageRules.some((current) => current.id === rule.id));
  return mergePersonaAutomationRules(
    normalized,
    personaAutomationRulesFromNotificationRules(missing, 900, { includeSchedules: false })
  );
}

export function normalizeMessageAdapters(items: unknown[]): MessageEndpointType[] {
  return [...new Set(items
    .map((item) => item === "fennenote" ? "speech" : item == null ? "" : String(item))
    .filter(isMessageEndpointType))];
}

function normalizeOptionalMessageAdapters(items: unknown): MessageEndpointType[] {
  if (!Array.isArray(items)) return [];
  return [...new Set(items
    .map((item) => item === "fennenote" ? "speech" : item == null ? "" : String(item))
    .filter(isMessageEndpointType))];
}

function normalizePayloadKinds(value: unknown, adapterType: MessageEndpointType): MessagePayloadKind[] {
  const defaults = adapterType === "feishu" || adapterType === "qqbot" ? ["text"] as MessagePayloadKind[] : defaultSupportedOutputs;
  if (!Array.isArray(value)) return defaults;
  const kinds = [...new Set(value
    .map(item => String(item || "").trim())
    .filter((item): item is MessagePayloadKind => messagePayloadKindValues.has(item as MessagePayloadKind)))];
  return kinds.length > 0 ? kinds : defaults;
}

export function normalizeReadableGroupFileIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === "string" && /^[1-9][0-9]{0,15}$/.test(item)))].slice(0, 128);
}

export function normalizeMessageAdapterPolicy(
  value: unknown,
  adapterType: MessageEndpointType,
  options: { legacyInputDisabled?: boolean } = {}
): NormalizedMessageAdapterPolicy {
  const raw = value && typeof value === "object" ? value as MessageAdapterPolicy : {};
  const review = raw.conversationReview ?? {};
  if (review.enabled !== undefined && typeof review.enabled !== "boolean") throw new Error("conversationReview.enabled must be a boolean.");
  const initialMessageCount = review.initialMessageCount ?? 50;
  const maxIncrementalMessages = review.maxIncrementalMessages ?? 100;
  if (!Number.isInteger(initialMessageCount) || initialMessageCount < 1 || initialMessageCount > 500
    || !Number.isInteger(maxIncrementalMessages) || maxIncrementalMessages < 2 || maxIncrementalMessages > 500) {
    throw new Error("conversationReview requires initialMessageCount 1–500 and maxIncrementalMessages 2–500.");
  }
  const textConfirmationThreshold = adapterType === "napcat" ? raw.textConfirmationThreshold ?? 0 : 0;
  if (!Number.isInteger(textConfirmationThreshold) || textConfirmationThreshold < 0 || textConfirmationThreshold > 200_000) {
    throw new Error("textConfirmationThreshold must be an integer from 0 to 200000.");
  }
  return {
    inputEnabled: raw.inputEnabled ?? !options.legacyInputDisabled,
    outputEnabled: raw.outputEnabled ?? true,
    supportedOutputs: normalizePayloadKinds(raw.supportedOutputs, adapterType),
    ...(adapterType === "napcat" && raw.readableGroupFileIds !== undefined
      ? { readableGroupFileIds: normalizeReadableGroupFileIds(raw.readableGroupFileIds) } : {}),
    messageGrouping: normalizeMessageGroupingPolicy(raw.messageGrouping, adapterType),
    textConfirmationThreshold,
    conversationReview: { enabled: review.enabled === true, initialMessageCount, maxIncrementalMessages }
  };
}

export function normalizeMessageAdapterPolicies(
  value: unknown,
  adapters: MessageEndpointType[],
  disabledAdapters: MessageEndpointType[] = []
): MessageAdapterPolicies {
  const raw = value && typeof value === "object" ? value as MessageAdapterPolicies : {};
  const disabled = new Set(disabledAdapters);
  const result: MessageAdapterPolicies = {};
  for (const adapter of adapters) {
    result[adapter] = normalizeMessageAdapterPolicy(raw[adapter] ?? (adapter === "speech" ? raw.fennenote : undefined), adapter, { legacyInputDisabled: disabled.has(adapter) });
  }
  return result;
}

export function messageAdapterPolicyFor(gateway: GatewayDefinition, type: MessageAdapterType): NormalizedMessageAdapterPolicy {
  if (type === "disabled") {
    return normalizeMessageAdapterPolicy(undefined, "napcat", { legacyInputDisabled: true });
  }
  return normalizeMessageAdapterPolicy(gateway.messageAdapterPolicies?.[type] ?? (type === "speech" ? gateway.messageAdapterPolicies?.fennenote : undefined), type, {
    legacyInputDisabled: gateway.messageAdaptersDisabled?.includes(type) === true || (type === "speech" && gateway.messageAdaptersDisabled?.includes("fennenote") === true)
  });
}

export function messageAdapterInputEnabled(gateway: GatewayDefinition, type: MessageAdapterType): boolean {
  return !gateway.messageInputsDisabled && type !== "disabled" && messageAdapterPolicyFor(gateway, type).inputEnabled;
}

export function messageAdapterOutputEnabled(gateway: GatewayDefinition, type: MessageAdapterType): boolean {
  return type !== "disabled" && messageAdapterPolicyFor(gateway, type).outputEnabled;
}

export function gatewayAdapterTypes(gateway: GatewayDefinition): MessageEndpointType[] {
  if (gateway.messageInputsDisabled) return [];
  const configured = Array.isArray(gateway.messageAdapters)
    ? gateway.messageAdapters
    : [gateway.messageAdapterType || "napcat"];
  const adapters = normalizeMessageAdapters(configured);
  const disabled = new Set(normalizeOptionalMessageAdapters(gateway.messageAdaptersDisabled));
  return [...new Set(adapters)]
    .filter((type) => !disabled.has(type) && messageAdapterPolicyFor(gateway, type).inputEnabled);
}

export function hasBuiltinRabiLinkChat(gateway: GatewayDefinition): boolean {
  return gateway.enabled !== false && !gateway.messageInputsDisabled && Boolean(resolvePrimaryAgentTarget(gateway));
}

/** Built-in workers are independent of message connector membership. */
export function gatewayRuntimeAdapterTypes(gateway: GatewayDefinition, relayConfigured = false): MessageEndpointType[] {
  const enabled = gatewayAdapterTypes(gateway);
  const adapters = enabled.filter(type => type !== "heartbeat");
  if (relayConfigured && hasBuiltinRabiLinkChat(gateway) && !adapters.includes("rabilink")) adapters.push("rabilink");
  const profiles = Array.isArray(gateway.routeProfiles) ? gateway.routeProfiles : [gateway];
  const schedulingMigrated = gateway.automationScheduleSchemaVersion === 1;
  const legacyEnabled = enabled.includes("heartbeat");
  const scheduled = (schedulingMigrated || legacyEnabled) && profiles.some(profile => profile.enabled !== false && !profile.agentRoleDeviceId
    && (profile.automationRules ?? gateway.automationRules ?? []).some(rule => rule.enabled !== false
      && rule.trigger.type === "schedule" && rule.trigger.schedule.enabled !== false
      && (!rule.sourceRouteIds?.length || rule.sourceRouteIds.includes(gateway.id))));
  return scheduled ? [...adapters, "heartbeat"] : adapters;
}

export function gatewayMessageAdapterTypes(gateway: GatewayDefinition, declaredGatewayTypes: ReadonlySet<string>, relayConfigured = false): GatewayMessageAdapterType[] {
  return selectGatewayMessageAdapterTypes(gatewayRuntimeAdapterTypes(gateway, relayConfigured), declaredGatewayTypes);
}

export function setGatewayAdapters(gateway: GatewayDefinition, adapters: MessageAdapterType[]): void {
  const next = normalizeMessageAdapters(adapters);
  gateway.messageAdapters = next;
  gateway.messageAdapterType = gateway.messageAdapters[0];
  const disabledAdapters = normalizeOptionalMessageAdapters(gateway.messageAdaptersDisabled)
    .filter((type) => next.includes(type));
  gateway.messageAdaptersDisabled = disabledAdapters;
  gateway.messageAdapterPolicies = normalizeMessageAdapterPolicies(gateway.messageAdapterPolicies, next, disabledAdapters);
}

export function definitionUsesNapcat(definition: GatewayDefinition): boolean {
  return gatewayAdapterTypes(definition).includes("napcat");
}

export function normalizeIgnoredNapcatInstanceIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map(item => String(item || "").trim()).filter(Boolean))];
}

export function assertValidPort(value: unknown, label: string, allowAutomatic = false): void {
  const port = Number(value);
  if (!Number.isInteger(port) || port < (allowAutomatic ? 0 : 1) || port > 65535) {
    throw new Error(`Invalid ${label}: ${value}. Port must be an integer from ${allowAutomatic ? 0 : 1} to 65535.`);
  }
}

export function portFromUrl(value: string | undefined): number | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : parsed.protocol === "http:" ? 80 : 0));
    return Number.isInteger(port) && port > 0 ? port : null;
  } catch {
    return null;
  }
}

export function normalizePositiveNumber(value: unknown, fallback: number): number {
  const numberValue = Number(value);
  return Number.isFinite(numberValue) && numberValue > 0 ? numberValue : fallback;
}

export function normalizeRecentMessageLimit(value: unknown, fallback = DEFAULT_RECENT_MESSAGE_LIMIT): number {
  if (value == null || (typeof value === "string" && !value.trim())) return fallback;
  const numberValue = Number(value);
  if (!Number.isFinite(numberValue)) return fallback;
  return Math.min(MAX_RECENT_MESSAGE_LIMIT, Math.max(0, Math.floor(numberValue)));
}


export function normalizeRecentMessageLimits(
  value: unknown,
  legacyValue?: unknown
): RecentMessageLimits {
  const raw = value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  const legacyFallback = legacyValue == null
    ? DEFAULT_RECENT_MESSAGE_LIMIT
    : normalizeRecentMessageLimit(legacyValue);
  const result: RecentMessageLimits = {};
  for (const adapter of RECENT_MESSAGE_ENDPOINTS) {
    result[adapter] = normalizeRecentMessageLimit(raw[adapter], legacyFallback);
  }
  return result;
}

export function recentMessageLimitFor(
  limits: RecentMessageLimits | null | undefined,
  endpoint: RecentMessageEndpoint
): number {
  return normalizeRecentMessageLimit(limits?.[endpoint]);
}

export function normalizeSpeechPushMode(value: unknown): SpeechPushMode {
  return value === "keyword" ? "keyword" : "hot";
}

export function normalizeSpeechTriggerKeywords(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value
    .map((item) => String(item ?? "").trim())
    .filter((keyword) => {
      const key = keyword.toLocaleLowerCase();
      if (!keyword || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export function matchSpeechTriggerKeyword(
  text: string,
  keywords: string[]
): string | undefined {
  const normalizedText = text.toLocaleLowerCase();
  return normalizeSpeechTriggerKeywords(keywords)
    .find((keyword) => normalizedText.includes(keyword.toLocaleLowerCase()));
}

export function normalizeCodexCwd(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }

  const trimmed = value.trim();
  const compact = trimmed.replace(/\\/g, "/").replace(/\/+/g, "/").toLowerCase();
  if (!trimmed || compact === "c:/path/to/your/project") {
    return undefined;
  }

  return trimmed;
}

export function sanitizeInstanceId(value: unknown, fallback: string): string {
  const raw = String(value || "").trim();
  return raw.replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/-+/g, "-").replace(/^[-_]+|[-_]+$/g, "") || fallback;
}

/**
 * A Route may host several NapCat instances so one person can run multiple QQ
 * accounts in the same Route policy, log and agent scope. Cardinality is not a
 * policy decision here; what must stay unique is the instance identity, because
 * process records, WebSocket leases and login state are keyed by
 * `gatewayId + instanceId`.
 */
export function validateNapcatRouteCardinality(definition: GatewayDefinition): void {
  const instances = Array.isArray(definition.napcatInstances) ? definition.napcatInstances : [];
  const ids = new Set<string>();
  for (const instance of instances) {
    const id = sanitizeInstanceId(instance.id, "default");
    if (ids.has(id)) {
      throw new Error(`路由 ${definition.id} 内有重复的 NapCat 实例标识 ${id}，请为每个 QQ 使用不同的实例标识。`);
    }
    ids.add(id);
  }
}

export function normalizeNapCatInstances(definition: GatewayDefinition): NapCatInstanceDefinition[] {
  const source = Array.isArray(definition.napcatInstances) ? definition.napcatInstances : [];
  // Legacy reads keep the first enabled entry for each normalized ID, or the
  // first disabled entry when none are enabled. Keep the winning entries in
  // their original order so a disabled duplicate cannot move the old primary.
  // The write boundary still rejects duplicates instead of silently merging them.
  const preferred = new Map<string, number>();
  const ids: string[] = [];
  for (const [index, item] of source.entries()) {
    const id = sanitizeInstanceId(item.id, "default");
    const previous = preferred.get(id);
    if (previous === undefined || (source[previous].enabled === false && item.enabled !== false)) preferred.set(id, index);
    ids.push(id);
  }
  const instances: NapCatInstanceDefinition[] = [];
  for (const [index, item] of source.entries()) {
    const id = ids[index];
    if (preferred.get(id) !== index) continue;
    const gatewayPort = Number(item.gatewayPort ?? definition.gatewayPort ?? 0);
    assertValidPort(gatewayPort, `NapCat instance port for ${definition.id}/${id}`, true);
    instances.push({
      ...item,
      id,
      name: item.name?.trim() || id,
      enabled: item.enabled !== false,
      autoLoginOnRabiStart: item.autoLoginOnRabiStart !== false,
      gatewayPort,
      httpUrl: item.httpUrl?.trim() || definition.napcatHttpUrl || "http://127.0.0.1:3000",
      webuiUrl: item.webuiUrl?.trim() || definition.napcatWebuiUrl || "http://127.0.0.1:6099/webui",
      accessToken: item.accessToken ?? definition.napcatAccessToken ?? "",
      webuiToken: item.webuiToken ?? definition.napcatWebuiToken ?? "",
      launchCommand: item.launchCommand?.trim() || undefined,
      workingDir: item.workingDir?.trim() || undefined
    });
  }
  return instances;
}

/**
 * Overlay Manager-wide pool facts onto one Route's bindings.
 *
 * The pool owns connection facts (OneBot/WebUI origin, tokens, launcher, working
 * directory, bound QQ); the Route owns its binding (id, enabled, auto-login and
 * the Route-owned WS port) plus a full mirror of those facts. Merging keeps
 * `gatewayId + instanceId` as the identity, so process records, WebSocket leases
 * and login state remain addressable, while one account edited in the pool is
 * picked up by every Route that binds it.
 *
 * A binding with no pool entry keeps its inline fields, so an installation that
 * has not been migrated yet behaves exactly as before.
 */
export function mergeNapCatInstancesWithPool(
  definition: GatewayDefinition,
  pool: readonly Partial<NapCatInstanceDefinition>[] | undefined
): NapCatInstanceDefinition[] {
  const bindings = normalizeNapCatInstances(definition);
  if (!pool || pool.length === 0) return bindings;
  const byId = new Map<string, Partial<NapCatInstanceDefinition>>();
  for (const entry of pool) {
    const id = sanitizeInstanceId(entry.id, "");
    if (id) byId.set(id, entry);
  }
  if (byId.size === 0) return bindings;
  return bindings.map((binding) => {
    const shared = byId.get(binding.id);
    if (!shared) return binding;
    // Pool facts win for connection fields; Route-owned fields stay as bound.
    return {
      ...binding,
      name: binding.name && binding.name !== binding.id ? binding.name : (shared.name ?? binding.name),
      httpUrl: shared.httpUrl?.trim() || binding.httpUrl,
      webuiUrl: shared.webuiUrl?.trim() || binding.webuiUrl,
      accessToken: shared.accessToken ?? binding.accessToken,
      webuiToken: shared.webuiToken ?? binding.webuiToken,
      launchCommand: shared.launchCommand?.trim() || binding.launchCommand,
      workingDir: shared.workingDir?.trim() || binding.workingDir,
      botUserId: binding.botUserId ?? shared.botUserId,
      botNickname: binding.botNickname ?? shared.botNickname
    };
  });
}


export function resolvePrimaryNapCatInstance(
  definition: GatewayDefinition,
  instances: NapCatInstanceDefinition[] = normalizeNapCatInstances(definition)
): ResolvedNapCatInstances {
  const enabledIndex = instances.findIndex((item) => item.enabled !== false);
  const primaryIndex = enabledIndex >= 0 ? enabledIndex : (instances.length > 0 ? 0 : -1);
  return {
    instances,
    primary: primaryIndex >= 0 ? instances[primaryIndex] : undefined,
    primaryIndex
  };
}

export function normalizeGatewayNapCatConfig(definition: GatewayDefinition): ResolvedNapCatInstances {
  return resolvePrimaryNapCatInstance(definition, normalizeNapCatInstances(definition));
}

export function syncPrimaryNapCatInstanceFields(
  definition: GatewayDefinition,
  instances: NapCatInstanceDefinition[] = normalizeNapCatInstances(definition)
): ResolvedNapCatInstances {
  const resolved = resolvePrimaryNapCatInstance(definition, normalizeNapCatInstances({
    ...definition,
    napcatInstances: instances
  }));
  definition.napcatInstances = resolved.instances;
  if (resolved.primary) {
    definition.gatewayPort = resolved.primary.gatewayPort;
    definition.napcatHttpUrl = resolved.primary.httpUrl;
    definition.napcatWebuiUrl = resolved.primary.webuiUrl;
    definition.napcatAccessToken = resolved.primary.accessToken ?? "";
    definition.napcatWebuiToken = resolved.primary.webuiToken ?? "";
  }
  return resolved;
}

function normalizeAgentAdaptersFallback(adapters: AgentAdapterType[] | undefined): AgentAdapterType[] {
  if (adapters === undefined) {
    return ["codex"];
  }
  const rawItems = adapters as unknown[];
  const next = rawItems
    .filter((item): item is AgentAdapterType => agentAdapterValues.has(item as AgentAdapterType));
  const unique = [...new Set(next)];
  return unique;
}

export function resolvePrimaryAgentAdapter(
  agentAdapters: readonly AgentAdapterType[] | undefined,
  requestedPrimary: unknown
): AgentAdapterType | undefined {
  const adapters = agentAdapters ?? ["codex"];
  const requested = agentAdapterValues.has(requestedPrimary as AgentAdapterType)
    ? requestedPrimary as AgentAdapterType
    : undefined;
  return requested && adapters.includes(requested) ? requested : adapters[0];
}

export function primaryMessageProcessingAgentAdapter(definition: Pick<
  GatewayDefinition,
  "agentAdapters" | "primaryAgentAdapter" | "primaryAgentTarget" | "remoteAgentTargets" | "disabledAgentTargets" | "agentInstanceBindings" | "messageProcessingAgents"
>): AgentAdapterType | undefined {
  const primary = resolvePrimaryAgentTarget(definition)?.provider;
  return primary
    && agentAdapterSupportsManagedTaskFeature(primary, "messageProcessingAgent")
    && Boolean(definition.messageProcessingAgents?.[primary])
    ? primary
    : undefined;
}

export function primaryMessageProcessingAgentEnabled(definition: Pick<
  GatewayDefinition,
  "agentAdapters" | "primaryAgentAdapter" | "primaryAgentTarget" | "remoteAgentTargets" | "disabledAgentTargets" | "agentInstanceBindings" | "messageProcessingAgents"
>): boolean {
  return Boolean(primaryMessageProcessingAgentAdapter(definition));
}

/** Compatibility helper for callers that specifically require Codex ownership. */
export function codexMessageProcessingAgentEnabled(definition: Pick<
  GatewayDefinition,
  "agentAdapters" | "primaryAgentAdapter" | "primaryAgentTarget" | "remoteAgentTargets" | "disabledAgentTargets" | "agentInstanceBindings" | "messageProcessingAgents"
>): boolean {
  return primaryMessageProcessingAgentAdapter(definition) === "codex";
}

function normalizePipelineFallback(pipeline: PipelineDefinition | undefined): PipelineDefinition | undefined {
  if (!pipeline) return undefined;
  return {
    ...pipeline,
    inputAdapter: pipeline.inputAdapter === "fennenote" ? "speech" : pipeline.inputAdapter,
    outputAdapter: pipeline.outputAdapter === "fennenote" ? "tts" : pipeline.outputAdapter === "codex" ? "agent" : pipeline.outputAdapter,
    outputPipeline: pipeline.outputPipeline === "fennenote" ? "tts" : pipeline.outputPipeline === "codex" ? "agent" : pipeline.outputPipeline
  };
}

function gatewayAutomations(
  definition: GatewayDefinition,
  roleId: string,
  activeAdapters: MessageEndpointType[]
): PersonaAutomationRuleDefinition[] {
  // An explicit list (including []) is authoritative. Reading an obsolete
  // projection here can resurrect removed rules or reject unrelated drafts.
  if (definition.automationRules !== undefined) {
    return normalizePersonaAutomationRules(projectGatewayAutomationRules(definition.automationRules));
  }
  if (definition.notificationRules !== undefined && !Array.isArray(definition.notificationRules)) return [];
  // A removed role can leave both copies behind. An uncertain owner must not
  // supply the account with an active rule or trigger a new default recipient.
  if (!roleId && hasUnresolvedRoleProjection(definition)) return [];
  const saved = normalizeRuleDefinitions(definition.notificationRules) ?? [];
  let rules = saved;
  if (!roleId && saved.some(sharedIsBuiltinRolePanelRule)) {
    if (!definition.messageServiceConnection) return [];
    rules = saved.flatMap(rule => {
      if (!sharedIsBuiltinRolePanelRule(rule)) return [rule];
      const routeKinds = rule.routeKinds?.filter(kind => kind !== builtinRolePanelRouteKind);
      return routeKinds?.length ? [{ ...rule, routeKinds }] : [];
    });
  }
  // The connector's prior coverage is unknown. Keep valid explicit rules, but
  // do not manufacture a default delivery alongside the invalid filter.
  const invalidScope = Array.isArray(definition.notificationRules)
    && definition.notificationRules.some(hasMalformedMessageFilter);
  if (invalidScope) return personaAutomationRulesFromNotificationRules(rules, normalizePositiveNumber(definition.heartbeatIntervalSeconds, 900));
  if (!roleId && !rules.length) rules = defaultMessageAdapterNotificationRules(activeAdapters);
  return ensureMessageAdapterAutomationRules(
    personaAutomationRulesFromNotificationRules(rules, normalizePositiveNumber(definition.heartbeatIntervalSeconds, 900)),
    activeAdapters,
    { includeRolePanel: false }
  );
}

export function normalizeGatewayDefinition(definition: GatewayDefinition, options: GatewayConfigModelOptions = {}): GatewayDefinition {
  if (!definition.id || !sanitizeRoleId(definition.id)) {
    throw new Error(`Invalid gateway id: ${definition.id}`);
  }
  assertValidPort(definition.gatewayPort, `gateway port for ${definition.id}`, true);
  if (definition.webhookPort != null && definition.webhookPort !== 0) assertValidPort(definition.webhookPort, `webhook port for ${definition.id}`);
  if (definition.xiaoaiWebhookPort != null) assertValidPort(definition.xiaoaiWebhookPort, `XiaoAI webhook port for ${definition.id}`, true);
  if (definition.rabiLinkWebhookPort != null) assertValidPort(definition.rabiLinkWebhookPort, `RabiLink webhook port for ${definition.id}`, true);
  if (definition.feishuWebhookPort != null) assertValidPort(definition.feishuWebhookPort, `Feishu webhook port for ${definition.id}`, true);
  if (definition.qqbotCallbackPort != null) assertValidPort(definition.qqbotCallbackPort, `QQ Bot callback port for ${definition.id}`, true);
  if (definition.qqbotTransport != null && definition.qqbotTransport !== "webhook" && definition.qqbotTransport !== "websocket") {
    throw new Error(`QQ Bot transport for ${definition.id} must be webhook or websocket.`);
  }
  if (definition.qqbotIntents != null && (!Number.isSafeInteger(definition.qqbotIntents) || definition.qqbotIntents < 0 || definition.qqbotIntents > 0xffffffff)) {
    throw new Error(`QQ Bot intents for ${definition.id} must be an unsigned 32-bit mask.`);
  }

  if (definition.qqbotManagementEnabled != null && typeof definition.qqbotManagementEnabled !== "boolean") {
    throw new Error(`QQ Bot management setting for ${definition.id} must be a boolean.`);
  }

  const identity = resolveRouteIdentity(definition);
  const { agentRoleDeviceId } = normalizeRemotePersonaReference(definition);
  const agentRoleId = identity.roleId;
  const configName = identity.configName;
  const runtimeId = identity.runtimeId;
  const dataDir = options.routeDataDir?.(configName) ?? `data/route/${configName}`;
  const rolesDir = options.rolesDir ?? definition.rolesDir ?? "data/roles";
  const routeName = definition.routeName?.trim() || definition.name?.trim() || configName;
  const {
    agentInstanceBindings: _legacyAgentInstanceBindings,
    grokBotProfilePath: _retiredGrokBotProfilePath,
    grokBotBackendUrl: _retiredGrokBotBackendUrl,
    botNickname: _legacyBotNickname,
    codexOnlyPrimaryPersonaCanSendMessages: _legacyCodexOnlyPrimaryPersonaCanSendMessages,
    fenneNoteWebhookPort: _retiredFenneNotePort,
    fenneNoteWebhookPath: _retiredFenneNotePath,
    ...cleanDefinition
  } = definition as GatewayDefinition & {
    botNickname?: string;
    codexOnlyPrimaryPersonaCanSendMessages?: boolean;
  };
  const rawMessageAdapters = definition.messageAdapters ?? [definition.messageAdapterType ?? "napcat"];
  const messageInputsDisabled = definition.messageInputsDisabled === true || rawMessageAdapters.includes("disabled");
  const normalizedMessageAdapters = normalizeMessageAdapters(rawMessageAdapters);
  const messageAdapters = normalizedMessageAdapters;
  const messageAdaptersDisabled = normalizeOptionalMessageAdapters(definition.messageAdaptersDisabled).filter((type) => messageAdapters.includes(type));
  const messageAdapterPolicies = normalizeMessageAdapterPolicies(definition.messageAdapterPolicies, messageAdapters, messageAdaptersDisabled);
  const activeMessageAdapters = gatewayAdapterTypes({
    ...definition,
    messageAdapters,
    messageAdaptersDisabled,
    messageAdapterPolicies,
    messageInputsDisabled
  });
  const usesNapcat = activeMessageAdapters.includes("napcat");
  const napcatConfig = usesNapcat ? normalizeGatewayNapCatConfig(definition) : undefined;
  const napcatInstances = napcatConfig?.instances ?? [];
  const primaryNapcat = napcatConfig?.primary;
  const normalizeAgentAdapters = options.normalizeAgentAdapters ?? normalizeAgentAdaptersFallback;
  const normalizePipeline = options.normalizePipeline ?? normalizePipelineFallback;
  const agentAdapters = normalizeAgentAdapters(definition.agentAdapters);
  const targets = normalizeRouteAgentTargets({ ...definition, agentAdapters });
  const primaryAgentAdapter = targets.primaryAgentAdapter;
  const configuredPrimaryAdapter = configuredRouteAgentTarget(targets, targets.primaryAgentTarget)?.provider;
  const providers = [...new Set([...agentAdapters, ...targets.remoteAgentTargets.map(target => target.provider)])];
  const messageProcessingAgents = normalizeMessageProcessingAgentPolicies(definition.messageProcessingAgents, providers);
  const pipelinePreset = typeof definition.pipelinePreset === "string" && definition.pipelinePreset.trim()
    ? definition.pipelinePreset.trim()
    : activeMessageAdapters.includes("speech") ? "voice_chat" : undefined;
  const pipeline = normalizePipeline(definition.pipeline);
  const routeVariables = activeMessageAdapters.includes("speech")
    ? applySpeechRouteVariableDefaults(definition.routeVariables, agentRoleId || "Rabi")
    : definition.routeVariables;
  const automationRules = gatewayAutomations(definition, agentRoleId, activeMessageAdapters);
  const notificationRules = projectNormalizedNotifications(automationRules);
  const recentMessageLimits = normalizeRecentMessageLimits(definition.recentMessageLimits, definition.recentMessageLimit);
  const speechPushMode = normalizeSpeechPushMode(definition.speechPushMode);
  const speechTriggerKeywords = normalizeSpeechTriggerKeywords(definition.speechTriggerKeywords);
  const languageStyle = normalizeLanguageStyleBinding(definition.languageStyle);
  const rawCodexThreadId = definition.codexThreadId?.trim() || "";
  const legacyCodexThreadName = rawCodexThreadId && !isCodexTaskId(rawCodexThreadId)
    ? rawCodexThreadId
    : "";
  const codexCwd = normalizeCodexCwd(definition.codexCwd);
  const dshCwd = normalizeCodexCwd(definition.dshCwd);
  const planAssistantSupported = configuredPrimaryAdapter
    ? agentAdapterSupportsManagedTaskFeature(configuredPrimaryAdapter, "planAssistantSessions")
    : false;
  const memoryConsolidationSupported = configuredPrimaryAdapter
    ? agentAdapterSupportsManagedTaskFeature(configuredPrimaryAdapter, "memoryConsolidationAgent")
    : false;
  const hooksSupported = configuredPrimaryAdapter
    ? agentAdapterSupportsManagedTaskFeature(configuredPrimaryAdapter, "hooks")
    : false;
  const normalizedCodexPlanAssistantSessions = normalizeCodexPlanAssistantSessions(definition.codexPlanAssistantSessions)
    .map(session => ({ ...session, agentTargetId: session.agentTargetId ?? (definition.primaryAgentTarget === undefined ? targets.primaryAgentTarget : undefined) }))
    .filter((session) => {
      const target = configuredRouteAgentTarget(targets, session.agentTargetId ?? "");
      const adapter = planAssistantSessionAgentAdapter(session);
      if (!target || target.provider !== adapter) return false;
      if (target.binding) return true;
      const ownerWorkspace = adapter === "dsh" ? dshCwd : adapter === "antigravity" ? normalizeCodexCwd(definition.antigravityCwd) : adapter === "workbuddy" ? normalizeCodexCwd(definition.workbuddyCwd) : codexCwd;
      return Boolean(ownerWorkspace) && sameCodexWorkspaceSyntax(session.workspace, ownerWorkspace);
    });
  const codexPlanAssistantModel = normalizeCodexPlanAssistantModel(
    definition.codexPlanAssistantModel
      ?? normalizedCodexPlanAssistantSessions.find((session) => session.model)?.model
  );
  const codexPlanAssistantSessions = normalizedCodexPlanAssistantSessions.map(({ model: _legacyModel, ...session }) => session);
  const codexPlanAssistantEnabled = definition.codexPlanAssistantEnabled == null
    ? codexPlanAssistantSessions.length > 0
    : definition.codexPlanAssistantEnabled === true;
  return {
    ...cleanDefinition,
    id: runtimeId,
    name: definition.name ?? routeName,
    configName,
    enabled: definition.enabled !== false,
    messageAdapterType: messageAdapters[0],
    messageAdapters,
    messageAdaptersDisabled,
    messageInputsDisabled,
    messageAdapterPolicies,
    agentAdapters,
    primaryAgentAdapter,
    messageProcessingAgents,
    agentModel: definition.agentModel?.trim() || "",
    agentReasoningEffort: normalizeCodexReasoningEffort(definition.agentReasoningEffort),
    pipelinePreset,
    pipeline,
    routeVariables,
    routeName,
    heartbeatIntervalSeconds: normalizePositiveNumber(definition.heartbeatIntervalSeconds, 900),
    heartbeatMessage: definition.heartbeatMessage ?? "定时心跳巡检：请按当前计划、记忆和可用状态执行必要检查。",
    heartbeatSkipWhenAgentBusy: definition.heartbeatSkipWhenAgentBusy === true,
    personaAutomationScriptsEnabled: true,
    gatewayPort: primaryNapcat?.gatewayPort ?? definition.gatewayPort,
    xiaoaiWebhookPort: definition.xiaoaiWebhookPort ?? 0,
    rabiLinkWebhookHost: definition.rabiLinkWebhookHost?.trim() || "0.0.0.0",
    rabiLinkWebhookPort: definition.rabiLinkWebhookPort ?? 0,
    rabiLinkRelayEnabled: definition.rabiLinkRelayEnabled ?? Boolean(definition.rabiLinkRelayUrl?.trim()),
    rabiLinkRelayUrl: definition.rabiLinkRelayUrl?.trim() || "",
    rabiLinkRelayToken: definition.rabiLinkRelayToken?.trim() || "",
    rabiLinkRelayDeviceId: definition.rabiLinkRelayDeviceId?.trim() || runtimeId,
    rabiLinkRelayClaimWaitMs: normalizePositiveNumber(definition.rabiLinkRelayClaimWaitMs, 60000),
    rabiLinkRelayReplyIdleTimeoutMs: normalizePositiveNumber(definition.rabiLinkRelayReplyIdleTimeoutMs, 60000),
    feishuAppId: definition.feishuAppId?.trim() || "",
    feishuAppSecret: definition.feishuAppSecret?.trim() || "",
    feishuVerificationToken: definition.feishuVerificationToken?.trim() || "",
    feishuEncryptKey: definition.feishuEncryptKey?.trim() || "",
    feishuEventSubscriptionEnabled: definition.feishuEventSubscriptionEnabled === true,
    feishuWebhookPort: definition.feishuWebhookPort ?? 0,
    feishuWebhookPath: definition.feishuWebhookPath?.trim() || "/feishu",
    napcatHttpUrl: primaryNapcat?.httpUrl ?? definition.napcatHttpUrl,
    napcatWebuiUrl: primaryNapcat?.webuiUrl ?? definition.napcatWebuiUrl,
    napcatAccessToken: primaryNapcat?.accessToken ?? definition.napcatAccessToken,
    napcatWebuiToken: primaryNapcat?.webuiToken ?? definition.napcatWebuiToken,
    napcatInstances: usesNapcat ? napcatInstances : undefined,
    ignoredNapcatInstanceIds: normalizeIgnoredNapcatInstanceIds(definition.ignoredNapcatInstanceIds),
    codexThreadId: isCodexTaskId(rawCodexThreadId) ? rawCodexThreadId : undefined,
    codexThreadName: definition.codexThreadName?.trim() || legacyCodexThreadName || undefined,
    remoteAgentTargets: targets.remoteAgentTargets,
    disabledAgentTargets: targets.disabledAgentTargets,
    agentRecipients: normalizeAgentRecipients(definition.agentRecipients),
    primaryAgentTarget: targets.primaryAgentTarget,
    dshSessionId: normalizeDshSessionId(definition.dshSessionId),
    dshPrimaryBot: normalizeDshPrimaryBot(definition.dshPrimaryBot),
    dshSessionName: definition.dshSessionName?.trim() || undefined,
    dshCwd,
    dshBaseUrl: definition.dshBaseUrl?.trim() || undefined,
    dshAgentPreset: definition.dshAgentPreset?.trim() || undefined,
    dshModelProvider: definition.dshModelProvider?.trim() || undefined,
    dshModel: definition.dshModel?.trim() || undefined,
    dshReasoningEffort: definition.dshReasoningEffort?.trim() || undefined,
    workbuddySessionId: normalizeWorkbuddySessionId(definition.workbuddySessionId),
    workbuddySessionName: definition.workbuddySessionName?.trim() || undefined,
    workbuddyCwd: normalizeCodexCwd(definition.workbuddyCwd) || normalizeCodexCwd(definition.codexCwd),
    workbuddyEndpoint: normalizeWorkbuddyEndpoint(definition.workbuddyEndpoint),
    antigravityConversationId: normalizeAntigravityConversationId(definition.antigravityConversationId),
    antigravityConversationName: definition.antigravityConversationName?.trim() || undefined,
    antigravityCwd: normalizeCodexCwd(definition.antigravityCwd) || normalizeCodexCwd(definition.codexCwd),
    codexPlanAssistantEnabled: planAssistantSupported
      ? codexPlanAssistantEnabled
      : undefined,
    codexPlanAssistantModel: planAssistantSupported
      ? codexPlanAssistantModel
      : undefined,
    codexPlanAssistantSessions: codexPlanAssistantSessions.length > 0
      ? codexPlanAssistantSessions
      : undefined,
    codexMemoryConsolidationAgentEnabled: undefined,
    codexMemoryConsolidationAgentModel: memoryConsolidationSupported
      ? normalizeCodexMemoryConsolidationAgentModel(definition.codexMemoryConsolidationAgentModel)
      : undefined,
    codexHooks: definition.agentRoleId
      ? normalizeCodexHookSettings(definition.codexHooks)
      : hooksSupported
      ? {
          ...normalizeCodexHookSettings(definition.codexHooks),
          onlyPrimaryPersonaCanSendMessages: false
        }
      : undefined,
    copilotThreadName: definition.copilotThreadName?.trim() || undefined,
    copilotSessionId: definition.copilotSessionId?.trim() || undefined,
    groupNotificationTemplate: normalizeOptionalTemplate(definition.groupNotificationTemplate),
    groupAtNotificationTemplate: normalizeOptionalTemplate(definition.groupAtNotificationTemplate),
    groupDirectReplyNotificationTemplate: normalizeOptionalTemplate(definition.groupDirectReplyNotificationTemplate),
    groupIndirectReplyNotificationTemplate: normalizeOptionalTemplate(definition.groupIndirectReplyNotificationTemplate),
    groupReplyNotificationTemplate: normalizeOptionalTemplate(definition.groupReplyNotificationTemplate),
    groupNicknameNotificationTemplate: normalizeOptionalTemplate(definition.groupNicknameNotificationTemplate),
    privateNotificationTemplate: normalizeOptionalTemplate(definition.privateNotificationTemplate),
    heartbeatNotificationTemplate: normalizeOptionalTemplate(definition.heartbeatNotificationTemplate),
    voiceTranscriptNotificationTemplate: normalizeOptionalTemplate(definition.voiceTranscriptNotificationTemplate),
    recentMessageLimit: undefined,
    recentMessageLimits,
    speechPushMode,
    speechTriggerKeywords,
    languageStyle,
    automationRules,
    notificationRules,
    dataDir,
    rolesDir,
    agentRoleId,
    agentRoleDeviceId,
    agentRoleFile: definition.agentRoleFile ?? "persona.md",
    roleNotificationRules: agentRoleId ? { [runtimeId]: copyRuleData(notificationRules) } : {},
    roleRouteNames: { [runtimeId]: routeName },
    // The compatibility profile is a view of this connector, never another rule owner.
    routeProfiles: automationRules.length ? [{
      id: runtimeId,
      ...(definition.messageServiceConnection === true ? { messageServiceConnection: true } : {}),
      name: routeName,
      enabled: definition.enabled !== false,
      agentRoleId,
      agentRoleDeviceId,
      agentRoleFile: definition.agentRoleFile?.trim() || "persona.md",
      rolesDir,
      dataDir,
      recentMessageLimit: undefined,
      recentMessageLimits,
      speechPushMode,
      speechTriggerKeywords,
      languageStyle,
      pipelinePreset,
      pipeline,
      routeVariables,
      automationRules: copyRuleData(automationRules),
      personaAutomationScriptsEnabled: true,
      notificationRules: copyRuleData(notificationRules)
    }] : []
  };
}

export function collectGatewayPortClaims(
  gateways: GatewayDefinition[],
  options: { managerPort?: number } = {}
): GatewayPortClaim[] {
  const claims: GatewayPortClaim[] = [];
  const claim = (
    port: number | null | undefined,
    label: string,
    kind: GatewayPortClaimKind,
    gatewayId?: string,
    instanceId?: string
  ): void => {
    if (port == null || (port === 0 && ["gateway-ws", "napcat-ws", "xiaoai-webhook", "rabilink-webhook", "feishu-webhook"].includes(kind))) return;
    assertValidPort(port, label);
    claims.push({ port, label, kind, gatewayId, instanceId });
  };

  if (options.managerPort != null) {
    claim(options.managerPort, "manager", "manager");
  }

  for (const gateway of gateways) {
    const activeAdapters = new Set(gatewayAdapterTypes(gateway));
    const enabledNapcatInstances = activeAdapters.has("napcat")
      ? (gateway.napcatInstances ?? []).filter((instance) => instance.enabled !== false)
      : [];
    if (activeAdapters.has("napcat") && enabledNapcatInstances.length === 0) {
      claim(gateway.gatewayPort, `${gateway.id} gateway WS`, "gateway-ws", gateway.id);
    }
    if (activeAdapters.has("webhook") && Number(gateway.webhookPort ?? 0) !== 0) claim(gateway.webhookPort ?? 0, `${gateway.id} webhook`, "webhook", gateway.id);
    if (activeAdapters.has("xiaoai")) claim(gateway.xiaoaiWebhookPort ?? 0, `${gateway.id} XiaoAI webhook`, "xiaoai-webhook", gateway.id);
    if (activeAdapters.has("rabilink")) claim(gateway.rabiLinkWebhookPort ?? 0, `${gateway.id} RabiLink webhook`, "rabilink-webhook", gateway.id);
    if (activeAdapters.has("qqbot") && gateway.qqbotAccountId && gateway.qqbotTransport !== "websocket" && gateway.qqbotCallbackPort) {
      claim(gateway.qqbotCallbackPort, `${gateway.id} QQ Bot webhook`, "qqbot-webhook", gateway.id);
    }
    if (activeAdapters.has("feishu")) claim(gateway.feishuWebhookPort ?? 0, `${gateway.id} Feishu webhook`, "feishu-webhook", gateway.id);
    for (const instance of enabledNapcatInstances) {
      const prefix = `${gateway.id}/${instance.id}`;
      claim(instance.gatewayPort, `${prefix} RabiRoute WS`, "napcat-ws", gateway.id, instance.id);
      claim(portFromUrl(instance.httpUrl), `${prefix} NapCat HTTP`, "napcat-http", gateway.id, instance.id);
    }
  }

  return claims;
}

export function validateGatewayPortConflicts(gateways: GatewayDefinition[]): void {
  const ports = new Map<number, GatewayPortClaim>();
  for (const claim of collectGatewayPortClaims(gateways)) {
    // NapCat HTTP is an outbound service endpoint, not a listener owned by a
    // Route. Multiple Routes may intentionally use the same NapCat instance.
    if (claim.kind === "napcat-http") continue;
    const existing = ports.get(claim.port);
    if (existing) {
      throw new Error(`Port conflict: ${claim.label} uses ${claim.port}, already used by ${existing.label}.`);
    }
    ports.set(claim.port, claim);
  }
}

export function nextAvailablePort(used: Set<number>, preferred: number): number {
  let port = Number.isInteger(preferred) && preferred >= 1 && preferred <= 65535 ? preferred : 8790;
  while (port <= 65535 && used.has(port)) port += 1;
  if (port > 65535) {
    throw new Error("No available port in the 1-65535 range.");
  }
  used.add(port);
  return port;
}

export function autoAssignGatewayPorts(gateways: GatewayDefinition[], managerPort?: number): void {
  const usedIngress = new Set<number>();
  const publishedManagerPort = typeof managerPort === "number"
    && Number.isInteger(managerPort)
    && managerPort >= 1
    && managerPort <= 65535
    ? managerPort
    : null;
  if (publishedManagerPort != null) {
    usedIngress.add(publishedManagerPort);
  }

  const assignIngress = (value: unknown, fallback: number): number => {
    const current = Number(value || 0);
    if (Number.isInteger(current) && current >= 1 && current <= 65535 && !usedIngress.has(current)) {
      usedIngress.add(current);
      return current;
    }
    return nextAvailablePort(usedIngress, Math.max(1, Math.min(65535, Number(fallback) || 8790)));
  };

  const normalizeHttpUrl = (value: string | undefined, fallbackPort: number): string => {
    let parsed: URL;
    try {
      parsed = new URL(value || `http://127.0.0.1:${fallbackPort}`);
    } catch {
      parsed = new URL(`http://127.0.0.1:${fallbackPort}`);
    }
    return parsed.toString().replace(/\/$/, "");
  };

  for (const gateway of gateways) {
    const activeAdapters = new Set(gatewayAdapterTypes(gateway));
    const enabledNapcatInstances = activeAdapters.has("napcat")
      ? (gateway.napcatInstances ?? []).filter((instance) => instance.enabled !== false)
      : [];

    if (activeAdapters.has("napcat") && enabledNapcatInstances.length > 0) {
      for (const instance of enabledNapcatInstances) {
        instance.gatewayPort = instance.gatewayPort == null || instance.gatewayPort === 0 ? 0
          : assignIngress(instance.gatewayPort, Number(gateway.gatewayPort || 8790) + 1);
        instance.httpUrl = normalizeHttpUrl(instance.httpUrl || gateway.napcatHttpUrl, 3000);
      }
      syncPrimaryNapCatInstanceFields(gateway, gateway.napcatInstances ?? enabledNapcatInstances);
    } else if (activeAdapters.has("napcat")) {
      gateway.gatewayPort = gateway.gatewayPort == null || gateway.gatewayPort === 0 ? 0 : assignIngress(gateway.gatewayPort, 8790);
    }

    if (activeAdapters.has("webhook")) {
      gateway.webhookPort = gateway.webhookPort == null || gateway.webhookPort === 0
        ? 0 : assignIngress(gateway.webhookPort, Number(gateway.gatewayPort || 8790) + 1);
    }
    if (activeAdapters.has("xiaoai")) {
      gateway.xiaoaiWebhookPort = gateway.xiaoaiWebhookPort == null || gateway.xiaoaiWebhookPort === 0
        ? 0 : assignIngress(gateway.xiaoaiWebhookPort, Number(gateway.webhookPort || gateway.gatewayPort || 8790) + 1);
    }
    if (activeAdapters.has("rabilink")) {
      gateway.rabiLinkWebhookPort = gateway.rabiLinkWebhookPort == null || gateway.rabiLinkWebhookPort === 0
        ? 0 : assignIngress(gateway.rabiLinkWebhookPort, Number(gateway.webhookPort || gateway.gatewayPort || 8790) + 1);
    }
    if (activeAdapters.has("feishu")) {
      gateway.feishuWebhookPort = gateway.feishuWebhookPort == null || gateway.feishuWebhookPort === 0
        ? 0 : assignIngress(gateway.feishuWebhookPort, Number(gateway.gatewayPort || 8790) + 1);
    }
    if (activeAdapters.has("qqbot") && gateway.qqbotAccountId && gateway.qqbotTransport !== "websocket" && gateway.qqbotCallbackPort) {
      gateway.qqbotCallbackPort = assignIngress(gateway.qqbotCallbackPort, Number(gateway.gatewayPort || 8790) + 1);
    }
  }
}

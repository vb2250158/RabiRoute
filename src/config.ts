import path from "node:path";
import { hasMalformedMessageFilter, messageFilterValues } from "./shared/messageRuleFilters.js";
import { isCaptureEventRouteKind, type CaptureEventRouteKind } from "./shared/personaEventTypes.js";
import { normalizeAgentRecipients } from "./shared/agentDeliveryTarget.js";
import { normalizeRouteAgentTargets } from "./shared/routeAgentTargets.js";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { normalizeAgentAdapters, type AgentAdapterType } from "./agentAdapters/types.js";
import {
  isMessageEndpointType,
  type GatewayMessageAdapterType,
  type LegacyMessageAdapterType,
  type MessageEndpointType
} from "./shared/messageEndpointTypes.js";

type MessageAdapterType = LegacyMessageAdapterType;
import { normalizePipelineDefinition, resolvePipeline, type PipelineDefinition, type ResolvedPipeline } from "./pipelines.js";
import {
  normalizeRecentMessageLimits,
  normalizeRecentMessageLimit,
  normalizeMessageAdapterPolicies,
  normalizeMessageProcessingAgentPolicies,
  normalizeCodexReasoningEffort,
  normalizeDshPrimaryBot,
  normalizePersonaAutomationRules,
  normalizeScheduleDefinitions,
  normalizeSpeechPushMode,
  normalizeSpeechTriggerKeywords,
  resolvePrimaryAgentAdapter,
  notificationRulesFromPersonaAutomations,
  type NotificationScheduleDefinition,
  type PersonaAutomationRuleDefinition,
  type RecentMessageLimits,
  type CodexReasoningEffort,
  type SpeechPushMode
} from "./shared/gatewayConfigModel.js";
import {
  normalizeCodexPlanAssistantModel,
  normalizeCodexPlanAssistantSessions,
  type CodexPlanAssistantSession
} from "./shared/codexPlanAssistantSessions.js";
import { normalizeCodexMemoryConsolidationAgentModel } from "./shared/codexMemoryConsolidationAgent.js";
import { resolvePersistedProjectPath } from "./shared/projectPaths.js";
import { resolveRouteIdentity, sanitizeRoleId } from "./shared/routeIdentity.js";
import { resolveRolePaths, roleFilePath, roleFolderPath } from "./shared/routePaths.js";
import { resolveRuntimeLayout } from "./shared/runtimeLayout.js";
import { normalizeRemotePersonaReference } from "./shared/remotePersonaReference.js";

const defaultPackageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const runtimeLayout = resolveRuntimeLayout(defaultPackageRoot);
const rootDir = runtimeLayout.stateRoot;
dotenv.config({ path: path.join(rootDir, ".env") });

export const defaultGroupNotificationTemplate = "";
export const defaultGroupAtNotificationTemplate = "";
export const defaultGroupDirectReplyNotificationTemplate = "";
export const defaultGroupIndirectReplyNotificationTemplate = "";
export const defaultPrivateNotificationTemplate = "";
export const defaultHeartbeatNotificationTemplate = "";
export const defaultVoiceTranscriptNotificationTemplate = "";

export type NotificationRouteKind = "private" | "group_message" | "direct_at" | "direct_reply" | "indirect_reply" | "qqbot_private" | "qqbot_group" | "qqbot_channel" | "qqbot_dm" | "qqbot_event" | "heartbeat" | "manual_trigger" | "role_panel_message" | "plan_feedback" | "voice_transcript" | "voice_received" | "rabilink" | "wearable_health_alert" | "wecom_message" | "weixin_message" | "feishu_message" | "xiaomi_home_event" | "endpoint_message" | CaptureEventRouteKind;

export type NotificationRule = {
  recentMessageLimit?: number;
  agentTarget?: import("./shared/agentDeliveryTarget.js").AgentDeliveryTarget;
  sourceRouteIds?: string[];
  triggerIds?: string[];
  id: string;
  name: string;
  enabled: boolean;
  routeKinds: NotificationRouteKind[];
  targetGroupId?: string;
  targetUserId?: string;
  allowedSpeakerNames?: string[];
  regex?: string;
  schedules?: NotificationScheduleDefinition[];
  template: string;
};

export type RouteProfile = {
  id: string;
  messageServiceConnection?: boolean;
  name: string;
  enabled: boolean;
  /** Legacy read-only fallback. Configure history on automation action.recentMessageLimit. */
  recentMessageLimit: number;
  recentMessageLimits?: RecentMessageLimits;
  speechPushMode?: SpeechPushMode;
  speechTriggerKeywords?: string[];
  pipelinePreset?: string;
  pipeline?: PipelineDefinition;
  resolvedPipeline: ResolvedPipeline;
  agentRoleId?: string;
  agentRoleDeviceId?: string;
  agentRoleFile: string;
  rolesDir: string;
  dataDir?: string;
  routeVariables: Record<string, string>;
  automationRules?: PersonaAutomationRuleDefinition[];
  personaAutomationScriptsEnabled?: boolean;
  notificationRules: NotificationRule[];
};

function normalizeOptionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export type NapCatInstanceConfig = {
  id: string;
  name: string;
  enabled: boolean;
  autoLoginOnRabiStart: boolean;
  gatewayPort: number;
  httpUrl: string;
  webuiUrl: string;
  accessToken: string;
  webuiToken?: string;
  launchCommand?: string;
  workingDir?: string;
};

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseRouteVariables(raw: string | undefined): Record<string, string> {
  if (!raw) {
    return {};
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }

    const variables: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key) && value != null) {
        variables[key] = String(value);
      }
    }
    return variables;
  } catch (error) {
    console.error("Failed to parse ROUTE_VARIABLES", error);
    return {};
  }
}

function parseNotificationRules(raw: string | undefined): NotificationRule[] | null {
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return null;
    }

    return parsed
      .map((item, index) => normalizeNotificationRule(item, index))
      .filter((item): item is NotificationRule => Boolean(item));
  } catch (error) {
    console.error("Failed to parse NOTIFICATION_RULES", error);
    return null;
  }
}

export function parseMessageAdapterType(raw: string | undefined): MessageAdapterType {
  if (raw === "fennenote") return "speech";
  return raw === "disabled" || isMessageEndpointType(raw) ? raw : "napcat";
}

function isNotificationRouteKind(kind: unknown): kind is NotificationRouteKind {
  return kind === "private"
    || kind === "group_message"
    || kind === "direct_at"
    || kind === "direct_reply"
    || kind === "indirect_reply"
    || kind === "heartbeat"
    || kind === "manual_trigger"
    || kind === "role_panel_message"
    || kind === "plan_feedback"
    || kind === "voice_transcript"
    || kind === "voice_received"
    || kind === "rabilink"
    || kind === "wearable_health_alert"
    || kind === "endpoint_message"
    || kind === "wecom_message"
    || kind === "weixin_message"
    || kind === "feishu_message"
    || kind === "qqbot_private"
    || kind === "qqbot_group"
    || kind === "qqbot_channel"
    || kind === "qqbot_dm"
    || kind === "qqbot_event"
    || kind === "xiaomi_home_event"
    || (typeof kind === "string" && isCaptureEventRouteKind(kind));
}

function normalizeMessageAdapterTypes(items: unknown[]): MessageAdapterType[] {
  const adapters = items
    .map((item) => parseMessageAdapterType(item == null ? undefined : String(item)));
  if (adapters.includes("disabled")) {
    return ["disabled"];
  }
  return [...new Set(adapters)].filter(isMessageEndpointType);
}

export function parseMessageAdapterTypes(rawTypes: string | undefined, rawType: string | undefined): MessageAdapterType[] {
  if (rawTypes?.trim()) {
    try {
      const parsed = JSON.parse(rawTypes) as unknown;
      if (Array.isArray(parsed)) {
        const adapters = normalizeMessageAdapterTypes(parsed);
        return adapters;
      }
    } catch {
      const adapters = normalizeMessageAdapterTypes(rawTypes.split(",").map((item) => item.trim()));
      return adapters;
    }
  }

  return [parseMessageAdapterType(rawType)];
}

function parseAgentAdapters(rawTypes: string | undefined): AgentAdapterType[] {
  if (!rawTypes?.trim()) {
    return [];
  }

  try {
    const parsed = JSON.parse(rawTypes) as unknown;
    if (Array.isArray(parsed)) {
      return normalizeAgentAdapters(parsed);
    }
  } catch {
    return normalizeAgentAdapters(rawTypes.split(",").map((item) => item.trim()));
  }

  return [];
}

function sanitizeInstanceId(value: unknown, fallback: string): string {
  const raw = String(value || "").trim();
  return raw.replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/-+/g, "-").replace(/^[-_]+|[-_]+$/g, "") || fallback;
}

function normalizeNapCatInstance(item: unknown, index: number): NapCatInstanceConfig | null {
  if (!item || typeof item !== "object" || Array.isArray(item)) {
    return null;
  }
  const source = item as Record<string, unknown>;
  const gatewayPort = Number(source.gatewayPort ?? source.wsPort ?? source.port ?? 0);
  if (!Number.isInteger(gatewayPort) || gatewayPort < 0 || gatewayPort > 65535) {
    return null;
  }
  const id = sanitizeInstanceId(source.id, `napcat-${index + 1}`);
  return {
    id,
    name: String(source.name || source.label || id),
    enabled: source.enabled !== false,
    autoLoginOnRabiStart: source.autoLoginOnRabiStart !== false,
    gatewayPort,
    httpUrl: String(source.httpUrl || source.napcatHttpUrl || "http://127.0.0.1:3000"),
    webuiUrl: String(source.webuiUrl || source.napcatWebuiUrl || "http://127.0.0.1:6099/webui"),
    accessToken: String(source.accessToken || source.napcatAccessToken || ""),
    webuiToken: String(source.webuiToken || source.napcatWebuiToken || ""),
    launchCommand: typeof source.launchCommand === "string" ? source.launchCommand : undefined,
    workingDir: typeof source.workingDir === "string" ? source.workingDir : undefined
  };
}

function parseNapCatInstances(raw: string | undefined, fallback: NapCatInstanceConfig): NapCatInstanceConfig[] {
  if (raw?.trim()) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const instances = parsed
          .map((item, index) => normalizeNapCatInstance(item, index))
          .filter((item): item is NapCatInstanceConfig => Boolean(item));
        if (instances.length > 0) {
          return instances;
        }
      }
    } catch (error) {
      console.error("Failed to parse NAPCAT_INSTANCES", error);
    }
  }

  return [fallback];
}

type RouteProfileDefaults = Pick<RouteProfile, "recentMessageLimits" | "speechPushMode" | "speechTriggerKeywords">;

function parseRouteProfiles(raw: string | undefined, defaults: RouteProfileDefaults): RouteProfile[] {
  if (!raw?.trim()) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    console.error("Failed to parse ROUTE_PROFILES", error);
    return [];
  }
  return normalizeRuntimeRouteProfiles(parsed, defaults);
}

export function normalizeRuntimeRouteProfiles(profiles: unknown, defaults: RouteProfileDefaults = config): RouteProfile[] {
  if (!Array.isArray(profiles)) return [];
  return profiles
    .map((item, index) => normalizeRouteProfile(item, index, defaults))
    .filter((item): item is RouteProfile => Boolean(item));
}

function parsePipelineDefinition(raw: string | undefined): PipelineDefinition | undefined {
  if (!raw?.trim()) {
    return undefined;
  }

  try {
    return normalizePipelineDefinition(JSON.parse(raw));
  } catch (error) {
    console.error("Failed to parse PIPELINE", error);
    return undefined;
  }
}

function parsePositiveNumber(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function parseBoolean(raw: string | undefined, fallback = false): boolean {
  const value = raw?.trim().toLowerCase();
  if (!value) return fallback;
  return value === "1" || value === "true" || value === "yes" || value === "on";
}

function parseClampedNumber(raw: string | undefined, fallback: number, min: number, max: number): number {
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function parseJsonEnvironmentValue(raw: string | undefined, label: string): unknown {
  if (!raw?.trim()) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    console.error(`Failed to parse ${label}`, error);
    return undefined;
  }
}

function normalizeNotificationRule(item: unknown, index: number): NotificationRule | null {
  if (!item || typeof item !== "object") {
    return null;
  }

  const raw = item as Partial<NotificationRule>;
  const routeKinds = Array.isArray(raw.routeKinds) ? raw.routeKinds.filter(isNotificationRouteKind) : [];
  const unsupported = hasMalformedMessageFilter(raw)
    || (Array.isArray(raw.routeKinds) && raw.routeKinds.length > 0 && routeKinds.length === 0);
  const allowedSpeakerNames = Array.isArray(raw.allowedSpeakerNames)
    ? raw.allowedSpeakerNames.map((item) => String(item).trim()).filter(Boolean)
    : [];

  return {
    id: raw.id || `rule-${index + 1}`,
    agentTarget: raw.agentTarget,
    ...(raw.recentMessageLimit == null ? {} : { recentMessageLimit: normalizeRecentMessageLimit(raw.recentMessageLimit) }),
    sourceRouteIds: raw.sourceRouteIds == null ? undefined : messageFilterValues(raw.sourceRouteIds),
    triggerIds: raw.triggerIds == null ? undefined : messageFilterValues(raw.triggerIds),
    name: raw.name || raw.id || `规则 ${index + 1}`,
    enabled: raw.enabled !== false && !unsupported,
    routeKinds,
    targetGroupId: typeof raw.targetGroupId === "string" ? raw.targetGroupId.trim() : "",
    targetUserId: typeof raw.targetUserId === "string" ? raw.targetUserId.trim() : "",
    allowedSpeakerNames,
    regex: typeof raw.regex === "string" ? raw.regex : "",
    schedules: normalizeScheduleDefinitions(raw.schedules),
    template: normalizeTemplateText(typeof raw.template === "string" ? raw.template : "")
  };
}

function normalizeRouteProfile(item: unknown, index: number, defaults: RouteProfileDefaults): RouteProfile | null {
  if (!item || typeof item !== "object") {
    return null;
  }

  const raw = item as Partial<RouteProfile>;
  const { agentRoleDeviceId } = normalizeRemotePersonaReference(raw);
  const identity = resolveRouteIdentity({
    id: raw.id,
    agentRoleId: raw.agentRoleId,
    messageServiceConnection: raw.messageServiceConnection === true,
    fallbackConfigName: `route-${index + 1}`
  });
  const roleId = identity.roleId;
  const id = identity.runtimeId;
  const automationRules = normalizePersonaAutomationRules(raw.automationRules);
  const rules = Array.isArray(raw.automationRules)
    ? parseNotificationRules(JSON.stringify(notificationRulesFromPersonaAutomations(automationRules))) ?? []
    : parseNotificationRules(JSON.stringify(raw.notificationRules ?? [])) ?? [];
  const pipelinePreset = typeof raw.pipelinePreset === "string" && raw.pipelinePreset.trim() ? raw.pipelinePreset.trim() : undefined;
  const pipeline = normalizePipelineDefinition(raw.pipeline);
  if (rules.length === 0 && automationRules.length === 0) {
    return null;
  }

  return {
    id,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id,
    enabled: raw.enabled !== false,
    recentMessageLimit: normalizeRecentMessageLimit(raw.recentMessageLimit),
    recentMessageLimits: normalizeRecentMessageLimits(
      raw.recentMessageLimits ?? defaults.recentMessageLimits,
      raw.recentMessageLimit
    ),
    speechPushMode: normalizeSpeechPushMode(raw.speechPushMode ?? defaults.speechPushMode),
    speechTriggerKeywords: normalizeSpeechTriggerKeywords(raw.speechTriggerKeywords ?? defaults.speechTriggerKeywords),
    pipelinePreset,
    pipeline,
    resolvedPipeline: resolvePipeline(pipelinePreset, pipeline),
    ...(raw.messageServiceConnection === true ? { messageServiceConnection: true } : {}),
    agentRoleId: roleId,
    agentRoleDeviceId,
    agentRoleFile: typeof raw.agentRoleFile === "string" && raw.agentRoleFile.trim() ? raw.agentRoleFile.trim() : "persona.md",
    rolesDir: typeof raw.rolesDir === "string" && raw.rolesDir.trim() ? path.resolve(rootDir, raw.rolesDir) : rolesDir,
    dataDir: typeof raw.dataDir === "string" && raw.dataDir.trim() ? path.resolve(rootDir, raw.dataDir) : undefined,
    routeVariables: raw.routeVariables && typeof raw.routeVariables === "object" && !Array.isArray(raw.routeVariables)
      ? Object.fromEntries(Object.entries(raw.routeVariables).map(([key, value]) => [key, String(value)]))
      : {},
    automationRules,
    personaAutomationScriptsEnabled: true,
    notificationRules: rules
  };
}

function normalizeTemplateText(value: string): string {
  return value
    .replace(/\\r\\n/g, "\n")
    .replace(/\\n/g, "\n");
}

function normalizeCodexCwd(value: string | undefined): string | undefined {
  return resolvePersistedProjectPath(value, rootDir);
}

const botNickname = process.env.BOT_NICKNAME ?? "QQ小助手";
const baseDataDir = path.resolve(rootDir, process.env.DATA_DIR ?? path.join("data", "route", "default"));
const rolesDir = path.resolve(rootDir, process.env.ROLES_DIR ?? path.join("data", "roles"));
const agentRoleId = sanitizeRoleId(process.env.AGENT_ROLE_ID);
const { agentRoleDeviceId } = normalizeRemotePersonaReference({
  agentRoleDeviceId: process.env.AGENT_ROLE_DEVICE_ID,
  agentRoleId: process.env.AGENT_ROLE_ID
});
const agentRoleFile = process.env.AGENT_ROLE_FILE?.trim() || "persona.md";
const agentRoleDir = agentRoleId && !agentRoleDeviceId ? roleFolderPath(rolesDir, agentRoleId) : "";
const agentRolePath = agentRoleId && !agentRoleDeviceId ? roleFilePath(rolesDir, agentRoleId, agentRoleFile) : "";
const notificationRules = parseNotificationRules(process.env.NOTIFICATION_RULES) ?? [];
const automationRules = normalizePersonaAutomationRules(
  parseJsonEnvironmentValue(process.env.AUTOMATION_RULES, "AUTOMATION_RULES")
);
const recentMessageLimits = normalizeRecentMessageLimits(
  parseJsonEnvironmentValue(process.env.RECENT_MESSAGE_LIMITS, "RECENT_MESSAGE_LIMITS"),
  process.env.RECENT_MESSAGE_LIMIT
);
const speechPushMode = normalizeSpeechPushMode(process.env.SPEECH_PUSH_MODE);
const speechTriggerKeywords = normalizeSpeechTriggerKeywords(
  parseJsonEnvironmentValue(process.env.SPEECH_TRIGGER_KEYWORDS, "SPEECH_TRIGGER_KEYWORDS")
);
const routeProfiles = parseRouteProfiles(process.env.ROUTE_PROFILES, {
  recentMessageLimits,
  speechPushMode,
  speechTriggerKeywords
});
const pipelinePreset = process.env.PIPELINE_PRESET?.trim() || undefined;
const pipeline = parsePipelineDefinition(process.env.PIPELINE);
const agentModel = normalizeOptionalString(process.env.AGENT_MODEL);
const agentReasoningEffort: CodexReasoningEffort | undefined = normalizeCodexReasoningEffort(
  process.env.AGENT_REASONING_EFFORT
);
const agentAdapters = parseAgentAdapters(process.env.AGENT_ADAPTERS);
const routeAgentTargets = normalizeRouteAgentTargets({
  agentAdapters,
  remoteAgentTargets: parseJsonEnvironmentValue(process.env.REMOTE_AGENT_TARGETS, "REMOTE_AGENT_TARGETS") as import("./shared/routeAgentTargets.js").RemoteAgentTarget[] | undefined,
  disabledAgentTargets: parseJsonEnvironmentValue(process.env.DISABLED_AGENT_TARGETS, "DISABLED_AGENT_TARGETS") as string[] | undefined,
  primaryAgentTarget: process.env.PRIMARY_AGENT_TARGET,
  primaryAgentAdapter: process.env.PRIMARY_AGENT_ADAPTER as AgentAdapterType | undefined,
  agentInstanceBindings: parseJsonEnvironmentValue(process.env.AGENT_INSTANCE_BINDINGS, "AGENT_INSTANCE_BINDINGS") as import("./shared/routeAgentTargets.js").RouteAgentTargetsDefinition["agentInstanceBindings"]
});
const messageProcessingAgents = normalizeMessageProcessingAgentPolicies(
  parseJsonEnvironmentValue(process.env.MESSAGE_PROCESSING_AGENTS, "MESSAGE_PROCESSING_AGENTS"),
  [...new Set([...agentAdapters, ...routeAgentTargets.remoteAgentTargets.map(target => target.provider)])]
);
const configuredCodexPlanAssistantSessions = normalizeCodexPlanAssistantSessions(
  parseJsonEnvironmentValue(process.env.CODEX_PLAN_ASSISTANT_SESSIONS, "CODEX_PLAN_ASSISTANT_SESSIONS")
);
const codexPlanAssistantModel = normalizeCodexPlanAssistantModel(process.env.CODEX_PLAN_ASSISTANT_MODEL);
const codexPlanAssistantEnabled = parseBoolean(
  process.env.CODEX_PLAN_ASSISTANT_ENABLED,
  configuredCodexPlanAssistantSessions.length > 0
);
const codexMemoryConsolidationAgentModel = normalizeCodexMemoryConsolidationAgentModel(
  process.env.CODEX_MEMORY_CONSOLIDATION_AGENT_MODEL
);
const activeCodexPlanAssistantSessions: CodexPlanAssistantSession[] = codexPlanAssistantEnabled
  ? configuredCodexPlanAssistantSessions.map((session) => ({ ...session, model: codexPlanAssistantModel }))
  : [];
const messageAdapterTypes = parseMessageAdapterTypes(process.env.MESSAGE_ADAPTER_TYPES, process.env.MESSAGE_ADAPTER_TYPE);
const messageEndpointTypes: MessageEndpointType[] = messageAdapterTypes.filter(isMessageEndpointType);
// These are candidate IDs; the native loader selects only packages declaring entries.gateway.
const gatewayMessageAdapterTypes: GatewayMessageAdapterType[] = [...messageEndpointTypes];
const messageInputsDisabled = messageAdapterTypes.includes("disabled");
const messageAdapterPolicies = normalizeMessageAdapterPolicies(
  parseJsonEnvironmentValue(process.env.MESSAGE_ADAPTER_POLICIES, "MESSAGE_ADAPTER_POLICIES"),
  messageEndpointTypes
);
const defaultNapCatInstance: NapCatInstanceConfig = {
  id: "default",
  name: "默认 NapCat",
  enabled: true,
  autoLoginOnRabiStart: true,
  gatewayPort: Number(process.env.GATEWAY_PORT ?? "0"),
  httpUrl: process.env.NAPCAT_HTTP_URL ?? "http://127.0.0.1:3000",
  webuiUrl: process.env.NAPCAT_WEBUI_URL ?? "http://127.0.0.1:6099/webui",
  accessToken: process.env.NAPCAT_ACCESS_TOKEN ?? "",
  webuiToken: process.env.NAPCAT_WEBUI_TOKEN ?? "",
  launchCommand: process.env.NAPCAT_LAUNCH_COMMAND,
  workingDir: process.env.NAPCAT_WORKING_DIR
};
const napcatInstances = parseNapCatInstances(process.env.NAPCAT_INSTANCES, defaultNapCatInstance);
const primaryNapcatInstance = napcatInstances.find((item) => item.enabled) ?? napcatInstances[0] ?? defaultNapCatInstance;

export const config = {
  messageAdapterType: parseMessageAdapterType(process.env.MESSAGE_ADAPTER_TYPE),
  messageAdapterTypes,
  messageEndpointTypes,
  gatewayMessageAdapterTypes,
  messageInputsDisabled,
  messageAdapterPolicies,
  heartbeatIntervalSeconds: parsePositiveNumber(process.env.HEARTBEAT_INTERVAL_SECONDS, 900),
  heartbeatMessage: process.env.HEARTBEAT_MESSAGE || "定时心跳巡检：请按当前计划、记忆和可用状态执行必要检查。",
  heartbeatSkipWhenAgentBusy: parseBoolean(process.env.HEARTBEAT_SKIP_WHEN_AGENT_BUSY, false),
  remoteAgentDefaultDeviceId: process.env.REMOTE_AGENT_DEFAULT_DEVICE_ID?.trim() || "",
  remoteAgentDefaultCwd: process.env.REMOTE_AGENT_DEFAULT_CWD?.trim() || "",
  remoteAgentDefaultThreadName: process.env.REMOTE_AGENT_DEFAULT_THREAD_NAME?.trim() || "",
  personaMessagingCapability: process.env.PERSONA_MESSAGING_CAPABILITY?.trim() || "",
  napcatInstances,
  napcatHttpUrl: primaryNapcatInstance.httpUrl,
  napcatWebuiUrl: primaryNapcatInstance.webuiUrl,
  napcatAccessToken: primaryNapcatInstance.accessToken,
  napcatWebuiToken: primaryNapcatInstance.webuiToken ?? "",
  webhookPath: process.env.WEBHOOK_PATH ?? "/webhook",
  gatewayPort: primaryNapcatInstance.gatewayPort,
  webhookPort: Number(process.env.WEBHOOK_PORT ?? "0"),
  fenneNoteWebhookPath: process.env.FENNENOTE_WEBHOOK_PATH ?? process.env.FENNOTE_WEBHOOK_PATH ?? "/fennenote",
  fenneNoteWebhookPort: Number(process.env.FENNENOTE_WEBHOOK_PORT ?? process.env.FENNOTE_WEBHOOK_PORT ?? process.env.WEBHOOK_PORT ?? process.env.GATEWAY_PORT ?? "8789"),
  xiaoaiWebhookPath: process.env.XIAOAI_WEBHOOK_PATH ?? "/xiaoai",
  xiaoaiWebhookPort: Number(process.env.XIAOAI_WEBHOOK_PORT ?? process.env.WEBHOOK_PORT ?? process.env.GATEWAY_PORT ?? "0"),
  rabiLinkWebhookPath: process.env.RABILINK_WEBHOOK_PATH ?? "/rabilink",
  rabiLinkWebhookPort: Number(process.env.RABILINK_WEBHOOK_PORT ?? process.env.WEBHOOK_PORT ?? process.env.GATEWAY_PORT ?? "0"),
  rabiLinkWebhookHost: process.env.RABILINK_WEBHOOK_HOST ?? "0.0.0.0",
  weixinBaseUrl: process.env.WEIXIN_BASE_URL?.trim() || "https://ilinkai.weixin.qq.com",
  weixinBotType: process.env.WEIXIN_BOT_TYPE?.trim() || "3",
  rabiLinkRelayEnabled: parseBoolean(
    process.env.RABILINK_RELAY_ENABLED,
    Boolean(normalizeOptionalString(process.env.RABILINK_RELAY_URL) && normalizeOptionalString(process.env.RABILINK_RELAY_APP_TOKEN))
  ),
  rabiLinkRelayUrl: normalizeOptionalString(process.env.RABILINK_RELAY_URL) ?? "",
  rabiLinkRelayAppToken: normalizeOptionalString(process.env.RABILINK_RELAY_APP_TOKEN) ?? "",
  rabiLinkRelayDeviceId: normalizeOptionalString(process.env.RABILINK_RELAY_DEVICE_ID)
    ?? normalizeOptionalString(process.env.COMPUTERNAME)
    ?? "rabilink-pc",
  rabiLinkRelayDeviceGuid: normalizeOptionalString(process.env.RABILINK_RELAY_DEVICE_GUID)
    ?? normalizeOptionalString(process.env.RABI_GUID)
    ?? "",
  rabiLinkRelayClaimWaitMs: parseClampedNumber(process.env.RABILINK_RELAY_CLAIM_WAIT_MS, 60000, 0, 60000),
  rabiLinkRelayReplyPollMs: parseClampedNumber(process.env.RABILINK_RELAY_REPLY_POLL_MS, 500, 100, 5000),
  rabiLinkRelayReplyIdleTimeoutMs: parseClampedNumber(process.env.RABILINK_RELAY_REPLY_IDLE_TIMEOUT_MS, 60000, 1000, 120000),
  wecomBotId: process.env.WECOM_BOT_ID?.trim() || "",
  wecomBotSecret: process.env.WECOM_BOT_SECRET?.trim() || "",
  wecomWsUrl: process.env.WECOM_WS_URL?.trim() || "",
  feishuAppId: process.env.FEISHU_APP_ID?.trim() || "",
  feishuAppSecret: process.env.FEISHU_APP_SECRET?.trim() || "",
  feishuVerificationToken: process.env.FEISHU_VERIFICATION_TOKEN?.trim() || "",
  feishuEncryptKey: process.env.FEISHU_ENCRYPT_KEY?.trim() || "",
  feishuEventSubscriptionEnabled: parseBoolean(process.env.FEISHU_EVENT_SUBSCRIPTION_ENABLED, false),
  feishuWebhookPath: process.env.FEISHU_WEBHOOK_PATH?.trim() || "/feishu",
  feishuWebhookPort: Number(process.env.FEISHU_WEBHOOK_PORT ?? process.env.GATEWAY_PORT ?? "0"),
  qqbotAccountId: process.env.QQBOT_ACCOUNT_ID?.trim() || "",
  qqbotCallbackPort: Number(process.env.QQBOT_CALLBACK_PORT ?? "0"),
  qqbotTransport: process.env.QQBOT_TRANSPORT?.trim() === "websocket" ? ("websocket" as const) : ("webhook" as const),
  qqbotIntents: Number(process.env.QQBOT_INTENTS ?? "33554432"),
  agentAdapters,
  primaryAgentTarget: routeAgentTargets.primaryAgentTarget,
  remoteAgentTargets: routeAgentTargets.remoteAgentTargets,
  disabledAgentTargets: routeAgentTargets.disabledAgentTargets,
  primaryAgentAdapter: routeAgentTargets.primaryAgentAdapter,
  messageProcessingAgents,
  agentRecipients: normalizeAgentRecipients(parseJsonEnvironmentValue(process.env.AGENT_RECIPIENTS, "AGENT_RECIPIENTS")),
  agentModel,
  agentReasoningEffort,
  codexThreadId: process.env.CODEX_THREAD_ID?.trim() || "",
  codexThreadName: process.env.CODEX_THREAD_NAME ?? "QQ 消息监听",
  codexCwd: normalizeCodexCwd(process.env.CODEX_CWD) ?? process.cwd(),
  dshSessionId: process.env.DSH_SESSION_ID?.trim() || "",
  dshPrimaryBot: normalizeDshPrimaryBot(parseJsonEnvironmentValue(process.env.DSH_PRIMARY_BOT, "DSH_PRIMARY_BOT")),
  dshSessionName: process.env.DSH_SESSION_NAME?.trim() || "",
  dshCwd: normalizeCodexCwd(process.env.DSH_CWD) ?? "",
  dshBaseUrl: process.env.DSH_BASE_URL?.trim() || "",
  dshModelProvider: process.env.DSH_MODEL_PROVIDER?.trim() || "",
  dshModel: process.env.DSH_MODEL?.trim() || "",
  dshReasoningEffort: process.env.DSH_REASONING_EFFORT?.trim() || "",
  workbuddySessionId: process.env.WORKBUDDY_SESSION_ID?.trim() || "",
  grokBotProfilePath: process.env.GROK_BOT_PROFILE_PATH?.trim() || "",
  grokBotBackendUrl: process.env.GROK_BOT_BACKEND_URL?.trim() || "",
  grokBotAgentId: process.env.GROK_BOT_AGENT_ID?.trim() || "",
  grokBotSessionId: process.env.GROK_BOT_SESSION_ID?.trim() || "",
  grokBotSessionName: process.env.GROK_BOT_SESSION_NAME?.trim() || "",
  workbuddySessionName: process.env.WORKBUDDY_SESSION_NAME?.trim() || "",
  workbuddyCwd: normalizeCodexCwd(process.env.WORKBUDDY_CWD) ?? "",
  workbuddyEndpoint: process.env.WORKBUDDY_ENDPOINT?.trim() || "",
  antigravityConversationId: process.env.ANTIGRAVITY_CONVERSATION_ID?.trim() || "",
  antigravityConversationName: process.env.ANTIGRAVITY_CONVERSATION_NAME?.trim() || "",
  antigravityCwd: normalizeCodexCwd(process.env.ANTIGRAVITY_CWD)
    ?? normalizeCodexCwd(process.env.CODEX_CWD)
    ?? "",
  codexPlanAssistantEnabled,
  codexPlanAssistantModel,
  codexPlanAssistantSessions: activeCodexPlanAssistantSessions,
  codexMemoryConsolidationAgentModel,
  copilotThreadName: process.env.COPILOT_THREAD_NAME?.trim() || "Copilot CLI",
  targetGroupId: process.env.TARGET_GROUP_ID ?? "",
  botNickname,
  botUserId: "",
  routeVariables: parseRouteVariables(process.env.ROUTE_VARIABLES),
  pipelinePreset,
  pipeline,
  resolvedPipeline: resolvePipeline(pipelinePreset, pipeline),
  baseDataDir,
  rolesDir,
  agentRoleId,
  agentRoleDeviceId,
  agentRoleFile,
  agentRoleDir,
  agentRolePath,
  memoryDataDir: agentRoleDir || baseDataDir,
  dataDir: baseDataDir,
  groupNotificationTemplate: process.env.GROUP_NOTIFICATION_TEMPLATE || defaultGroupNotificationTemplate,
  groupAtNotificationTemplate: process.env.GROUP_AT_NOTIFICATION_TEMPLATE || process.env.GROUP_NOTIFICATION_TEMPLATE || defaultGroupAtNotificationTemplate,
  groupDirectReplyNotificationTemplate: process.env.GROUP_DIRECT_REPLY_NOTIFICATION_TEMPLATE || process.env.GROUP_REPLY_NOTIFICATION_TEMPLATE || process.env.GROUP_NOTIFICATION_TEMPLATE || defaultGroupDirectReplyNotificationTemplate,
  groupIndirectReplyNotificationTemplate: process.env.GROUP_INDIRECT_REPLY_NOTIFICATION_TEMPLATE || process.env.GROUP_NICKNAME_NOTIFICATION_TEMPLATE || process.env.GROUP_NOTIFICATION_TEMPLATE || defaultGroupIndirectReplyNotificationTemplate,
  privateNotificationTemplate: process.env.PRIVATE_NOTIFICATION_TEMPLATE || defaultPrivateNotificationTemplate,
  heartbeatNotificationTemplate: process.env.HEARTBEAT_NOTIFICATION_TEMPLATE || defaultHeartbeatNotificationTemplate,
  personaAutomationScriptsEnabled: true,
  voiceTranscriptNotificationTemplate: process.env.VOICE_TRANSCRIPT_NOTIFICATION_TEMPLATE || defaultVoiceTranscriptNotificationTemplate,
  recentMessageLimits,
  speechPushMode,
  speechTriggerKeywords,
  automationRules,
  notificationRules,
  routeProfiles
};

export function setBotProfile(profile: { nickname?: string; userId?: string | number }): void {
  if (profile.nickname?.trim()) {
    config.botNickname = profile.nickname.trim();
  }
  if (profile.userId != null && String(profile.userId).trim()) {
    config.botUserId = String(profile.userId).trim();
  }
}

export function rolePathsFor(agentRoleId: string | undefined): { roleId: string; roleDir: string; rolePath: string; routeDataDir: string; personaDataDir: string } {
  return rolePathsForRoute({
    agentRoleId,
    agentRoleDeviceId: config.agentRoleDeviceId,
    agentRoleFile: config.agentRoleFile,
    rolesDir: config.rolesDir,
    dataDir: undefined
  });
}

export function rolePathsForRoute(route: Pick<RouteProfile, "agentRoleId" | "agentRoleDeviceId" | "agentRoleFile" | "rolesDir" | "dataDir">): { roleId: string; roleDir: string; rolePath: string; routeDataDir: string; personaDataDir: string } {
  const { agentRoleId, agentRoleDeviceId } = normalizeRemotePersonaReference(route);
  if (agentRoleDeviceId) {
    const routeDataDir = route.dataDir || config.baseDataDir;
    return { roleId: agentRoleId, roleDir: "", rolePath: "", routeDataDir, personaDataDir: routeDataDir };
  }
  return resolveRolePaths({
    agentRoleId: route.agentRoleId,
    agentRoleFile: route.agentRoleFile,
    rolesDir: route.rolesDir || config.rolesDir,
    dataDir: route.dataDir,
    fallbackRoleId: config.agentRoleId,
    fallbackAgentRoleFile: config.agentRoleFile,
    fallbackDataDir: config.memoryDataDir
  });
}

export function isTargetGroup(groupId: number | string | undefined): boolean {
  if (!groupId) {
    return false;
  }

  return !config.targetGroupId || String(groupId) === config.targetGroupId;
}

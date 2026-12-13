import { parseAgentAdapterType, type AgentAdapterType } from "../agentAdapters/types.js";

type RabiAgentMessageIdentity = {
  agentAdapter: AgentAdapterType;
  agentType?: string;
  sessionName: string;
  sessionId: string;
  workspace?: string;
};

/** Attribution shared by every message source. Declarations here never grant authority. */
export type RabiMessageSourceContext = {
  persona?: { personaId: string; personaName?: string };
  authorizedBy?: { kind: string; id?: string; name?: string };
  sourceConfig?: {
    kind: "automation_rule" | "schedule" | "route" | "plan" | "grok_routine" | "manual";
    id: string;
    name?: string;
    scheduleId?: string;
    scheduleName?: string;
  };
};

export type RabiAgentMessageSource = RabiAgentMessageIdentity & RabiMessageSourceContext & (
  | { type: "agent" }
  | { type: "agent_hook" }
);

export type RabiBotMessageSource = RabiMessageSourceContext & {
  type: "bot";
  botAdapter: "grokBot";
  botId: string;
  botName: string;
  botSessionId?: string;
};

export type RabiPlanMessageSource = RabiMessageSourceContext & {
  type: "plan";
  planName: string;
  planId: string;
  sourceAgent?: Omit<RabiAgentMessageSource, "type">;
};

export type RabiMessageAdapterSource = RabiMessageSourceContext & {
  type: "message_adapter";
  messageAdapter: string;
  conversationType: string;
  conversationName?: string;
  conversationId: string;
  senderName?: string;
  senderId?: string;
  messageId: string;
  messageGroupId?: string;
  routeName?: string;
  routeId?: string;
};

export type RabiSystemMessageSource = RabiMessageSourceContext & {
  type: "system";
  eventType: string;
  eventName: string;
  eventId: string;
  actorType?: string;
  actorName?: string;
  actorId?: string;
  routeName?: string;
  routeId?: string;
};

export type RabiMessageSource =
  | RabiAgentMessageSource
  | RabiBotMessageSource
  | RabiPlanMessageSource
  | RabiMessageAdapterSource
  | RabiSystemMessageSource;

export const RABI_MESSAGE_SOURCE_HEADER = "## 消息源";
export const RABI_MESSAGE_CONTENT_HEADER = "## 消息内容";
export const RABI_MESSAGE_UNKNOWN = "未知";
const RABI_MESSAGE_ENVELOPE_HEADER_PATTERN = /^\s*(?:\[(?:消息源|消息内容|投递源)\]|## (?:消息源|消息内容))\s*$/m;

export type RabiDeliveryEnvelope = {
  messageSource: RabiMessageSource;
  messageContent: string;
  contextBlocks?: readonly string[];
  controlBlocks?: readonly string[];
  compactMessageSource?: boolean;
  escapeMessageContentHeaders?: boolean;
  /** The time this envelope is rendered for delivery. Tests and replays may provide a stable value. */
  sentAt?: string;
  /** UTC instant from the last confirmed delivery of this source to this destination. */
  previousDeliveryAt?: string;
  /** Transport identity for a delivery without an Agent reply contract. */
  deliveryId?: string;
};

function optionalLine(label: string, value: unknown): string | undefined {
  const text = String(value ?? "").trim();
  return text ? `${label}：${text}` : undefined;
}

function agentSourceLines(source: Partial<RabiAgentMessageIdentity>, standalone?: "Agent" | "AgentHook"): Array<string | undefined> {
  const sessionName = source.sessionName?.trim() || RABI_MESSAGE_UNKNOWN;
  const sessionId = source.sessionId?.trim() || RABI_MESSAGE_UNKNOWN;
  const displayName = sessionName === sessionId ? RABI_MESSAGE_UNKNOWN : sessionName;
  return [
    `${standalone ? `类型：${standalone}｜` : ""}处理端：${source.agentAdapter === "grokBot" ? "GrokBot" : source.agentAdapter ?? RABI_MESSAGE_UNKNOWN}`,
    source.agentType?.trim().toLowerCase() === "agent" ? undefined : optionalLine("角色", source.agentType),
    `会话：${displayName} | ${sessionId}`,
    optionalLine("工作目录", source.workspace)
  ];
}

function sourceContextLines(source: RabiMessageSourceContext): Array<string | undefined> {
  return [
    optionalLine("替哪个人格", source.persona?.personaName),
    optionalLine("人格 ID", source.persona?.personaId),
    optionalLine("授权方类型", source.authorizedBy?.kind),
    optionalLine("授权方名称", source.authorizedBy?.name),
    optionalLine("授权方 ID", source.authorizedBy?.id),
    optionalLine("来源配置类型", source.sourceConfig?.kind),
    optionalLine("来源配置名称", source.sourceConfig?.name),
    optionalLine("来源配置 ID", source.sourceConfig?.id),
    optionalLine("来源定时名称", source.sourceConfig?.scheduleName),
    optionalLine("来源定时 ID", source.sourceConfig?.scheduleId)
  ];
}

export function formatRabiDeliveryTime(date = new Date()): string {
  if (!Number.isFinite(date.getTime())) return RABI_MESSAGE_UNKNOWN;
  const offsetMinutes = -date.getTimezoneOffset();
  const local = new Date(date.getTime() + offsetMinutes * 60_000).toISOString().slice(0, 19).replace("T", " ");
  const hours = Math.floor(Math.abs(offsetMinutes) / 60);
  const minutes = Math.abs(offsetMinutes) % 60;
  const offset = offsetMinutes === 0 ? "" : `${offsetMinutes < 0 ? "-" : "+"}${hours}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""}`;
  return `${local}（UTC${offset}）`;
}

function deliverySentAt(value: unknown, renderedAt?: Date): string {
  return optionalSourceText(value, "delivery.sentAt", 100)
    ?? formatRabiDeliveryTime(renderedAt);
}

function formatDeliveryElapsedTime(elapsedMs: number): string {
  const seconds = Math.floor(elapsedMs / 1000);
  const units = [
    { amount: Math.floor(seconds / 86_400), label: "天" },
    { amount: Math.floor(seconds / 3600) % 24, label: "小时" },
    { amount: Math.floor(seconds / 60) % 60, label: "分" },
    { amount: seconds % 60, label: "秒" }
  ];
  return units.filter(unit => unit.amount > 0).map(unit => `${unit.amount}${unit.label}`).join("") || "不到1秒";
}

type SystemSourceLocale = "zh-CN" | "en" | "ja";
type SystemSourcePresentation = SystemSourceLocale | "legacy";

const connectionEventLabels = {
  "zh-CN": "Agent 连接",
  en: "Agent connection",
  ja: "エージェント接続"
} satisfies Record<SystemSourceLocale, string>;

const connectionTransportLabels = new Map<string, Record<SystemSourceLocale, string>>([
  ["local", { "zh-CN": "本机", en: "Local device", ja: "このデバイス" }],
  ["lan-agent", { "zh-CN": "局域网 Agent", en: "LAN Agent", ja: "LAN エージェント" }],
  ["rabilink", { "zh-CN": "RabiLink", en: "RabiLink", ja: "RabiLink" }],
  ["service", { "zh-CN": "服务", en: "Service", ja: "サービス" }]
]);

function systemSourceDisplay(source: RabiSystemMessageSource, presentation?: SystemSourcePresentation) {
  if (source.eventType !== "agent_connection" || presentation === "legacy") return source;
  const hostLanguage = Intl.DateTimeFormat().resolvedOptions().locale.split("-")[0];
  const locale = presentation ?? (hostLanguage === "en" || hostLanguage === "ja" ? hostLanguage : "zh-CN");
  return {
    eventType: connectionEventLabels[locale],
    eventName: source.eventName,
    actorType: source.actorType ? connectionTransportLabels.get(source.actorType)?.[locale] ?? source.actorType : undefined
  };
}

export function rabiMessageSourceLines(source: RabiMessageSource, sentAt?: string, systemSourcePresentation?: SystemSourcePresentation,
  compactMessageSource = false): string[] {
  const lines: Array<string | undefined> = [RABI_MESSAGE_SOURCE_HEADER];
  const connectionOnly = source.type === "system" && source.eventType === "agent_connection"
    && source.eventName === "Connected sender" && systemSourcePresentation !== "legacy";
  if ((source.type === "agent" || source.type === "agent_hook")) {
    lines.push(...agentSourceLines(source, source.type === "agent_hook" ? "AgentHook" : "Agent"));
  } else if (connectionOnly) {
    lines.push(...agentSourceLines({}, "Agent"));
  } else if (source.type === "bot") {
    lines.push(
      "消息源类型：Grok Bot",
      `Bot：${source.botName}`,
      `Bot ID：${source.botId}`,
      source.botSessionId && systemSourcePresentation !== "legacy"
        ? `会话：${source.botName === source.botSessionId ? RABI_MESSAGE_UNKNOWN : source.botName} | ${source.botSessionId}`
        : optionalLine("Bot 会话 ID", source.botSessionId)
    );
  } else if (source.type === "plan") {
    lines.push(
      "消息源类型：计划",
      `计划名称：${source.planName}`,
      `计划 ID：${source.planId}`,
      ...(source.sourceAgent ? agentSourceLines(source.sourceAgent) : [])
    );
  } else if (source.type === "message_adapter") {
    const legacy = systemSourcePresentation === "legacy";
    const compact = compactMessageSource && !legacy;
    const conversationName = compact && source.messageAdapter === "rabilink" && source.senderName
      && source.conversationName === `RabiLink ${source.senderName}` ? source.senderName : source.conversationName;
    lines.push(
      compact ? undefined : "消息源类型：消息端",
      `消息端：${source.messageAdapter === "grokBot" ? "GrokBot" : source.messageAdapter === "rabilink" && !legacy ? "RabiLink" : source.messageAdapter}`,
      optionalLine("会话类型", compact && source.conversationType === source.messageAdapter ? undefined : source.conversationType),
      ...(legacy
        ? [optionalLine("会话名称", source.conversationName), optionalLine("会话 ID", source.conversationId)]
        : [`会话：${conversationName !== source.conversationId ? conversationName || RABI_MESSAGE_UNKNOWN : RABI_MESSAGE_UNKNOWN} | ${source.conversationId}`]),
      optionalLine("发送者名称", legacy || (source.senderName !== source.senderId && (!compact || source.senderName !== conversationName)) ? source.senderName : undefined),
      optionalLine("发送者 ID", source.senderId),
      optionalLine("消息 ID", source.messageId),
      optionalLine("消息组 ID", source.messageGroupId),
      optionalLine("消息路线", systemSourcePresentation === "legacy" || source.routeName !== source.routeId ? source.routeName : undefined),
      optionalLine("消息路线 ID", source.routeId)
    );
  } else {
    const display = systemSourceDisplay(source, systemSourcePresentation);
    lines.push(
      "消息源类型：系统",
      `事件类型：${display.eventType}`,
      `事件名称：${display.eventName}`,
      `事件 ID：${source.eventId}`,
      optionalLine("触发方类型", display.actorType),
      optionalLine("触发方名称", source.actorName),
      optionalLine("触发方 ID", source.actorId),
      optionalLine("消息路线", source.routeName),
      optionalLine("消息路线 ID", source.routeId)
    );
  }
  lines.push(...sourceContextLines(source));
  lines.push(`${(connectionOnly || source.type === "agent" || source.type === "agent_hook") ? "投递时间" : "消息包发送时间"}：${deliverySentAt(sentAt)}`);
  return lines.filter((line): line is string => Boolean(line)).map((line, index) => index ? `- ${line}` : line);
}

function stripLeadingRabiEnvelope(value: string): string {
  let text = value.trim();
  for (let pass = 0; pass < 3; pass += 1) {
    if (text.startsWith(RABI_MESSAGE_SOURCE_HEADER) || text.startsWith("[消息源]")) {
      const lines = text.split(/\r?\n/);
      const contentIndex = lines.findIndex((line) => line.trim() === RABI_MESSAGE_CONTENT_HEADER || line.trim() === "[消息内容]");
      if (contentIndex < 0) break;
      text = lines.slice(contentIndex + 1).join("\n").trim();
      continue;
    }
    if (text.startsWith("[投递源]")) {
      const lines = text.split(/\r?\n/);
      let contentIndex = 1;
      while (contentIndex < lines.length) {
        const line = lines[contentIndex].trim();
        if (!line) {
          while (contentIndex < lines.length && !lines[contentIndex].trim()) contentIndex += 1;
          break;
        }
        if (/^(?:消息源类型|投递源类型|Agent 端|来源 Agent|来源会话|来源会话名称|来源会话 ID|来源工作目录|会话|会话名称|会话 ID|工作目录|Bot|Bot ID|Bot 会话 ID|替哪个人格|人格 ID|授权方类型|授权方名称|授权方 ID|来源配置类型|来源配置名称|来源配置 ID|来源定时名称|来源定时 ID)：/.test(line)) {
          contentIndex += 1;
          continue;
        }
        break;
      }
      text = lines.slice(contentIndex).join("\n").trim();
      continue;
    }
    break;
  }
  return text;
}

export function normalizeRabiDeliveryBlock(value: unknown, field = "delivery block"): string {
  const block = String(value ?? "").trim();
  if (block && RABI_MESSAGE_ENVELOPE_HEADER_PATTERN.test(block)) {
    throw new Error(`${field} must not contain a message envelope header.`);
  }
  return block;
}

export function normalizeRabiMessageContent(value: unknown, escapeReservedHeaders = false): string {
  const migrated = stripLeadingRabiEnvelope(String(value ?? ""));
  if (!escapeReservedHeaders) return migrated;
  return migrated
    .split(/\r?\n/)
    .map((line) => /^(?:\[[^\]\r\n]{1,100}\]|## (?:消息源|消息内容))$/.test(line.trim()) ? `> ${line}` : line)
    .join("\n");
}

export function renderPeerRouteSourceContext(sourceDeviceId: string): string {
  const sourceManager = `/api/rabilink/peer/http/${encodeURIComponent(sourceDeviceId)}/manager`;
  return "[来源主机与接口]\n"
    + `本条消息所附的 Route、角色、计划及渠道回传接口归来源主机 ${sourceDeviceId}。\n`
    + `使用当前电脑 Manager 的 ${sourceManager} 前缀访问来源接口；例如 ${sourceManager}/meta 核对来源身份，${sourceManager}/api/roles/<roleId>/... 访问来源角色接口。\n`
    + "Manager 地址使用当前主机的动态发现结果。文件、CLI 与任务工作目录仍归当前执行电脑；不要把来源主机的相对接口路径误用到当前电脑。";
}

export function renderRabiDelivery(envelope: RabiDeliveryEnvelope, systemSourcePresentation?: SystemSourcePresentation): string {
  const messageSource = normalizeRabiMessageSource(envelope.messageSource);
  const renderedAt = new Date();
  const sentAt = deliverySentAt(envelope.sentAt, renderedAt);
  const sourceLines = rabiMessageSourceLines(messageSource, sentAt, systemSourcePresentation, envelope.compactMessageSource);
  const previousDeliveryTime = Date.parse(envelope.previousDeliveryAt ?? "");
  if (Number.isFinite(previousDeliveryTime)) {
    const elapsedMs = renderedAt.getTime() - previousDeliveryTime;
    const elapsed = elapsedMs >= 0 ? ` | 过去了 ${formatDeliveryElapsedTime(elapsedMs)}` : "";
    sourceLines.push(`- 上次投递时间：${formatRabiDeliveryTime(new Date(previousDeliveryTime))}${elapsed}`);
  }
  // Legacy replies without a semantic hash must reproduce their saved prompt exactly.
  if (systemSourcePresentation === "legacy" && (messageSource.type === "agent" || messageSource.type === "agent_hook" || messageSource.type === "plan")) {
    const agent = agentIdentityForMessageSource(messageSource);
    if (agent) {
      for (const [index, line] of sourceLines.entries()) {
        if (!line.startsWith("- 会话：")) continue;
        sourceLines.splice(index, 1, `- 会话：${agent.sessionName}`, `- 会话 ID：${agent.sessionId}`);
        break;
      }
    }
  }
  return [
    ...sourceLines,
    ...(envelope.deliveryId ? [`- 投递 ID：${envelope.deliveryId}`] : []),
    "", RABI_MESSAGE_CONTENT_HEADER,
    renderRabiDeliveryContent(envelope)
  ].join("\n").trimEnd();
}

/** Compose the same content for direct delivery and mediated Message Agent delivery. */
export function renderRabiDeliveryContent(envelope: Pick<RabiDeliveryEnvelope,
  "messageContent" | "escapeMessageContentHeaders" | "contextBlocks" | "controlBlocks">): string {
  const messageContent = normalizeRabiMessageContent(
    envelope.messageContent,
    envelope.escapeMessageContentHeaders !== false
  );
  const contextBlocks = (envelope.contextBlocks ?? [])
    .map((block, index) => normalizeRabiDeliveryBlock(block, `contextBlocks[${index}]`))
    .filter(Boolean);
  const controlBlocks = (envelope.controlBlocks ?? [])
    .map((block, index) => normalizeRabiDeliveryBlock(block, `controlBlocks[${index}]`))
    .filter(Boolean);
  return [
    messageContent,
    ...(contextBlocks.length ? ["", "[相关上下文]"] : []),
    ...contextBlocks.flatMap((block) => ["", block]),
    ...controlBlocks.flatMap((block) => ["", block])
  ].join("\n").trimEnd();
}

export function renderRabiMessage(source: RabiMessageSource, content: string, sentAt?: string): string {
  return renderRabiDelivery({
    messageSource: source,
    messageContent: content,
    escapeMessageContentHeaders: false,
    sentAt
  });
}

export function agentIdentityForMessageSource(
  source: RabiMessageSource
): Omit<RabiAgentMessageSource, "type"> | undefined {
  if ((source.type === "agent" || source.type === "agent_hook")) {
    const { type: _type, ...identity } = source;
    return identity;
  }
  if (source.type === "bot" && source.botSessionId) {
    return { agentAdapter: source.botAdapter, sessionName: source.botName, sessionId: source.botSessionId };
  }
  return source.type === "plan" ? source.sourceAgent : undefined;
}

function requiredSourceText(value: unknown, field: string, maxLength = 500): string {
  const text = String(value ?? "").trim();
  if (!text) throw new Error(`Missing ${field}.`);
  if (text.length > maxLength) throw new Error(`${field} is too long.`);
  if (/[\r\n\u2028\u2029]/.test(text)) throw new Error(`${field} must be single-line.`);
  return text;
}

function optionalSourceText(value: unknown, field: string, maxLength = 500): string | undefined {
  if (value == null) return undefined;
  const text = String(value).trim();
  if (!text) return undefined;
  if (text.length > maxLength) throw new Error(`${field} is too long.`);
  if (/[\r\n\u2028\u2029]/.test(text)) throw new Error(`${field} must be single-line.`);
  return text;
}

function normalizeAgentIdentity(value: unknown, field: string): Omit<RabiAgentMessageSource, "type"> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Missing ${field}.`);
  const raw = value as Record<string, unknown>;
  if (raw.agentAdapter != null && typeof raw.agentAdapter !== "string") throw new Error(`Invalid ${field}.agentAdapter.`);
  const rawAdapter = requiredSourceText(raw.agentAdapter, `${field}.agentAdapter`, 40);
  const agentAdapter = parseAgentAdapterType(rawAdapter);
  if (!agentAdapter) throw new Error(`Invalid ${field}.agentAdapter.`);
  return {
    agentAdapter,
    agentType: optionalSourceText(raw.agentType, `${field}.agentType`, 80),
    sessionName: requiredSourceText(raw.sessionName, `${field}.sessionName`),
    sessionId: requiredSourceText(raw.sessionId, `${field}.sessionId`, 4096),
    workspace: optionalSourceText(raw.workspace, `${field}.workspace`, 2000)
  };
}

function sourceContextObject(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid ${field}. Expected an object.`);
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) {
    if (raw[key] != null && typeof raw[key] !== "string") throw new Error(`Invalid ${field}.${key}. Expected a single-line string.`);
  }
  return raw;
}

function normalizeSourceContext(raw: Record<string, unknown>): RabiMessageSourceContext {
  const context: RabiMessageSourceContext = {};
  if (raw.persona !== undefined) {
    const value = sourceContextObject(raw.persona, "messageSource.persona");
    context.persona = {
      personaId: requiredSourceText(value.personaId, "messageSource.persona.personaId", 300),
      personaName: optionalSourceText(value.personaName, "messageSource.persona.personaName")
    };
  }
  if (raw.authorizedBy !== undefined) {
    const value = sourceContextObject(raw.authorizedBy, "messageSource.authorizedBy");
    const kind = requiredSourceText(value.kind, "messageSource.authorizedBy.kind", 100);
    const id = optionalSourceText(value.id, "messageSource.authorizedBy.id", 300);
    const name = optionalSourceText(value.name, "messageSource.authorizedBy.name");
    if (!id && !name) throw new Error("Missing messageSource.authorizedBy.id or messageSource.authorizedBy.name. Expected {kind, id?, name?} with id or name.");
    context.authorizedBy = { kind, id, name };
  }
  if (raw.sourceConfig !== undefined) {
    const value = sourceContextObject(raw.sourceConfig, "messageSource.sourceConfig");
    const kind = requiredSourceText(value.kind, "messageSource.sourceConfig.kind", 100);
    if (!["automation_rule", "schedule", "route", "plan", "grok_routine", "manual"].includes(kind)) {
      throw new Error("Invalid messageSource.sourceConfig.kind. Expected automation_rule, schedule, route, plan, grok_routine, or manual; use {kind, id, name?, scheduleId?, scheduleName?}.");
    }
    context.sourceConfig = {
      kind: kind as NonNullable<RabiMessageSourceContext["sourceConfig"]>["kind"],
      id: requiredSourceText(value.id, "messageSource.sourceConfig.id", 300),
      name: optionalSourceText(value.name, "messageSource.sourceConfig.name"),
      scheduleId: optionalSourceText(value.scheduleId, "messageSource.sourceConfig.scheduleId", 300),
      scheduleName: optionalSourceText(value.scheduleName, "messageSource.sourceConfig.scheduleName")
    };
  }
  return context;
}

export function normalizeRabiMessageSource(value: unknown): RabiMessageSource {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Missing messageSource.");
  const raw = value as Record<string, unknown>;
  const type = requiredSourceText(raw.type, "messageSource.type", 40);
  const context = normalizeSourceContext(raw);
  if (type === "agent" || type === "agent_hook") return { type, ...normalizeAgentIdentity(raw, "messageSource"), ...context };
  if (type === "bot") {
    for (const key of ["botId", "botName", "botSessionId"]) {
      if (raw[key] != null && typeof raw[key] !== "string") throw new Error(`Invalid messageSource.${key}.`);
    }
    const botAdapter = requiredSourceText(raw.botAdapter, "messageSource.botAdapter", 40);
    if (botAdapter !== "grokBot") throw new Error("Invalid messageSource.botAdapter. Only grokBot is supported.");
    return {
      type,
      botAdapter,
      botId: requiredSourceText(raw.botId, "messageSource.botId", 300),
      botName: requiredSourceText(raw.botName, "messageSource.botName"),
      botSessionId: optionalSourceText(raw.botSessionId, "messageSource.botSessionId", 4096),
      ...context
    };
  }
  if (type === "plan") {
    return {
      type,
      planName: requiredSourceText(raw.planName, "messageSource.planName"),
      planId: requiredSourceText(raw.planId, "messageSource.planId", 300),
      sourceAgent: raw.sourceAgent == null
        ? undefined
        : normalizeAgentIdentity(raw.sourceAgent, "messageSource.sourceAgent"),
      ...context
    };
  }
  if (type === "message_adapter") {
    const messageAdapter = requiredSourceText(raw.messageAdapter, "messageSource.messageAdapter", 100);
    const conversationType = requiredSourceText(raw.conversationType, "messageSource.conversationType", 100);
    const conversationId = requiredSourceText(raw.conversationId, "messageSource.conversationId", 300);
    const messageId = requiredSourceText(raw.messageId, "messageSource.messageId", 300);
    const senderName = optionalSourceText(raw.senderName, "messageSource.senderName");
    const senderId = optionalSourceText(raw.senderId, "messageSource.senderId", 300);
    if (!senderName && !senderId) throw new Error("Missing messageSource.senderName or messageSource.senderId.");
    return {
      type,
      messageAdapter,
      conversationType,
      conversationName: optionalSourceText(raw.conversationName, "messageSource.conversationName"),
      conversationId,
      senderName,
      senderId,
      messageId,
      messageGroupId: optionalSourceText(raw.messageGroupId, "messageSource.messageGroupId", 300),
      routeName: optionalSourceText(raw.routeName, "messageSource.routeName"),
      routeId: optionalSourceText(raw.routeId, "messageSource.routeId", 300),
      ...context
    };
  }
  if (type === "system") {
    return {
      type,
      eventType: requiredSourceText(raw.eventType, "messageSource.eventType", 100),
      eventName: requiredSourceText(raw.eventName, "messageSource.eventName"),
      eventId: requiredSourceText(raw.eventId, "messageSource.eventId", 300),
      actorType: optionalSourceText(raw.actorType, "messageSource.actorType", 100),
      actorName: optionalSourceText(raw.actorName, "messageSource.actorName"),
      actorId: optionalSourceText(raw.actorId, "messageSource.actorId", 300),
      routeName: optionalSourceText(raw.routeName, "messageSource.routeName"),
      routeId: optionalSourceText(raw.routeId, "messageSource.routeId", 300),
      ...context
    };
  }
  throw new Error("Invalid messageSource.type. Expected message_adapter, agent, agent_hook, bot, plan, or system.");
}

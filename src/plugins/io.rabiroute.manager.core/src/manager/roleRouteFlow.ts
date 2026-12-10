import { messageAdapterPolicyFor, normalizeMessageAdapters, type GatewayDefinition } from "@rabiroute/host-api/shared/gatewayConfigModel";
import {
  configuredRouteAgentTarget,
  isRouteAgentTargetEnabled,
  normalizeRouteAgentTargets
} from "@rabiroute/host-api/shared/routeAgentTargets";
import type { AgentAdapterType } from "@rabiroute/host-api/shared/agentAdapterCapabilities";
import { defaultAgentRecipients } from "@rabiroute/host-api/shared/agentDeliveryTarget";
import type { MessageEndpointType } from "@rabiroute/host-api/shared/messageEndpointTypes";

/**
 * One Route drawn as a single line on its role card: message endpoints → primary Agent.
 *
 * Presentation only, derived from the saved Route definition. It never reads runtime
 * state: the role list deliberately shows configuration, not whether a process is up.
 */
export type RouteFlowEndpoint = Readonly<{ type: MessageEndpointType | "automation"; paused: boolean }>;
export type RouteFlowAgent = Readonly<{ provider: string; remote: boolean; sessionName: string; paused: boolean }>;
export type RouteFlow = Readonly<{
  routeId: string;
  endpoints: readonly RouteFlowEndpoint[];
  /** All inputs of this Route are switched off; the Route keeps its endpoints. */
  inputsPaused: boolean;
  routeDisabled: boolean;
  agent: RouteFlowAgent | null;
  automationNames?: readonly string[];
}>;

type FlowGateway = Pick<GatewayDefinition,
  | "id" | "enabled" | "messageAdapters" | "messageAdapterType" | "messageAdaptersDisabled" | "messageAdapterPolicies" | "messageInputsDisabled"
  | "agentAdapters" | "remoteAgentTargets" | "disabledAgentTargets" | "agentInstanceBindings" | "primaryAgentTarget" | "primaryAgentAdapter"
  | "codexThreadName" | "copilotThreadName" | "dshSessionName" | "workbuddySessionName" | "antigravityConversationName">;

/**
 * Configured endpoints, including paused ones. `gatewayAdapterTypes` drops paused
 * endpoints because it answers "what is receiving now"; this line answers "what is wired".
 */
function configuredEndpoints(gateway: GatewayDefinition): MessageEndpointType[] {
  const configured = Array.isArray(gateway.messageAdapters) ? gateway.messageAdapters : [gateway.messageAdapterType || "napcat"];
  return normalizeMessageAdapters(configured).filter(type => type !== "rolePanel" && type !== "wearable" && type !== "remoteAgent");
}

function primaryAutomations(gateway: GatewayDefinition) {
  const primaryRecipients = new Set((gateway.agentRecipients ?? defaultAgentRecipients())
    .filter(recipient => recipient.executor === "primary").map(recipient => recipient.id));
  return (gateway.automationRules ?? []).filter(rule => {
    const target = rule.action.type === "deliver_agent" ? rule.action.target : undefined;
    if (rule.sourceRouteIds?.length && !rule.sourceRouteIds.includes(gateway.id)) return false;
    return target?.kind === "recipient" && primaryRecipients.has(target.recipientId);
  });
}

const localSessionNames: Readonly<Partial<Record<AgentAdapterType, keyof FlowGateway>>> = {
  codex: "codexThreadName",
  copilotCli: "copilotThreadName",
  dsh: "dshSessionName",
  workbuddy: "workbuddySessionName",
  antigravity: "antigravityConversationName"
};

export function routeFlowAgent(gateway: FlowGateway): RouteFlowAgent | null {
  let target: ReturnType<typeof configuredRouteAgentTarget>;
  let paused = false;
  try {
    const normalized = normalizeRouteAgentTargets(gateway);
    // A configured Agent whose Route delivery is paused is still part of the wiring:
    // show it, dimmed, instead of pretending nothing was selected.
    target = configuredRouteAgentTarget(normalized, normalized.primaryAgentTarget);
    if (target) paused = !isRouteAgentTargetEnabled(normalized, target.id);
  } catch { // A malformed saved target is shown as "no Agent"; the Route page owns the repair.
    return null;
  }
  if (!target) return null;
  const remote = Boolean(target.binding);
  const localField = localSessionNames[target.provider];
  const localName = !remote && localField ? gateway[localField] : undefined;
  const sessionName = String(target.sessionName ?? (typeof localName === "string" ? localName : "")).trim();
  return { provider: target.provider, remote, sessionName, paused };
}

export function routeFlow(gateway: GatewayDefinition): RouteFlow {
  const disabledEndpoints = new Set(normalizeMessageAdapters(gateway.messageAdaptersDisabled ?? []));
  const endpoints: RouteFlowEndpoint[] = configuredEndpoints(gateway).map(type => ({
    type,
    paused: disabledEndpoints.has(type) || !messageAdapterPolicyFor(gateway, type).inputEnabled
  }));
  const automations = primaryAutomations(gateway);
  if (automations.length) endpoints.push({
    type: "automation",
    paused: automations.every(rule => rule.enabled === false
      || (rule.trigger.type === "schedule" && rule.trigger.schedule.enabled === false))
  });
  return {
    routeId: gateway.id,
    endpoints,
    inputsPaused: gateway.messageInputsDisabled === true || (gateway.messageAdapters ?? [gateway.messageAdapterType]).includes("disabled"),
    routeDisabled: gateway.enabled === false,
    agent: routeFlowAgent(gateway),
    ...(automations.length ? { automationNames: automations.map(rule => rule.name?.trim() || rule.id) } : {})
  };
}

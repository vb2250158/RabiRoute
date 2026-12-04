import { messageAdapterPolicyFor, normalizeMessageAdapters } from "@shared/gatewayConfigModel";
import {
  configuredRouteAgentTarget,
  isRouteAgentTargetEnabled,
  normalizeRouteAgentTargets
} from "@shared/routeAgentTargets";
import type { GatewayDefinition } from "../../../../../ribiwebgui/src/types";

/**
 * One Route drawn as a single line on its role card: message endpoints → primary Agent.
 *
 * Presentation only, derived from the saved Route definition. It never reads runtime
 * state: the role list deliberately shows configuration, not whether a process is up.
 */
export type RouteFlowEndpoint = Readonly<{ type: string; paused: boolean }>;
export type RouteFlowAgent = Readonly<{ provider: string; remote: boolean; sessionName: string; paused: boolean }>;
export type RouteFlow = Readonly<{
  routeId: string;
  endpoints: readonly RouteFlowEndpoint[];
  /** All inputs of this Route are switched off; the Route keeps its endpoints. */
  inputsPaused: boolean;
  agent: RouteFlowAgent | null;
}>;

type FlowGateway = Pick<GatewayDefinition,
  | "id" | "messageAdapters" | "messageAdapterType" | "messageAdaptersDisabled" | "messageAdapterPolicies" | "messageInputsDisabled"
  | "agentAdapters" | "remoteAgentTargets" | "disabledAgentTargets" | "agentInstanceBindings" | "primaryAgentTarget" | "primaryAgentAdapter"
  | "codexThreadName" | "copilotThreadName" | "dshSessionName" | "workbuddySessionName" | "antigravityConversationName">;

/** The role panel is the role's own desktop window, not an external message source. */
const internalEndpoints = new Set(["rolePanel", "disabled"]);

function endpointPaused(gateway: FlowGateway, type: string): boolean {
  if (gateway.messageAdaptersDisabled?.includes(type as never)) return true;
  return messageAdapterPolicyFor(gateway as GatewayDefinition, type as never).inputEnabled === false;
}

/**
 * Configured endpoints, including paused ones. `gatewayAdapterTypes` drops paused
 * endpoints because it answers "what is receiving now"; this line answers "what is wired".
 */
function configuredEndpoints(gateway: FlowGateway): string[] {
  const configured = Array.isArray(gateway.messageAdapters) ? gateway.messageAdapters : [gateway.messageAdapterType || "napcat"];
  return [...new Set(normalizeMessageAdapters(configured))].filter(type => !internalEndpoints.has(type));
}

const localSessionNames: Readonly<Record<string, keyof FlowGateway>> = {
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

export function routeFlow(gateway: FlowGateway): RouteFlow {
  return {
    routeId: gateway.id,
    endpoints: configuredEndpoints(gateway).map(type => ({ type, paused: endpointPaused(gateway, type) })),
    inputsPaused: gateway.messageInputsDisabled === true || gateway.messageAdapters?.includes("disabled") === true,
    agent: routeFlowAgent(gateway)
  };
}

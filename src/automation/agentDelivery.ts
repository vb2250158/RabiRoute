import { normalizeAgentDeliveryTarget, resolveAgentDeliveryExecutor, validateAgentDeliveryTarget, type AgentDeliveryTarget, type AgentRecipientDefinition, type AgentSessionDestination, type AgentDsBotDestination } from "../shared/agentDeliveryTarget.js";
import type { AgentInstanceBinding } from "../shared/agentInstance.js";
import { isRouteAgentTargetEnabled, localAgentTargetKey, type RouteAgentTargetsDefinition } from "../shared/routeAgentTargets.js";

type SessionDeliveryOwner =
  | { status: "disabled" | "unavailable" }
  | { status: "ready"; binding?: AgentInstanceBinding };

/** Match the saved session without probing a device or falling back to a primary Agent. */
export function resolveSessionDeliveryOwner(route: RouteAgentTargetsDefinition, target: AgentSessionDestination): SessionDeliveryOwner {
  const { agentTargetId, agentAdapter, instanceBinding } = target;
  if (!isRouteAgentTargetEnabled(route, agentTargetId)) return { status: "disabled" };
  const remote = route.remoteAgentTargets?.find(item => item.id === agentTargetId);
  if (remote && remote.provider !== agentAdapter) return { status: "unavailable" };
  // A normalized session may carry its own exact binding independently of the Route list.
  const binding = instanceBinding ?? remote;
  if (binding) return { status: "ready", binding };
  if (agentTargetId !== localAgentTargetKey(agentAdapter) || !route.agentAdapters?.includes(agentAdapter)) {
    return { status: "unavailable" };
  }
  return { status: "ready" };
}

export type AgentDeliveryHandlers<T> = {
  primary: () => Promise<T>;
  plan_secretary: () => Promise<T>;
  message_pool: () => Promise<T>;
  memory_consolidation: () => Promise<T>;
  ds_bot?: (target: AgentDsBotDestination) => Promise<T>;
  session: (target: AgentSessionDestination) => Promise<T>;
};

/** Rule selection has already happened. Execution cannot replace the selected recipient. */
export async function executeAgentDelivery<T>(
  value: AgentDeliveryTarget | undefined,
  recipients: readonly AgentRecipientDefinition[],
  handlers: AgentDeliveryHandlers<T>
): Promise<T> {
  if (value === undefined) throw new Error("Automation rule has no Agent delivery target; migrate or save its configuration.");
  const target = normalizeAgentDeliveryTarget(value);
  validateAgentDeliveryTarget(target);
  const executor = resolveAgentDeliveryExecutor(target, recipients);
  if (target.kind === "ds_bot") {
    if (!handlers.ds_bot) throw new Error("DSBot delivery is unavailable; the selected target was not replaced.");
    return handlers.ds_bot(structuredClone(target));
  }
  if (target.kind === "session") return handlers.session(structuredClone(target));
  if (executor === "session" || executor === "ds_bot") throw new Error("Recipient does not resolve to a managed Agent.");
  return handlers[executor]();
}

import type { GatewayDefinition, NotificationRuleDefinition } from "../shared/gatewayConfigModel.js";
import { notificationRuleMismatch } from "../shared/messageRuleMatch.js";
import { resolveSessionDeliveryOwner } from "../automation/agentDelivery.js";
import { resolvePrimaryAgentTarget } from "../shared/routeAgentTargets.js";
import { sanitizeRoleId } from "../shared/routeIdentity.js";
import { MEMORY_CONSOLIDATION_TRIGGER_ID } from "../routing/systemEventRules.js";
import { routeOwnsLocalPersona } from "./localPersonaOwner.js";

type BackgroundOwner = Pick<GatewayDefinition, "enabled" | "agentRoleId" | "agentRoleDeviceId">;
type MemoryOwner = BackgroundOwner & Pick<GatewayDefinition, "id" | "agentAdapters" | "remoteAgentTargets"
  | "agentInstanceBindings" | "primaryAgentAdapter" | "primaryAgentTarget" | "disabledAgentTargets" | "agentRecipients"
  | "notificationRules">;

/** Normalization has already resolved legacy IDs. Background work requires an actual local role. */
export function backgroundPersonaId(owner: BackgroundOwner): string | undefined {
  if (owner.enabled !== true || !routeOwnsLocalPersona(owner)) return undefined;
  return sanitizeRoleId(owner.agentRoleId) || undefined;
}

function hasDestination(owner: MemoryOwner, rule: NotificationRuleDefinition): boolean {
  const target = rule.agentTarget;
  if (!target) return false;
  if (target.kind === "session") {
    return Boolean(target.sessionId && target.sessionName && target.agentTargetId)
      && resolveSessionDeliveryOwner(owner, target).status === "ready";
  }
  if (target.kind === "ds_bot") return Boolean(target.agentTargetId && target.botId && target.botScopeId);
  return Boolean(owner.agentRecipients?.some(recipient => recipient.id === target.recipientId)
    && resolvePrimaryAgentTarget(owner));
}

/** Use the normalized deliver_agent projection. The Gateway still matches the final run text. */
export function memoryAutomationRuleId(owner: MemoryOwner): string | undefined {
  if (!backgroundPersonaId(owner)) return undefined;
  const triggerId = MEMORY_CONSOLIDATION_TRIGGER_ID;
  const rules = owner.notificationRules?.filter(rule =>
    rule.triggerIds?.includes(triggerId) && Boolean(sanitizeRoleId(rule.id))
    && !notificationRuleMismatch({ ...rule, regex: undefined }, {
      routeKind: "manual_trigger", triggerId, sourceRouteId: owner.id, text: "", variables: {}
    }) && hasDestination(owner, rule)) ?? [];
  // Retain an existing exact selection. A unique scoped or renamed rule can have a different ID.
  const exact = rules.filter(rule => rule.id === triggerId);
  if (exact.length) return exact.length === 1 ? triggerId : undefined;
  return rules.length === 1 ? rules[0]!.id : undefined;
}

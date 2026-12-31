import type { GatewayDefinition, PersonaAutomationRuleDefinition } from "../shared/gatewayConfigModel.js";
import { sanitizeRoleId } from "../shared/routeIdentity.js";
import { routeOwnsLocalPersona } from "./localPersonaOwner.js";

type EventGateway = Pick<GatewayDefinition, "id" | "enabled" | "agentRoleId" | "agentRoleDeviceId" | "routeProfiles" | "automationRules">;

/** Select explicit local owners only. Unbound message connections have no role to receive observations. */
export function localEventRoleIds(definition: EventGateway, routeKind?: string,
  accepts = (_rule: PersonaAutomationRuleDefinition) => true): string[] {
  if (definition.enabled === false || !routeOwnsLocalPersona(definition)) return [];
  const profiles = definition.routeProfiles?.length ? definition.routeProfiles : [definition];
  return profiles.flatMap(profile => {
    const roleId = sanitizeRoleId(profile.agentRoleId);
    if (!roleId || profile.enabled === false || !routeOwnsLocalPersona(profile)) return [];
    if (!routeKind) return [roleId];
    const rules = profile.automationRules ?? definition.automationRules ?? [];
    const subscribed = rules.some(rule => rule.enabled !== false && rule.trigger.type === "message"
      && rule.trigger.routeKinds?.includes(routeKind)
      && (!rule.sourceRouteIds?.length || rule.sourceRouteIds.includes(definition.id)) && accepts(rule));
    return subscribed ? [roleId] : [];
  });
}

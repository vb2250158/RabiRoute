import type { GatewayDefinition } from "./gatewayConfigModel.js";

/** A standalone account cannot establish ownership from a former role's projections. */
export function hasUnresolvedRoleProjection(
  definition: Pick<GatewayDefinition, "routeProfiles" | "roleNotificationRules">
): boolean {
  const profiles = definition.routeProfiles;
  return (profiles != null && (!Array.isArray(profiles)
    || profiles.some(profile => !profile || profile.agentRoleId || profile.agentRoleDeviceId)))
    || Object.keys(definition.roleNotificationRules ?? {}).length > 0;
}

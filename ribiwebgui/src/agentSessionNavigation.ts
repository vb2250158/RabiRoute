import type { RouteLocationNormalized } from "vue-router";
import { isWebPageRouteActive, webPageRenderer, type WebPageCatalogState } from "./pluginPages";

export const agentSessionRoute = "global.agent-sessions";
export const legacySessionRoute = "role.agent-sessions";

// A saved menu entry is a user preference. Keep the actual route id for all catalog checks.
export function sessionMenuKey(routeId: string): string {
  return routeId === agentSessionRoute ? legacySessionRoute : routeId;
}

/** Resolve a bookmark only when its page is unavailable. Never switch an already mounted editor. */
export function alternateAgentSessionLocation(
  to: Pick<RouteLocationNormalized, "path" | "query" | "hash">,
  catalog: WebPageCatalogState
) {
  const old = /^\/roles\/agent-sessions\/?$/i.test(to.path);
  // Role-scoped addresses require the original role lookup and access checks.
  if (!old && !/^\/agent-sessions\/?$/i.test(to.path)) return;
  const target = old ? agentSessionRoute : legacySessionRoute;
  if (!isWebPageRouteActive(catalog, target) || isWebPageRouteActive(catalog, old ? legacySessionRoute : agentSessionRoute)) return;
  // A pinned, role-only Persona must not turn a standalone URL into the last selected role.
  if (!old && webPageRenderer(legacySessionRoute).navigation?.scope === "role") return;
  return { path: old ? "/agent-sessions" : "/roles/agent-sessions", query: to.query, hash: to.hash };
}

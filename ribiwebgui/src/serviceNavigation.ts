import type { RouteLocationNormalized } from "vue-router";
import { alternateAgentSessionLocation, sessionMenuKey } from "./agentSessionNavigation";
import { isWebPageRouteActive, webPageRenderer, type WebPageCatalogState } from "./pluginPages";

export const messageAccountRoute = "global.message-accounts";
export const legacyMessageRoute = "role.message-history";
export const messageAccountPath = "/message-accounts";

export function serviceMenuKey(routeId: string): string {
  return routeId === messageAccountRoute ? legacyMessageRoute : sessionMenuKey(routeId);
}

export function alternateServiceLocation(
  to: Pick<RouteLocationNormalized, "path" | "query" | "hash"> & Partial<Pick<RouteLocationNormalized, "meta">>,
  catalog: WebPageCatalogState
) {
  const session = alternateAgentSessionLocation(to, catalog);
  if (session) return session;
  const old = /^\/(?:roles\/(?:[^/]+\/)?)?message-services\/?$/i.test(to.path);
  if (!old && !/^\/message-accounts\/?$/i.test(to.path)) return;
  const from = old ? legacyMessageRoute : messageAccountRoute;
  const target = old ? messageAccountRoute : legacyMessageRoute;
  const path = old ? messageAccountPath : "/message-services";
  if ((to.meta?.pluginRouteId && to.meta.pluginRouteId !== from)
    || isWebPageRouteActive(catalog, from) || !isWebPageRouteActive(catalog, target)
    || !webPageRenderer(target)?.paths.some(entry => entry.path === path)) return;
  // Only the account view is interchangeable. A role history belongs to its exact source.
  const { source: _source, ...query } = to.query;
  return { path, query, hash: to.hash };
}

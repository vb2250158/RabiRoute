import { resolveRegisteredWebPagePath, webPageRenderer, type WebPageRouteId } from "./pluginPages";

/** Preserve scoped bookmarks but keep new role list and chat links independent of the selected Route. */
export function resolveNavigationPath(routeId: WebPageRouteId, route: string, role: string): string {
  const list = routeId === "route.overview" && webPageRenderer(routeId)?.paths.some(entry => entry.path === "/overview");
  return resolveRegisteredWebPagePath(routeId, list ? "" : route, role);
}

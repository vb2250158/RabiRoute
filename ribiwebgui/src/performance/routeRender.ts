import type { RouteLocationNormalized, Router } from "vue-router";
import { webguiRouteRenderOperation } from "@shared/performanceOperations";
import { recordFrontendPerformanceOperation } from "./frontendPerformanceReporter";

// The router passes the same target to leave guards, beforeEach and currentRoute.
// Cancelled navigations do not retain their page or reset another page's timer.
const starts = new WeakMap<RouteLocationNormalized, number>();

export function startRouteRender(to: RouteLocationNormalized): void {
  if (!starts.has(to)) starts.set(to, performance.now());
}

/** Measure a mounted page through its first paint, not its API/data readiness. */
export function finishRouteRender(router: Router): void {
  const route = router.currentRoute.value;
  const start = starts.get(route);
  if (start === undefined) return;
  starts.delete(route);
  window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
    if (router.currentRoute.value !== route) return;
    recordFrontendPerformanceOperation(webguiRouteRenderOperation(route.path), performance.now() - start);
  }));
}

import { nextTick, type AsyncComponentLoader } from "vue";
import { createRouter, createWebHashHistory, type RouteRecordRaw } from "vue-router";
import RouteLoadErrorPage from "./components/RouteLoadErrorPage.vue";
import RouteLoadingPage from "./components/RouteLoadingPage.vue";
import PluginCatalogRecoveryPage from "./pages/PluginCatalogRecoveryPage.vue";
import { createImmediateRouteComponent } from "./immediateRouteComponent";
import { finishRouteRender, startRouteRender } from "./performance/routeRender";
import { createLazyRouteRecovery } from "./lazyRouteRecovery";
import { alternateServiceLocation } from "./serviceNavigation";
import { legacyMessageServiceLocation } from "./roleScopedNavigation";
import { pluginCatalogStore } from "./pluginCatalogStore";
import {
  isWebPageRouteActive,
  onTrustedWebPageRegistrationChange,
  setActiveTrustedWebPage,
  registeredWebPages,
  type TrustedWebPageRegistration,
  type WebPageRouteId
} from "./pluginPages";

export const lazyRouteRecovery = createLazyRouteRecovery();
export const PLUGIN_RECOVERY_ROUTE_NAME = "plugin-recovery";

function immediatePage(loader: AsyncComponentLoader) {
  return createImmediateRouteComponent(loader, RouteLoadingPage, {
    errorComponent: RouteLoadErrorPage,
    onLoadError: error => { lazyRouteRecovery.recover(error, router.currentRoute.value.fullPath); },
    onLoadSuccess: () => lazyRouteRecovery.markReady(),
    onPageMounted: () => finishRouteRender(router)
  });
}

function registeredPageRoutes(registration: TrustedWebPageRegistration): RouteRecordRaw[] {
  const component = immediatePage(registration.loader);
  return registration.paths.map((entry, index) => ({
    path: entry.path,
    name: `trusted-web-page:${registration.routeId}:${index}`,
    component,
    meta: {
      title: entry.title,
      pluginRouteId: registration.routeId,
      keepAlive: registration.routeId === "route.knowledge"
    }
  }));
}

export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: "/", redirect: "/home" },
    {
      path: "/home",
      name: "home",
      component: immediatePage(() => import("./workspace/HomePage.vue")),
      meta: { title: "首页" }
    },
    {
      path: "/plugins",
      name: "plugins",
      component: immediatePage(() => import("./pages/PluginsPage.vue")),
      meta: { title: "插件" }
    },
    {
      path: "/plugin-recovery",
      name: PLUGIN_RECOVERY_ROUTE_NAME,
      component: PluginCatalogRecoveryPage,
      meta: { title: "插件恢复" }
    },
    { path: "/models", redirect: { path: "/model-services", query: { tab: "speech" } } },
    // Bookmark compatibility only; remove after the legacy navigation migration ends.
    { path: "/lan-agents", redirect: to => ({ path: "/rabilink", query: { ...to.query, tab: "agents" } }) },
    {
      path: "/:pathMatch(.*)*",
      redirect: to => ({ name: PLUGIN_RECOVERY_ROUTE_NAME, query: { from: to.fullPath } })
    }
  ]
});

const trustedRouteDisposers = new Map<WebPageRouteId, readonly (() => void)[]>();

function mountTrustedWebPageRoutes(registration: TrustedWebPageRegistration): void {
  if (trustedRouteDisposers.has(registration.routeId)) {
    throw new Error(`Trusted Web page routes are already mounted: ${registration.routeId}`);
  }
  const disposers: Array<() => void> = [];
  try {
    for (const route of registeredPageRoutes(registration)) disposers.push(router.addRoute(route));
    trustedRouteDisposers.set(registration.routeId, Object.freeze(disposers));
  } catch (error) {
    for (const dispose of disposers.reverse()) dispose();
    throw error;
  }
}

function unmountTrustedWebPageRoutes(routeId: WebPageRouteId): void {
  const disposers = trustedRouteDisposers.get(routeId);
  if (!disposers) return;
  trustedRouteDisposers.delete(routeId);
  for (const dispose of disposers) dispose();
}

for (const registration of registeredWebPages()) mountTrustedWebPageRoutes(registration);

onTrustedWebPageRegistrationChange(change => {
  if (change.type === "registered") {
    mountTrustedWebPageRoutes(change.registration);
    const current = router.currentRoute.value;
    const requestedPath = typeof current.query.from === "string" ? current.query.from : "";
    if (current.name === PLUGIN_RECOVERY_ROUTE_NAME && requestedPath.startsWith("/") && !requestedPath.startsWith("/plugin-recovery")) {
      const requestedRoute = router.resolve(requestedPath);
      if (requestedRoute.meta.pluginRouteId === change.registration.routeId) void router.replace(requestedRoute.fullPath);
      else {
        const alternate = alternateServiceLocation(requestedRoute, pluginCatalogStore.pages.value);
        if (alternate && router.resolve(alternate).meta.pluginRouteId === change.registration.routeId) void router.replace(alternate);
      }
    }
    return;
  }
  const activeRouteId = router.currentRoute.value.meta.pluginRouteId;
  unmountTrustedWebPageRoutes(change.registration.routeId);
  if (activeRouteId === change.registration.routeId) {
    void router.replace({
      name: PLUGIN_RECOVERY_ROUTE_NAME,
      query: { from: router.currentRoute.value.fullPath }
    });
  }
});

router.beforeEach(startRouteRender);
router.afterEach(async (to, _from, failure) => {
  if (failure) return;
  // Let Vue unmount the previous page before its bundle can release resources.
  await nextTick();
  const current = router.currentRoute.value;
  if (to === current && to.name === PLUGIN_RECOVERY_ROUTE_NAME) finishRouteRender(router);
  setActiveTrustedWebPage(typeof current.meta.pluginRouteId === 'string' ? current.meta.pluginRouteId : '');
});

router.beforeEach((to) => {
  // Unregistered bookmarks arrive through the catch-all redirect on a cold load.
  const requested = to.name === PLUGIN_RECOVERY_ROUTE_NAME ? to.redirectedFrom : to;
  const alternate = requested && alternateServiceLocation(requested, pluginCatalogStore.pages.value);
  if (alternate) return alternate;
  const messageServices = legacyMessageServiceLocation(to);
  if (messageServices) return messageServices;
  if (to.path === "/rabilink" && to.query.tab === "computer") {
    return { path: "/device-link", query: to.query, hash: to.hash };
  }
  const routeId = typeof to.meta.pluginRouteId === "string" ? to.meta.pluginRouteId : "";
  if (!routeId || isWebPageRouteActive(pluginCatalogStore.pages.value, routeId)) return true;
  return {
    name: PLUGIN_RECOVERY_ROUTE_NAME,
    query: to.name === PLUGIN_RECOVERY_ROUTE_NAME ? {} : { from: to.fullPath }
  };
});

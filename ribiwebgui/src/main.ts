import "@mdi/font/css/materialdesignicons.css";
import "./fonts/mdi/mdi-subsets.css";
import "vuetify/styles";
import "./styles.css";
import "./themes/reading.css";
import { loadTimeoutSettings } from "./timeoutSettingsClient";
import { installCardSpotlight } from "./spotlight";
import { rrTip } from "./components/ui/tooltip";

import { createPinia } from "pinia";
import { createApp } from "vue";
import App from "./App.vue";
import { installDomLocalizer } from "./i18n/domLocalizer";
import { installManagerFetchPrefix } from "./managerApi";
import {
  installFrontendPerformanceReporter,
  recordFrontendPerformanceOperation
} from "./performance/frontendPerformanceReporter";
import { webguiRouteRenderOperation } from "@shared/performanceOperations";
import { lazyRouteRecovery, router } from "./router";
import { vuetify } from "./plugins/vuetify";
import { redirectLoopbackWebguiToLan } from "./webguiLanRedirect";
import { refreshWebPluginCatalog } from "./pluginModuleBootstrap";
import webRuntimeModules from "virtual:rabi-web-runtime";
import { installWebRuntime } from "./webRuntime";

installWebRuntime(webRuntimeModules);

let routeRenderStartedAt = performance.now();
router.beforeEach(() => {
  routeRenderStartedAt = performance.now();
});
router.afterEach((to) => {
  window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
    recordFrontendPerformanceOperation(
      webguiRouteRenderOperation(to.path),
      performance.now() - routeRenderStartedAt
    );
  }));
});
router.onError((error, target) => {
  lazyRouteRecovery.recover(error, target.fullPath);
});

async function bootstrap(): Promise<void> {
  installManagerFetchPrefix();
  void loadTimeoutSettings().catch(error => console.warn("Timeout settings unavailable; using defaults.", error));
  installFrontendPerformanceReporter();
  if (await redirectLoopbackWebguiToLan()) return;

  const app = createApp(App)
    .use(createPinia())
    .use(router)
    .use(vuetify)
    .directive("rr-tip", rrTip);

  await router.isReady();
  app.mount("#app");
  installCardSpotlight();

  installDomLocalizer();
  void refreshWebPluginCatalog();
}

void bootstrap();

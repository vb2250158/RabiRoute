import "@mdi/font/css/materialdesignicons.css";
import "./fonts/mdi/mdi-subsets.css";
import "vuetify/styles";
import "./styles.css";
import "./themes/reading.css";
import { loadTimeoutSettings } from "./timeoutSettingsClient";
import { installCardSpotlight } from "./spotlight";
import { rrTip } from "./components/ui/tooltip";

import { createPinia } from "pinia";
import { createApp, h, render, Transition } from "vue";
import App from "./App.vue";
import RrSkeleton from "./components/ui/RrSkeleton.vue";
import { translateText } from "./i18n/index";
import { installDomLocalizer } from "./i18n/domLocalizer";
import { installManagerFetchPrefix } from "./managerApi";
import { installFrontendPerformanceReporter } from "./performance/frontendPerformanceReporter";
import { lazyRouteRecovery, router } from "./router";
import { vuetify } from "./plugins/vuetify";
import { redirectLoopbackWebguiToLan } from "./webguiLanRedirect";
import { refreshWebPluginCatalog } from "./pluginModuleBootstrap";
import webRuntimeModules from "virtual:rabi-web-runtime";
import { installWebRuntime } from "./webRuntime";

installWebRuntime(webRuntimeModules);

router.onError((error, target) => {
  lazyRouteRecovery.recover(error, target.fullPath);
});

async function checkStartupRedirect(): Promise<boolean> {
  // Leave the original URL and credentials untouched until the LAN decision.
  // Only a slow check needs a placeholder. Fast and explicit local opens skip it.
  const root = document.getElementById("app");
  let shown = false;
  const timer = window.setTimeout(() => {
    if (!root) return;
    shown = true;
    render(h(Transition, { name: "rr-fade", appear: true }, () =>
      h("div", { class: "page-shell", "aria-busy": "true", "aria-label": translateText("正在加载") },
        [h(RrSkeleton, { variant: "page" })])), root);
  }, 180);
  try {
    return await redirectLoopbackWebguiToLan();
  } finally {
    window.clearTimeout(timer);
    if (shown && root) render(null, root);
  }
}

async function bootstrap(): Promise<void> {
  installManagerFetchPrefix();
  void loadTimeoutSettings().catch(error => console.warn("Timeout settings unavailable; using defaults.", error));
  installFrontendPerformanceReporter();
  if (await checkStartupRedirect()) return;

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

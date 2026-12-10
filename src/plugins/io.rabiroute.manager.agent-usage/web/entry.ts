import { registerContributionPages, type WebContributionApi } from "../../../../ribiwebgui/src/pluginWebContributionApi";
import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";

const path = "/agent-usage";

export function activate(api: WebTranslationModuleApi & {
  instanceIds: readonly string[];
  forInstance(instanceId: string): WebContributionApi;
}): () => void {
  const disposers = [api.registerTranslations(pluginTranslations)];
  for (const instanceId of api.instanceIds) {
    disposers.push(...registerContributionPages(api.forInstance(instanceId), [{
      routeId: "global.agent-usage",
      rendererId: "builtin.web-page.agent-usage.v1",
      loader: () => import("./pages/AgentUsagePage.vue"),
      paths: [{ path, title: "用量统计" }],
      navigation: { resolvePath: () => path, allowedSlots: ["utility"], allowedIcons: ["mdi-chart-box-outline"] }
    }]));
  }
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

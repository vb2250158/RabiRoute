import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import type { WebContributionApi } from "../../../../ribiwebgui/src/pluginWebContributionApi";
import { agentSessionTranslations } from "../../../../ribiwebgui/src/agentSessions/translations";

type ModuleApi = WebTranslationModuleApi & Readonly<{
  instanceIds: readonly string[];
  forInstance(instanceId: string): Pick<WebContributionApi, "registerPage">;
}>;

export function activate(api: ModuleApi): () => void {
  if (api.instanceIds.length !== 1) throw new Error("The Agent session page needs a single active instance.");
  const instance = api.forInstance(api.instanceIds[0]!);
  const translations = api.registerTranslations(agentSessionTranslations);
  try {
    const page = instance.registerPage({
      routeId: "global.agent-sessions", rendererId: "builtin.web-page.agent-directory.v1",
      loader: () => import("../../../../ribiwebgui/src/agentSessions/AgentSessionsPage.vue"),
      paths: [{ path: "/agent-sessions", title: "Agent 服务" }],
      navigation: { resolvePath: () => "/agent-sessions", allowedSlots: ["route-primary"], allowedIcons: ["mdi-forum-outline"] }
    });
    return () => {
      try { page(); } finally { translations(); }
    };
  } catch (error) {
    translations();
    throw error;
  }
}

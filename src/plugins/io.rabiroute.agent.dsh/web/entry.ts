import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "dsh", () => import("./agentAdapters/DshAgentCard.vue"), (route, options) => {
      const params = new URLSearchParams();
      if (options.offset != null) params.set("dshOffset", String(options.offset));
      if (options.limit != null) params.set("dshLimit", String(options.limit));
      if (route.dshBaseUrl?.trim()) params.set("dshBaseUrl", route.dshBaseUrl.trim());
      return params;
    }, { session: route => route.primaryAgentTarget === "local:dsh" && route.dshPrimaryBot
      ? { sessionId: "", sessionName: route.dshPrimaryBot.botName, workspace: "" }
      : { sessionId: String(route.dshSessionId || "").trim(), sessionName: String(route.dshSessionName || "").trim(), workspace: String(route.dshCwd || "").trim(), dshBaseUrl: String(route.dshBaseUrl || "").trim() || undefined } }, new URL("./assets/dsh.png", import.meta.url).href
  ));
  for (const instanceId of api.instanceIds) {
    disposers.push(api.forInstance(instanceId).registerSettingsRenderer({
      rendererId: "agent.dsh.connection.v1",
      placementId: "route.adapters.agent-connection-settings",
      allowedSlots: ["dsh"],
      contributionKind: "message-endpoint-settings",
      contributionSurface: "route.adapters",
      schemaId: "agent.dsh.route.v1",
      readCommandId: "agent.dsh.route.read",
      writeCommandId: "agent.dsh.route.write",
      loader: () => import("./components/DshConnectionPanel.vue")
    }));
  }
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

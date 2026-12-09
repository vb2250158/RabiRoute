import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "trae", () => import("./agentAdapters/TraeAgentCard.vue"), () => new URLSearchParams(), {
      warnings: (_route, scan) => {
        const warnings = [...(scan?.warnings ?? [])];
        if ((scan?.sessions?.length ?? 0) > 0) {
          warnings.push("TraeCode CLI 不提供可绑定的会话；这份扫描结果不应包含任何会话项。");
        }
        return [...new Set(warnings)];
      }
    }, new URL("./assets/trae.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

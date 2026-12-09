import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "cline", () => import("./agentAdapters/ClineAgentCard.vue"), () => new URLSearchParams(), {
      warnings: (_route, scan) => {
        const warnings = [...(scan?.warnings ?? [])];
        const capabilities = (scan as { cline?: { capabilities?: { canListSessions?: boolean } } } | undefined)?.cline?.capabilities;
        if (capabilities && capabilities.canListSessions === false && (scan?.sessions?.length ?? 0) > 0) {
          warnings.push("Cline CLI 不可用时不应出现任何会话项；这份扫描结果与能力声明不一致。");
        }
        return [...new Set(warnings)];
      }
    }, new URL("./assets/cline.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

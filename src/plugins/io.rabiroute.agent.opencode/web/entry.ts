import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";
import { opencodeRoute, opencodeScanParameters, sameClientPath } from "./opencodeRouteConfig";

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "opencode", () => import("./agentAdapters/OpencodeAgentCard.vue"),
    (route, options) => opencodeScanParameters(opencodeRoute(route), options),
    {
      warnings: (route, scan) => {
        const warnings = [...(scan?.warnings ?? [])];
        const bound = opencodeRoute(route);
        if (!bound?.opencodeThreadId) return [...new Set(warnings)];
        const selected = (scan?.sessions ?? []).find(session => session.id === bound.opencodeThreadId);
        if (selected?.projectPath && bound.opencodeCwd && !sameClientPath(selected.projectPath, bound.opencodeCwd)) {
          warnings.push(`已保存会话属于 ${selected.projectPath}，与当前工作目录不一致；投递会使用会话自己的目录。`);
        }
        return [...new Set(warnings)];
      }
    },
    new URL("./assets/opencode.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

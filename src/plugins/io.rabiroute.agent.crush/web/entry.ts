import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";
import { crushRoute, crushScanParameters, sameClientPath } from "./crushRouteConfig";

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "crush", () => import("./agentAdapters/CrushAgentCard.vue"),
    (route, options) => crushScanParameters(crushRoute(route), options),
    {
      warnings: (route, scan) => {
        const warnings = [...(scan?.warnings ?? [])];
        const bound = crushRoute(route);
        if (!bound?.crushSessionId) return [...new Set(warnings)];
        const selected = (scan?.sessions ?? []).find(session => session.id === bound.crushSessionId);
        if (selected?.projectPath && bound.crushCwd && !sameClientPath(selected.projectPath, bound.crushCwd)) {
          warnings.push(`已保存会话属于 ${selected.projectPath}，与当前工作目录不一致；投递会使用会话自己的项目目录。`);
        }
        return [...new Set(warnings)];
      }
    },
    new URL("./assets/crush.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

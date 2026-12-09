import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";
import { gooseRoute, gooseScanParameters, sameClientPath } from "./gooseRouteConfig";

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "goose", () => import("./agentAdapters/GooseAgentCard.vue"),
    (route, options) => gooseScanParameters(gooseRoute(route), options),
    {
      warnings: (route, scan) => {
        const warnings = [...(scan?.warnings ?? [])];
        const bound = gooseRoute(route);
        if (!bound?.gooseSessionId) return [...new Set(warnings)];
        const selected = (scan?.sessions ?? []).find(session => session.id === bound.gooseSessionId);
        if (selected?.projectPath && bound.gooseCwd && !sameClientPath(selected.projectPath, bound.gooseCwd)) {
          warnings.push(`已保存会话属于 ${selected.projectPath}，与当前工作目录不一致；续接时以会话自己的目录为准。`);
        }
        if (!selected) {
          warnings.push("已保存的会话不在本次扫描结果里；它可能被删除或尚未加载，请刷新扫描后确认。");
        }
        return [...new Set(warnings)];
      }
    },
    new URL("./assets/goose.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

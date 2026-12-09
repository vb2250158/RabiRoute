import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "windsurf", () => import("./agentAdapters/WindsurfAgentCard.vue"), () => new URLSearchParams(), {
      warnings: (_route, scan) => {
        const warnings = [...(scan?.warnings ?? [])];
        if ((scan?.sessions?.length ?? 0) > 0) {
          warnings.push("Windsurf 没有可编程的 Cascade 会话入口；这份扫描结果不应包含任何会话项。");
        }
        if (scan?.auth && "loggedIn" in scan.auth) {
          warnings.push("Windsurf 没有公开的本地登录状态查询接口；扫描结果不应声明登录状态。");
        }
        return [...new Set(warnings)];
      }
    }, new URL("./assets/windsurf.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

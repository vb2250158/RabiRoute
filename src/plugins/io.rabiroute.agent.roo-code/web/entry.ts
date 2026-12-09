import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "rooCode", () => import("./agentAdapters/RooCodeAgentCard.vue"), () => new URLSearchParams(), {
      warnings: (_route, scan) => {
        const warnings = [...(scan?.warnings ?? [])];
        const detail = (scan as { rooCode?: { capabilities?: { canListSessions?: boolean; canListAllSessions?: boolean } } } | undefined)?.rooCode;
        const capabilities = detail?.capabilities;
        if (capabilities && capabilities.canListSessions === false && (scan?.sessions?.length ?? 0) > 0) {
          warnings.push("Roo Code CLI 不可用时不应出现任何会话项；这份扫描结果与能力声明不一致。");
        }
        if (capabilities?.canListAllSessions === true) {
          warnings.push("Roo Code 没有全局会话列表：显示「全部会话」与官方 CLI 合同不符。");
        }
        return [...new Set(warnings)];
      }
    }, new URL("./assets/roo-code.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

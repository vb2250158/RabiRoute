import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

type KiroRouteFields = {
  kiroThreadName?: string;
  kiroCwd?: string;
  kiroSessionId?: string;
  kiroSessionName?: string;
};

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "kiro", () => import("./agentAdapters/KiroAgentCard.vue"), () => new URLSearchParams(), {
      warnings: (route, scan) => {
        const warnings = [...(scan?.warnings ?? [])];
        const fields = route as unknown as KiroRouteFields;
        const selected = (scan?.sessions ?? []).find(session => fields.kiroSessionId && session.id === fields.kiroSessionId);
        const normalize = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
        if (fields.kiroCwd && selected?.projectPath && normalize(selected.projectPath) !== normalize(fields.kiroCwd)) {
          warnings.push(`当前会话属于 ${selected.projectPath}，和工作目录不一致。`);
        }
        if (fields.kiroSessionId && !selected) {
          warnings.push("保存的 Kiro 会话 ID 不在本次扫描结果里：Kiro 按工作目录保存会话，请确认工作目录与会话 ID 属于同一目录。");
        }
        return [...new Set(warnings)];
      }
    }, new URL("./assets/kiro.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

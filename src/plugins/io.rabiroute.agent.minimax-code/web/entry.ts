import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";
import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { translations } from "./translations";

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(translations);
  const disposeRenderers = api.instanceIds.map(id => registerAgentAdapterRenderer(
    api.forInstance(id), "minimaxCode", () => import("./MiniMaxCodeCard.vue"), undefined, {
      warnings: (route, scan) => {
        const fields = route as unknown as Record<string, unknown>;
        const warnings = [...(scan?.warnings ?? [])];
        if (!fields.minimaxCodeSessionId) warnings.push("请选择一个已有的 MiniMax Code 会话。");
        if (!fields.minimaxCodeCwd) warnings.push("请选择会话工作目录。");
        return warnings;
      }
    }
  ));
  return () => {
    for (const dispose of disposeRenderers.reverse()) dispose();
    disposeTranslations();
  };
}

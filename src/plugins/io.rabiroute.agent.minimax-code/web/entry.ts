import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";
import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { translations } from "./translations";

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(translations);
  const disposeRenderers = api.instanceIds.map(id => registerAgentAdapterRenderer(
    api.forInstance(id), "minimaxCode", () => import("./MiniMaxCodeCard.vue"), undefined, {
      session: route => {
        const fields = route as unknown as Record<string, unknown>;
        return { sessionId: String(fields.minimaxCodeSessionId ?? ""), sessionName: String(fields.minimaxCodeSessionName ?? ""),
          workspace: String(fields.minimaxCodeCwd ?? "") };
      },
      warnings: route => {
        const fields = route as unknown as Record<string, unknown>;
        const warnings: string[] = [];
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

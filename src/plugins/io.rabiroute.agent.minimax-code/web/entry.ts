import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";
import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import MiniMaxCodeCard from "./MiniMaxCodeCard.vue";
import { translations } from "./translations";

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(translations);
  const disposeRenderers = api.instanceIds.map(id => registerAgentAdapterRenderer(
    api.forInstance(id), "minimaxCode", () => import("./MiniMaxCodeDiagnostics.vue"), undefined, {
      session: route => {
        const fields = route as unknown as Record<string, unknown>;
        return { sessionId: String(fields.minimaxCodeSessionId ?? ""), sessionName: String(fields.minimaxCodeSessionName ?? ""),
          workspace: String(fields.minimaxCodeCwd ?? "") };
      },
      warnings: (route, scan) => {
        const fields = route as unknown as Record<string, unknown>;
        const warnings = [...(scan?.warnings ?? [])];
        if (!fields.minimaxCodeSessionId) warnings.push("请选择一个已有的 MiniMax Code 会话。");
        if (!fields.minimaxCodeCwd) warnings.push("请选择会话工作目录。");
        return warnings;
      }
    }
  ));
  for (const id of api.instanceIds) {
    disposeRenderers.push(api.forInstance(id).registerSettingsRenderer({
      rendererId: "agent.minimaxCode.connection.v1",
      placementId: "route.adapters.agent-connection-settings",
      allowedSlots: ["minimaxCode"],
      contributionKind: "message-endpoint-settings",
      contributionSurface: "route.adapters",
      schemaId: "agent.minimaxCode.route.v1",
      readCommandId: "agent.minimaxCode.route.read",
      writeCommandId: "agent.minimaxCode.route.write",
      loader: async () => MiniMaxCodeCard
    }));
  }
  return () => {
    for (const dispose of disposeRenderers.reverse()) dispose();
    disposeTranslations();
  };
}

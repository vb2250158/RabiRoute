import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

/** Route fields this package owns; the shared gateway type catches up independently. */
type OpenClawRouteFields = Readonly<{
  openclawAgentId?: string;
  openclawSessionId?: string;
  openclawSessionName?: string;
}>;

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "openclaw", () => import("./agentAdapters/OpenClawAgentCard.vue"), (route, options) => {
      const fields = route as unknown as OpenClawRouteFields;
      const params = new URLSearchParams();
      if (options.offset != null) params.set("openclawOffset", String(options.offset));
      if (options.limit != null) params.set("openclawLimit", String(options.limit));
      if (fields.openclawAgentId) params.set("openclawAgentId", fields.openclawAgentId);
      return params;
    }, { warnings: (route, scan) => {
      const fields = route as unknown as OpenClawRouteFields;
      const warnings = [...(scan?.warnings ?? [])];
      const selected = scan?.sessions?.find(session => fields.openclawSessionId
        ? session.id === fields.openclawSessionId
        : session.name === fields.openclawSessionName);
      if (fields.openclawSessionId && !selected) {
        warnings.push("已保存的 OpenClaw 会话 ID 不在当前列表中：网关可能被重置或该会话已归档。请刷新后重新选择。");
      } else if (fields.openclawAgentId && selected?.ownerId && selected.ownerId !== fields.openclawAgentId) {
        warnings.push(`该会话属于 agent ${selected.ownerId}，与当前配置的 ${fields.openclawAgentId} 不一致。`);
      }
      return [...new Set(warnings)];
    } }, new URL("./assets/openclaw.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

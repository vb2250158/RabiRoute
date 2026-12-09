import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

type CursorRouteFields = {
  cursorThreadName?: string;
  cursorCwd?: string;
  cursorChatId?: string;
};

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "cursorCli", () => import("./agentAdapters/CursorCliAgentCard.vue"), () => {
      const params = new URLSearchParams();
      return params;
    }, { warnings: (route, scan) => {
      const warnings = [...(scan?.warnings ?? [])];
      const fields = route as unknown as CursorRouteFields;
      const selected = (scan?.sessions ?? []).find(session => fields.cursorChatId && session.id === fields.cursorChatId);
      const normalize = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
      if (fields.cursorCwd && selected?.projectPath && normalize(selected.projectPath) !== normalize(fields.cursorCwd)) {
        warnings.push(`当前会话属于 ${selected.projectPath}，和工作目录不一致。`);
      }
      return [...new Set(warnings)];
    } }, new URL("./assets/cursor.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

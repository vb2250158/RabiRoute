import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

const normalize = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "codebuddy", () => import("./agentAdapters/CodeBuddyAgentCard.vue"), (route, options) => {
      const params = new URLSearchParams();
      if (options.offset != null) params.set("codebuddyOffset", String(options.offset));
      if (options.limit != null) params.set("codebuddyLimit", String(options.limit));
      return params;
    }, {
      session: route => ({
        sessionId: String(route.codebuddySessionId || "").trim(),
        sessionName: String(route.codebuddySessionName || "").trim(),
        workspace: String(route.codebuddyCwd || "").trim()
      }),
      warnings: (route, scan) => {
        const warnings = [...(scan?.warnings ?? [])];
        const selected = scan?.sessions?.find(session => session.id === route.codebuddySessionId);
        if (selected?.projectPath && route.codebuddyCwd && normalize(selected.projectPath) !== normalize(route.codebuddyCwd)) {
          warnings.push(`当前会话属于 ${selected.projectPath}，和工作目录不一致；CodeBuddy 只能在同一项目目录内续接会话。`);
        }
        if (!route.codebuddySessionId && route.codebuddySessionName) {
          warnings.push("尚未绑定会话 ID：保存或首次投递时会按名称 + 工作目录绑定唯一最新会话，零匹配才新建。");
        }
        return [...new Set(warnings)];
      }
    }, new URL("./assets/codebuddy.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

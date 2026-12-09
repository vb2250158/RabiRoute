import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

type RouteLike = Readonly<Record<string, unknown>>;

function routeText(route: unknown, key: string): string {
  const record = route as RouteLike | undefined;
  const value = record?.[key];
  return typeof value === "string" ? value : "";
}

function normalizePath(value: string | undefined): string {
  return (value ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "openhands", () => import("./agentAdapters/OpenHandsAgentCard.vue"), () => new URLSearchParams(), {
      warnings: (route, scan) => {
        const warnings = [...(scan?.warnings ?? [])];
        const conversationId = routeText(route, "openhandsConversationId");
        const workspace = routeText(route, "openhandsWorkspace");
        const selected = scan?.sessions?.find(session => session.id === conversationId);
        if (!conversationId) {
          warnings.push("尚未绑定会话 ID：下一条消息会用 Rabi 生成的新会话 ID 首次投递，并把该 ID 写回状态供你保存。");
        } else if (!selected) {
          warnings.push("已绑定的会话 ID 不在本次扫描结果中；请重新扫描确认会话仍存在，或改用存在的会话。");
        } else if (workspace && selected.projectPath && normalizePath(selected.projectPath) !== normalizePath(workspace)) {
          warnings.push(`当前会话属于 ${selected.projectPath}，和工作目录不一致。`);
        }
        if (!workspace) warnings.push("未设置工作目录：绑定会话时不需要它，但首次新建会话必须要有。");
        return [...new Set(warnings)];
      }
    }, new URL("./assets/openhands.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

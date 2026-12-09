import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

type RouteLike = Readonly<Record<string, unknown>>;

function routeText(route: unknown, key: string): string {
  const record = route as RouteLike | undefined;
  const value = record?.[key];
  return typeof value === "string" ? value : "";
}

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "kimiCli", () => import("./agentAdapters/KimiCliAgentCard.vue"), () => new URLSearchParams(), {
      warnings: (route, scan) => {
        const warnings = [...(scan?.warnings ?? [])];
        const normalize = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
        const projectPath = routeText(route, "kimiCwd");
        const sessionId = routeText(route, "kimiSessionId");
        const selected = scan?.sessions?.find(session => session.id === sessionId);
        if (!sessionId) {
          warnings.push("尚未绑定会话 ID：下一条消息会新建一个 Kimi Code 会话，并把该 ID 写回状态供你保存。");
        } else if (!selected) {
          warnings.push("已绑定的会话 ID 不在本次扫描结果中：投递会直接失败而不是新建会话。请重新扫描确认，或清空会话绑定后保存。");
        } else if (selected.status === "archived") {
          warnings.push("已绑定的会话在 Kimi Code 里处于归档状态；投递可能被拒绝，请重新选择会话。");
        } else if (projectPath && selected.projectPath && normalize(selected.projectPath) !== normalize(projectPath)) {
          warnings.push(`当前会话属于 ${selected.projectPath}，和工作目录不一致；--session 会按会话自己的目录恢复。`);
        }
        if (!projectPath) {
          warnings.push("尚未设置工作目录：Kimi Code 的会话按工作目录分组，缺少目录会让续投无法核对目标。");
        }
        return [...new Set(warnings)];
      }
    }, new URL("./assets/kimi-cli.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

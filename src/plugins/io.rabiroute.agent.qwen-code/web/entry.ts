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
    api.forInstance(instanceId), "qwenCode", () => import("./agentAdapters/QwenCodeAgentCard.vue"), () => new URLSearchParams(), {
      warnings: (route, scan) => {
        const warnings = [...(scan?.warnings ?? [])];
        const normalize = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
        const projectPath = routeText(route, "qwenCwd");
        const sessionId = routeText(route, "qwenSessionId");
        const selected = scan?.sessions?.find(session => session.id === sessionId);
        if (!sessionId) {
          warnings.push("尚未绑定会话 ID：下一条消息会用 Rabi 生成的新 UUID 首次投递，并把该 ID 写回状态供你保存。");
        } else if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
          warnings.push("已绑定的会话 ID 不是合法 UUID：Qwen Code 的 --resume/--session-id 都只接受 UUID，投递会直接失败。请重新扫描并重新选择会话。");
        } else if (!selected) {
          warnings.push("已绑定的会话 ID 不在本次扫描结果中；请重新扫描确认会话仍存在（可能在 archive 里），或改用新的会话。");
        } else if (projectPath && selected.projectPath && normalize(selected.projectPath) !== normalize(projectPath)) {
          warnings.push(`当前会话属于 ${selected.projectPath}，和工作目录不一致。Qwen Code 按项目目录分组会话，--resume 会在错误目录里找不到它。`);
        }
        return [...new Set(warnings)];
      }
    }, new URL("./assets/qwen-code.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

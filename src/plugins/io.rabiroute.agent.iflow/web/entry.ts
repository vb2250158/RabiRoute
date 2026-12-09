import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

type RouteLike = Readonly<Record<string, unknown>>;

function routeText(route: unknown, key: string): string {
  const record = route as RouteLike | undefined;
  const value = record?.[key];
  return typeof value === "string" ? value : "";
}

/**
 * Mirrors `iflowProjectKey` from the runtime contract.
 *
 * The web bundle cannot import the runtime contract module because it reads the
 * file system, so the fold is duplicated here for the local consistency warning
 * only. Delivery always recomputes the key on the runtime side.
 */
function iflowProjectKey(projectPath: string): string {
  const normalized = projectPath.trim().replace(/\\/g, "/");
  if (!normalized) return "";
  let key = normalized
    .replace(/^\//, "")
    .replace(/\//g, "-")
    .replace(/:/g, "-")
    .replace(/\s+/g, "-")
    .replace(/[^\w\-_.]/g, "-");
  if (!key.startsWith("-")) key = `-${key}`;
  return key.replace(/-+/g, "-") || "-unnamed-project";
}

type IflowScanView = {
  warnings?: string[];
  sessions?: Array<{ id?: string; name?: string; projectId?: string; projectKey?: string }>;
  projects?: Array<{ projectKey?: string; pathKnown?: boolean }>;
};

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "iflow", () => import("./agentAdapters/IFlowAgentCard.vue"), () => new URLSearchParams(), {
      warnings: (route, scan) => {
        const view = scan as IflowScanView | undefined;
        const warnings = [...(view?.warnings ?? [])];
        const sessionId = routeText(route, "iflowSessionId");
        const resumeArgs = routeText(route, "iflowResumeArgs").trim();
        const cwd = routeText(route, "iflowCwd");
        const sessions = view?.sessions ?? [];
        const bound = sessionId ? sessions.find(session => session.id === sessionId) : undefined;

        if (!sessionId) {
          warnings.push("尚未绑定会话：下一条消息会在所选工作目录下新开一个 iFlow 会话，不会续接已有历史。");
        } else if (!resumeArgs) {
          warnings.push("已绑定会话但未配置会话续接参数：投递会直接失败并给出下一步，不会改用新会话。");
        }
        if (sessionId && !bound && sessions.length > 0) {
          warnings.push("已绑定的会话 ID 不在本次扫描结果中；重新扫描确认会话仍存在，或改选已有会话。");
        }
        const boundKey = bound?.projectId ?? bound?.projectKey ?? "";
        const cwdKey = cwd ? iflowProjectKey(cwd) : "";
        if (boundKey && cwdKey && boundKey !== cwdKey) {
          warnings.push(`当前会话属于 iFlow 项目键 ${boundKey}，与工作目录计算出的项目键 ${cwdKey} 不一致，投递会被判为会话不存在。`);
        }
        return [...new Set(warnings)];
      }
    }, new URL("./assets/iflow.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

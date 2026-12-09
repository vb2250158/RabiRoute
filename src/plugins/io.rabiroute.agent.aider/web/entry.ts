import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

type RouteLike = Readonly<Record<string, unknown>>;

function routeText(route: unknown, key: string): string {
  const record = route as RouteLike | undefined;
  const value = record?.[key];
  return typeof value === "string" ? value : "";
}

function normalizePath(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "aider", () => import("./agentAdapters/AiderAgentCard.vue"), () => new URLSearchParams(), {
      warnings: (route, scan) => {
        const warnings = [...(scan?.warnings ?? [])];
        // Aider has no session surface. A scan that reports one means a contract
        // regression; say so instead of rendering a picker that cannot bind.
        if ((scan?.sessions?.length ?? 0) > 0) {
          warnings.push("Aider 没有可绑定的会话；这份扫描结果不应包含任何会话项，请报告该异常。");
        }
        const projectPath = routeText(route, "aiderCwd");
        if (!projectPath.trim()) {
          warnings.push("尚未选择工作目录：aider 在当前目录执行，Route 未填写时会退回 Manager 的默认工作目录，建议显式选择项目目录。");
        } else {
          const target = normalizePath(projectPath);
          const known = (scan?.projects ?? []).some(project => normalizePath(project.path) === target);
          if (!known) {
            warnings.push(`工作目录 ${projectPath} 不在本次扫描的项目列表中；请重新扫描确认该目录存在。`);
          }
        }
        const model = routeText(route, "aiderModel").trim();
        if (!model) {
          warnings.push("Route 未指定模型：会退回 AIDER_MODEL 或 .aider.conf.yml 的 model；两者都没有时投递会在启动前失败（避免 aider 进入交互式 OAuth）。");
        }
        return [...new Set(warnings)];
      }
    }, new URL("./assets/aider.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

type RouteLike = Readonly<Record<string, unknown>>;

function routeText(route: unknown, key: string): string {
  const record = route as RouteLike | undefined;
  const value = record?.[key];
  return typeof value === "string" ? value : "";
}

function normalizeThreadId(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const fromUrl = /ampcode\.com\/threads\/(T-[A-Za-z0-9._-]+)/i.exec(trimmed);
  return (fromUrl?.[1] ?? trimmed);
}

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "amp", () => import("./agentAdapters/AmpAgentCard.vue"), () => new URLSearchParams(), {
      warnings: (route, scan) => {
        const warnings = [...(scan?.warnings ?? [])];
        const normalize = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
        const projectPath = routeText(route, "ampCwd");
        const threadId = normalizeThreadId(routeText(route, "ampThreadId"));
        const selected = scan?.sessions?.find(session => session.id === threadId);
        if (threadId && !/^T-[A-Za-z0-9][A-Za-z0-9._-]*$/.test(threadId)) {
          warnings.push("绑定的线程 ID 不是 T-… 形式：Amp 线程 ID 以 T- 开头，可直接粘贴 ampcode.com/threads/… 链接。");
        } else if (!threadId) {
          warnings.push("尚未绑定线程 ID：下一条消息会用 `amp threads new` 新建一个 Amp 线程并记录，之后可在卡片里回填保存。");
        } else if (!selected) {
          warnings.push("已绑定的线程不在本次扫描结果中：Amp 云端线程没有本地可读清单，请确认该线程仍然存在，或重新粘贴链接。");
        } else if (projectPath && selected.projectPath && normalize(selected.projectPath) !== normalize(projectPath)) {
          warnings.push(`该线程上次投递的工作目录是 ${selected.projectPath}，和当前工作目录不一致。`);
        }
        return [...new Set(warnings)];
      }
    }, new URL("./assets/amp.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "zed", () => import("./agentAdapters/ZedAgentCard.vue"), () => new URLSearchParams(), {
      warnings: (_route, scan) => {
        const warnings = [...(scan?.warnings ?? [])];
        if ((scan?.sessions?.length ?? 0) > 0) {
          warnings.push("Zed 是 ACP 客户端，Agent Panel 线程无法从外部寻址；这份扫描结果不应包含任何会话项。");
        }
        if (scan?.auth && "loggedIn" in scan.auth) {
          warnings.push("Zed 没有公开的本地登录状态查询接口；扫描结果不应声明登录状态。");
        }
        const capabilities = (scan as { zed?: { capabilities?: { acceptsExternalInjection?: boolean; acpRole?: string } } } | undefined)?.zed?.capabilities;
        if (capabilities?.acceptsExternalInjection === true) {
          warnings.push("Zed 没有任何可编程的 prompt 入口；能力声明不应声称可被外部注入。");
        }
        if (capabilities && capabilities.acpRole !== "client") {
          warnings.push("ACP 角色应为 client（Zed 启动 Agent 子进程）；声明与实际不符时请重新扫描。");
        }
        return [...new Set(warnings)];
      }
    }, new URL("./assets/zed.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "kiloCode", () => import("./agentAdapters/KiloCodeAgentCard.vue"), () => new URLSearchParams(), {
      warnings: (_route, scan) => {
        const warnings = [...(scan?.warnings ?? [])];
        const kilo = (scan as {
          kilo?: {
            capabilities?: { canListSessions?: boolean; canDeliver?: boolean };
            sessions?: { attempted?: boolean; ok?: boolean };
          };
        } | undefined)?.kilo;
        const capabilities = kilo?.capabilities;
        // A scan that claims the CLI cannot list sessions while still handing back
        // real session rows contradicts its own capability declaration.
        if (capabilities && capabilities.canListSessions === false && (scan?.sessions?.length ?? 0) > 0) {
          warnings.push("Kilo Code CLI 不可用时不应出现任何会话项；这份扫描结果与能力声明不一致。");
        }
        // Installed but unreadable: the dropdown must not read as "no sessions".
        if (capabilities?.canDeliver === true && kilo?.sessions?.attempted === true && kilo.sessions.ok === false) {
          warnings.push("已安装 Kilo Code CLI 但这次没有读到会话列表：下拉为空只代表读取失败，不代表没有会话。");
        }
        return [...new Set(warnings)];
      }
    }, new URL("./assets/kilo-code.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

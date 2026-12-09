import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

/** Route fields this package owns; the shared Gateway type is extended in the package release. */
type QoderRouteFields = {
  qoderVariant?: string;
  qoderHome?: string;
  qoderCliBin?: string;
  qoderCwd?: string;
  qoderSessionId?: string;
  qoderSessionName?: string;
};

type QoderScanSessionView = {
  id?: string;
  name?: string;
  projectPath?: string;
  variant?: string;
};

type QoderScanView = {
  warnings?: string[];
  sessions?: QoderScanSessionView[];
  variants?: Array<{ variant?: string; label?: string; loggedIn?: boolean; cliPath?: string }>;
};

function normalizeComparablePath(value: string | undefined): string {
  return (value ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "qoder", () => import("./agentAdapters/QoderAgentCard.vue"), (route, options) => {
      const params = new URLSearchParams();
      const fields = route as unknown as QoderRouteFields;
      if (fields.qoderVariant) params.set("variant", fields.qoderVariant);
      if (fields.qoderHome) params.set("home", fields.qoderHome);
      if (fields.qoderCliBin) params.set("cliBin", fields.qoderCliBin);
      if (options.limit != null) params.set("limit", String(options.limit));
      return params;
    }, { warnings: (route, scan) => {
      const warnings = [...(((scan as QoderScanView | undefined)?.warnings) ?? [])];
      const fields = route as unknown as QoderRouteFields;
      const sessions = (scan as QoderScanView | undefined)?.sessions ?? [];
      const bound = fields.qoderSessionId
        ? sessions.find(session => session.id === fields.qoderSessionId)
        : sessions.find(session => session.name === fields.qoderSessionName);
      if (bound?.variant && fields.qoderVariant && fields.qoderVariant !== "auto" && bound.variant !== fields.qoderVariant) {
        warnings.push(`当前会话来自${bound.variant === "cn" ? "国内版" : "国际版"}，与所选发行版不一致。`);
      }
      const sessionProject = normalizeComparablePath(bound?.projectPath);
      const configuredProject = normalizeComparablePath(fields.qoderCwd);
      if (sessionProject && configuredProject && sessionProject !== configuredProject) {
        warnings.push(`当前会话属于 ${bound?.projectPath}，和工作目录不一致。`);
      }
      return [...new Set(warnings)];
    } }, new URL("./assets/qoder.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";
import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

type ClaudeRouteFields = {
  claudeSessionId?: string;
  claudeCwd?: string;
  claudeSessionName?: string;
};

function routeFields(route: unknown): ClaudeRouteFields {
  return (route ?? {}) as ClaudeRouteFields;
}

function normalize(value?: string): string {
  return (value || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "claudeCode", () => import("./agentAdapters/ClaudeCodeAgentCard.vue"),
    (route, options) => {
      const params = new URLSearchParams();
      // One scan page is enough for the picker; the card never asks the Manager per keystroke.
      if (!options.append) params.set("claudeLimit", "200");
      return params;
    },
    {
      warnings: (route, scan) => {
        const warnings = [...(scan?.warnings ?? [])];
        const fields = routeFields(route);
        const bound = fields.claudeSessionId || "";
        if (bound) {
          const matched = scan?.sessions?.find(session => session.id === bound);
          if (matched?.projectPath && fields.claudeCwd
            && normalize(matched.projectPath) !== normalize(fields.claudeCwd)) {
            warnings.push(`绑定的会话属于 ${matched.projectPath}，和当前项目目录不一致。`);
          }
        }
        return [...new Set(warnings)];
      }
    },
    new URL("./assets/claude-code.svg", import.meta.url).href
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

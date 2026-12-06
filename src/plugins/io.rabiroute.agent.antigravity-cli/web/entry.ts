import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";
import type { WebTranslationModuleApi } from "../../../../ribiwebgui/src/i18n/translationRegistry";
import { pluginTranslations } from "./translations";

export function activate(api: AgentWebModuleApi & WebTranslationModuleApi): () => void {
  const disposeTranslations = api.registerTranslations(pluginTranslations);
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "antigravityCli", () => import("./AntigravityCliCard.vue"), undefined, {
      session: route => {
        const fields = route as unknown as Record<string, string | undefined>;
        return { sessionId: fields.antigravityCliSessionId || "", sessionName: fields.antigravityCliSessionName || "", workspace: fields.antigravityCliCwd || "" };
      }
    }
  ));
  disposers.unshift(disposeTranslations);
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

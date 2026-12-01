import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

export function activate(api: AgentWebModuleApi): () => void {
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "antigravityCli", () => import("./AntigravityCliCard.vue"), undefined, {
      session: route => {
        const fields = route as unknown as Record<string, string | undefined>;
        return { sessionId: fields.antigravityCliSessionId || "", sessionName: fields.antigravityCliSessionName || "", workspace: fields.antigravityCliCwd || "" };
      }
    }
  ));
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

import { registerAgentAdapterRenderer, type AgentWebModuleApi } from "../../../../ribiwebgui/src/agentAdapters/registerAgentAdapterRenderer";

export function activate(api: AgentWebModuleApi): () => void {
  const disposers = api.instanceIds.map(instanceId => registerAgentAdapterRenderer(
    api.forInstance(instanceId), "doubaoCli", () => import("./DoubaoCliCard.vue"), undefined, {
      session: route => {
        const fields = route as unknown as Record<string, string | undefined>;
        return {
          sessionId: fields.doubaoCliSessionId || "",
          sessionName: fields.doubaoCliSessionName || "",
          workspace: fields.doubaoCliCwd || ""
        };
      }
    }
  ));
  return () => { for (const dispose of disposers.reverse()) dispose(); };
}

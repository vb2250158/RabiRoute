import { notifyInstanceAgent } from "@rabiroute/host-api/agentAdapters/lanAgentAdapter";
import { renderRabiDelivery } from "@rabiroute/host-api/shared/rabiMessage";
import type { AgentDeliveryOptions } from "@rabiroute/host-api/agentAdapters/contracts";
import type { AgentInstanceBinding } from "@rabiroute/host-api/shared/agentInstance";
import type { RabiDeliveryEnvelope } from "@rabiroute/host-api/shared/rabiMessage";
import { handoffToZed } from "../../zedHandoff.js";

/**
 * The only real message path for this adapter.
 *
 * Zed is the ACP client: it spawns agent sub-processes and owns every Agent Panel
 * thread, so an admitted delivery becomes a manual handoff — prompt file, clipboard,
 * editor. `options.threadId` is not consumed because this adapter never binds an Agent
 * Panel thread; only the workspace is passed on.
 */
export function createAgentOperations() {
  return {
    operations: {
      async deliver({ envelope, options, binding }: {
        envelope: RabiDeliveryEnvelope;
        options?: AgentDeliveryOptions;
        binding?: AgentInstanceBinding;
      }) {
        if (binding) {
          await notifyInstanceAgent("zed", binding, envelope, options);
          return;
        }
        await handoffToZed(renderRabiDelivery(envelope), {
          ...(options?.workspace ? { workspace: options.workspace } : {})
        });
      }
    }
  };
}

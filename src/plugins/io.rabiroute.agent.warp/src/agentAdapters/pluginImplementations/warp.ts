import { notifyInstanceAgent } from "@rabiroute/host-api/agentAdapters/lanAgentAdapter";
import { renderRabiDelivery } from "@rabiroute/host-api/shared/rabiMessage";
import type { AgentDeliveryOptions } from "@rabiroute/host-api/agentAdapters/contracts";
import type { AgentInstanceBinding } from "@rabiroute/host-api/shared/agentInstance";
import type { RabiDeliveryEnvelope } from "@rabiroute/host-api/shared/rabiMessage";
import { handoffToWarp } from "../../warpHandoff.js";

/**
 * The only real message path for this adapter.
 *
 * Warp exposes no programmable agent entry, so an admitted delivery becomes a manual
 * handoff: prompt file, clipboard, Warp window. `options.threadId` is not consumed because
 * this adapter never binds a Warp conversation; only the workspace is passed on.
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
          await notifyInstanceAgent("warp", binding, envelope, options);
          return;
        }
        await handoffToWarp(renderRabiDelivery(envelope), {
          ...(options?.workspace ? { workspace: options.workspace } : {})
        });
      }
    }
  };
}

import { notifyInstanceAgent } from "@rabiroute/host-api/agentAdapters/lanAgentAdapter";
import { renderRabiDelivery } from "@rabiroute/host-api/shared/rabiMessage";
import type { AgentDeliveryOptions } from "@rabiroute/host-api/agentAdapters/contracts";
import type { AgentInstanceBinding } from "@rabiroute/host-api/shared/agentInstance";
import type { RabiDeliveryEnvelope } from "@rabiroute/host-api/shared/rabiMessage";
import { handoffToWindsurf } from "../../windsurfHandoff.js";

/**
 * The only real message path for this adapter.
 *
 * Windsurf exposes no programmable Cascade entry, so an admitted delivery becomes a
 * manual handoff: prompt file, clipboard, editor. `options.threadId` is not consumed
 * because this adapter never binds a Cascade session; only the workspace is passed on.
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
          await notifyInstanceAgent("windsurf", binding, envelope, options);
          return;
        }
        await handoffToWindsurf(renderRabiDelivery(envelope), {
          ...(options?.workspace ? { workspace: options.workspace } : {})
        });
      }
    }
  };
}

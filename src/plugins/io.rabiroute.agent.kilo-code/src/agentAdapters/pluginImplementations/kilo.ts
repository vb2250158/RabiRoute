import { deliverKiloMessage } from "../../kiloDelivery.js";
import { notifyInstanceAgent } from "@rabiroute/host-api/agentAdapters/lanAgentAdapter";
import { renderRabiDelivery } from "@rabiroute/host-api/shared/rabiMessage";
import type { AgentDeliveryOptions } from "@rabiroute/host-api/agentAdapters/contracts";
import type { AgentInstanceBinding } from "@rabiroute/host-api/shared/agentInstance";
import type { RabiDeliveryEnvelope } from "@rabiroute/host-api/shared/rabiMessage";

/**
 * The single real message path: one `kilo run --format json` child process per
 * delivery, continuing the saved session through `--session` when the Route has
 * one. There is no second runtime, no IDE handoff and no automatic fallback
 * (`kilo serve`, `kilo acp`, Cline and Roo Code are all explicitly not used).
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
          await notifyInstanceAgent("kiloCode", binding, envelope, options);
          return;
        }
        await deliverKiloMessage(renderRabiDelivery(envelope), {
          request: {
            ...(options?.threadId?.trim() ? { sessionId: options.threadId.trim() } : {}),
            ...(options?.workspace?.trim() ? { workspace: options.workspace.trim() } : {})
          }
        });
      }
    }
  };
}

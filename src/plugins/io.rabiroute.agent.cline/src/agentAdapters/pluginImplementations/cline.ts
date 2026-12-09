import { deliverClineMessage } from "../../clineDelivery.js";
import { notifyInstanceAgent } from "@rabiroute/host-api/agentAdapters/lanAgentAdapter";
import { renderRabiDelivery } from "@rabiroute/host-api/shared/rabiMessage";
import type { AgentDeliveryOptions } from "@rabiroute/host-api/agentAdapters/contracts";
import type { AgentInstanceBinding } from "@rabiroute/host-api/shared/agentInstance";
import type { RabiDeliveryEnvelope } from "@rabiroute/host-api/shared/rabiMessage";

/**
 * The single real message path: one `cline` child process per delivery, targeting a
 * saved session through `--id` when the Route has one. There is no second runtime,
 * no IDE handoff and no automatic fallback (Roo Code / Kilo Code included).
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
          await notifyInstanceAgent("cline", binding, envelope, options);
          return;
        }
        await deliverClineMessage(renderRabiDelivery(envelope));
      }
    }
  };
}

import { deliverRooCodeMessage } from "../../rooCodeDelivery.js";
import { notifyInstanceAgent } from "@rabiroute/host-api/agentAdapters/lanAgentAdapter";
import { renderRabiDelivery } from "@rabiroute/host-api/shared/rabiMessage";
import type { AgentDeliveryOptions } from "@rabiroute/host-api/agentAdapters/contracts";
import type { AgentInstanceBinding } from "@rabiroute/host-api/shared/agentInstance";
import type { RabiDeliveryEnvelope } from "@rabiroute/host-api/shared/rabiMessage";

/**
 * The single real message path: one `roo` child process per delivery, targeting a saved
 * task through `--session-id` (stdin-stream transport) when the Route has one.
 *
 * There is no second runtime, no IDE handoff and no automatic fallback: the editor
 * extension stays a view entry, and the CLI is asked to continue the task itself.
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
          await notifyInstanceAgent("rooCode", binding, envelope, options);
          return;
        }
        await deliverRooCodeMessage(renderRabiDelivery(envelope), { sessionId: options?.threadId, workspace: options?.workspace });
      }
    }
  };
}

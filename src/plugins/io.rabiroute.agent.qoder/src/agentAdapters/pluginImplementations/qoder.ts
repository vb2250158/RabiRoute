import { notifyQoderCli } from "../../qoderCli.js";
import { notifyInstanceAgent } from "@rabiroute/host-api/agentAdapters/lanAgentAdapter";
import { renderRabiDelivery } from "@rabiroute/host-api/shared/rabiMessage";
import type { AgentDeliveryOptions } from "@rabiroute/host-api/agentAdapters/contracts";
import type { AgentInstanceBinding } from "@rabiroute/host-api/shared/agentInstance";
import type { RabiDeliveryEnvelope } from "@rabiroute/host-api/shared/rabiMessage";

/**
 * One real message path for this adapter: the local Qoder CLI owned by this
 * Gateway. A remote instance binding is forwarded to its own device bridge,
 * which runs the same CLI contract on that machine.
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
          await notifyInstanceAgent("qoder", binding, envelope, options);
          return;
        }
        await notifyQoderCli(renderRabiDelivery(envelope), { sessionId: options?.threadId, workspace: options?.workspace });
      }
    }
  };
}

import { notifyIflowCli } from "../../iflowCli.js";
import { notifyInstanceAgent } from "@rabiroute/host-api/agentAdapters/lanAgentAdapter";
import { renderRabiDelivery } from "@rabiroute/host-api/shared/rabiMessage";
import type { AgentDeliveryOptions } from "@rabiroute/host-api/agentAdapters/contracts";
import type { AgentInstanceBinding } from "@rabiroute/host-api/shared/agentInstance";
import type { RabiDeliveryEnvelope } from "@rabiroute/host-api/shared/rabiMessage";

/**
 * One delivery path: the local iFlow CLI process started by this Gateway.
 *
 * A remote instance binding is the same adapter contract on another machine and
 * is delegated to that instance owner; it is not a fallback for a local failure.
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
          await notifyInstanceAgent("iflow", binding, envelope, options);
          return;
        }
        await notifyIflowCli(renderRabiDelivery(envelope));
      }
    }
  };
}

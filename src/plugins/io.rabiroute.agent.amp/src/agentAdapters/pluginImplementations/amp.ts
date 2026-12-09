import { notifyAmpThread } from "../../ampCli.js";
import { notifyInstanceAgent } from "@rabiroute/host-api/agentAdapters/lanAgentAdapter";
import { renderRabiDelivery } from "@rabiroute/host-api/shared/rabiMessage";
import type { AgentDeliveryOptions } from "@rabiroute/host-api/agentAdapters/contracts";
import type { AgentInstanceBinding } from "@rabiroute/host-api/shared/agentInstance";
import type { RabiDeliveryEnvelope } from "@rabiroute/host-api/shared/rabiMessage";

/**
 * The single real message execution path for this adapter.
 *
 * A delegated LAN instance keeps its own owner; every other delivery runs one
 * `amp threads continue <T-id> --execute` child in this Route's process tree.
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
          await notifyInstanceAgent("amp", binding, envelope, options);
          return;
        }
        await notifyAmpThread(renderRabiDelivery(envelope));
      }
    }
  };
}

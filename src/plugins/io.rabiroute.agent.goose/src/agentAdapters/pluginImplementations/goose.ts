import { deliverGoose, gooseDeliveryConfiguration } from "../../gooseCli.js";
import { notifyInstanceAgent } from "@rabiroute/host-api/agentAdapters/lanAgentAdapter";
import { renderRabiDelivery } from "@rabiroute/host-api/shared/rabiMessage";
import type { AgentDeliveryOptions } from "@rabiroute/host-api/agentAdapters/contracts";
import type { AgentInstanceBinding } from "@rabiroute/host-api/shared/agentInstance";
import type { RabiDeliveryEnvelope } from "@rabiroute/host-api/shared/rabiMessage";

/**
 * Every local message enters the goose CLI for the bound session; there is no
 * second runtime and no fallback transport.
 *
 * A remote instance binding keeps its own owner and is delivered through the
 * existing LAN bridge instead of a local process.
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
          await notifyInstanceAgent("goose", binding, envelope, options);
          return;
        }
        const configuration = gooseDeliveryConfiguration();
        await deliverGoose({
          ...configuration,
          message: renderRabiDelivery(envelope),
          sessionId: options?.threadId?.trim() || configuration.sessionId,
          directory: options?.workspace?.trim() || configuration.directory
        });
      }
    }
  };
}

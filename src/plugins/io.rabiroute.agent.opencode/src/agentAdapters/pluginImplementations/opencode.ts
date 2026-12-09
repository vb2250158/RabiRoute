import { deliverOpencode, opencodeConfigurationFromEnvironment } from "../../opencodeCli.js";
import { notifyInstanceAgent } from "@rabiroute/host-api/agentAdapters/lanAgentAdapter";
import { renderRabiDelivery } from "@rabiroute/host-api/shared/rabiMessage";
import type { AgentDeliveryOptions } from "@rabiroute/host-api/agentAdapters/contracts";
import type { AgentInstanceBinding } from "@rabiroute/host-api/shared/agentInstance";
import type { RabiDeliveryEnvelope } from "@rabiroute/host-api/shared/rabiMessage";

/** Every local message enters the opencode CLI for the bound session; there is no second runtime. */
export function createAgentOperations() {
  return {
    operations: {
      async deliver({ envelope, options, binding }: {
        envelope: RabiDeliveryEnvelope;
        options?: AgentDeliveryOptions;
        binding?: AgentInstanceBinding;
      }) {
        if (binding) {
          await notifyInstanceAgent("opencode", binding, envelope, options);
          return;
        }
        const configuration = opencodeConfigurationFromEnvironment();
        await deliverOpencode({
          ...configuration,
          message: renderRabiDelivery(envelope),
          sessionId: options?.threadId?.trim() || configuration.sessionId,
          directory: options?.workspace?.trim() || configuration.directory,
          ...(options?.imagePaths?.length ? { files: options.imagePaths } : {})
        });
      }
    }
  };
}

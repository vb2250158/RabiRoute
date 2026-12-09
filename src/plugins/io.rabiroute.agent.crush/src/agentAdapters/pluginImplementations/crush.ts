import { deliverCrush, crushConfigurationFromEnvironment } from "../../crushCli.js";
import { notifyInstanceAgent } from "@rabiroute/host-api/agentAdapters/lanAgentAdapter";
import { renderRabiDelivery } from "@rabiroute/host-api/shared/rabiMessage";
import type { AgentDeliveryOptions } from "@rabiroute/host-api/agentAdapters/contracts";
import type { AgentInstanceBinding } from "@rabiroute/host-api/shared/agentInstance";
import type { RabiDeliveryEnvelope } from "@rabiroute/host-api/shared/rabiMessage";

/** Every local message enters `crush run` for the bound session; there is no second runtime. */
export function createAgentOperations() {
  return {
    operations: {
      async deliver({ envelope, options, binding }: {
        envelope: RabiDeliveryEnvelope;
        options?: AgentDeliveryOptions;
        binding?: AgentInstanceBinding;
      }) {
        if (binding) {
          await notifyInstanceAgent("crush", binding, envelope, options);
          return;
        }
        const configuration = crushConfigurationFromEnvironment();
        await deliverCrush({
          ...configuration,
          message: renderRabiDelivery(envelope),
          sessionId: options?.threadId?.trim() || configuration.sessionId,
          projectPath: options?.workspace?.trim() || configuration.projectPath,
          ...(options?.imagePaths?.length ? { imagePaths: options.imagePaths } : {})
        });
      }
    }
  };
}

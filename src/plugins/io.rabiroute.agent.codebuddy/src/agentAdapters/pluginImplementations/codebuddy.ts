import { deliverCodebuddyMessage } from '../../codebuddyCli.js';
import { notifyInstanceAgent } from '@rabiroute/host-api/agentAdapters/lanAgentAdapter';
import { renderRabiDelivery } from '@rabiroute/host-api/shared/rabiMessage';
import type { AgentDeliveryOptions } from '@rabiroute/host-api/agentAdapters/contracts';
import type { AgentInstanceBinding } from '@rabiroute/host-api/shared/agentInstance';
import type { RabiDeliveryEnvelope } from '@rabiroute/host-api/shared/rabiMessage';

/**
 * The runtime side of this adapter: one real message path.
 *
 * A paired remote instance keeps its own native owner; everything local goes to
 * the CodeBuddy CLI child that resumes the bound conversation. No second
 * transport and no fallback session are introduced here.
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
          await notifyInstanceAgent("codebuddy", binding, envelope, options);
          return;
        }
        await deliverCodebuddyMessage(renderRabiDelivery(envelope), {
          ...(options?.threadId ? { threadId: options.threadId } : {}),
          ...(options?.workspace ? { workspace: options.workspace } : {}),
          ...(process.env.CODEBUDDY_CLI_BIN ? { cliBin: process.env.CODEBUDDY_CLI_BIN } : {}),
          ...(process.env.CODEBUDDY_PERMISSION_MODE ? { permissionMode: process.env.CODEBUDDY_PERMISSION_MODE } : {})
        });
      }
    }
  };
}

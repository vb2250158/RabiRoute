import { notifyOpenHands } from '../../openhands.js';
import { notifyInstanceAgent } from '@rabiroute/host-api/agentAdapters/lanAgentAdapter';
import { renderRabiDelivery } from '@rabiroute/host-api/shared/rabiMessage';
import type { AgentDeliveryOptions } from '@rabiroute/host-api/agentAdapters/contracts';
import type { AgentInstanceBinding } from '@rabiroute/host-api/shared/agentInstance';
import type { RabiDeliveryEnvelope } from '@rabiroute/host-api/shared/rabiMessage';
import type { AgentAdapterInvocation } from '@rabiroute/plugin-sdk';

export function createAgentOperations() {
  return {
    operations: {
      async deliver({ envelope, options, binding }: {
        envelope: RabiDeliveryEnvelope;
        options?: AgentDeliveryOptions;
        binding?: AgentInstanceBinding;
      }, invocation?: AgentAdapterInvocation) {
        invocation?.assertCurrent?.();
        if (binding) {
          await notifyInstanceAgent("openhands", binding, envelope, options);
          return;
        }
        await notifyOpenHands(renderRabiDelivery(envelope), {
          deliveryId: envelope.deliveryId, threadId: options?.threadId, workspace: options?.workspace, signal: invocation?.signal
        });
      }
    }
  };
}

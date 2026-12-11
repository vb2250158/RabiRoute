import { createAstrbotControlOperations } from '../manager/astrbotControlOperations.js';
import { testAstrbotLogin } from './astrbotManagerApi.js';
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from '@rabiroute/host-api/agentAdapters/managerNativeOperations';
import type { AgentManagerImplementationOptions } from '@rabiroute/host-api/manager/agentManagerHostPorts';
import type { AgentManagerDescriptor } from '@rabiroute/host-api/manager/agentManagerProviders';
import type { NativeOwnerDelivery } from '@rabiroute/host-api/agentRequests/nativeOwnerDelivery';
import { createAstrBotThreads } from './astrbotThreads.js';
export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  const threads = createAstrBotThreads();
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal),
      'login.test': payload => testAstrbotLogin(payload),
      'threads.list': (payload, invocation) => threads.list(payload, invocation?.signal),
      'threads.read': ({ threadId }, invocation) => threads.read(threadId, invocation?.signal),
      'threads.history': (payload, invocation) => threads.history(payload, invocation?.signal),
      'threads.send': (payload, invocation) => {
        if (options.host.readOnly()) throw new Error('Manager is read-only.');
        return threads.send(payload, invocation?.signal, invocation?.assertCurrent);
      },
      'endpoint.execute': (_payload, invocation) => {
        const args = invocation?.nativeArgs as [NativeOwnerDelivery, unknown, () => void | Promise<void>] | undefined;
        if (!args) throw new Error('Original AstrBot endpoint invocation is required.');
        const [delivery, , assertAuthorized] = args;
        const { model, reasoningEffort, sandbox, dshDeliveryMode, workbuddyDeliveryMode, localImages } = delivery.executionOptions;
        if (model !== undefined || reasoningEffort !== undefined || sandbox !== undefined || dshDeliveryMode !== undefined
          || workbuddyDeliveryMode !== undefined || localImages?.length) {
          throw new Error('AstrBot ChatUI accepts text using the settings of the original session.');
        }
        return threads.send({ threadId: delivery.target.sessionId, prompt: delivery.prompt }, invocation?.signal, assertAuthorized);
      }
    }, apiOperations: invoke => [...createAgentScanOperations(descriptor.type, {}, invoke), ...createAstrbotControlOperations(payload => invoke('login.test', payload))]
  };
}

import { createOpenHandsControlService } from '../manager/openhandsControlService.js';
import { createOpenHandsControlOperations } from '../manager/openhandsControlOperations.js';
import { OPENHANDS_MAX_PAGE_SIZE } from '../openhandsContract.js';
import { createOpenHandsClient } from '../openhands.js';
import { createOpenHandsThreads } from '../openhandsThreads.js';
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from '@rabiroute/host-api/agentAdapters/managerNativeOperations';
import type { AgentManagerImplementationOptions } from '@rabiroute/host-api/manager/agentManagerHostPorts';
import type { AgentManagerDescriptor } from '@rabiroute/host-api/manager/agentManagerProviders';
import type { NativeOwnerDelivery } from '@rabiroute/host-api/agentRequests/nativeOwnerDelivery';

export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  const control = createOpenHandsControlService();
  const threads = createOpenHandsThreads(createOpenHandsClient);
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal),
      'threads.list': (payload, invocation) => threads.list(payload, invocation?.signal),
      'threads.read': ({ threadId }, invocation) => threads.read(threadId, invocation?.signal),
      'threads.history': (payload, invocation) => threads.history(payload, invocation?.signal),
      'threads.send': (payload, invocation) => {
        if (options.host.readOnly()) throw new Error('Manager is read-only.');
        return threads.send(payload, invocation?.signal, invocation?.assertCurrent);
      },
      'endpoint.execute': (_payload, invocation) => {
        const args = invocation?.nativeArgs as [NativeOwnerDelivery, unknown, () => void | Promise<void>] | undefined;
        if (!args) throw new Error('Original OpenHands endpoint invocation is required.');
        const [delivery, , assertAuthorized] = args;
        const { cwd, model, reasoningEffort, sandbox, dshDeliveryMode, workbuddyDeliveryMode, localImages } = delivery.executionOptions;
        if (model !== undefined || reasoningEffort !== undefined || sandbox !== undefined || dshDeliveryMode !== undefined
          || workbuddyDeliveryMode !== undefined || localImages?.length) {
          throw new Error('OpenHands Agent Server accepts text using the settings of the original conversation.');
        }
        return threads.send({ threadId: delivery.target.sessionId, prompt: delivery.prompt, cwd }, invocation?.signal, assertAuthorized);
      },
      'status': () => control.status(),
      'health': () => control.health()
    },
    apiOperations: invoke => [...createAgentScanOperations(descriptor.type,
      { openhandsBaseUrl: null, openhandsLimit: OPENHANDS_MAX_PAGE_SIZE }, invoke),
    ...createOpenHandsControlOperations({
      getOpenHandsStatus: () => invoke('status', {}),
      checkOpenHandsHealth: () => invoke('health', {})
    })],
    dispose: async () => {
      // No process, socket or subscription is owned by this package, so retirement
      // only has to stop accepting new work through the Manager.
    }
  };
}

import { createOpenHandsControlService } from '../manager/openhandsControlService.js';
import { createOpenHandsControlOperations } from '../manager/openhandsControlOperations.js';
import { OPENHANDS_MAX_PAGE_SIZE } from '../openhandsContract.js';
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from '@rabiroute/host-api/agentAdapters/managerNativeOperations';
import type { AgentManagerImplementationOptions } from '@rabiroute/host-api/manager/agentManagerHostPorts';
import type { AgentManagerDescriptor } from '@rabiroute/host-api/manager/agentManagerProviders';

export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  const control = createOpenHandsControlService();
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal),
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

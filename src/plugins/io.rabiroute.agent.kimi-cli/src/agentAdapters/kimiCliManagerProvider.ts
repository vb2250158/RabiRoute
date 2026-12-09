import { KimiControlService } from '../manager/kimiControlService.js';
import { createKimiControlOperations } from '../manager/kimiControlOperations.js';
import { getKimiCliStatus } from './kimiCliManagerApi.js';
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from '@rabiroute/host-api/agentAdapters/managerNativeOperations';
import type { AgentManagerImplementationOptions } from '@rabiroute/host-api/manager/agentManagerHostPorts';
import type { AgentManagerDescriptor } from '@rabiroute/host-api/manager/agentManagerProviders';
export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  const service = new KimiControlService();
  let stopping: Promise<void> | undefined;
  const stop = () => stopping ??= service.stop();
  const abort = () => {
    void stop().catch(() => {
    });
  };
  signal.addEventListener('abort', abort, {
    once: true
  });
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal, {
        model: 'kimiModel'
      }), 'status': () => getKimiCliStatus(), 'install': () => service.install()
    },
    apiOperations: invoke => [...createAgentScanOperations(descriptor.type, {}, invoke), ...createKimiControlOperations({
        installKimiCli: () => invoke('install', {}), getKimiCliStatus: () => invoke('status', {})
      })], dispose: async () => {
      signal.removeEventListener("abort", abort);
      await stop();
    }
  };
}

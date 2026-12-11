import { AmpControlService } from '../manager/ampControlService.js';
import { createAmpControlOperations } from '../manager/ampControlOperations.js';
import { getAmpStatus } from './ampManagerApi.js';
import { createAmpNativeThreadOperations } from '../ampNativeThreads.js';
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from '@rabiroute/host-api/agentAdapters/managerNativeOperations';
import type { AgentManagerImplementationOptions } from '@rabiroute/host-api/manager/agentManagerHostPorts';
import type { AgentManagerDescriptor } from '@rabiroute/host-api/manager/agentManagerProviders';

/**
 * Manager-side owner for the Amp package: its read-only scan, its status read
 * and the single user-triggered npm install. RabiRoute never logs in and never
 * writes Amp settings.
 */
export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  signal: AbortSignal
): AgentOwnedManager {
  const service = new AmpControlService();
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
      ...createAmpNativeThreadOperations(() => options.host.readOnly()),
      ...commonManagerOperations(options, descriptor, signal, {
        model: 'ampModel',
        mode: 'ampMode'
      }),
      'status': () => getAmpStatus(),
      'install': () => service.install()
    },
    apiOperations: invoke => [...createAgentScanOperations(descriptor.type, {}, invoke), ...createAmpControlOperations({
        installAmpCli: () => invoke('install', {}),
        getAmpCliStatus: () => invoke('status', {})
      })],
    dispose: async () => {
      signal.removeEventListener("abort", abort);
      await stop();
    }
  };
}

import { QwenControlService } from '../manager/qwenControlService.js';
import { createQwenControlOperations } from '../manager/qwenControlOperations.js';
import { getQwenCodeStatus } from './qwenCodeManagerApi.js';
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from '@rabiroute/host-api/agentAdapters/managerNativeOperations';
import type { AgentManagerImplementationOptions } from '@rabiroute/host-api/manager/agentManagerHostPorts';
import type { AgentManagerDescriptor } from '@rabiroute/host-api/manager/agentManagerProviders';
import { createQwenNativeThreadOperations } from '../qwenNativeThreads.js';
export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  const service = new QwenControlService();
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
      ...createQwenNativeThreadOperations(() => options.host.readOnly()),
      ...commonManagerOperations(options, descriptor, signal, {
        model: 'qwenModel'
      }), 'status': () => getQwenCodeStatus(), 'install': () => service.install()
    },
    apiOperations: invoke => [...createAgentScanOperations(descriptor.type, {}, invoke), ...createQwenControlOperations({
        installQwenCode: () => invoke('install', {}), getQwenCodeStatus: () => invoke('status', {})
      })], dispose: async () => {
      signal.removeEventListener("abort", abort);
      await stop();
    }
  };
}

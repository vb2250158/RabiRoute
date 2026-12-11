import { GeminiControlService } from '../manager/geminiControlService.js';
import { createGeminiControlOperations } from '../manager/geminiControlOperations.js';
import { getGeminiCliStatus } from './geminiCliManagerApi.js';
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from '@rabiroute/host-api/agentAdapters/managerNativeOperations';
import type { AgentManagerImplementationOptions } from '@rabiroute/host-api/manager/agentManagerHostPorts';
import type { AgentManagerDescriptor } from '@rabiroute/host-api/manager/agentManagerProviders';
import { createGeminiNativeThreadOperations } from '../geminiNativeThreads.js';
export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  const service = new GeminiControlService();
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
      ...createGeminiNativeThreadOperations(() => options.host.readOnly()),
      ...commonManagerOperations(options, descriptor, signal, {
        model: 'geminiModel'
      }), 'status': () => getGeminiCliStatus(), 'install': () => service.install()
    },
    apiOperations: invoke => [...createAgentScanOperations(descriptor.type, {}, invoke), ...createGeminiControlOperations({
        installGeminiCli: () => invoke('install', {}), getGeminiCliStatus: () => invoke('status', {})
      })], dispose: async () => {
      signal.removeEventListener("abort", abort);
      await stop();
    }
  };
}

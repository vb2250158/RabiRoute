import { KimiControlService } from '../manager/kimiControlService.js';
import { createKimiControlOperations } from '../manager/kimiControlOperations.js';
import { getKimiCliStatus } from './kimiCliManagerApi.js';
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from '@rabiroute/host-api/agentAdapters/managerNativeOperations';
import { createAcpSessionOperations } from '@rabiroute/host-api/agentAdapters/managerAcpSessions';
import type { AgentManagerImplementationOptions } from '@rabiroute/host-api/manager/agentManagerHostPorts';
import type { AgentManagerDescriptor } from '@rabiroute/host-api/manager/agentManagerProviders';
import { resolveKimiLaunch } from '../kimiCliContract.js';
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
      ...createAcpSessionOperations({ label: 'Kimi Code CLI', source: 'kimi_code', shutdownGraceMs: 8_000, launch() {
        const launcher = resolveKimiLaunch();
        return launcher.kind === 'node-entry' ? { executable: launcher.executable, args: [launcher.entryPath, 'acp'] }
          : { executable: launcher.command, args: ['acp'] };
      } }, signal),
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

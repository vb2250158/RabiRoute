import { CopilotControlService } from '../manager/agentProviderControlService.js';
import { createCopilotControlOperations } from '../manager/copilotControlOperations.js';
import { getCopilotStatus } from './copilotManagerApi.js';
import { copilotMcpOwner } from './copilotMcpOwner.js';
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from '@rabiroute/host-api/agentAdapters/managerNativeOperations';
import type { AgentManagerImplementationOptions } from '@rabiroute/host-api/manager/agentManagerHostPorts';
import type { AgentManagerDescriptor } from '@rabiroute/host-api/manager/agentManagerProviders';
import { createCopilotNativeThreadOperations } from '../copilotNativeThreads.js';
import { installSkills, inspectSkills, copilotCliSkillDirectory } from './copilotCliSkillInstallation.js';
import { autoSyncRabiSkills } from '@rabiroute/host-api/agentAdapters/agentSkillInstallation';
export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  const service = new CopilotControlService();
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
      ...createCopilotNativeThreadOperations(() => options.host.readOnly(), signal),
      ...copilotMcpOwner(options.host, signal),
      ...commonManagerOperations(options, descriptor, signal, {
        model: 'copilotModel', reasoningEffort: 'copilotReasoningEffort'
      }), 'status': () => getCopilotStatus({
        rootDir: options.host.rootDir
      }), 'install': () => service.install(), 'login': (_payload, invocation) => service.login(invocation?.callbacks as Parameters<CopilotControlService['login']>[0]),
      'skills.sync': payload => installSkills(options.host.packageRoot, Array.isArray(payload?.names) ? payload.names : undefined),
      'skills.inspect': () => inspectSkills(options.host.packageRoot)
    },
    apiOperations: invoke => [...createAgentScanOperations(descriptor.type, {}, invoke), ...createCopilotControlOperations({
        installCopilot: () => invoke('install', {}), startCopilotLogin: callbacks => invoke('login', {}, {
          callbacks
        }),         getCopilotStatus: () => invoke('status', {}), publishEvent: options.host.publishManagerEvent
      })],
    start() {
      // 安装与升级都会走到这里：把 Rabi 技能自动投影到本端技能目录。失败只记录，不影响适配器可用。
      if (!options.host.readOnly()) void autoSyncRabiSkills({ type: 'copilotCli', packageRoot: options.host.packageRoot, targetRoot: copilotCliSkillDirectory(), signal });
    },
    dispose: async () => {
      signal.removeEventListener("abort", abort);
      await stop();
    }
  };
}

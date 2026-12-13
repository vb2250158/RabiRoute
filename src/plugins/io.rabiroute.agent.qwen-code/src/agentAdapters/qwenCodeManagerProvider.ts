import { QwenControlService } from '../manager/qwenControlService.js';
import { createQwenControlOperations } from '../manager/qwenControlOperations.js';
import { getQwenCodeStatus } from './qwenCodeManagerApi.js';
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from '@rabiroute/host-api/agentAdapters/managerNativeOperations';
import type { AgentManagerImplementationOptions } from '@rabiroute/host-api/manager/agentManagerHostPorts';
import type { AgentManagerDescriptor } from '@rabiroute/host-api/manager/agentManagerProviders';
import { createQwenNativeThreadOperations } from '../qwenNativeThreads.js';
import { installSkills, inspectSkills, qwenCodeSkillDirectory } from './qwenCodeSkillInstallation.js';
import { autoSyncRabiSkills } from '@rabiroute/host-api/agentAdapters/agentSkillInstallation';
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
      }), 'status': () => getQwenCodeStatus(), 'install': () => service.install(),
      'skills.sync': payload => installSkills(options.host.packageRoot, Array.isArray(payload?.names) ? payload.names : undefined),
      'skills.inspect': () => inspectSkills(options.host.packageRoot)
    },
    apiOperations: invoke => [...createAgentScanOperations(descriptor.type, {}, invoke), ...createQwenControlOperations({
        installQwenCode: () => invoke('install', {}), getQwenCodeStatus: () => invoke('status', {})
      })],
    start() {
      // 安装与升级都会走到这里：把 Rabi 技能自动投影到本端技能目录。失败只记录，不影响适配器可用。
      if (!options.host.readOnly()) void autoSyncRabiSkills({ type: 'qwenCode', packageRoot: options.host.packageRoot, targetRoot: qwenCodeSkillDirectory(), signal });
    },
    dispose: async () => {
      signal.removeEventListener("abort", abort);
      await stop();
    }
  };
}

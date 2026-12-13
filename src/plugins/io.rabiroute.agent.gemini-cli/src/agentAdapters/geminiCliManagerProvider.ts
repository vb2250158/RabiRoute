import { GeminiControlService } from '../manager/geminiControlService.js';
import { createGeminiControlOperations } from '../manager/geminiControlOperations.js';
import { getGeminiCliStatus } from './geminiCliManagerApi.js';
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from '@rabiroute/host-api/agentAdapters/managerNativeOperations';
import type { AgentManagerImplementationOptions } from '@rabiroute/host-api/manager/agentManagerHostPorts';
import type { AgentManagerDescriptor } from '@rabiroute/host-api/manager/agentManagerProviders';
import { createGeminiNativeThreadOperations } from '../geminiNativeThreads.js';
import { installSkills, inspectSkills, geminiCliSkillDirectory } from './geminiCliSkillInstallation.js';
import { autoSyncRabiSkills } from '@rabiroute/host-api/agentAdapters/agentSkillInstallation';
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
      }), 'status': () => getGeminiCliStatus(), 'install': () => service.install(),
      'skills.sync': payload => installSkills(options.host.packageRoot, Array.isArray(payload?.names) ? payload.names : undefined),
      'skills.inspect': () => inspectSkills(options.host.packageRoot)
    },
    apiOperations: invoke => [...createAgentScanOperations(descriptor.type, {}, invoke), ...createGeminiControlOperations({
        installGeminiCli: () => invoke('install', {}), getGeminiCliStatus: () => invoke('status', {})
      })],
    start() {
      // 安装与升级都会走到这里：把 Rabi 技能自动投影到本端技能目录。失败只记录，不影响适配器可用。
      if (!options.host.readOnly()) void autoSyncRabiSkills({ type: 'geminiCli', packageRoot: options.host.packageRoot, targetRoot: geminiCliSkillDirectory(), signal });
    },
    dispose: async () => {
      signal.removeEventListener("abort", abort);
      await stop();
    }
  };
}

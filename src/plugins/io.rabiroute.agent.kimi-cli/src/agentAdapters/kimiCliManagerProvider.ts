import { KimiControlService } from '../manager/kimiControlService.js';
import { createKimiControlOperations } from '../manager/kimiControlOperations.js';
import { getKimiCliStatus } from './kimiCliManagerApi.js';
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from '@rabiroute/host-api/agentAdapters/managerNativeOperations';
import { createAcpSessionOperations } from '@rabiroute/host-api/agentAdapters/managerAcpSessions';
import type { AgentManagerImplementationOptions } from '@rabiroute/host-api/manager/agentManagerHostPorts';
import type { AgentManagerDescriptor } from '@rabiroute/host-api/manager/agentManagerProviders';
import { resolveKimiLaunch } from '../kimiCliContract.js';
import { installSkills, inspectSkills, kimiCliSkillDirectory } from './kimiCliSkillInstallation.js';
import { autoSyncRabiSkills } from '@rabiroute/host-api/agentAdapters/agentSkillInstallation';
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
      }), 'status': () => getKimiCliStatus(), 'install': () => service.install(),
      'skills.sync': payload => installSkills(options.host.packageRoot, Array.isArray(payload?.names) ? payload.names : undefined),
      'skills.inspect': () => inspectSkills(options.host.packageRoot)
    },
    apiOperations: invoke => [...createAgentScanOperations(descriptor.type, {}, invoke), ...createKimiControlOperations({
        installKimiCli: () => invoke('install', {}), getKimiCliStatus: () => invoke('status', {})
      })],
    start() {
      // 安装与升级都会走到这里：把 Rabi 技能自动投影到本端技能目录。失败只记录，不影响适配器可用。
      if (!options.host.readOnly()) void autoSyncRabiSkills({ type: 'kimiCli', packageRoot: options.host.packageRoot, targetRoot: kimiCliSkillDirectory(), signal });
    },
    dispose: async () => {
      signal.removeEventListener("abort", abort);
      await stop();
    }
  };
}

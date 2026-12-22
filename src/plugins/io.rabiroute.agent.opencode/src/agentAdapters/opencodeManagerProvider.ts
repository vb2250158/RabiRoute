import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { installSkills, inspectSkills, opencodeSkillDirectory } from "./opencodeSkillInstallation.js";
import { autoSyncRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";
import { createOpencodeNativeThreads } from "../opencodeNativeThreads.js";

/**
 * opencode owns its own CLI, storage and model turns. RabiRoute only publishes
 * this package's scan contract and hands real messages to that CLI.
 */
export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  signal: AbortSignal
): AgentOwnedManager {
  const threads = createOpencodeNativeThreads(undefined, undefined, signal, () => options.host.readOnly());
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal),
      ...threads,
      'skills.sync': payload => installSkills(options.host.packageRoot, Array.isArray(payload?.names) ? payload.names : undefined),
      'skills.inspect': () => inspectSkills(options.host.packageRoot)
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {
        opencodeLimit: 100,
        opencodeOffset: 0,
        opencodeQuery: null,
        opencodeCliBin: null
      }, invoke)
    ],
    start() {
      // 安装与升级都会走到这里：把 Rabi 技能自动投影到本端技能目录。失败只记录，不影响适配器可用。
      if (!options.host.readOnly()) void autoSyncRabiSkills({ type: 'opencode', packageRoot: options.host.packageRoot, targetRoot: opencodeSkillDirectory(), signal });
    }
  };
}

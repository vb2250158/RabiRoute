import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { createWarpControlOperations } from "../manager/warpControlOperations.js";
import { getWarpStatus, openWarpApp } from "../manager/warpControlService.js";
import { createWarpNativeThreads } from "../warpNativeThreads.js";
import { installSkills, inspectSkills, warpSkillDirectory } from "./warpSkillInstallation.js";
import { autoSyncRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";

export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  signal: AbortSignal
): AgentOwnedManager {
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal),
      ...createWarpNativeThreads(),
      status: () => getWarpStatus(options.host.rootDir),
      open: payload => openWarpApp((payload ?? {}) as { executable?: string; workspace?: string }),
      'skills.sync': payload => installSkills(options.host.packageRoot, Array.isArray(payload?.names) ? payload.names : undefined),
      'skills.inspect': () => inspectSkills(options.host.packageRoot)
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {}, invoke),
      ...createWarpControlOperations({
        getWarpStatus: () => invoke<Record<string, unknown>>("status", {}),
        openWarp: request => invoke<Record<string, unknown>>("open", request)
      })
    ],
    start() {
      // 安装与升级都会走到这里：把 Rabi 技能自动投影到本端技能目录。失败只记录，不影响适配器可用。
      if (!options.host.readOnly()) void autoSyncRabiSkills({ type: 'warp', packageRoot: options.host.packageRoot, targetRoot: warpSkillDirectory(), signal });
    },
    dispose: async () => undefined
  };
}

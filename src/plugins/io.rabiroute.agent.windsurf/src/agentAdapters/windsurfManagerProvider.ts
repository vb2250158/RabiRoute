import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { createWindsurfControlOperations } from "../manager/windsurfControlOperations.js";
import { getWindsurfStatus, openWindsurfIde } from "../manager/windsurfControlService.js";
import { createWindsurfNativeThreads } from "../windsurfNativeThreads.js";
import { installSkills, inspectSkills, windsurfSkillDirectory } from "./windsurfSkillInstallation.js";
import { autoSyncRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";

export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  signal: AbortSignal
): AgentOwnedManager {
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal),
      ...createWindsurfNativeThreads(undefined, signal),
      status: () => getWindsurfStatus(options.host.rootDir),
      open: payload => openWindsurfIde((payload ?? {}) as { executable?: string; workspace?: string }),
      'skills.sync': payload => installSkills(options.host.packageRoot, Array.isArray(payload?.names) ? payload.names : undefined),
      'skills.inspect': () => inspectSkills(options.host.packageRoot)
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {}, invoke),
      ...createWindsurfControlOperations({
        getWindsurfStatus: () => invoke<Record<string, unknown>>("status", {}),
        openWindsurf: request => invoke<Record<string, unknown>>("open", request)
      })
    ],
    start() {
      // 安装与升级都会走到这里：把 Rabi 技能自动投影到本端技能目录。失败只记录，不影响适配器可用。
      if (!options.host.readOnly()) void autoSyncRabiSkills({ type: 'windsurf', packageRoot: options.host.packageRoot, targetRoot: windsurfSkillDirectory(), signal });
    },
    dispose: async () => undefined
  };
}

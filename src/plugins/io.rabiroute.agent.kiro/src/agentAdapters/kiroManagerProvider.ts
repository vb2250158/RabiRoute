import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { createAcpSessionOperations } from "@rabiroute/host-api/agentAdapters/managerAcpSessions";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { getKiroStatus } from "./kiroManagerApi.js";
import { createKiroStatusOperations } from "../manager/kiroStatusOperations.js";
import { kiroCommand } from "../kiroCli.js";
import { installSkills, inspectSkills, kiroSkillDirectory } from "./kiroSkillInstallation.js";
import { autoSyncRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";

export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  signal: AbortSignal
): AgentOwnedManager {
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal),
      ...createAcpSessionOperations({ label: "Kiro", source: "kiro", launch: () => ({ executable: kiroCommand(), args: ["acp"] }) }, signal),
      status: () => getKiroStatus(),
      'skills.sync': payload => installSkills(options.host.packageRoot, Array.isArray(payload?.names) ? payload.names : undefined),
      'skills.inspect': () => inspectSkills(options.host.packageRoot)
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {}, invoke),
      ...createKiroStatusOperations({ getKiroStatus: () => invoke("status", {}) })
    ],
    start() {
      // 安装与升级都会走到这里：把 Rabi 技能自动投影到本端技能目录。失败只记录，不影响适配器可用。
      if (!options.host.readOnly()) void autoSyncRabiSkills({ type: 'kiro', packageRoot: options.host.packageRoot, targetRoot: kiroSkillDirectory(), signal });
    },
    dispose: async () => undefined
  };
}

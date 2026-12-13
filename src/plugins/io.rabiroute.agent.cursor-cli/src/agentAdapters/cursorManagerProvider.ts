import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { getCursorStatus } from "./cursorManagerApi.js";
import { createCursorNativeThreadOperations } from "../cursorNativeThreads.js";
import { createCursorStatusOperations } from "../manager/cursorStatusOperations.js";
import { installSkills, inspectSkills, cursorCliSkillDirectory } from "./cursorCliSkillInstallation.js";
import { autoSyncRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";

export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  _signal: AbortSignal
): AgentOwnedManager {
  return {
    operations: {
      ...createCursorNativeThreadOperations(() => options.host.readOnly(), () => [
        process.env.CURSOR_CWD ?? "",
        ...Array.from(options.host.getRuntimes(), runtime => {
          const definition = runtime.definition as { cursorCwd?: string };
          return definition.cursorCwd ?? "";
        })
      ]),
      ...commonManagerOperations(options, descriptor, _signal),
      status: () => getCursorStatus(),
      'skills.sync': payload => installSkills(options.host.packageRoot, Array.isArray(payload?.names) ? payload.names : undefined),
      'skills.inspect': () => inspectSkills(options.host.packageRoot)
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {}, invoke),
      ...createCursorStatusOperations({ getCursorStatus: () => invoke("status", {}) })
    ],
    start() {
      // 安装与升级都会走到这里：把 Rabi 技能自动投影到本端技能目录。失败只记录，不影响适配器可用。
      if (!options.host.readOnly()) void autoSyncRabiSkills({ type: 'cursorCli', packageRoot: options.host.packageRoot, targetRoot: cursorCliSkillDirectory(), signal: _signal });
    },
    dispose: async () => undefined
  };
}

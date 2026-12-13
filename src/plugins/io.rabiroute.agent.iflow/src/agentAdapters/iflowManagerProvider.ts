import { IflowControlService } from "../manager/iflowControlService.js";
import { createIflowControlOperations } from "../manager/iflowControlOperations.js";
import { getIflowStatus } from "./iflowManagerApi.js";
import { createIflowSessionOperations } from "../sessions.js";
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { installSkills, inspectSkills, iflowSkillDirectory } from "./iflowSkillInstallation.js";
import { autoSyncRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";

export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  const service = new IflowControlService();
  let stopping: Promise<void> | undefined;
  const stop = () => stopping ??= service.stop();
  const abort = () => {
    void stop().catch(() => {
    });
  };
  signal.addEventListener("abort", abort, {
    once: true
  });
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal, {
        model: "iflowModel"
      }),
      ...createIflowSessionOperations(signal, () => options.host.readOnly()),
      status: () => getIflowStatus(),
      install: () => service.install(),
      'skills.sync': payload => installSkills(options.host.packageRoot, Array.isArray(payload?.names) ? payload.names : undefined),
      'skills.inspect': () => inspectSkills(options.host.packageRoot)
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(
        descriptor.type,
        { home: null, cliBin: null, limit: 400 },
        invoke,
        ["/api/scan/agents/iflow"],
        ["agent.adapters.iflow.scan"]
      ),
      ...createIflowControlOperations({
        installIflowCli: () => invoke("install", {}),
        getIflowStatus: () => invoke("status", {})
      })
    ],
    start() {
      // 安装与升级都会走到这里：把 Rabi 技能自动投影到本端技能目录。失败只记录，不影响适配器可用。
      if (!options.host.readOnly()) void autoSyncRabiSkills({ type: 'iflow', packageRoot: options.host.packageRoot, targetRoot: iflowSkillDirectory(), signal });
    },
    dispose: async () => {
      signal.removeEventListener("abort", abort);
      await stop();
    }
  };
}

import { readMiniMaxIndex, watchMiniMaxIndex } from "./sessionIndex.js";
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { inspectRabiSkills, installRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";
import { agentType, miniMaxSkillsDirectory, findMcode, findMiniMaxDesktop } from "./mcode.js";
import { createMcodeSessionOperations } from "./sessions.js";

export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  let stop: ReturnType<typeof watchMiniMaxIndex>;
  const close = () => { stop?.(); stop = undefined; };
  const skills = () => ({ packageRoot: options.host.packageRoot, targetRoot: miniMaxSkillsDirectory() });
  return {
    start() {
      stop ??= watchMiniMaxIndex(() => {
        if (!signal.aborted) options.host.publishManagerEvent("minimax_session_index_changed", {});
      });
    },
    unpublish: close,
    dispose: close,
    operations: {
      "skills.inspect": () => inspectRabiSkills(skills()),
      "skills.sync": payload => {
        if (options.host.readOnly()) throw new Error("Skill installation requires write access.");
        return installRabiSkills({ ...skills(), type: agentType, names: Array.isArray(payload?.names) ? payload.names : undefined });
      },
      "setup.inspect": () => ({ installed: !!(findMiniMaxDesktop() || findMcode()) }),
      ...commonManagerOperations(options, descriptor, signal),
      ...createMcodeSessionOperations(signal, () => options.host.readOnly(), findMcode, readMiniMaxIndex)
    },
    apiOperations: invoke => createAgentScanOperations(agentType, {}, invoke)
  };
}

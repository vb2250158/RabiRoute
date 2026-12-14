import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { agentType, findMcode, findMiniMaxDesktop } from "./mcode.js";
import { createMcodeSessionOperations } from "./sessions.js";

export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  return {
    operations: {
      "setup.inspect": () => ({ installed: !!(findMiniMaxDesktop() || findMcode()) }),
      ...commonManagerOperations(options, descriptor, signal),
      ...createMcodeSessionOperations(signal, () => options.host.readOnly())
    },
    apiOperations: invoke => createAgentScanOperations(agentType, {}, invoke)
  };
}

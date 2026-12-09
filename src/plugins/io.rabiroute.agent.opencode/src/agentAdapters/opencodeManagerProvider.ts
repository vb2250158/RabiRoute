import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";

/**
 * opencode owns its own CLI, storage and model turns. RabiRoute only publishes
 * this package's scan contract and hands real messages to that CLI.
 */
export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  _signal: AbortSignal
): AgentOwnedManager {
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, _signal)
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {
        opencodeLimit: 100,
        opencodeOffset: 0,
        opencodeQuery: null,
        opencodeCliBin: null
      }, invoke)
    ]
  };
}

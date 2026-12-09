import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";

/**
 * Crush owns its own CLI, session database and model turns. RabiRoute only
 * publishes this package's scan contract and hands real messages to `crush run`.
 * There is no long-lived child process to stop when the plugin retires.
 */
export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  signal: AbortSignal
): AgentOwnedManager {
  void signal;
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal, { model: "crushModel" })
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {
        crushLimit: 100,
        crushOffset: 0,
        crushQuery: null,
        crushCliBin: null
      }, invoke)
    ]
  };
}

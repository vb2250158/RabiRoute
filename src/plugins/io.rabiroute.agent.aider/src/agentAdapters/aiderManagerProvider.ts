import { getAiderStatus } from "../manager/aiderControlService.js";
import { createAiderControlOperations } from "../manager/aiderControlOperations.js";
import { aiderManualCommands } from "../aiderDiscovery.js";
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";

export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  // This package owns no long-lived child process: each delivery is an independent
  // one-shot `aider --message-file`, so there is nothing to stop when the plugin retires.
  void signal;
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal, { model: "aiderModel" }),
      status: async () => ({
        ...(await getAiderStatus(options.host.rootDir)),
        commands: aiderManualCommands()
      })
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {}, invoke),
      ...createAiderControlOperations({
        getAiderStatus: () => invoke<Record<string, unknown>>("status", {})
      })
    ]
  };
}

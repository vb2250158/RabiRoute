import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { getQoderStatus } from "./qoderManagerApi.js";
import { createQoderNativeThreads } from "../qoderNativeThreads.js";

export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal),
      ...createQoderNativeThreads(signal),
      status: () => getQoderStatus()
    },
    apiOperations: invoke => createAgentScanOperations(
      descriptor.type,
      { variant: null, home: null, cliBin: null, limit: 400 },
      invoke,
      ["/api/scan/agents/qoder"],
      ["agent.adapters.qoder.scan"]
    ),
    dispose: () => {
      // Delivery children are owned by the Gateway runtime; the Manager scan holds no process.
    }
  };
}

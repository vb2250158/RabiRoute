import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { getKiroStatus } from "./kiroManagerApi.js";
import { createKiroStatusOperations } from "../manager/kiroStatusOperations.js";

export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  _signal: AbortSignal
): AgentOwnedManager {
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, _signal),
      status: () => getKiroStatus()
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {}, invoke),
      ...createKiroStatusOperations({ getKiroStatus: () => invoke("status", {}) })
    ],
    dispose: async () => undefined
  };
}

import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { getCursorStatus } from "./cursorManagerApi.js";
import { createCursorStatusOperations } from "../manager/cursorStatusOperations.js";

export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  _signal: AbortSignal
): AgentOwnedManager {
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, _signal),
      status: () => getCursorStatus()
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {}, invoke),
      ...createCursorStatusOperations({ getCursorStatus: () => invoke("status", {}) })
    ],
    dispose: async () => undefined
  };
}

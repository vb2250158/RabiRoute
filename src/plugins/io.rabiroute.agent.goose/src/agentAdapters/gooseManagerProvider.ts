import { getGooseStatus } from "./gooseManagerApi.js";
import { createGooseNativeThreadOperations } from "../gooseNativeThreads.js";
import { createGooseControlOperations } from "../manager/gooseControlOperations.js";
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";

/**
 * goose owns its own CLI, configuration, provider credentials and sessions.
 * RabiRoute only publishes this package's scan/status contract and hands real
 * messages to that CLI.
 */
export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  _signal: AbortSignal
): AgentOwnedManager {
  return {
    operations: {
      ...createGooseNativeThreadOperations(() => options.host.readOnly()),
      ...commonManagerOperations(options, descriptor, _signal, { model: "gooseModel" }),
      "status": () => getGooseStatus()
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {
        gooseLimit: 100,
        gooseOffset: 0,
        gooseQuery: null,
        gooseBin: null
      }, invoke),
      ...createGooseControlOperations({ getGooseStatus: () => invoke("status", {}) })
    ]
  };
}

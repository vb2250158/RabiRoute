import { getKiloStatus, openKiloIde } from "../manager/kiloControlService.js";
import { createKiloControlOperations } from "../manager/kiloControlOperations.js";
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";

/**
 * This package owns no long-lived child process: each delivery is an independent
 * one-shot `kilo run`, so there is nothing to stop when the plugin retires.
 */
export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  void signal;
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal, { model: "kiloModel" }),
      status: async () => await getKiloStatus(options.host.rootDir),
      "open-ide": (payload: unknown) => openKiloIde((payload ?? {}) as Readonly<{ executable?: string; folder?: string }>)
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {}, invoke),
      ...createKiloControlOperations({
        getKiloStatus: () => invoke<Record<string, unknown>>("status", {}),
        openKiloIde: request => invoke<Record<string, unknown>>("open-ide", request)
      })
    ]
  };
}

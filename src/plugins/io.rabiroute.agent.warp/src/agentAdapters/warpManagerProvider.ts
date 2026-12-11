import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { createWarpControlOperations } from "../manager/warpControlOperations.js";
import { getWarpStatus, openWarpApp } from "../manager/warpControlService.js";
import { createWarpNativeThreads } from "../warpNativeThreads.js";

export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  signal: AbortSignal
): AgentOwnedManager {
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal),
      ...createWarpNativeThreads(),
      status: () => getWarpStatus(options.host.rootDir),
      open: payload => openWarpApp((payload ?? {}) as { executable?: string; workspace?: string })
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {}, invoke),
      ...createWarpControlOperations({
        getWarpStatus: () => invoke<Record<string, unknown>>("status", {}),
        openWarp: request => invoke<Record<string, unknown>>("open", request)
      })
    ],
    dispose: async () => undefined
  };
}

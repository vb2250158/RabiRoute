import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { createWindsurfControlOperations } from "../manager/windsurfControlOperations.js";
import { getWindsurfStatus, openWindsurfIde } from "../manager/windsurfControlService.js";
import { createWindsurfNativeThreads } from "../windsurfNativeThreads.js";

export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  signal: AbortSignal
): AgentOwnedManager {
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal),
      ...createWindsurfNativeThreads(),
      status: () => getWindsurfStatus(options.host.rootDir),
      open: payload => openWindsurfIde((payload ?? {}) as { executable?: string; workspace?: string })
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {}, invoke),
      ...createWindsurfControlOperations({
        getWindsurfStatus: () => invoke<Record<string, unknown>>("status", {}),
        openWindsurf: request => invoke<Record<string, unknown>>("open", request)
      })
    ],
    dispose: async () => undefined
  };
}

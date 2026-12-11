import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { createZedControlOperations } from "../manager/zedControlOperations.js";
import { getZedStatus, openZedEditor } from "../manager/zedControlService.js";
import { createZedNativeThreads } from "../zedNativeThreads.js";

export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  signal: AbortSignal
): AgentOwnedManager {
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal),
      ...createZedNativeThreads(),
      status: () => getZedStatus(options.host.rootDir),
      open: payload => openZedEditor((payload ?? {}) as { executable?: string; workspace?: string })
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {}, invoke),
      ...createZedControlOperations({
        getZedStatus: () => invoke<Record<string, unknown>>("status", {}),
        openZed: request => invoke<Record<string, unknown>>("open", request)
      })
    ],
    dispose: async () => undefined
  };
}

import { getClineStatus, openClineIde } from "../manager/clineControlService.js";
import { createClineControlOperations } from "../manager/clineControlOperations.js";
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";

export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  // This package owns no long-lived child process: each delivery is an independent
  // one-shot `cline` run, so there is nothing to stop when the plugin retires.
  void signal;
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal, { model: "clineModel" }),
      status: async () => await getClineStatus(options.host.rootDir),
      "open-ide": (payload: unknown) => openClineIde((payload ?? {}) as Readonly<{ executable?: string; folder?: string }>)
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {}, invoke),
      ...createClineControlOperations({
        getClineStatus: () => invoke<Record<string, unknown>>("status", {}),
        openClineIde: request => invoke<Record<string, unknown>>("open-ide", request)
      })
    ]
  };
}

import { getTraeStatus, openTraeIde, traeManualCommands } from "../manager/traeControlService.js";
import { createTraeControlOperations } from "../manager/traeControlOperations.js";
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";

export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  // This package owns no long-lived child process: each delivery is an independent
  // one-shot `traecli exec`, so there is nothing to stop when the plugin retires.
  void signal;
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal, { model: "traeModel" }),
      status: async () => ({
        ...(await getTraeStatus(options.host.rootDir)),
        commands: traeManualCommands()
      }),
      "open-ide": (payload: unknown) => openTraeIde((payload ?? {}) as Readonly<{ executable?: string }>)
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {}, invoke),
      ...createTraeControlOperations({
        getTraeStatus: () => invoke<Record<string, unknown>>("status", {}),
        openTraeIde: request => invoke<Record<string, unknown>>("open-ide", request)
      })
    ]
  };
}

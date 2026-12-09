import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { createRooCodeControlOperations } from "../manager/rooCodeControlOperations.js";
import { getRooCodeStatus, openRooCodeIde } from "../manager/rooCodeControlService.js";

export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  signal: AbortSignal
): AgentOwnedManager {
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal, { model: "rooModel", provider: "rooProvider" }),
      status: async () => await getRooCodeStatus(options.host.rootDir),
      "open-ide": (payload: unknown) => openRooCodeIde((payload ?? {}) as Readonly<{ executable?: string; workspace?: string }>)
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {}, invoke),
      ...createRooCodeControlOperations({
        getRooCodeStatus: () => invoke<Record<string, unknown>>("status", {}),
        openRooCodeIde: request => invoke<Record<string, unknown>>("open-ide", request)
      })
    ],
    // This package owns no long-lived child process: each delivery is an independent
    // one-shot `roo` run, so there is nothing to stop when the plugin retires.
    dispose: async () => undefined
  };
}

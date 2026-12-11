import { getTraeStatus, openTraeIde, traeManualCommands } from "../manager/traeControlService.js";
import { createTraeControlOperations } from "../manager/traeControlOperations.js";
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { createAcpSessionOperations } from "@rabiroute/host-api/agentAdapters/managerAcpSessions";
import { traeBinary } from "../traeDiscovery.js";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";

export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal, { model: "traeModel" }),
      ...createAcpSessionOperations({ label: "TRAE CLI", source: "trae",
        launch: () => ({ executable: traeBinary(), args: ["acp", "serve"] }) }, signal),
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

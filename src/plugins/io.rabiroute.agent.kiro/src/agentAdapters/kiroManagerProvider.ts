import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { createAcpSessionOperations } from "@rabiroute/host-api/agentAdapters/managerAcpSessions";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { getKiroStatus } from "./kiroManagerApi.js";
import { createKiroStatusOperations } from "../manager/kiroStatusOperations.js";
import { kiroCommand } from "../kiroCli.js";

export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  signal: AbortSignal
): AgentOwnedManager {
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal),
      ...createAcpSessionOperations({ label: "Kiro", source: "kiro", launch: () => ({ executable: kiroCommand(), args: ["acp"] }) }, signal),
      status: () => getKiroStatus()
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {}, invoke),
      ...createKiroStatusOperations({ getKiroStatus: () => invoke("status", {}) })
    ],
    dispose: async () => undefined
  };
}

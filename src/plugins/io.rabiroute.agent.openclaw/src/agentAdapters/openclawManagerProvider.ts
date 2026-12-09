import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { getOpenClawStatus } from "./openclawManagerApi.js";

/**
 * Manager-side provider. It owns only read-only OpenClaw discovery plus the
 * published scan contract; the gateway probe never starts QClaw or the OpenClaw
 * gateway, and never writes `~/.openclaw`.
 */
export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  signal: AbortSignal
): AgentOwnedManager {
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal),
      status: () => getOpenClawStatus()
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(
        descriptor.type,
        {},
        invoke,
        ["/api/scan/agents/openclaw"],
        ["agent.adapters.openclaw.get"]
      )
    ],
    dispose: async () => {
      /* No timers, sockets or child processes survive a scan. */
    }
  };
}

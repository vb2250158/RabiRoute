import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { scanDoubaoCli } from "./discovery.js";
import { createDoubaoSessionOperations } from "./sessions.js";

export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal),
      ...createDoubaoSessionOperations(signal),
      async scan(_payload, invocation) {
        invocation?.assertCurrent?.();
        const scanSignal = invocation?.signal ? AbortSignal.any([signal, invocation.signal]) : signal;
        const result = await scanDoubaoCli({ signal: scanSignal });
        invocation?.assertCurrent?.();
        return result;
      }
    },
    apiOperations: invoke => createAgentScanOperations(descriptor.type, {}, invoke)
  };
}

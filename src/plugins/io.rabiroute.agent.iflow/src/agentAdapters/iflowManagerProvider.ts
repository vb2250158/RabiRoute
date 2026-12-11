import { IflowControlService } from "../manager/iflowControlService.js";
import { createIflowControlOperations } from "../manager/iflowControlOperations.js";
import { getIflowStatus } from "./iflowManagerApi.js";
import { createIflowSessionOperations } from "../sessions.js";
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";

export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  const service = new IflowControlService();
  let stopping: Promise<void> | undefined;
  const stop = () => stopping ??= service.stop();
  const abort = () => {
    void stop().catch(() => {
    });
  };
  signal.addEventListener("abort", abort, {
    once: true
  });
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal, {
        model: "iflowModel"
      }),
      ...createIflowSessionOperations(signal, () => options.host.readOnly()),
      status: () => getIflowStatus(),
      install: () => service.install()
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(
        descriptor.type,
        { home: null, cliBin: null, limit: 400 },
        invoke,
        ["/api/scan/agents/iflow"],
        ["agent.adapters.iflow.scan"]
      ),
      ...createIflowControlOperations({
        installIflowCli: () => invoke("install", {}),
        getIflowStatus: () => invoke("status", {})
      })
    ],
    dispose: async () => {
      signal.removeEventListener("abort", abort);
      await stop();
    }
  };
}

import { codebuddyHomeDir } from "../codebuddyHome.js";
import { createCodebuddyThreads } from "../codebuddyThreads.js";
import { probeCodebuddyAuth } from "../codebuddyCli.js";
import { createCodebuddyControlOperations } from "./codebuddyControlOperations.js";
import { getCodebuddyStatus } from "./codebuddyManagerApi.js";
import {
  commonManagerOperations,
  createAgentScanOperations,
  type AgentOwnedManager
} from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";

/**
 * Manager operations owned by this package.
 *
 * `scan` runs in the package's own worker; `binding.read/configure` persist the
 * exact native session ID, visible name and workspace. Status and the explicit
 * login probe stay read-only or explicitly user-triggered — nothing here creates
 * a conversation.
 */
export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  signal: AbortSignal
): AgentOwnedManager {
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal, {
        codebuddyCliBin: "codebuddyCliBin",
        codebuddyPermissionMode: "codebuddyPermissionMode"
      }),
      ...createCodebuddyThreads(codebuddyHomeDir(), signal, () => options.host.readOnly()),
      status: () => getCodebuddyStatus(),
      "auth.check": () => probeCodebuddyAuth()
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {
        codebuddyLimit: 200,
        codebuddyOffset: 0,
        codebuddyQuery: null,
        codebuddyWorkspace: null
      }, invoke),
      ...createCodebuddyControlOperations({
        getStatus: async () => await invoke<Record<string, unknown>>("status", {}),
        checkAuth: async () => await invoke<Record<string, unknown>>("auth.check", {})
      })
    ],
    dispose: async () => {
      // The package owns no long-lived runtime: every delivery child is awaited
      // and reaped inside its own accepted request.
    }
  };
}

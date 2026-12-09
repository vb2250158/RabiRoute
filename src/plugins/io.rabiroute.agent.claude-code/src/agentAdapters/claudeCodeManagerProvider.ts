import { ClaudeCodeControlService, describeClaudeCodeInstallFailure } from "../manager/claudeCodeControlService.js";
import { getClaudeCodeStatus } from "./claudeCodeManagerApi.js";
import { createClaudeCodeControlOperations } from "./claudeCodeControlOperations.js";
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";

/** Manager-side owner: scanning, status and the explicit install/login hand-off. */
export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  signal: AbortSignal
): AgentOwnedManager {
  const service = new ClaudeCodeControlService();
  let stopping: Promise<void> | undefined;
  const stop = () => stopping ??= service.stop();
  const abort = () => { void stop().catch(() => undefined); };
  signal.addEventListener("abort", abort, { once: true });
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal, { model: "claudeModel" }),
      status: () => getClaudeCodeStatus(),
      install: () => service.install(),
      login: () => service.login()
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, { claudeLimit: 100, claudeOffset: 0, claudeQuery: null }, invoke, ["/api/scan/agents/claudeCode"]),
      ...createClaudeCodeControlOperations({
        installClaudeCode: () => invoke("install", {}),
        getClaudeCodeStatus: () => invoke("status", {}),
        describeInstallFailure: describeClaudeCodeInstallFailure,
        startClaudeCodeLogin: () => service.login()
      })
    ],
    dispose: async () => {
      signal.removeEventListener("abort", abort);
      await stop();
    }
  };
}

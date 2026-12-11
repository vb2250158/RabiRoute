import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { getCursorStatus } from "./cursorManagerApi.js";
import { createCursorNativeThreadOperations } from "../cursorNativeThreads.js";
import { createCursorStatusOperations } from "../manager/cursorStatusOperations.js";

export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  _signal: AbortSignal
): AgentOwnedManager {
  return {
    operations: {
      ...createCursorNativeThreadOperations(() => options.host.readOnly(), () => [
        process.env.CURSOR_CWD ?? "",
        ...Array.from(options.host.getRuntimes(), runtime => {
          const definition = runtime.definition as { cursorCwd?: string };
          return definition.cursorCwd ?? "";
        })
      ]),
      ...commonManagerOperations(options, descriptor, _signal),
      status: () => getCursorStatus()
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {}, invoke),
      ...createCursorStatusOperations({ getCursorStatus: () => invoke("status", {}) })
    ],
    dispose: async () => undefined
  };
}

import { getKiloStatus, openKiloIde } from "../manager/kiloControlService.js";
import { createKiloControlOperations } from "../manager/kiloControlOperations.js";
import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import type { NativeOwnerDelivery } from "@rabiroute/host-api/agentRequests/nativeOwnerDelivery";
import { createKiloThreads } from "../kiloThreads.js";

/**
 * This package owns no long-lived child process: each delivery is an independent
 * one-shot `kilo run`, so there is nothing to stop when the plugin retires.
 */
export function createManager(options: AgentManagerImplementationOptions, descriptor: AgentManagerDescriptor, signal: AbortSignal): AgentOwnedManager {
  const threads = createKiloThreads();
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal, { model: "kiloModel" }),
      "threads.list": payload => threads.list(payload),
      "threads.read": ({ threadId }) => threads.read(threadId),
      "threads.history": payload => threads.history(payload),
      "threads.send": (payload, invocation) => {
        if (options.host.readOnly()) throw new Error("Manager is read-only.");
        return threads.send(payload, invocation?.assertCurrent);
      },
      "endpoint.execute": (_payload, invocation) => {
        const args = invocation?.nativeArgs as [NativeOwnerDelivery, unknown, () => void | Promise<void>] | undefined;
        if (!args) throw new Error("Original Kilo Code endpoint invocation is required.");
        const [delivery, , assertAuthorized] = args;
        const { cwd, model, reasoningEffort, sandbox, dshDeliveryMode, workbuddyDeliveryMode, localImages } = delivery.executionOptions;
        if (model !== undefined || reasoningEffort !== undefined || sandbox !== undefined || dshDeliveryMode !== undefined
          || workbuddyDeliveryMode !== undefined || localImages?.length) {
          throw new Error("This Kilo Code entry accepts text using the CLI's existing configuration.");
        }
        return threads.send({ threadId: delivery.target.sessionId, prompt: delivery.prompt, cwd }, assertAuthorized);
      },
      status: async () => await getKiloStatus(options.host.rootDir),
      "open-ide": (payload: unknown) => openKiloIde((payload ?? {}) as Readonly<{ executable?: string; folder?: string }>)
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {}, invoke),
      ...createKiloControlOperations({
        getKiloStatus: () => invoke<Record<string, unknown>>("status", {}),
        openKiloIde: request => invoke<Record<string, unknown>>("open-ide", request)
      })
    ]
  };
}

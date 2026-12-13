import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { getOpenClawStatus } from "./openclawManagerApi.js";
import type { NativeOwnerDelivery } from "@rabiroute/host-api/agentRequests/nativeOwnerDelivery";
import { createOpenClawThreads } from "../openclawThreads.js";
import { installSkills, inspectSkills, openclawSkillDirectory } from "./openclawSkillInstallation.js";
import { autoSyncRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";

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
  const threads = createOpenClawThreads();
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal),
      "threads.list": payload => threads.list(payload),
      "threads.read": ({ threadId }) => threads.read(threadId),
      "threads.history": payload => threads.history(payload),
      "threads.send": (payload, invocation) => {
        if (options.host.readOnly()) throw new Error("Manager is read-only.");
        return threads.send(payload, invocation?.assertCurrent);
      },
      "endpoint.execute": (_payload, invocation) => {
        const args = invocation?.nativeArgs as [NativeOwnerDelivery, unknown, () => void | Promise<void>] | undefined;
        if (!args) throw new Error("Original OpenClaw endpoint invocation is required.");
        const [delivery, , assertAuthorized] = args;
        const { model, reasoningEffort, sandbox, dshDeliveryMode, workbuddyDeliveryMode, localImages } = delivery.executionOptions;
        if (model !== undefined || reasoningEffort !== undefined || sandbox !== undefined || dshDeliveryMode !== undefined
          || workbuddyDeliveryMode !== undefined || localImages?.length) {
          throw new Error("OpenClaw Gateway accepts text using the settings of the original session.");
        }
        return threads.send({ threadId: delivery.target.sessionId, prompt: delivery.prompt, deliveryId: delivery.deliveryId }, assertAuthorized);
      },
      status: () => getOpenClawStatus(),
      'skills.sync': payload => installSkills(options.host.packageRoot, Array.isArray(payload?.names) ? payload.names : undefined),
      'skills.inspect': () => inspectSkills(options.host.packageRoot)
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
    start() {
      // 安装与升级都会走到这里：把 Rabi 技能自动投影到本端技能目录。失败只记录，不影响适配器可用。
      if (!options.host.readOnly()) void autoSyncRabiSkills({ type: 'openclaw', packageRoot: options.host.packageRoot, targetRoot: openclawSkillDirectory(), signal });
    },
    dispose: async () => {
      /* No timers, sockets or child processes survive a scan. */
    }
  };
}

import { commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { createRooCodeControlOperations } from "../manager/rooCodeControlOperations.js";
import { getRooCodeStatus, openRooCodeIde } from "../manager/rooCodeControlService.js";
import type { NativeOwnerDelivery } from "@rabiroute/host-api/agentRequests/nativeOwnerDelivery";
import { createRooCodeThreads } from "../rooCodeThreads.js";
import { installSkills, inspectSkills, rooCodeSkillDirectory } from "./rooCodeSkillInstallation.js";
import { autoSyncRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";

export function createManager(
  options: AgentManagerImplementationOptions,
  descriptor: AgentManagerDescriptor,
  signal: AbortSignal
): AgentOwnedManager {
  const threads = createRooCodeThreads();
  return {
    operations: {
      ...commonManagerOperations(options, descriptor, signal, { model: "rooModel", provider: "rooProvider" }),
      "threads.list": payload => threads.list(payload),
      "threads.read": ({ threadId }) => threads.read(threadId),
      "threads.history": payload => threads.history(payload),
      "threads.send": (payload, invocation) => {
        if (options.host.readOnly()) throw new Error("Manager is read-only.");
        return threads.send(payload, invocation?.assertCurrent);
      },
      "endpoint.execute": (_payload, invocation) => {
        const args = invocation?.nativeArgs as [NativeOwnerDelivery, unknown, () => void | Promise<void>] | undefined;
        if (!args) throw new Error("Original Roo Code endpoint invocation is required.");
        const [delivery, , assertAuthorized] = args;
        const { cwd, model, reasoningEffort, sandbox, dshDeliveryMode, workbuddyDeliveryMode, localImages } = delivery.executionOptions;
        if (model !== undefined || reasoningEffort !== undefined || sandbox !== undefined || dshDeliveryMode !== undefined
          || workbuddyDeliveryMode !== undefined || localImages?.length) {
          throw new Error("This Roo Code entry accepts text using the CLI's existing configuration.");
        }
        return threads.send({ threadId: delivery.target.sessionId, prompt: delivery.prompt, cwd }, assertAuthorized);
      },
      status: async () => await getRooCodeStatus(options.host.rootDir),
      "open-ide": (payload: unknown) => openRooCodeIde((payload ?? {}) as Readonly<{ executable?: string; workspace?: string }>),
      'skills.sync': payload => installSkills(options.host.packageRoot, Array.isArray(payload?.names) ? payload.names : undefined),
      'skills.inspect': () => inspectSkills(options.host.packageRoot)
    },
    apiOperations: invoke => [
      ...createAgentScanOperations(descriptor.type, {}, invoke),
      ...createRooCodeControlOperations({
        getRooCodeStatus: () => invoke<Record<string, unknown>>("status", {}),
        openRooCodeIde: request => invoke<Record<string, unknown>>("open-ide", request)
      })
    ],
    start() {
      // 安装与升级都会走到这里：把 Rabi 技能自动投影到本端技能目录。失败只记录，不影响适配器可用。
      if (!options.host.readOnly()) void autoSyncRabiSkills({ type: 'rooCode', packageRoot: options.host.packageRoot, targetRoot: rooCodeSkillDirectory(), signal });
    },
    // This package owns no long-lived child process: each delivery is an independent
    // one-shot `roo` run, so there is nothing to stop when the plugin retires.
    dispose: async () => undefined
  };
}

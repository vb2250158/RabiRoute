import { readClaudeSessions, resolveClaudeHome } from "../claudeCodeSessions.js";
import { ClaudeCodeControlService, describeClaudeCodeInstallFailure } from "../manager/claudeCodeControlService.js";
import { getClaudeCodeStatus } from "./claudeCodeManagerApi.js";
import { createClaudeCodeControlOperations } from "./claudeCodeControlOperations.js";
import { filterNativeAgentThreads, commonManagerOperations, createAgentScanOperations, type AgentOwnedManager } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import type { AgentManagerImplementationOptions } from "@rabiroute/host-api/manager/agentManagerHostPorts";
import type { AgentManagerDescriptor } from "@rabiroute/host-api/manager/agentManagerProviders";
import { installSkills, inspectSkills, claudeCodeSkillDirectory } from "./claudeCodeSkillInstallation.js";
import { autoSyncRabiSkills } from "@rabiroute/host-api/agentAdapters/agentSkillInstallation";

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
      "directory.list": async (input, invocation) => {
        const page = await readClaudeSessions(resolveClaudeHome(process.env).projectsRoot, {
          limit: 500, offset: input.offset, signal: invocation?.signal
        });
        invocation?.assertCurrent?.();
        const rows = page.sessions.map(({ id, name, updatedAt, projectPath }) =>
          ({ id, title: name, updatedAt, cwd: projectPath, readOnly: true }));
        return { threads: filterNativeAgentThreads(rows, { ...input, offset: 0 }),
          nextOffset: page.nextOffset, complete: !page.hasMore && !page.unreadableProjects.length && page.total < 2000 };
      },
      status: () => getClaudeCodeStatus(),
      install: () => service.install(),
      login: () => service.login(),
      'skills.sync': payload => installSkills(options.host.packageRoot, Array.isArray(payload?.names) ? payload.names : undefined),
      'skills.inspect': () => inspectSkills(options.host.packageRoot)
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
    start() {
      // 安装与升级都会走到这里：把 Rabi 技能自动投影到本端技能目录。失败只记录，不影响适配器可用。
      if (!options.host.readOnly()) void autoSyncRabiSkills({ type: 'claudeCode', packageRoot: options.host.packageRoot, targetRoot: claudeCodeSkillDirectory(), signal });
    },
    dispose: async () => {
      signal.removeEventListener("abort", abort);
      await stop();
    }
  };
}

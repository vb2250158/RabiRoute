import { discoverAiderEnvironment } from "../aiderDiscovery.js";
import { redactAiderArgs } from "../aiderContract.js";

/**
 * Read-only status for the card's action bar; never installs, logs in or sends a prompt.
 *
 * Every call re-reads the machine so the UI never shows a cached "installed" or
 * "credential present" fact. Nothing here writes to the workspace or to user config.
 */
export async function getAiderStatus(rootDir: string): Promise<Record<string, unknown>> {
  const environment = await discoverAiderEnvironment({ stateRoot: rootDir });
  return {
    installed: environment.cli.detected,
    bin: environment.cli.bin,
    binSource: environment.cli.binSource,
    launchKind: environment.cli.launch.kind,
    version: environment.cli.version,
    versionSource: environment.cli.versionSource,
    model: environment.model,
    modelSource: environment.modelSource,
    credentials: environment.credentials,
    gitMode: environment.gitMode,
    extraArgs: redactAiderArgs(environment.extraArgs),
    ...(environment.extraArgsError ? { extraArgsError: environment.extraArgsError } : {}),
    configFiles: environment.configFiles,
    envFiles: environment.envFiles,
    cacheDir: environment.downloadableCacheDir,
    projects: environment.projects.map(project => ({
      path: project.path,
      updatedAt: project.updatedAt ?? null,
      insideGitRepository: project.insideGitRepository,
      hasChatHistory: Boolean(project.chatHistoryPath),
      hasInputHistory: Boolean(project.inputHistoryPath)
    })),
    capabilities: environment.capabilities,
    warnings: [...environment.warnings]
  };
}

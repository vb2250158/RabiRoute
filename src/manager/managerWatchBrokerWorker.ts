import { getTimeoutMs } from "../shared/timeoutSettings.js";
import { pluginTreeSnapshot } from "./pluginWatchSnapshot.js";
import type { PluginWatchSelection } from "./pluginWatchPolicy.js";
import { collectWatchedConfigFiles, configFilesSnapshot, type ConfigFileStamp } from "./configWatchSnapshot.js";
import { adapterConfigPath, personaConfigPath, roleConnectionConfigPath } from "../shared/routePaths.js";
import { sanitizeRoleId } from "../shared/routeIdentity.js";

export type ConfigWatchSnapshotRequest = {
  kind?: "config";
  routeRoot: string;
  rolesRoot: string;
  explicitFiles?: readonly string[];
  operationTimeoutMs?: number;
};

export type PluginTreeWatchSnapshotRequest = {
  kind: "plugin_tree";
  roots: readonly string[];
  selection?: PluginWatchSelection;
  operationTimeoutMs?: number;
};

export type ManagerWatchSnapshotRequest = ConfigWatchSnapshotRequest | PluginTreeWatchSnapshotRequest;

export type ManagerWatchSnapshotResult = {
  files: string[];
  snapshot: string;
  pluginGroups?: Record<string, string>;
  configStamps?: readonly ConfigFileStamp[];
  partial: boolean;
  errors: string[];
};

export type ManagerWatchWorkerResponse =
  | { ok: true; result: ManagerWatchSnapshotResult }
  | { ok: false; message: string; stack?: string };

async function configSnapshot(request: ConfigWatchSnapshotRequest): Promise<ManagerWatchSnapshotResult> {
  const timeoutMs = Math.max(1, request.operationTimeoutMs ?? getTimeoutMs("backend.manager.managerWatchBrokerWorker.configSnapshot.Math.max.operationTimeoutMs", 1_500));
  const discovered = await collectWatchedConfigFiles({
    routeRoot: request.routeRoot,
    rolesRoot: request.rolesRoot,
    explicitFiles: request.explicitFiles,
    timeoutMs,
    adapterConfigPath: name => adapterConfigPath(request.routeRoot, name),
    personaConfigPath: name => personaConfigPath(request.rolesRoot, name),
    roleConnectionConfigPath: name => roleConnectionConfigPath(request.rolesRoot, name),
    includeDirectory: name => Boolean(sanitizeRoleId(name))
  });
  const snapshot = await configFilesSnapshot(discovered.files, timeoutMs);
  const errors = [...discovered.errors, ...snapshot.errors];
  return {
    files: discovered.files,
    snapshot: snapshot.snapshot,
    configStamps: [...snapshot.stamps, ...discovered.timedOutFiles.map(file => [file, null] as const)],
    partial: errors.length > 0,
    errors
  };
}

async function execute(request: ManagerWatchSnapshotRequest): Promise<ManagerWatchSnapshotResult> {
  return request.kind === "plugin_tree"
    ? pluginTreeSnapshot(request)
    : configSnapshot(request);
}

let responseExitPending = false;

function sendAndExit(message: ManagerWatchWorkerResponse): void {
  if (!process.send || !process.connected) process.exit(1);
  responseExitPending = true;
  process.send(message, error => {
    if (process.connected) process.disconnect();
    process.exit(error ? 1 : 0);
  });
}

if (!process.send) {
  throw new Error("Manager watch worker requires an IPC channel.");
}

process.once("disconnect", () => {
  if (responseExitPending) return;
  process.removeAllListeners("message");
  process.exit(0);
});

process.once("message", (request: ManagerWatchSnapshotRequest) => {
  void execute(request)
    .then(result => sendAndExit({ ok: true, result }))
    .catch(error => sendAndExit({
      ok: false,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined
    }));
});

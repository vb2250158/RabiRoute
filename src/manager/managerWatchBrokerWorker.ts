import { getTimeoutMs } from "../shared/timeoutSettings.js";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { pluginWatchRule, type PluginWatchSelection } from "./pluginWatchPolicy.js";
import { collectWatchedConfigFiles, configFilesSnapshot } from "./configWatchSnapshot.js";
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
  partial: boolean;
  errors: string[];
};

export type ManagerWatchWorkerResponse =
  | { ok: true; result: ManagerWatchSnapshotResult }
  | { ok: false; message: string; stack?: string };

function errorSummary(target: string, error: unknown): string {
  const code = typeof error === "object" && error && "code" in error
    ? String((error as { code?: unknown }).code || "")
    : "";
  const message = error instanceof Error ? error.message : String(error);
  return `${target}: ${code ? `${code} ` : ""}${message}`.trim();
}

async function bounded<T>(operation: Promise<T>, timeoutMs: number, target: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(Object.assign(
          new Error(`timed out after ${timeoutMs}ms`),
          { code: "ETIMEDOUT", watchTarget: target }
        )), timeoutMs);
        timer.unref?.();
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function ignoredPluginEntry(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/");
  return normalized.includes(".runtime") || normalized.endsWith(".tmp");
}

const PLUGIN_SNAPSHOT_BATCH_SIZE = 32;

async function pluginTreeSnapshot(
  request: PluginTreeWatchSnapshotRequest
): Promise<ManagerWatchSnapshotResult> {
  const timeoutMs = Math.max(1, request.operationTimeoutMs ?? getTimeoutMs("backend.manager.managerWatchBrokerWorker.pluginTreeSnapshot.Math.max.operationTimeoutMs", 1_500));
  const errors: string[] = [];
  const rows: string[] = [];
  const files: string[] = [];
  const groups = new Map<string, string[]>();
  const incomplete = new Set<string>();
  const pending = [...new Set(request.roots.map(value => path.resolve(value)))].map(root => ({
    root, target: root, directory: true, group: "",
    rule: request.selection && pluginWatchRule(request.selection, root)
  }));

  const visit = async ({ root, target, directory, group, rule }: (typeof pending)[number]): Promise<void> => {
    if (!directory) {
      if (!rule) files.push(target);
      try {
        const stat = await bounded(fs.promises.stat(target), timeoutMs, target);
        const row = `${target}|${stat.mtimeMs}|${stat.size}`;
        if (rule) {
          let values = groups.get(group);
          if (!values) groups.set(group, values = []);
          values.push(row);
        } else rows.push(row);
      } catch (error) {
        errors.push(errorSummary(target, error));
        if (rule) incomplete.add(group);
        rows.push(`${target}|unavailable`);
      }
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = await bounded(
        fs.promises.readdir(target, { withFileTypes: true }),
        timeoutMs,
        target
      );
    } catch (error) {
      errors.push(errorSummary(target, error));
      if (rule && target !== root) incomplete.add(group);
      return;
    }
    for (const entry of entries) {
      const child = path.join(target, entry.name);
      const relative = path.relative(root, child);
      if (ignoredPluginEntry(relative)) continue;
      const childGroup = rule ? rule.group(relative) : "";
      if (childGroup === undefined) continue;
      if (entry.isDirectory() || entry.isFile()) {
        pending.push({ root, target: child, directory: entry.isDirectory(), rule,
          group: rule ? rule.snapshotKey(childGroup) : childGroup });
      }
    }
  };

  // Bound filesystem work across all roots while keeping the published snapshot deterministic.
  while (pending.length > 0) {
    const batch = pending.splice(-PLUGIN_SNAPSHOT_BATCH_SIZE);
    await Promise.all(batch.map(visit));
  }
  files.sort((left, right) => left.localeCompare(right));
  rows.sort((left, right) => left.localeCompare(right));
  errors.sort((left, right) => left.localeCompare(right));
  if (request.selection) {
    // The broker watches the roots, not individual files. Keep large path lists in the worker.
    const pluginGroups = Object.fromEntries([...groups.keys()].sort()
      .filter(key => !incomplete.has(key))
      .map(key => [key, createHash("sha256").update(JSON.stringify(groups.get(key)!.sort())).digest("hex")]));
    return { files: [], snapshot: JSON.stringify(pluginGroups), pluginGroups, partial: errors.length > 0, errors };
  }
  return {
    files,
    snapshot: rows.join("\n"),
    partial: errors.length > 0,
    errors
  };
}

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

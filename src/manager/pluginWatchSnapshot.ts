import { getTimeoutMs } from "../shared/timeoutSettings.js";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { pluginWatchRule } from "./pluginWatchPolicy.js";
import type { ManagerWatchSnapshotResult, PluginTreeWatchSnapshotRequest } from "./managerWatchBrokerWorker.js";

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

const MAX_PLUGIN_READS = 32;

export async function pluginTreeSnapshot(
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

  // A timeout ends our wait, but the OS read still occupies a slot until it settles.
  let outstanding = 0;
  function read<T>(operation: Promise<T>, target: string) {
    outstanding++;
    return bounded(operation.finally(() => { outstanding--; }), timeoutMs, target);
  }

  const visit = async ({ root, target, directory, group, rule }: (typeof pending)[number]): Promise<void> => {
    if (!directory) {
      if (!rule) files.push(target);
      try {
        const stat = await read(fs.promises.stat(target), target);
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
      entries = await read(fs.promises.readdir(target, { withFileTypes: true }), target);
    } catch (error) {
      errors.push(errorSummary(target, error));
      if (rule && (target !== root || rule.hasProfiles)) incomplete.add(group);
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

  // Refill each available slot as soon as a file or directory finishes. One
  // slow read must not delay unrelated packages in the rest of the tree.
  await new Promise<void>((resolve, reject) => {
    let visiting = 0;
    let failed = false;
    function pump() {
      if (failed) return;
      while (pending.length && visiting < MAX_PLUGIN_READS && outstanding < MAX_PLUGIN_READS) {
        visiting++;
        void visit(pending.pop()!).then(() => {
          visiting--;
          pump();
        }, error => {
          failed = true;
          reject(error);
        });
      }
      if (!visiting) resolve();
    }
    pump();
  });
  errors.sort((left, right) => left.localeCompare(right));
  if (pending.length) {
    // All read slots timed out. An unvisited subtree can contain more files
    // from any group. Keep the last published digests until the next scan.
    return { files: [], snapshot: "", partial: true, errors };
  }
  files.sort((left, right) => left.localeCompare(right));
  rows.sort((left, right) => left.localeCompare(right));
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

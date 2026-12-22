import fs from "node:fs/promises";
import path from "node:path";
import { isPackageLoadWorker, managerPackageBatchSize, type BatchPreparation, type PluginPackageLoadTask } from "./pluginPackageLoader.js";
import { hashPluginPackage, loadPluginPackage } from "./packageLoader.js";
import { PluginPackageCatalog, readPluginProfile } from "./profile.js";
import type { PackageCatalogRoot, PluginPackageLoadReply, PluginPackageLoadRequest } from "./pluginPackageLoader.js";

function taskCatalog(roots: readonly PackageCatalogRoot[]) {
  return new PluginPackageCatalog(roots.map(root => root.path), {
    trustedInProcessRoots: roots.filter(root => root.inProcessTrusted).map(root => root.path)
  });
}

async function prepare(task: Extract<PluginPackageLoadTask, { kind: "package" }>, stagingId: string) {
  const catalog = taskCatalog(task.roots);
  const resolved = await catalog.resolve(task.packageId, task.version);
  const loaded = await loadPluginPackage(resolved.sourceRoot, task.runtimeRoot, task.host, { stagingId, layout: task.layout });
  if (loaded.manifest.id !== task.packageId || loaded.manifest.version !== task.version) throw new Error(`Plugin profile identity does not match package manifest: ${task.packageId}@${task.version}.`);
  if (loaded.execution === "in_process" && !resolved.inProcessTrusted) {
    throw new Error(`Plugin in_process execution is disabled by the configured trustedInProcessRoots: ${JSON.stringify(task.roots.filter(root => root.inProcessTrusted).map(root => root.path))}; package=${task.packageId}@${task.version}, root=${resolved.sourceRoot}. Change or clear RABIROUTE_PLUGIN_IN_PROCESS_ROOTS in the Manager startup environment (or trustedInProcessRoots in an embedded catalog).`);
  }
  return loaded;
}

async function cleanup(runtimeRoot: string, stagingId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(stagingId)) throw new Error("Invalid plugin staging cleanup identity.");
  const root = path.resolve(runtimeRoot), stagingRoot = path.join(root, ".staging");
  for (const directory of [root, stagingRoot]) {
    let stat;
    try { stat = await fs.lstat(directory); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Plugin staging cleanup root must be a plain directory.");
  }
  await fs.rm(path.join(stagingRoot, stagingId), { recursive: true, force: true });
}

export async function executePluginPackageLoad(request: PluginPackageLoadRequest): Promise<PluginPackageLoadReply> {
  try {
    const task = request.task;
    if (task.kind === "profile") return { id: request.id, ok: true, value: await readPluginProfile(task.profilePath) };
    if (task.kind === "cleanup") {
      await cleanup(task.runtimeRoot, task.stagingId);
      return { id: request.id, ok: true, value: undefined };
    }
    if (task.kind === "prepare") {
      if (!task.packages.length || task.packages.length > managerPackageBatchSize) throw new Error("Invalid Manager preparation batch size.");
      const items: BatchPreparation["items"][number][] = [];
      // Each job has exactly one private staging directory. Finish or clean
      // it before the next owner. No plugin code is executed in this process.
      for (const entry of task.packages) {
        try {
          const value = await prepare({ ...entry, kind: "package", host: "manager", runtimeRoot: task.runtimeRoot }, request.id);
          items.push({ value });
        } catch (error) {
          await cleanup(task.runtimeRoot, request.id);
          items.push({ error: error instanceof Error ? error.message : String(error) });
        }
      }
      return { id: request.id, ok: true, value: { items } };
    }
    if (task.kind === "check") {
      const matches: boolean[] = [];
      for (const pkg of task.packages) {
        try {
          const resolved = await taskCatalog(pkg.roots).resolve(pkg.packageId, pkg.version);
          matches.push(resolved.sourceRoot === pkg.sourceRoot
            && await hashPluginPackage(resolved.sourceRoot) === pkg.revision
            && await hashPluginPackage(pkg.runtimeRoot) === pkg.revision);
        } catch {
          // An ambiguous or unreadable entry must go through full preparation.
          matches.push(false);
        }
      }
      return { id: request.id, ok: true, value: matches };
    }
    return { id: request.id, ok: true, value: await prepare(task, request.id) };
  } catch (error) { return { id: request.id, ok: false, error: error instanceof Error ? error.message : String(error) }; }
}

if (isPackageLoadWorker) {
  let complete = false;
  process.once("disconnect", () => { if (!complete) process.exit(1); });
  process.once("message", (request: PluginPackageLoadRequest) => {
    void executePluginPackageLoad(request).then(reply => {
      complete = true;
      process.send?.(reply, () => process.disconnect?.());
    });
  });
}

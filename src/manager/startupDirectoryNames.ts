import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { parentPort, workerData } from "node:worker_threads";

export type DirectoryRead = Readonly<{
  requestId: string;
  attemptToken: string;
  root: string;
  catalog: "roles" | "routes";
}>;

export function startupDirectoryNames(entries: readonly Dirent[], sanitize: (name: string) => string): string[] {
  return entries.filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && sanitize(entry.name) === entry.name)
    .map(entry => entry.name).sort((left, right) => left.localeCompare(right));
}

async function readNames(task: DirectoryRead): Promise<string[]> {
  // Node strips the worker's types in a source run. Use the matching identity module without a tsx loader.
  const identity: typeof import("../shared/routeIdentity.js") = await import(new URL(
    import.meta.url.endsWith(".ts") ? "../shared/routeIdentity.ts" : "../shared/routeIdentity.js", import.meta.url
  ).href);
  try {
    const entries = await readdir(task.root, { withFileTypes: true });
    return startupDirectoryNames(entries, task.catalog === "routes" ? identity.sanitizeConfigName : identity.sanitizeRoleId);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

if (parentPort && workerData?.kind === "startup-directory") {
  const task: DirectoryRead = workerData.task;
  parentPort.postMessage({ ...task, names: await readNames(task) });
}

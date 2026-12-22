import { createHash } from "node:crypto";
import type { BigIntStats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { LoadedPluginPackage, LoadedPluginProfile, PluginGeneration, PluginPackageCatalog } from "../plugin-kernel/index.js";

type PublishedProfile = Pick<LoadedPluginProfile, "packages" | "loadFailures">;
type CurrentRecords = Pick<PluginGeneration, "records">;

export function watchPathKey(value: string): string {
  return process.platform === "win32" ? value.toLowerCase() : value;
}

// Catalog paths are <encoded package id>/<version>/... . Replacing the whole
// package directory invalidates all its versions, not the rest of the catalog.
export function packagePaths(id: string, version: string): [string, string] {
  const directory = watchPathKey(encodeURIComponent(id));
  return [directory, path.join(directory, watchPathKey(version))];
}

// Retained activations cannot prove recovery. An edit back to their exact
// bytes must still retry preparation, without disabling other packages.
export function rejectedPackagePaths(loaded: PublishedProfile | undefined, current: CurrentRecords): Set<string> {
  const failed = new Set<string>();
  for (const failure of loaded?.loadFailures ?? []) {
    if (failure.packageId && failure.version) failed.add(packagePaths(failure.packageId, failure.version)[1]);
  }
  for (const record of current.records) {
    if (record.error) failed.add(packagePaths(record.identity.pluginId, record.identity.version)[1]);
  }
  return failed;
}

function publishedPackages(loaded: PublishedProfile, current: CurrentRecords) {
  const failed = rejectedPackagePaths(loaded, current);
  const packages = new Map<string, LoadedPluginPackage>();
  if (loaded.loadFailures.some(failure => !failure.packageId || !failure.version)) return packages;
  for (const entry of loaded.packages) {
    const key = packagePaths(entry.instance.package, entry.instance.version)[1];
    if (failed.has(key)) continue;
    if (packages.has(key) && packages.get(key) !== entry.package) {
      packages.delete(key);
      failed.add(key);
    } else packages.set(key, entry.package);
  }
  return packages;
}

function sameFile(before: BigIntStats, after: BigIntStats): boolean {
  return after.isFile() && before.dev === after.dev && before.ino === after.ino && before.size === after.size
    && before.mtimeNs === after.mtimeNs && before.ctimeNs === after.ctimeNs;
}

// fs.watch can report an NTFS last-access update as a file change. Only
// suppress a change when the source still matches the published revision.
// Renames, ambiguous paths and failed activations never use this shortcut.
export async function matchesPublishedFile(pkg: LoadedPluginPackage, target: string, before: BigIntStats): Promise<boolean> {
  if (!before.isFile() || !pkg.watchFiles?.length) return false;
  const relative = path.relative(pkg.sourceRoot, target).split(path.sep).join("/");
  const expected = pkg.watchFiles.find(file => file.relative === relative);
  if (!expected || before.size !== BigInt(expected.bytes) || path.resolve(pkg.sourceRoot, relative) !== target) return false;
  try {
    if (await fs.realpath(target) !== target) return false;
    const handle = await fs.open(target, "r");
    try {
      if (!sameFile(before, await handle.stat({ bigint: true }))) return false;
      // Keep the allocation bounded even if the file grows while we read.
      const bytes = Buffer.allocUnsafe(expected.bytes);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      if (bytesRead !== bytes.length || createHash("sha256").update(bytes).digest("hex") !== expected.sha256) return false;
      return sameFile(before, await fs.lstat(target, { bigint: true }));
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

/** One coalesced watcher batch. The owner swaps it before awaiting any I/O. */
export class GatewayPackageChanges {
  profile = false;
  private all = false;
  private readonly dirty = new Set<string>();
  private readonly compare = new Set<string>();
  private readonly changes = new Map<string, string>();

  add(root: string, event: string, filename: string | null, profilePaths?: ReadonlySet<string>): boolean {
    if (this.all && event !== "rename") return false;
    if (!filename || path.isAbsolute(filename) || filename.includes("\uFFFD") || filename.split(path.sep).includes("..")) {
      this.all = true;
    } else {
      const key = watchPathKey(filename.split(path.sep, 2).join(path.sep));
      if (profilePaths && !profilePaths.has(key)) return false;
      // Bound path storage during an extraction storm. A known rename
      // must still prepare the package even after a lost filename.
      if (event === "rename") this.dirty.add(key);
      else if (this.changes.size >= 256) this.compare.add(key);
      else this.changes.set(path.join(root, filename), key);
    }
    return true;
  }

  /** An empty set still refreshes profile/descriptor metadata. Undefined skips reconciliation. */
  async resolve(loaded: PublishedProfile, current: CurrentRecords,
    catalog: Pick<PluginPackageCatalog, "checkPublishedPackages">, stopped: () => boolean): Promise<Set<string> | undefined> {
    let published: ReturnType<typeof publishedPackages> | undefined;
    if (this.all || this.compare.size) {
      // A lost filename may hide a real edit, addition or removal. Check the
      // complete source and runtime revisions together in metadata workers.
      published = publishedPackages(loaded, current);
      const check = new Set<LoadedPluginPackage>();
      for (const entry of loaded.packages) {
        const [id, key] = packagePaths(entry.instance.package, entry.instance.version);
        if ((!this.all && !this.compare.has(id) && !this.compare.has(key)) || this.dirty.has(id) || this.dirty.has(key)) continue;
        const pkg = published.get(key);
        if (pkg) check.add(pkg);
        else this.dirty.add(key);
      }
      const confirmed = check.size
        ? await catalog.checkPublishedPackages([...check]).catch(() => new Set<LoadedPluginPackage>())
        : undefined;
      if (stopped()) return;
      for (const pkg of check) {
        if (!confirmed?.has(pkg)) this.dirty.add(packagePaths(pkg.manifest.id, pkg.manifest.version)[1]);
      }
    }
    for (const [target, key] of this.changes) {
      if (stopped()) return;
      if (this.all || this.compare.has(key) || this.dirty.has(key)) continue;
      // Windows also reports 'change' for directory access metadata. Directory
      // replacement uses 'rename'; a vanished file must still invalidate its owner.
      const before = await fs.lstat(target, { bigint: true }).catch(() => undefined);
      if (before?.isDirectory()) continue;
      if (before?.isFile()) {
        published ??= publishedPackages(loaded, current);
        const pkg = published.get(key);
        if (pkg && await matchesPublishedFile(pkg, target, before)) continue;
      }
      this.dirty.add(key);
    }
    if (this.profile || this.all || this.compare.size || this.dirty.size) return this.dirty;
  }
}

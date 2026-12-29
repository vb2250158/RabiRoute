import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import fs from "node:fs/promises";
import { isPackageLoadWorker } from "./pluginPackageLoader.js";
import path from "node:path";
import { parsePluginManifest } from "./manifest.js";
import type { PluginExecutionMode, PluginHost, PluginManifest } from "./types.js";

export const PLUGIN_MANIFEST_FILE = "rabi.plugin.json";

type WatchedFile = Readonly<{ relative: string; bytes: number; sha256: string }>;

export type LoadedPluginPackage = Readonly<{
  sourceRoot: string;
  runtimeRoot: string;
  manifest: PluginManifest;
  revision: string;
  entryPath: string;
  execution: PluginExecutionMode;
  /** Bounded hints from verified Gateway bytes. Never used to authorize execution. */
  watchFiles?: readonly WatchedFile[];
}>;

type PackageFile = Readonly<{ relative: string; absolute: string; bytes: number }>;

function ignored(name: string): boolean {
  return name === ".git" || name === "node_modules" || name === ".rabi-runtime";
}

function inside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

// A dedicated metadata process does exactly one job. Keeping the walk and
// reads there avoids thousands of thread-pool round trips during a watch burst.
// All hosts retain asynchronous I/O and the same traversal and digest rules.
const entriesIn = (directory: string) => isPackageLoadWorker
  ? readdirSync(directory, { withFileTypes: true }) : fs.readdir(directory, { withFileTypes: true });
const treeStat = (file: string) => isPackageLoadWorker ? lstatSync(file) : fs.lstat(file);
const readBytes = async (file: string) => isPackageLoadWorker ? readFileSync(file) : fs.readFile(file);

async function assertPlainDirectory(directory: string, field: string): Promise<void> {
  const stat = await treeStat(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`${field} must be a plain directory without symlink or reparse traversal.`);
  }
}

// Every metadata child owns a small amount of parallel local I/O. Observe the
// whole group before continuing or failing, including during staging cleanup.
const fileBatch = 4;
async function readBatch<T, R>(entries: readonly T[], read: (entry: T) => Promise<R>): Promise<R[]> {
  const results = await Promise.allSettled(entries.map(read));
  return results.map(result => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
}

async function visitPackage(directory: string, destination?: string, root = directory, files: PackageFile[] = []): Promise<PackageFile[]> {
  await assertPlainDirectory(directory, destination ? "Plugin package source" : "Plugin package directory");
  if (destination) await fs.mkdir(destination, { recursive: true });
  const entries = (await entriesIn(directory)).filter(entry => !ignored(entry.name));
  for (let i = 0; i < entries.length; i += fileBatch) {
    const batch = await readBatch(entries.slice(i, i + fileBatch), async entry => {
      const absolute = path.join(directory, entry.name);
      const relative = path.relative(root, absolute).replace(/\\/g, "/");
      const stat = await treeStat(absolute);
      if (entry.isSymbolicLink() || stat.isSymbolicLink()) {
        throw new Error(`Plugin package contains a symlink or reparse point: ${relative}.`);
      }
      const output = destination && path.join(destination, entry.name);
      if (stat.isDirectory()) return { kind: "directory" as const, absolute, output };
      if (!stat.isFile()) throw new Error(`Plugin package contains an unsupported filesystem entry: ${relative}.`);
      if (output) {
        if (isPackageLoadWorker) copyFileSync(absolute, output);
        else await fs.copyFile(absolute, output);
      } else return { kind: "file" as const, relative, absolute, bytes: stat.size };
      return undefined;
    });
    // Visit subdirectories in sequence to keep the limit independent of depth.
    for (const child of batch) {
      if (child?.kind === "directory") await visitPackage(child.absolute, child.output, root, files);
      else if (child) files.push(child);
    }
  }
  return files;
}

export function hashPluginPackage(packageRoot: string): Promise<string> {
  return digestPackage(packageRoot);
}

type ReleasedFiles = ReadonlyMap<string, { size: number; sha256: string }>;
export function verifyReleasedPluginPackage(packageRoot: string, expected: ReleasedFiles): Promise<string> {
  return digestPackage(packageRoot, undefined, expected);
}

async function digestPackage(packageRoot: string, watchFiles?: WatchedFile[], expected?: ReleasedFiles): Promise<string> {
  const digest = createHash("sha256");
  let watchBudget = 8 * 1024 * 1024;
  const files = await visitPackage(path.resolve(packageRoot));
  if (expected && expected.size !== files.length) throw new Error("Release package file count mismatch.");
  files.sort((left, right) => left.relative.localeCompare(right.relative));
  for (let i = 0; i < files.length;) {
    // Read large assets alone. Update the digest in the existing path order.
    let end = i + 1, bytes = files[i]!.bytes;
    while (end < files.length && end - i < fileBatch && bytes + files[end]!.bytes <= 2 * 1024 * 1024) {
      bytes += files[end++]!.bytes;
    }
    const batch = files.slice(i, end);
    const data = await readBatch(batch, file => readBytes(file.absolute));
    for (const [index, file] of batch.entries()) {
      const content = data[index]!;
      if (expected) {
        const fileRecord = expected.get(file.relative);
        if (!fileRecord || fileRecord.size !== content.length || fileRecord.sha256 !== createHash("sha256").update(content).digest("hex")) {
          throw new Error("Release package contents changed.");
        }
      }
      digest.update(file.relative, "utf8").update("\0").update(content).update("\0");
      // Reuse the immutable verification read. Unknown and oversized entries
      // take the normal package loading path when their watcher fires.
      if (watchFiles && watchFiles.length < 256 && file.relative.length <= 512
        && content.length <= Math.min(2 * 1024 * 1024, watchBudget)
        && path.resolve(packageRoot, file.relative) === file.absolute) {
        watchBudget -= content.length;
        watchFiles.push(Object.freeze({ relative: file.relative, bytes: content.length,
          sha256: createHash("sha256").update(content).digest("hex") }));
      }
    }
    i = end;
  }
  return digest.digest("hex");
}

async function resolveEntry(
  runtimeRoot: string,
  manifest: PluginManifest,
  host: PluginHost
): Promise<Readonly<{ entryPath: string; execution: PluginExecutionMode }>> {
  const entry = manifest.entries[host];
  if (!entry) throw new Error(`Plugin does not support host ${host}: ${manifest.id}.`);
  const relativeEntry = entry.execution === "declarative" ? entry.resource : entry.module;
  const entryPath = await resolvePluginPackageFile(runtimeRoot, relativeEntry);
  return Object.freeze({ entryPath, execution: entry.execution });
}

/** Resolve a declared resource through the same immutable package path boundary as its entry. */
export async function resolvePluginPackageFile(runtimeRoot: string, relativeEntry: string): Promise<string> {
  const runtimeReal = await fs.realpath(runtimeRoot);
  const lexicalEntry = path.resolve(runtimeRoot, relativeEntry);
  if (!inside(path.resolve(runtimeRoot), lexicalEntry)) {
    throw new Error("Plugin resource escapes its runtime package.");
  }
  const entryReal = await fs.realpath(lexicalEntry);
  if (!inside(runtimeReal, entryReal)) throw new Error("Plugin resource escapes its runtime package.");
  const stat = await fs.lstat(entryReal);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("Plugin resource is not a plain file.");
  return entryReal;
}

export async function verifyRuntimePackage(
  runtimeRoot: string,
  expected: Readonly<{ revision: string; id: string; version: string }>,
  host: PluginHost
): Promise<Pick<LoadedPluginPackage, "manifest" | "entryPath" | "execution" | "watchFiles">> {
  const watchFiles: WatchedFile[] | undefined = host === "gateway" ? [] : undefined;
  const revision = await digestPackage(runtimeRoot, watchFiles);
  if (revision !== expected.revision) throw new Error(`Existing plugin runtime revision failed integrity verification: ${expected.id}@${expected.version}.`);
  const manifest = parsePluginManifest(JSON.parse(await fs.readFile(path.join(runtimeRoot, PLUGIN_MANIFEST_FILE), "utf8")) as unknown);
  if (manifest.id !== expected.id || manifest.version !== expected.version) {
    throw new Error(`Existing plugin runtime identity mismatch: ${expected.id}@${expected.version}.`);
  }
  const entry = await resolveEntry(runtimeRoot, manifest, host);
  return Object.freeze({ manifest, ...entry, ...(watchFiles && { watchFiles: Object.freeze(watchFiles) }) });
}

async function runtimeDirectory(base: string, manifest: PluginManifest, layout: "revision" | undefined, create: boolean): Promise<string> {
  if (layout === "revision") return base;
  const identity = path.join(base, encodeURIComponent(manifest.id));
  if (create) await fs.mkdir(identity, { recursive: true });
  await assertPlainDirectory(identity, "Plugin runtime identity root");
  const version = path.join(identity, manifest.version);
  if (create) await fs.mkdir(version, { recursive: true });
  await assertPlainDirectory(version, "Plugin runtime version root");
  return version;
}

async function existingRevision(source: string, base: string, layout: "revision" | undefined) {
  const file = path.join(source, PLUGIN_MANIFEST_FILE);
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink()) return;
  const manifest = parsePluginManifest(JSON.parse(await fs.readFile(file, "utf8")) as unknown);
  let directory: string;
  try { directory = await runtimeDirectory(base, manifest, layout, false); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  // A source hash can identify a candidate, never authorize its runtime bytes.
  const revision = await hashPluginPackage(source);
  const target = path.join(directory, revision);
  try { await assertPlainDirectory(target, "Plugin runtime revision"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  return { target, revision, manifest };
}

async function verifiedPackage(source: string, target: string, revision: string, manifest: PluginManifest, host: PluginHost): Promise<LoadedPluginPackage> {
  const verified = await verifyRuntimePackage(target, { revision, id: manifest.id, version: manifest.version }, host);
  return Object.freeze({ sourceRoot: source, runtimeRoot: target, revision, ...verified });
}

export async function loadPluginPackage(sourceRoot: string, runtimeRoot: string, host: PluginHost,
  options: Readonly<{ stagingId?: string; layout?: "revision" }> = {}): Promise<LoadedPluginPackage> {
  const source = path.resolve(sourceRoot);
  const runtimeBase = path.resolve(runtimeRoot);
  await assertPlainDirectory(source, "Plugin package source");
  const stagingId = options.stagingId ?? randomUUID();
  if (!/^[0-9a-f-]{36}$/i.test(stagingId)) throw new Error("Plugin staging identity is invalid.");

  // A warm load verifies both trees without creating a staging directory or
  // requiring the runtime cache to be writable. Only a miss needs publication.
  let created = false;
  try { await assertPlainDirectory(runtimeBase, "Plugin runtime root"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    created = !!await fs.mkdir(runtimeBase, { recursive: true });
    await assertPlainDirectory(runtimeBase, "Plugin runtime root");
  }
  if (!created) {
    const existing = await existingRevision(source, runtimeBase, options.layout);
    if (existing) return verifiedPackage(source, existing.target, existing.revision, existing.manifest, host);
  }

  const stagingParent = path.join(runtimeBase, ".staging");
  await fs.mkdir(stagingParent, { recursive: true });
  await assertPlainDirectory(stagingParent, "Plugin staging root");
  const staging = path.join(stagingParent, stagingId);
  await fs.mkdir(staging);
  try {
    await visitPackage(source, staging);
    // The source may change after a cache miss. Only the staged bytes select
    // the revision that will be published.
    const revision = await hashPluginPackage(staging);
    const manifest = parsePluginManifest(JSON.parse(await fs.readFile(path.join(staging, PLUGIN_MANIFEST_FILE), "utf8")) as unknown);
    await resolveEntry(staging, manifest, host);

    const target = path.join(await runtimeDirectory(runtimeBase, manifest, options.layout, true), revision);
    try {
      await fs.rename(staging, target);
    } catch (error) {
      try {
        const targetStat = await fs.lstat(target);
        if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) throw error;
      } catch (targetError) {
        if ((targetError as NodeJS.ErrnoException).code === "ENOENT") throw error;
        throw targetError;
      }
      await fs.rm(staging, { recursive: true, force: true });
    }

    return await verifiedPackage(source, target, revision, manifest, host);
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

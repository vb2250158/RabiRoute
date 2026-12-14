import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { QoderDirectoryEntry, QoderProbe } from "./qoderDiscovery.js";

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

async function sessionFiles(directory: string, projects: boolean) {
  const entries = await fs.promises.readdir(directory, { withFileTypes: true }).catch(() => []);
  const rows: QoderDirectoryEntry[] = [];
  for (const entry of entries) {
    if (projects) {
      if (entry.isDirectory()) rows.push({ name: entry.name, isDirectory: true, isFile: false, size: 0, mtimeMs: 0 });
    } else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      const stat = await fs.promises.stat(path.join(directory, entry.name)).catch(() => undefined);
      if (stat) rows.push({ name: entry.name, isDirectory: false, isFile: true, size: stat.size, mtimeMs: stat.mtimeMs });
    }
  }
  return rows;
}

async function sessionHead(filename: string, maxBytes: number) {
  const handle = await fs.promises.open(filename, "r").catch(() => undefined);
  if (!handle) return;
  try {
    const buffer = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } catch { return undefined; }
  finally { await handle.close().catch(() => {}); }
}

function readDirectoryEntries(directory: string): readonly QoderDirectoryEntry[] | undefined {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const result: QoderDirectoryEntry[] = [];
  for (const entry of entries) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(path.join(directory, entry.name));
    } catch {
      continue;
    }
    result.push({
      name: entry.name,
      isDirectory: entry.isDirectory(),
      isFile: entry.isFile(),
      size: stat.size,
      mtimeMs: stat.mtimeMs
    });
  }
  return result;
}

/** Reads at most `maxBytes` so a large Qoder log never enters the scan's memory budget. */
function readTextHead(filename: string, maxBytes: number): string | undefined {
  let handle: number | undefined;
  try {
    handle = fs.openSync(filename, "r");
    const buffer = Buffer.alloc(maxBytes);
    const read = fs.readSync(handle, buffer, 0, maxBytes, 0);
    return buffer.subarray(0, read).toString("utf8");
  } catch {
    return undefined;
  } finally {
    if (handle !== undefined) {
      try {
        fs.closeSync(handle);
      } catch {
        // The read already finished; a close failure cannot corrupt scan results.
      }
    }
  }
}

function isFile(filename: string): boolean {
  try {
    return fs.statSync(filename).isFile();
  } catch {
    return false;
  }
}

function fileUpdatedAt(filename: string): number | undefined {
  try {
    const info = fs.statSync(filename, { throwIfNoEntry: false });
    return info?.isFile() ? info.mtimeMs : undefined;
  } catch { return undefined; }
}

function isDirectory(directory: string): boolean {
  try {
    return fs.statSync(directory).isDirectory();
  } catch {
    return false;
  }
}

/**
 * PATH lookup without starting a child process. The shipped Qoder dispatcher
 * resolves `qodercli` through `Get-Command -CommandType Application`, which
 * honours PATHEXT; scanning the same directories keeps the probe side-effect free.
 */
export function resolveCommandOnPath(
  env: Readonly<Record<string, string | undefined>>,
  command: string,
  fileProbe: (candidate: string) => boolean = isFile
): string | undefined {
  const pathValue = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
  if (!pathValue) return undefined;
  const extensions = (env.PATHEXT?.trim() || DEFAULT_PATHEXT)
    .split(";")
    .map(extension => extension.trim())
    .filter(Boolean);
  const candidates = [command, ...extensions.map(extension => `${command}${extension.toLowerCase()}`), ...extensions.map(extension => `${command}${extension.toUpperCase()}`)];
  for (const directory of pathValue.split(";")) {
    const trimmed = directory.trim().replace(/^"(.*)"$/, "$1");
    if (!trimmed) continue;
    for (const candidate of candidates) {
      const absolute = path.join(trimmed, candidate);
      if (fileProbe(absolute)) return absolute;
    }
  }
  return undefined;
}

/** Signal 0 reports existence and permission, never liveness of a specific handler. */
export function processIsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export type NodeQoderProbeOverrides = Readonly<{
  platform?: NodeJS.Platform;
  env?: Readonly<Record<string, string | undefined>>;
  homeDirectory?: string;
  listDirectory?: QoderProbe["listDirectory"];
  readTextFile?: QoderProbe["readTextFile"];
  fileUpdatedAt?: QoderProbe["fileUpdatedAt"];
  fileExists?: QoderProbe["fileExists"];
  directoryExists?: QoderProbe["directoryExists"];
  processAlive?: QoderProbe["processAlive"];
  resolveCommand?: QoderProbe["resolveCommand"];
}>;

export function createNodeQoderProbe(overrides: NodeQoderProbeOverrides = {}): QoderProbe {
  const env = overrides.env ?? process.env;
  return {
    platform: overrides.platform ?? process.platform,
    env,
    homeDirectory: overrides.homeDirectory ?? os.homedir(),
    ...(!overrides.listDirectory && { sessionFiles }),
    ...(!overrides.readTextFile && { sessionHead }),
    listDirectory: overrides.listDirectory ?? readDirectoryEntries,
    readTextFile: overrides.readTextFile ?? readTextHead,
    fileUpdatedAt: overrides.fileUpdatedAt ?? fileUpdatedAt,
    fileExists: overrides.fileExists ?? isFile,
    directoryExists: overrides.directoryExists ?? isDirectory,
    processAlive: overrides.processAlive ?? processIsAlive,
    resolveCommand: overrides.resolveCommand ?? (command => resolveCommandOnPath(env, command))
  };
}

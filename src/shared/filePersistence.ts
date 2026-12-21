import { getTimeoutMs } from "./timeoutSettings.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { recordDataMutationAudit } from "../observability/dataMutationAudit.js";
import { fileTimeToUnixMs, readWindowsLockProcessStart, reclaimWindowsFileLock } from "./windowsFileLock.js";

const lockWaitBuffer = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));

export type FileLockOptions = {
  timeoutMs?: number;
  staleMs?: number;
};

export type AtomicWriteFileOptions = {
  maxRenameAttempts?: number;
  retryDelayMs?: number;
  mode?: number;
  renameSync?: (source: string, destination: string) => void;
};

type FileLockRecord = {
  owner?: string;
  host?: string;
  pid?: number;
  createdAt?: number;
  processStartedAtFileTime?: string;
};

function parseFileLockRecord(contents: string): FileLockRecord | null {
  try {
    return JSON.parse(contents) as FileLockRecord;
  } catch {
    return null;
  }
}

function readFileLockRecord(lockPath: string): FileLockRecord | null {
  try {
    return parseFileLockRecord(fs.readFileSync(lockPath, "utf8"));
  } catch {
    return null;
  }
}

function sameHostProcessAlive(record: FileLockRecord | null, mtimeMs: number): boolean {
  // Legacy local lock records carried pid but no host. Treat their live owner
  // conservatively; elapsed wall time alone never authorizes taking its lock.
  if (!record || (typeof record.host === "string" && record.host && record.host.toLowerCase() !== os.hostname().toLowerCase())
    || !Number.isInteger(record.pid) || Number(record.pid) <= 0 || Number(record.pid) > 0x7fffffff) return false;
  const pid = Number(record.pid);
  if (process.platform !== "win32") {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ESRCH";
    }
  }
  const actualStart = readWindowsLockProcessStart(pid);
  if (actualStart === null) return false;
  if (actualStart === undefined) return true;
  if (record.processStartedAtFileTime !== undefined) {
    return typeof record.processStartedAtFileTime !== "string"
      || !/^[1-9]\d{0,19}$/.test(record.processStartedAtFileTime)
      || actualStart <= BigInt(record.processStartedAtFileTime);
  }
  // A recognizable legacy owner needs two timestamps that both predate the
  // current process. Allow for coarse timestamp precision on network shares.
  const createdAt = record.createdAt;
  return typeof record.owner !== "string" || !record.owner
    || typeof createdAt !== "number" || !Number.isFinite(createdAt) || createdAt <= 0
    || fileTimeToUnixMs(actualStart) <= Math.max(createdAt, mtimeMs) + 2_000;
}

function reclaimStaleFileLock(lockPath: string, staleMs: number): boolean {
  try {
    const before = fs.statSync(lockPath);
    const record = readFileLockRecord(lockPath);
    if (sameHostProcessAlive(record, before.mtimeMs) || Date.now() - before.mtimeMs < staleMs) return false;
    if (process.platform === "win32") {
      return reclaimWindowsFileLock(lockPath, (contents, mtimeMs) => Date.now() - mtimeMs >= staleMs
        && !sameHostProcessAlive(parseFileLockRecord(contents), mtimeMs));
    }
    const owner = String(record?.owner || "");
    const afterRecord = readFileLockRecord(lockPath);
    const after = fs.statSync(lockPath);
    if (String(afterRecord?.owner || "") !== owner
      || after.mtimeMs !== before.mtimeMs
      || after.size !== before.size) return false;
    fs.unlinkSync(lockPath);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return true;
    if (process.platform === "win32" && (code === "EPERM" || code === "EACCES" || code === "EBUSY")) return false;
    throw error;
  }
}

function releaseOwnedFileLock(lockPath: string, owner: string): void {
  try {
    if (readFileLockRecord(lockPath)?.owner === owner) fs.unlinkSync(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function isWindowsExclusiveCreateContention(error: unknown, lockPath: string): boolean {
  const failure = error as NodeJS.ErrnoException;
  return process.platform === "win32"
    && failure.code === "EPERM"
    && failure.syscall === "open"
    && typeof failure.path === "string"
    && path.resolve(failure.path) === path.resolve(lockPath);
}

export function acquireFileLockSync(
  lockPath: string,
  options: FileLockOptions = {}
): () => void {
  const timeoutMs = Math.max(1, Math.floor(options.timeoutMs ?? getTimeoutMs("backend.shared.filePersistence.acquireFileLockSync.Math.floor.timeoutMs", 5_000)));
  const staleMs = Math.max(timeoutMs, Math.floor(options.staleMs ?? 30_000));
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  const owner = `${os.hostname()}:${process.pid}:${randomUUID()}`;
  const processStartedAtFileTime = process.platform === "win32" ? readWindowsLockProcessStart(process.pid)?.toString() : undefined;
  while (true) {
    try {
      const descriptor = fs.openSync(lockPath, "wx");
      try {
        fs.writeFileSync(descriptor, `${JSON.stringify({ owner, host: os.hostname(), pid: process.pid, createdAt: Date.now(), processStartedAtFileTime })}\n`, "utf8");
        fs.fsyncSync(descriptor);
      } finally {
        fs.closeSync(descriptor);
      }
      break;
    } catch (error) {
      const code = String((error as NodeJS.ErrnoException).code || "");
      const windowsExclusiveCreateContention = isWindowsExclusiveCreateContention(error, lockPath);
      if (code !== "EEXIST" && !windowsExclusiveCreateContention) throw error;
      if (reclaimStaleFileLock(lockPath, staleMs)) continue;
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for file lock: ${lockPath}`);
      Atomics.wait(lockWaitBuffer, 0, 0, 10);
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseOwnedFileLock(lockPath, owner);
  };
}

export function withFileLockSync<T>(lockPath: string, action: () => T, options: FileLockOptions = {}): T {
  const release = acquireFileLockSync(lockPath, options);
  try { return action(); }
  finally { release(); }
}

function transientRenameError(error: unknown): boolean {
  return new Set(["EACCES", "EBUSY", "ENOTEMPTY", "EPERM"]).has(
    String((error as NodeJS.ErrnoException).code || "")
  );
}

type RenameFileOptions = {
  maxRenameAttempts?: number;
  retryDelayMs?: number;
  rename?: (source: string, destination: string) => Promise<void>;
  assertCurrent?: () => void;
};

/** Retry only the atomic filesystem replacement, never the surrounding business write. */
export async function renameFileWithRetry(
  source: string,
  destination: string,
  options: RenameFileOptions = {}
): Promise<void> {
  const maxAttempts = Math.max(1, Math.floor(options.maxRenameAttempts ?? 24));
  const retryDelayMs = Math.max(1, Math.floor(options.retryDelayMs ?? 25));
  const rename = options.rename ?? fs.promises.rename;
  for (let attempt = 1; ; attempt += 1) {
    // Revocation can also carry EPERM. Never classify it as file contention.
    options.assertCurrent?.();
    try {
      await rename(source, destination);
      return;
    } catch (error) {
      if (attempt >= maxAttempts || !transientRenameError(error)) throw error;
      // Windows/SMB readers can briefly deny replacement. Keep the destination
      // intact and yield the event loop; never unlink it to bypass the failure.
      await delay(Math.min(250, retryDelayMs * (2 ** Math.min(6, attempt - 1))));
    }
  }
}

function auditAtomicWrite(targetId: string, beforeRevision: string | undefined, startedAt: number,
  result: { bytes: Buffer } | { error: unknown }): void {
  const details = {
    group: "storage", owner: "file-persistence", action: beforeRevision ? "replace" : "create",
    target: { type: "file", id: targetId },
    dataSource: { kind: "file" as const, id: targetId },
    before: beforeRevision ? { revision: beforeRevision } : undefined,
    durationMs: Date.now() - startedAt
  };
  if ("error" in result) {
    recordDataMutationAudit({ ...details, level: "error", event: "atomic_file_replace_failed", outcome: "failed", error: result.error });
  } else {
    recordDataMutationAudit({ ...details, event: "atomic_file_replaced", outcome: "committed",
      after: { digest: createHash("sha256").update(result.bytes).digest("hex") } });
  }
}

/** The caller holds its writer lock until this returns. Readers can release
 * their old handles on the event loop while Windows retries the replacement. */
export async function atomicWriteFile(
  filePath: string,
  content: string | Buffer,
  options: RenameFileOptions & { mode?: number } = {}
): Promise<void> {
  const startedAt = Date.now(), targetId = path.basename(filePath);
  const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content);
  const beforeRevision = await fs.promises.stat(filePath).then(stat => `${stat.size}:${Math.floor(stat.mtimeMs)}`, () => undefined);
  const directory = path.dirname(filePath);
  const temporary = path.join(directory, `.${targetId}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`);
  let staged = false;
  try {
    await fs.promises.mkdir(directory, { recursive: true });
    const file = await fs.promises.open(temporary, "wx", options.mode ?? 0o666);
    staged = true;
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    await renameFileWithRetry(temporary, filePath, options);
    staged = false;
    auditAtomicWrite(targetId, beforeRevision, startedAt, { bytes });
  } catch (error) {
    auditAtomicWrite(targetId, beforeRevision, startedAt, { error });
    if (staged) {
      try { await fs.promises.rm(temporary, { force: true }); }
      catch (cleanup) { throw new AggregateError([error, cleanup], "Atomic write and temporary file cleanup failed.", { cause: error }); }
    }
    throw error;
  }
}

export function atomicWriteFileSync(
  filePath: string,
  content: string | Buffer,
  options: AtomicWriteFileOptions = {}
): void {
  const startedAt = Date.now();
  const targetId = path.basename(filePath);
  let beforeRevision: string | undefined;
  try {
    const current = fs.statSync(filePath);
    beforeRevision = `${current.size}:${Math.floor(current.mtimeMs)}`;
  } catch {
    beforeRevision = undefined;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`
  );
  // Windows readers may briefly hold a destination without FILE_SHARE_DELETE.
  // Keep the old file intact and retry the atomic rename for a bounded window;
  // never unlink the destination as a fallback because that creates a visible gap.
  const maxRenameAttempts = Math.max(1, Math.floor(options.maxRenameAttempts ?? 24));
  const retryDelayMs = Math.max(1, Math.floor(options.retryDelayMs ?? 25));
  const renameSync = options.renameSync ?? fs.renameSync;
  try {
    const descriptor = fs.openSync(temporary, "wx", options.mode ?? 0o666);
    try {
      fs.writeFileSync(descriptor, content);
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    for (let attempt = 1; ; attempt += 1) {
      try {
        renameSync(temporary, filePath);
        break;
      } catch (error) {
        if (attempt >= maxRenameAttempts || !transientRenameError(error)) throw error;
        const delay = Math.min(250, retryDelayMs * (2 ** Math.min(6, attempt - 1)));
        Atomics.wait(lockWaitBuffer, 0, 0, delay);
      }
    }
    const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    auditAtomicWrite(targetId, beforeRevision, startedAt, { bytes });
  } catch (error) {
    auditAtomicWrite(targetId, beforeRevision, startedAt, { error });
    throw error;
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

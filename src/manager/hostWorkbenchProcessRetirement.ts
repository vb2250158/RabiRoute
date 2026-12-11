import { lstat, open, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import type { ManagerHostIdentity } from "./hostLifecycle.js";
import { isWindowsHostGenerationJobAbsent, readWindowsHostJobNamespace } from "../runtime/windowsJobObject.mjs";

export type WorkbenchProcessLeaseReference = Readonly<{
  generation: string;
  machineId: string;
  attemptId: string;
  leaseId: string;
  startedAt: string;
}>;

export type HostWorkbenchProcessRetirement = WorkbenchProcessLeaseReference & Readonly<{
  kind: "host_generation_job_empty";
  hostOperationId: string;
  stoppedAt: string;
}>;

type HostRestartEvent = Readonly<{
  operationId: string;
  phase: "failure_detected" | "generation_stopped";
  timestamp: string;
  time: number;
  reason: string;
}>;

const hostId = /^[0-9a-f]{32}$/;
const leaseId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const auditName = /^lifecycle-audit-(\d{8})\.jsonl$/;
const utcTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|\+00:00)$/;
const maxAuditFileBytes = 8 * 1024 * 1024;

export type WorkbenchHostProcessScope = Readonly<{
  kind: "windows_host_generation_job";
  generation: string;
  machineId: string;
  namespace: "Local" | "Global";
  sessionId: number;
}>;

export type WorkbenchHostProcessReference = Readonly<{
  generation: string;
  machineId: string;
  attemptId: string;
  startedAt: string;
  hostProcessScope: unknown;
}>;

type WindowsHostJobObservation = Readonly<{
  current: typeof readWindowsHostJobNamespace;
  absent: typeof isWindowsHostGenerationJobAbsent;
}>;

const windowsHostJob = { current: readWindowsHostJobNamespace, absent: isWindowsHostGenerationJobAbsent };

export function createWorkbenchHostProcessRecovery(
  identity: ManagerHostIdentity | null,
  machineId: string,
  observation: WindowsHostJobObservation = windowsHostJob,
) {
  const generation = identity?.applicationGenerationId;
  let scope: WorkbenchHostProcessScope | undefined;
  try {
    const current = machineId && generation && hostId.test(generation) && observation.current(generation);
    if (current && generation) scope = Object.freeze({ ...current, kind: "windows_host_generation_job", generation, machineId });
  } catch {
    // An unverified local namespace cannot establish Workbench process retirement.
  }
  return {
    workbenchHostProcessScope: scope,
    queryWorkbenchHostProcessRetirement(reference: WorkbenchHostProcessReference) {
      const priorScope = reference.hostProcessScope as Partial<WorkbenchHostProcessScope> | null | undefined;
      const started = utcTimestamp.test(reference.startedAt) ? Date.parse(reference.startedAt) : NaN;
      if (!scope || priorScope?.kind !== scope.kind || reference.generation === scope.generation ||
        !hostId.test(reference.generation) || priorScope.generation !== reference.generation ||
        reference.machineId !== scope.machineId || priorScope.machineId !== scope.machineId ||
        priorScope.sessionId !== scope.sessionId || priorScope.namespace !== scope.namespace ||
        !leaseId.test(reference.attemptId) || !Number.isFinite(started) || started > Date.now()) return;
      try {
        if (!observation.absent(reference.generation, scope.namespace)) return;
      } catch {
        return;
      }
      return {
        kind: "host_generation_job_absent" as const,
        generation: reference.generation,
        machineId: reference.machineId,
        attemptId: reference.attemptId,
        startedAt: reference.startedAt,
        hostProcessScope: priorScope,
        stoppedAt: new Date().toISOString(),
      };
    },
  };
}

function utcDay(time: number): string {
  return new Date(time).toISOString().slice(0, 10).replaceAll("-", "");
}

function parseRestartEvent(line: string, generation: string, fileDay: string, started: number, now: number): HostRestartEvent | undefined {
  let row: Record<string, unknown>;
  try { row = JSON.parse(line); }
  catch { return undefined; } // A torn or foreign row is not a receipt.
  if (!row || row.schemaVersion !== 1 || row.actorKind !== "host-runtime" || row.operation !== "restart"
    || row.result !== "recovering" || row.requestedGenerationId !== generation
    || typeof row.operationId !== "string" || !hostId.test(row.operationId)
    || typeof row.timestamp !== "string" || !utcTimestamp.test(row.timestamp)
    || typeof row.reason !== "string" || !row.reason) return undefined;
  const phase = row.phase;
  if (phase !== "failure_detected" && phase !== "generation_stopped") return undefined;
  if (phase === "generation_stopped" && (row.resultState !== "stopped" || row.activeGenerationId !== null)) return undefined;
  const time = Date.parse(row.timestamp);
  if (!Number.isFinite(time) || time < started || time > now || utcDay(time) !== fileDay) return undefined;
  return { operationId: row.operationId, phase, timestamp: row.timestamp, time, reason: row.reason };
}

async function readAuditFile(file: string): Promise<string | undefined> {
  const expected = await lstat(file);
  if (!expected.isFile() || expected.isSymbolicLink() || expected.nlink !== 1 || expected.size > maxAuditFileBytes) return undefined;
  const handle = await open(file, "r");
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== expected.dev || opened.ino !== expected.ino
      || opened.size > maxAuditFileBytes) return undefined;
    const buffer = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    // The writer appends and flushes newline-delimited records. Never use a partial tail.
    const lastCompleteByte = buffer.lastIndexOf(10, offset - 1);
    return lastCompleteByte < 0 ? undefined : buffer.toString("utf8", 0, lastCompleteByte);
  } finally {
    await handle.close();
  }
}

/**
 * Fixture/read-only diagnostic projection. Do not install this as the live Host port:
 * the legacy Host diagnostics journal is unsigned and is not a trusted authority for
 * releasing a Workbench lease. The live port must verify a protected Host receipt.
 * This projection models the protocol using fixture journal and Workbench lease records;
 * it never recovers a tool exit code or attests to artifacts or external execution.
 */
export function createFixtureHostWorkbenchProcessRetirement(options: Readonly<{
  stateRoot: string;
  identity: ManagerHostIdentity | null;
  machineId: string;
}>): (reference: WorkbenchProcessLeaseReference) => Promise<HostWorkbenchProcessRetirement | undefined> {
  const { stateRoot, identity, machineId } = options;
  const currentGeneration = identity?.applicationGenerationId;
  return async reference => {
    const { generation, attemptId, leaseId: originalLeaseId, startedAt } = reference;
    const now = Date.now();
    const started = utcTimestamp.test(startedAt) ? Date.parse(startedAt) : NaN;
    if (!currentGeneration || !hostId.test(currentGeneration) || !path.isAbsolute(stateRoot)
      || !machineId || reference.machineId !== machineId || generation === currentGeneration || !hostId.test(generation)
      || !leaseId.test(attemptId) || !leaseId.test(originalLeaseId) || !Number.isFinite(started) || started > now) return undefined;

    let auditRoot: string;
    let files: string[];
    try {
      // Match Program.cs. Do not follow a junction/symlink below the selected Host state root.
      auditRoot = path.join(await realpath(stateRoot), "logs", "host");
      if (await realpath(auditRoot) !== auditRoot) return undefined;
      files = await readdir(auditRoot);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }

    const failures = new Map<string, HostRestartEvent>();
    const firstDay = utcDay(started);
    const lastDay = utcDay(now);
    for (const file of files.sort()) {
      const day = auditName.exec(file)?.[1];
      if (!day || day < firstDay || day > lastDay) continue;
      const content = await readAuditFile(path.join(auditRoot, file)).catch(error => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      });
      if (!content) continue;
      for (const line of content.split("\n")) {
        const event = parseRestartEvent(line, generation, day, started, now);
        if (!event) continue;
        if (event.phase === "failure_detected") {
          failures.set(event.operationId, event);
          continue;
        }
        const failure = failures.get(event.operationId);
        if (!failure || failure.reason !== event.reason || failure.time > event.time || event.time <= started) continue;
        return {
          kind: "host_generation_job_empty", generation, machineId, attemptId, leaseId: originalLeaseId, startedAt,
          hostOperationId: event.operationId, stoppedAt: event.timestamp,
        };
      }
    }
    return undefined;
  };
}

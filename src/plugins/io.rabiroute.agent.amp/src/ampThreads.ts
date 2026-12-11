import fs from "node:fs";
import path from "node:path";
import { atomicWriteFileSync } from "@rabiroute/host-api/shared/filePersistence";
import { normalizeAmpThreadId, normalizeAmpWorkspace } from "./ampContract.js";

/**
 * The adapter-owned thread ledger.
 *
 * Amp threads are cloud records (`ampcode.com/threads/T-…`); the CLI does not
 * publish a machine-readable local thread list. So the honest session source is
 * this ledger plus thread IDs already bound on a Route — exactly the same
 * boundary the Cursor CLI adapter uses. Entries are written only by a real
 * delivery, never by a scan.
 */
export type AmpThreadEntry = {
  threadId: string;
  name?: string;
  workspace?: string;
  /** ISO timestamp of the last real delivery into this thread. */
  updatedAt: string;
  deliveries: number;
  /** Creation is persisted before the first turn, separately from delivery success. */
  createdAt?: string;
  /** Gateway process that delivered last; lets one Route resume its own thread. */
  gatewayId?: string;
};

export type AmpThreadLedger = {
  version: 1;
  threads: Record<string, AmpThreadEntry>;
};

export function emptyAmpThreadLedger(): AmpThreadLedger {
  return { version: 1, threads: {} };
}

/** `dataDir/amp/threads.json` — one Route's own delivery ledger. */
export function ampThreadLedgerPath(dataDir: string): string {
  return path.join(dataDir, "amp", "threads.json");
}

export function parseAmpThreadLedger(value: unknown): AmpThreadLedger {
  const parsed = value as Partial<AmpThreadLedger> | undefined;
  if (!parsed || parsed.version !== 1 || !parsed.threads || typeof parsed.threads !== "object") {
    return emptyAmpThreadLedger();
  }
  const threads: Record<string, AmpThreadEntry> = {};
  for (const [key, raw] of Object.entries(parsed.threads)) {
    const entry = raw as Partial<AmpThreadEntry> | undefined;
    const threadId = normalizeAmpThreadId(entry?.threadId ?? key);
    if (!threadId) continue;
    threads[threadId] = {
      threadId,
      updatedAt: typeof entry?.updatedAt === "string" ? entry.updatedAt : new Date(0).toISOString(),
      deliveries: Number.isSafeInteger(entry?.deliveries) ? Number(entry?.deliveries) : 0,
      ...(typeof entry?.createdAt === "string" ? { createdAt: entry.createdAt } : {}),
      ...(typeof entry?.name === "string" && entry.name ? { name: entry.name } : {}),
      ...(typeof entry?.workspace === "string" && entry.workspace ? { workspace: entry.workspace } : {}),
      ...(typeof entry?.gatewayId === "string" && entry.gatewayId ? { gatewayId: entry.gatewayId } : {})
    };
  }
  return { version: 1, threads };
}

export function readAmpThreadLedgerSync(dataDir: string): AmpThreadLedger {
  try {
    return parseAmpThreadLedger(JSON.parse(fs.readFileSync(ampThreadLedgerPath(dataDir), "utf8")));
  } catch {
    return emptyAmpThreadLedger();
  }
}

export async function readAmpThreadLedger(dataDir: string): Promise<AmpThreadLedger> {
  try {
    return parseAmpThreadLedger(JSON.parse(await fs.promises.readFile(ampThreadLedgerPath(dataDir), "utf8")));
  } catch {
    return emptyAmpThreadLedger();
  }
}

export async function writeAmpThreadLedger(dataDir: string, ledger: AmpThreadLedger): Promise<void> {
  // The ledger is Route business data, so publication goes through the host
  // persistence owner: it creates the private temporary file, fsyncs, retries the
  // rename for Windows/SMB share violations, and records the shared storage audit
  // event. Hand-rolling writeFile + rename here would bypass that audit.
  atomicWriteFileSync(ampThreadLedgerPath(dataDir), `${JSON.stringify(ledger, null, 2)}\n`);
}

export type AmpThreadRecord = Readonly<{
  threadId: string;
  name?: string;
  workspace?: string;
  gatewayId?: string;
  deliveredAt: string;
}>;

/** Records one accepted delivery without dropping the previous name/workspace. */
export function recordAmpThreadDelivery(ledger: AmpThreadLedger, record: AmpThreadRecord): AmpThreadLedger {
  const threadId = normalizeAmpThreadId(record.threadId);
  if (!threadId) return ledger;
  const previous = ledger.threads[threadId];
  const next: AmpThreadEntry = {
    threadId,
    updatedAt: record.deliveredAt,
    deliveries: (previous?.deliveries ?? 0) + 1,
    ...(previous?.createdAt ? { createdAt: previous.createdAt } : {}),
    ...(record.name?.trim() || previous?.name ? { name: record.name?.trim() || previous?.name } : {}),
    ...(record.workspace?.trim() || previous?.workspace ? { workspace: record.workspace?.trim() || previous?.workspace } : {}),
    ...(record.gatewayId?.trim() || previous?.gatewayId ? { gatewayId: record.gatewayId?.trim() || previous?.gatewayId } : {})
  };
  return { version: 1, threads: { ...ledger.threads, [threadId]: next } };
}

export type AmpThreadReservation = Omit<AmpThreadRecord, "deliveredAt"> & { createdAt: string };

export function reserveAmpThread(ledger: AmpThreadLedger, record: AmpThreadReservation): AmpThreadLedger {
  const threadId = normalizeAmpThreadId(record.threadId);
  if (!threadId || ledger.threads[threadId]) return ledger;
  const entry = { ...record, threadId, updatedAt: "", deliveries: 0 };
  return { version: 1, threads: { ...ledger.threads, [threadId]: entry } };
}

export function ampThreadEntries(ledger: AmpThreadLedger): AmpThreadEntry[] {
  return Object.values(ledger.threads);
}

/** Newest first; entries without a readable time go last. */
export function sortAmpThreadEntries(entries: readonly AmpThreadEntry[]): AmpThreadEntry[] {
  return [...entries].sort((left, right) => threadActivityTime(right).localeCompare(threadActivityTime(left)));
}

function threadActivityTime(entry: AmpThreadEntry): string {
  return entry.updatedAt || entry.createdAt || "";
}

/**
 * Collects every Route's ledger under `dataDir/route/*`.
 *
 * Read-only: scan must never write, and a missing directory simply yields no
 * entries.
 */
export function readAmpLedgerEntries(routeRoot: string): AmpThreadEntry[] {
  const entries: AmpThreadEntry[] = [];
  let directories: fs.Dirent[];
  try {
    directories = fs.readdirSync(routeRoot, { withFileTypes: true });
  } catch {
    return entries;
  }
  for (const directory of directories) {
    if (!directory.isDirectory()) continue;
    entries.push(...ampThreadEntries(readAmpThreadLedgerSync(path.join(routeRoot, directory.name))));
  }
  return sortAmpThreadEntries(entries);
}

export type AmpThreadResolution =
  | Readonly<{ mode: "resume"; threadId: string; reason: "id" | "name" | "gateway-latest" | "route-latest" }>
  | Readonly<{ mode: "create"; reason: "no-id" | "name-missing" | "gateway-missing" | "route-missing" }>
  | Readonly<{ mode: "ambiguous"; reason: "name" | "gateway" | "route"; candidates: string[] }>;

type ResolveInput = Readonly<{
  savedId?: string;
  savedName?: string;
  workspace?: string;
  gatewayId?: string;
  /** Must be this Route's own ledger entries, never another Route's. */
  entries: readonly AmpThreadEntry[];
}>;

function workspaceMatches(entryWorkspace: string | undefined, requested: string): boolean {
  const normalizedRequested = normalizeAmpWorkspace(requested);
  if (!normalizedRequested) return true;
  const normalizedEntry = normalizeAmpWorkspace(entryWorkspace);
  // An entry without a recorded workspace must not be filtered out by a Route
  // workspace: the thread itself is the identity, the directory is per-turn.
  return !normalizedEntry || normalizedEntry === normalizedRequested;
}

function latest(candidates: readonly AmpThreadEntry[]): { entry: AmpThreadEntry; tied: boolean } {
  const sorted = sortAmpThreadEntries(candidates);
  const first = sorted[0]!;
  const second = sorted[1];
  return { entry: first, tied: Boolean(second) && threadActivityTime(second!) === threadActivityTime(first) };
}

/**
 * Resolver used by the single delivery commit point.
 *
 * Order: saved thread id → saved name (+ normalized workspace) → the newest
 * thread this Gateway already delivered into → create. Only the caller decides
 * whether creating is allowed; this function never writes anything.
 */
export function resolveAmpThreadTarget(input: ResolveInput): AmpThreadResolution {
  const savedId = normalizeAmpThreadId(input.savedId);
  if (savedId) return { mode: "resume", threadId: savedId, reason: "id" };

  const savedName = input.savedName?.trim() ?? "";
  if (savedName) {
    const candidates = input.entries.filter(entry =>
      (entry.name ?? "").trim() === savedName && workspaceMatches(entry.workspace, input.workspace ?? ""));
    if (candidates.length > 0) {
      const best = latest(candidates);
      if (best.tied) {
        return { mode: "ambiguous", reason: "name", candidates: sortAmpThreadEntries(candidates).map(entry => entry.threadId) };
      }
      return { mode: "resume", threadId: best.entry.threadId, reason: "name" };
    }
    return { mode: "create", reason: "name-missing" };
  }

  const gatewayId = input.gatewayId?.trim() ?? "";
  if (gatewayId) {
    const candidates = input.entries.filter(entry => entry.gatewayId === gatewayId && workspaceMatches(entry.workspace, input.workspace ?? ""));
    if (candidates.length > 0) {
      const best = latest(candidates);
      if (best.tied) {
        return { mode: "ambiguous", reason: "gateway", candidates: sortAmpThreadEntries(candidates).map(entry => entry.threadId) };
      }
      return { mode: "resume", threadId: best.entry.threadId, reason: "gateway-latest" };
    }
  }

  // The ledger handed to the resolver belongs to this one Route, so its newest
  // thread is this Route's own last thread even when GATEWAY_ID is unavailable.
  // Different Routes keep different `dataDir` ledgers.
  const routeCandidates = input.entries.filter(entry => workspaceMatches(entry.workspace, input.workspace ?? ""));
  if (routeCandidates.length > 0) {
    const best = latest(routeCandidates);
    if (best.tied) {
      return { mode: "ambiguous", reason: "route", candidates: sortAmpThreadEntries(routeCandidates).map(entry => entry.threadId) };
    }
    return { mode: "resume", threadId: best.entry.threadId, reason: "route-latest" };
  }

  return { mode: "create", reason: gatewayId ? "gateway-missing" : "no-id" };
}

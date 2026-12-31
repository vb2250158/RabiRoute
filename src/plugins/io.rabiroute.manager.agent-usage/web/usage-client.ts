import { peerManagerPath } from "../../../../ribiwebgui/src/peerManagerTarget";
import { readWithSignal } from "../../../../ribiwebgui/src/readWithinDeadline";
import { previewAccessDenied } from "../../../../ribiwebgui/src/readPreviewCache";

export const DAY_MS = 86400000;
export type Counts = { input: number; cached: number; output: number; cacheWrite: number; requests: number; unknownCacheInput?: number };
export type UsageRow = Counts & { day: string; agent: string; model: string };
export type SourceCoverage = {
  agent: string; failed: number; invalid: number; state: "ready" | "empty" | "missing" | "partial" | "unsupported";
};
export type UsageSnapshot = {
  rows: UsageRow[]; sources: SourceCoverage[]; state: "ready" | "collecting" | "unavailable";
  refreshing: boolean; indexedAt?: string;
};
export type UsageDevice = {
  id: string; name?: string; hostname?: string; instanceId: string; ownerDeviceId?: string;
  local: boolean; status: string; kind: "host" | "node";
};
export type DateRange = { from: string; to: string };

export class UsageRequestError extends Error {
  constructor(public status: number) { super(`Usage HTTP ${status}`); }
}

async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  return readWithSignal(AbortSignal.any([signal, AbortSignal.timeout(15000)]), async budget => {
    const response = await fetch(path, { cache: "no-store", signal: budget });
    if (!response.ok) throw new UsageRequestError(response.status);
    const value = await response.json();
    if (value.code !== 0 || !value.data) throw new UsageRequestError(response.status);
    return value.data as T;
  });
}

export function readDevices(signal: AbortSignal) {
  return read<{ computers: UsageDevice[]; sourceErrors?: unknown[] }>("/api/computers", signal);
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export async function readSnapshot(device: UsageDevice, range: DateRange, timeZone: string, signal: AbortSignal,
  refresh = false, preview?: (snapshot: UsageSnapshot) => void) {
  // Release the device slot even if the worker keeps replying "collecting".
  // Match the companion model-history budget without cancelling other devices.
  const budget = AbortSignal.any([signal, AbortSignal.timeout(45000)]);
  const query = new URLSearchParams({ ...range, timeZone });
  const path = peerManagerPath(device.ownerDeviceId || "", `/api/agent-usage/snapshot?${query}`);
  try {
    // A cold scan may outlive a single HTTP request. Read the worker's latest
    // snapshot while it runs, without forcing a new scan on each poll.
    let delay = 250;
    let shown: string | undefined;
    for (;;) {
      const snapshot = await read<UsageSnapshot>(refresh ? `${path}&refresh=1` : path, budget).catch(error => {
        if (refresh && error instanceof UsageRequestError && error.status === 400) return read<UsageSnapshot>(path, budget);
        throw error;
      });
      if (!Array.isArray(snapshot.rows) || !Array.isArray(snapshot.sources)) throw new Error("Invalid usage snapshot");
      if (!snapshot.refreshing && snapshot.state !== "collecting") return { snapshot, state: snapshot.state } as const;
      if (snapshot.indexedAt && snapshot.indexedAt !== shown) {
        shown = snapshot.indexedAt;
        preview?.(snapshot);
      }
      if (snapshot.refreshing) refresh = false;
      await pause(delay, budget);
      delay = Math.min(delay * 2, 3000);
    }
  } catch (error) {
    const status = error instanceof UsageRequestError ? error.status : undefined;
    return { snapshot: undefined, state: status === 404 ? "uninstalled" : "unavailable", discardPreview: previewAccessDenied(status) } as const;
  }
}

export function shiftDay(day: string, offset: number) {
  return new Date(Date.parse(day) + offset * DAY_MS).toISOString().slice(0, 10);
}

export function rangeLength({ from, to }: DateRange) {
  if (![from, to].every(value => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value)) return 0;
  const length = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
  return length >= 1 && length <= 90 ? length : 0;
}

export const emptyCounts = (): Counts => ({ input: 0, cached: 0, output: 0, cacheWrite: 0, requests: 0 });
export const uncachedInput = (row: Counts) => row.input - row.cached - (row.unknownCacheInput ?? 0);
export function addCounts(total: Counts, row: Counts) {
  total.input += row.input;
  total.cached += row.cached;
  total.output += row.output;
  total.cacheWrite += row.cacheWrite;
  total.requests += row.requests;
  total.unknownCacheInput = (total.unknownCacheInput ?? 0) + (row.unknownCacheInput ?? 0);
  return total;
}

const csvCell = (value: string | number) => {
  const safe = typeof value === "string" && /^\s*[=+@-]/.test(value) ? "'" + value : String(value);
  return '"' + safe.replaceAll('"', '""') + '"';
};

export function downloadUsageCsv(rows: (UsageRow & { computer: string })[], fileName: string) {
  const lines: (string | number)[][] = [["date", "computer", "agent_or_service", "model", "total_tokens", "input_tokens", "cached_input_tokens", "known_uncached_input_tokens", "input_tokens_with_unknown_cache", "output_tokens", "cache_write_tokens", "requests"]];
  for (const row of rows) {
    lines.push([row.day, row.computer, row.agent, row.model, row.input + row.output, row.input, row.cached,
      uncachedInput(row), row.unknownCacheInput ?? 0, row.output, row.cacheWrite, row.requests]);
  }
  const uri = URL.createObjectURL(new Blob(["\uFEFF", lines.map(line => line.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = uri;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(uri), 1000);
}

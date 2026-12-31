import { peerManagerPath } from "../../../../ribiwebgui/src/peerManagerTarget";
import { readWithSignal } from "../../../../ribiwebgui/src/readWithinDeadline";
import { DAY_MS, shiftDay, type DateRange, type UsageDevice, type UsageRow } from "./usage-client";

type CallReceipt = {
  id: string;
  startedAt: string;
  status: string;
  kind?: string;
  provider?: string;
  model?: string;
  usage?: {
    inputTokens?: number;
    cachedTokens?: number;
    outputTokens?: number;
  };
};

export type ModelCallRow = UsageRow & { requestId: string };
export type ModelUsageResult = {
  rows: ModelCallRow[];
  unreported: number;
  state: "ready" | "partial" | "unavailable" | "uninstalled";
  accessDenied?: boolean;
};
type ModelUsageDay = Pick<ModelUsageResult, "rows" | "unreported"> & { pending: boolean };
type ModelUsagePage = { days: Map<string, ModelUsageDay>; state: ModelUsageResult["state"]; accessDenied?: boolean };
const emptyDay = (): ModelUsageDay => ({ rows: [], unreported: 0, pending: false });
const count = (v: number | undefined) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined;

export function toModelCallRow(receipt: CallReceipt, day: string): ModelCallRow | undefined {
  if (!receipt.id || receipt.status === "queued" || receipt.status === "running") return;
  const inputTokens = count(receipt.usage?.inputTokens);
  const output = count(receipt.usage?.outputTokens);
  const cache = count(receipt.usage?.cachedTokens);
  if (!(inputTokens || output || cache)) return;
  const input = Math.max(inputTokens ?? 0, cache ?? 0);
  return {
    requestId: receipt.id, day, agent: "Rabi 模型服务", model: receipt.model?.trim() || "",
    input, cached: cache ?? 0, output: output ?? 0, cacheWrite: 0,
    unknownCacheInput: cache === undefined ? input : 0,
    requests: 1
  };
}

async function fetchModelUsage(device: UsageDevice, range: DateRange, timeZone: string, signal: AbortSignal): Promise<ModelUsagePage> {
  const result: ModelUsagePage = { days: new Map(), state: "ready" };
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", calendar: "iso8601", numberingSystem: "latn"
  });
  const seen = new Set<string>();
  const cursors = new Set<string>();
  const budget = AbortSignal.any([signal, AbortSignal.timeout(45000)]);
  let cursor = "";
  try {
    do {
      const query = new URLSearchParams({ limit: "100" });
      if (cursor) query.set("cursor", cursor);
      const response = await readWithSignal(budget, signal =>
        fetch(peerManagerPath(device.ownerDeviceId || "", "/api/model-services/api-management/calls?" + query),
          { cache: "no-store", signal }));
      if (response.status === 404 && !cursor) return { ...result, state: "uninstalled" };
      if (response.status === 401 || response.status === 403) return { days: new Map(), state: "unavailable", accessDenied: true };
      if (!response.ok) throw new Error("Model call history unavailable");
      const page: { items: CallReceipt[]; nextCursor?: string | null } = await readWithSignal(budget, () => response.json());
      if (!Array.isArray(page.items)) throw new Error("Invalid model call page");
      let beforeRange = false;
      for (const receipt of page.items) {
        if (!receipt.id || seen.has(receipt.id)) continue;
        const time = Date.parse(receipt.startedAt);
        if (!Number.isFinite(time)) continue;
        const day = formatter.format(time);
        if (day < range.from) {
          beforeRange = true;
          break;
        }
        if (day > range.to) continue;
        seen.add(receipt.id);
        const totals = result.days.get(day) ?? emptyDay();
        result.days.set(day, totals);
        const row = toModelCallRow(receipt, day);
        if (row) totals.rows.push(row);
        else if (receipt.status === "queued" || receipt.status === "running") totals.pending = true;
        else if ((receipt.kind === "llm" || (receipt.kind === "search" && receipt.provider === "codex-subscription")) &&
            receipt.status === "succeeded" &&
            count(receipt.usage?.inputTokens) === undefined && count(receipt.usage?.outputTokens) === undefined) totals.unreported++;
      }
      cursor = beforeRange ? "" : page.nextCursor || "";
      if (cursor && cursors.has(cursor)) throw new Error("Repeated model call cursor");
      if (cursor) cursors.add(cursor);
    } while (cursor);
  } catch {
    result.state = seen.size ? "partial" : "unavailable";
  }
  return result;
}

export function createModelUsageReader(now = Date.now) {
  type CachedDay = { value: ModelUsageDay; checkedAt: number };
  const cache = new Map<string, Map<string, CachedDay>>();

  return async function readModelUsage(device: UsageDevice, range: DateRange, timeZone: string, signal: AbortSignal, refresh = false): Promise<ModelUsageResult> {
    const key = JSON.stringify([device.id, device.ownerDeviceId, device.instanceId, timeZone]);
    const saved = cache.get(key) ?? new Map<string, CachedDay>();
    const checkedAt = now();
    const recentDay = new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit", calendar: "iso8601", numberingSystem: "latn"
    }).format(checkedAt - 3 * DAY_MS);
    const days: string[] = [];
    const stale: string[] = [];
    for (let day = range.from; day <= range.to; day = shiftDay(day, 1)) {
      days.push(day);
      const entry = saved.get(day);
      const interval = day >= recentDay || entry?.value.pending ? 60000 : 6 * 3600000;
      if (refresh || !entry || checkedAt - entry.checkedAt >= interval) stale.push(day);
    }
    const result: ModelUsagePage = stale.length
      ? await fetchModelUsage(device, { from: stale[0], to: stale[stale.length - 1] }, timeZone, signal)
      : { days: new Map(), state: "ready" };
    if (result.accessDenied || result.state === "uninstalled") {
      if (!signal.aborted) cache.delete(key);
      return { rows: [], unreported: 0, state: result.state, ...(result.accessDenied ? { accessDenied: true } : {}) };
    }
    if (!signal.aborted && result.state === "ready" && stale.length) {
      for (const day of days) {
        if (day < stale[0] || day > stale[stale.length - 1]) continue;
        saved.delete(day);
        saved.set(day, { value: result.days.get(day) ?? emptyDay(), checkedAt });
      }
      while (saved.size > 90) saved.delete(saved.keys().next().value!);
      cache.set(key, saved);
    }
    const available = days.map(day => result.state === "ready"
      ? result.days.get(day) ?? saved.get(day)?.value
      : saved.get(day)?.value ?? result.days.get(day));
    return {
      state: result.state,
      rows: uniqueModelCalls(available.flatMap(day => day?.rows ?? [])),
      unreported: available.reduce((count, day) => count + (day?.unreported ?? 0), 0)
    };
  };
}

export function uniqueModelCalls<T extends ModelCallRow>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter(row => {
    if (seen.has(row.requestId)) return false;
    seen.add(row.requestId);
    return true;
  });
}

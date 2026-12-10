import { peerManagerPath } from "../../../../ribiwebgui/src/peerManagerTarget";
import type { DateRange, UsageDevice, UsageRow } from "./usage-client";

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
};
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

export async function readModelUsage(device: UsageDevice, range: DateRange, timeZone: string, signal: AbortSignal): Promise<ModelUsageResult> {
  const result: ModelUsageResult = { rows: [], unreported: 0, state: "ready" };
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
      const response = await fetch(peerManagerPath(device.ownerDeviceId || "", "/api/model-services/api-management/calls?" + query), {
        cache: "no-store", signal: budget
      });
      if (response.status === 404 && !cursor) return { ...result, state: "uninstalled" };
      if (!response.ok) throw new Error("Model call history unavailable");
      const page: { items: CallReceipt[]; nextCursor?: string | null } = await response.json();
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
        const row = toModelCallRow(receipt, day);
        if (row) result.rows.push(row);
        else if ((receipt.kind === "llm" || (receipt.kind === "search" && receipt.provider === "codex-subscription")) &&
            receipt.status === "succeeded" &&
            count(receipt.usage?.inputTokens) === undefined && count(receipt.usage?.outputTokens) === undefined) result.unreported++;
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

export function uniqueModelCalls<T extends ModelCallRow>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter(row => {
    if (seen.has(row.requestId)) return false;
    seen.add(row.requestId);
    return true;
  });
}

import { readdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate as yieldToManager } from "node:timers/promises";
import type { WindowsCodexDesktopTarget } from "./windowsDesktopRepairLifecycle.js";

type Owner = Pick<WindowsCodexDesktopTarget, "backendPid" | "backendStarted" | "packageId">;
type Evidence = {
  transport: "pending" | "websocket" | "http" | "rejected" | "unconfirmed";
  modelResponded: boolean;
  previousTasks?: number;
  resumedTasks?: number;
};
type Sample = {
  original: Owner;
  since: number;
  started?: number;
  current?: Owner;
  discovering?: boolean;
  reading?: boolean;
  previous?: Set<string>;
  resumed: Set<string>;
  transport: Evidence["transport"];
  modelResponded: boolean;
  cursor: number;
};

// A local window or IPC connection is not evidence of a model response. Use
// only the replacement app-server's events. The database never returns text,
// request bodies, or thread names to the adapter.
async function sampleEvents(home: string, sample: Sample, owner: Owner, current: () => boolean) {
  const log = readdirSync(home).filter(name => /^logs_\d+\.sqlite$/.test(name))
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0];
  if (!log) return;
  const db = new DatabaseSync(path.join(home, log), { readOnly: true });
  try {
    const start = Math.floor(Date.parse(owner.backendStarted) / 1000);
    if (!sample.cursor) {
      // Seek via the time index before walking row IDs. Existing log stores
      // can contain months of history belonging to unrelated processes.
      const first = db.prepare("SELECT id FROM logs WHERE ts >= ? ORDER BY ts, ts_nanos, id LIMIT 1").get(start);
      if (!first) return;
      sample.cursor = Number(first.id) - 1;
    }
    // Read incrementally. The limit also bounds work when the desktop is busy.
    const rows = db.prepare(`
      SELECT id, thread_id,
        CASE
          WHEN target = 'codex_core::stream_events_utils'
            AND instr(feedback_log_body, 'Output item item_type=') THEN 'output'
          WHEN target = 'codex_api::endpoint::responses_websocket'
            AND instr(feedback_log_body, 'connected to Responses WebSocket status=101') THEN 'websocket'
          WHEN target = 'codex_http_client::client'
            AND (instr(feedback_log_body, 'method=POST url=https://chatgpt.com/backend-api/codex/responses ')
              OR instr(feedback_log_body, 'method=POST url=https://api.openai.com/v1/responses '))
            THEN CASE WHEN instr(feedback_log_body, 'status=200') THEN 'http'
              WHEN instr(feedback_log_body, 'status=401') OR instr(feedback_log_body, 'status=403') THEN 'rejected' END
        END AS event
      FROM logs
      WHERE id > ? AND ts >= ? AND process_uuid GLOB ?
        AND target IN ('codex_core::stream_events_utils', 'codex_api::endpoint::responses_websocket', 'codex_http_client::client')
      ORDER BY id LIMIT 3000
    `).iterate(sample.cursor, start, "pid:" + owner.backendPid + ":*");
    let slice = performance.now();
    for (const { id, thread_id: thread, event } of rows) {
      if (performance.now() - slice >= 6) {
        await yieldToManager();
        if (!current()) break;
        slice = performance.now();
      }
      sample.cursor = Number(id);
      if (event === "output") {
        sample.modelResponded = true;
        if (typeof thread === "string" && sample.previous?.has(thread)) sample.resumed.add(thread);
      } else if (event === "websocket" || event === "http" || event === "rejected") {
        sample.transport = event;
        if (event === "rejected") sample.modelResponded = false;
      }
    }
  } finally {
    db.close();
  }
}

export function createDesktopSwitchHealth(options: {
  home: string;
  signal: AbortSignal;
  activity: () => Promise<{ activeSessions: ReadonlyArray<{ id: string }> }>;
  discover: () => Promise<Owner | undefined>;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  let sample: Sample | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  function clear() {
    clearTimeout(expiry);
    sample = undefined;
  }
  options.signal.addEventListener("abort", clear, { once: true });

  async function beforeClose(original: Owner) {
    clear();
    if (options.signal.aborted) return;
    const next: Sample = { original, since: now(), resumed: new Set(), cursor: 0,
      modelResponded: false, transport: "pending" };
    sample = next;
    expiry = setTimeout(clear, 180_000);
    expiry.unref();
    const activity = await options.activity().catch(() => undefined);
    if (sample === next && activity) next.previous = new Set(activity.activeSessions.map(row => row.id));
  }

  async function discover(next: Sample) {
    if (next.discovering || next.current) return;
    next.discovering = true;
    try {
      const owner = await options.discover();
      if (sample === next && owner && owner.packageId === next.original.packageId &&
          Number.isSafeInteger(owner.backendPid) && owner.backendPid > 0 &&
          Date.parse(owner.backendStarted) >= next.since &&
          Date.parse(owner.backendStarted) > Date.parse(next.original.backendStarted)) next.current = owner;
    } catch { /* A slow startup can be checked again on the next read. */ }
    finally { next.discovering = false; }
  }

  function afterStart() {
    if (!sample) return;
    sample.started = now();
    void discover(sample);
  }

  function readAccountSwitchHealth(): Evidence | undefined {
    const current = sample;
    if (current?.started === undefined || options.signal.aborted) return;
    const elapsed = now() - current.started;
    if (elapsed > 90_000) { clear(); return; }
    if (!current.current && elapsed < 30_000) void discover(current);
    if (current.current && !current.reading) {
      current.reading = true;
      void sampleEvents(options.home, current, current.current, () => sample === current)
        .catch(() => { /* Without compatible logs only the local sign-in is confirmed. */ })
        .finally(() => { current.reading = false; });
    }
    return {
      transport: elapsed >= 30_000 && current.transport === "pending" ? "unconfirmed" : current.transport,
      modelResponded: current.modelResponded,
      ...(current.previous && { previousTasks: current.previous.size, resumedTasks: current.resumed.size })
    };
  }
  return { beforeClose, afterStart, readAccountSwitchHealth };
}

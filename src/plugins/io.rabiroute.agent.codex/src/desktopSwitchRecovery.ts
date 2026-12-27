import { createHash, randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { readCodexRolloutBackwards } from "./codexRolloutReader.js";
import type { WindowsCodexDesktopTarget } from "./windowsDesktopRepairLifecycle.js";

type Owner = Pick<WindowsCodexDesktopTarget, "backendPid" | "backendStarted" | "packageId">;
type Activity = { activeSessions: ReadonlyArray<{ id: string }> };
type ResumeGuard = (check?: { loadedOriginal: true }) => Promise<boolean>;
type Options = {
  home: string;
  signal: AbortSignal;
  activity: () => Promise<Activity>;
  discover?: () => Promise<Owner | undefined>;
  sameBackend?: (owner: Owner, signal: AbortSignal) => Promise<boolean>;
  isIdle?: (threadId: string, turnId: string) => Promise<boolean>;
  continueOnce?: (threadId: string, turnId: string, canStillResume: ResumeGuard) => Promise<boolean>;
  now?: () => number;
  waitForNative?: (signal: AbortSignal) => Promise<void>;
};
type Turn = {
  id: string; state: "open" | "quota" | "stopped" | "completed"; blocked: boolean;
  timestamp: number; file: string; version: string; size: number; terminalOffset?: number;
  outputAt: number; seal: string;
};
type Snapshot = { id: string; at: number; owner?: Owner; tasks: Map<string, Turn | undefined> };
type Ticket = Readonly<{ id: string; pending: number }>;
type Outcome = { resumed: number; pending: number };
const recentMs = 120_000;

function readDatabase<T>(home: string, prefix: "state" | "logs", read: (db: DatabaseSync) => T): T {
  const name = readdirSync(home).filter(item => new RegExp("^" + prefix + "_\\d+\\.sqlite$").test(item))
    .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0];
  if (!name) throw new Error("Codex Desktop index unavailable.");
  const db = new DatabaseSync(path.join(home, name), { readOnly: true });
  try { return read(db); } finally { db.close(); }
}

// Restrict both the recent-failure search and evidence of native recovery to the
// verified local Desktop backend. Never return a log body, title or first prompt.
function observed(home: string, owner: Owner, since: number, outputOnly: boolean): Set<string> | undefined {
  try {
    return readDatabase(home, "logs", db => {
      const rows = db.prepare(`
        SELECT DISTINCT thread_id FROM logs
        WHERE ts >= ? AND process_uuid GLOB ? AND thread_id IS NOT NULL
          ${outputOnly ? `AND target='codex_core::stream_events_utils'
            AND instr(feedback_log_body, 'Output item item_type=')` : ""}
      `).all(Math.floor(since / 1000), "pid:" + owner.backendPid + ":*");
      return new Set(rows.map(row => String(row.thread_id)));
    });
  } catch { return undefined; }
}

function roots(home: string, ids: Iterable<string>) {
  return readDatabase(home, "state", db => {
    const edges = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='thread_spawn_edges'").get();
    const query = db.prepare(`
      SELECT rollout_path FROM threads WHERE id=? AND archived=0
        AND source NOT IN ('cli','exec','mcp','subagent')
        AND CASE WHEN json_valid(source) THEN json_type(source, '$.subagent') IS NULL ELSE 1 END
        ${edges ? "AND NOT EXISTS (SELECT 1 FROM thread_spawn_edges WHERE child_thread_id=threads.id)" : ""}
    `);
    const result = new Map<string, string>();
    for (const id of ids) {
      const file = query.get(id)?.rollout_path;
      if (typeof file === "string") result.set(id, file);
    }
    return result;
  });
}

const version = (s: Awaited<ReturnType<typeof stat>>) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join("/");
const terminals = new Set(["task_complete", "task_failed", "turn_aborted"]);

// Walk only the last turn. Missing, partial, oversized or changing records are
// inconclusive. Keep only identifiers, timestamps and state, never message text.
async function inspect(home: string, threadId: string, file: string, signal: AbortSignal,
  loading?: { before: Turn; since: number; until: number }): Promise<Turn | undefined> {
  const source = await realpath(file);
  const relative = path.relative(await realpath(path.join(home, "sessions")), source);
  if (relative.startsWith("..") || path.isAbsolute(relative) || !source.endsWith(".jsonl")) return;
  const info = await stat(source);
  const digest = createHash("sha256").update([info.dev, info.ino, info.birthtimeMs].join("/"));
  const outputs = new Set<string>();
  let terminal: { id: string; state: Turn["state"]; timestamp: number; start: number } | undefined;
  let blocked = false, newest = true, outputAt = 0, end = info.size;
  let expectSettings = Boolean(loading);
  for await (const { line, start } of readCodexRolloutBackwards(
    { physicalPath: source, stat: info, fallback: false }, threadId, info.size,
    { signal, maxRecordBytes: 2 ** 20, onOpen(opened) {
      if (version(info) !== version(opened.stat)) throw new Error("Codex rollout changed.");
    } }
  )) {
    if (!line || (newest && start + Buffer.byteLength(line) + 1 !== end)) return;
    const record = JSON.parse(line);
    const payload = record.payload;
    const kind = record.type === "event_msg" || record.type === "response_item" ? payload?.type : record.type;
    if (typeof kind !== "string") return;
    const at = typeof record.timestamp === "number" ? record.timestamp : Date.parse(record.timestamp);
    // Only the owner that just acknowledged thread/resume may account for
    // this one appended event. Recheck the original turn byte-for-byte below.
    if (expectSettings && loading) {
      const settings = payload?.thread_settings;
      if (start !== loading.before.size || record.type !== "event_msg" || kind !== "thread_settings_applied"
        || payload.thread_id !== threadId || Object.keys(payload).length !== 3
        || !settings || typeof settings !== "object" || Array.isArray(settings) || !Object.keys(settings).length
        || !(at >= loading.since && at <= loading.until)) return;
      end = start;
      expectSettings = false;
      continue;
    }
    digest.update(line).update("\n");
    if (record.type === "turn_context" || (record.type === "event_msg" && kind === "task_started")) {
      if (!payload?.turn_id || typeof payload.turn_id !== "string" || !Number.isFinite(at)
        || (terminal && (terminal.id !== payload.turn_id || terminal.timestamp < at))) return;
      const stamp = version(info);
      const seal = digest.digest("base64");
      if (loading && seal !== loading.before.seal) return;
      if (version(await stat(source)) !== stamp) return;
      return { id: payload.turn_id, state: terminal?.state ?? "open", blocked, outputAt, seal,
        timestamp: terminal?.timestamp ?? at, file: source, version: stamp, size: info.size, terminalOffset: terminal?.start };
    }
    if (kind === "agent_message" || kind === "task_complete" || (kind === "message" && payload.role === "assistant")) {
      if (Number.isFinite(at)) outputAt = Math.max(outputAt, at);
    }
    if (record.type === "event_msg" && terminals.has(kind)) {
      if (terminal || !payload.turn_id || !Number.isFinite(at)) return;
      const error = payload.error ?? payload;
      const code = error.codex_error_info ?? error.codexErrorInfo;
      const quota = ["UsageLimitExceeded", "usageLimitExceeded", "usage_limit_exceeded"].includes(code)
        && !error.willRetry && !error.will_retry && !payload.willRetry && !payload.will_retry;
      const state = kind === "turn_aborted" ? "stopped" : quota ? "quota"
        : kind === "task_complete" && !payload.error ? "completed" : "stopped";
      terminal = { id: payload.turn_id, state, timestamp: at, start };
      if (!newest) blocked = true;
    }
    // The scan runs backwards, so a finished call must already have its
    // matching output. Never infer consent or completion from a process exit.
    if (/approval|request_user_input|request_permissions|elicitation|thread_rolled_back|tool_call_request/.test(kind)) blocked = true;
    const call = payload?.call_id;
    if (kind.endsWith("_call_output") || kind.endsWith("_end")) {
      if (call) outputs.add(kind.replace(/_output$|_end$/, "") + "/" + call);
    } else if (kind.endsWith("_call") || kind.endsWith("_begin")) {
      if (!call || !outputs.delete(kind.replace(/_begin$/, "") + "/" + call)) blocked = true;
    } else if (kind === "item_completed" && payload.item?.id) {
      outputs.add("item/" + payload.item.id);
    } else if (kind === "item_started" && !outputs.delete("item/" + payload.item?.id)) {
      blocked = true;
    }
    newest = false;
  }
}

export function createDesktopSwitchRecovery(options: Options) {
  const { home, signal, discover, continueOnce } = options;
  const now = options.now ?? Date.now;
  const attempted = new Set<string>();
  let current: Snapshot | undefined;
  let recovering: Promise<Outcome> | undefined;

  async function capture(): Promise<Ticket> {
    const snapshot: Snapshot = { id: randomUUID(), at: now(), tasks: new Map() };
    const ticket = () => ({ id: snapshot.id, pending: snapshot.tasks.size });
    current = snapshot;
    recovering = undefined;
    if (signal.aborted) return ticket();
    const [owner, activity] = await Promise.all([
      discover?.().catch(() => undefined), options.activity().catch(() => undefined)
    ]);
    if (owner && Number.isSafeInteger(owner.backendPid) && owner.backendPid > 0
      && owner.packageId && Date.parse(owner.backendStarted) <= snapshot.at) {
      snapshot.owner = { backendPid: owner.backendPid, backendStarted: owner.backendStarted, packageId: owner.packageId };
    }
    // Keep the rule armed when there is no running Desktop to hand off.
    if (!snapshot.owner || signal.aborted) throw new Error("Codex Desktop owner unavailable.");
    const active = new Set(activity?.activeSessions.map(row => row.id));
    const cutoff = Math.max(snapshot.at - recentMs, Date.parse(snapshot.owner?.backendStarted ?? "") || 0);
    const recent = snapshot.owner ? observed(home, snapshot.owner, cutoff, false) ?? [] : [];
    let files: Map<string, string>;
    try { files = roots(home, new Set([...active, ...recent])); }
    catch {
      for (const id of active) snapshot.tasks.set(id, undefined);
      return ticket();
    }
    for (const [id, file] of files) {
      if (signal.aborted || current !== snapshot) break;
      const turn = await inspect(home, id, file, signal).catch(() => undefined);
      if (turn?.state === "quota") {
        if (turn.timestamp >= cutoff && turn.timestamp <= now()) snapshot.tasks.set(id, turn);
      } else if (active.has(id) && (!turn || turn.state === "open")) {
        const started = Date.parse(snapshot.owner?.backendStarted ?? "");
        snapshot.tasks.set(id, turn && turn.timestamp >= started && turn.timestamp <= now() ? turn : undefined);
      }
    }
    return ticket();
  }

  async function run(snapshot: Snapshot, stillCurrent: () => Promise<boolean>, result: Outcome): Promise<Outcome> {
    const valid = async () => !signal.aborted && current === snapshot && await stillCurrent()
      && !signal.aborted && current === snapshot && now() - snapshot.at <= 180_000;
    if (!snapshot.owner || !discover || !result.pending || !await valid()) return result;
    if (options.waitForNative) await options.waitForNative(signal);
    else await delay(15_000, undefined, { signal });
    if (!await valid()) return result;
    const owner = await discover();
    if (!owner || owner.packageId !== snapshot.owner.packageId || !Number.isSafeInteger(owner.backendPid)
      || owner.backendPid <= 0 || owner.backendPid === snapshot.owner.backendPid
      || !(Date.parse(owner.backendStarted) >= snapshot.at && Date.parse(owner.backendStarted) <= now())) return result;
    const outputs = observed(home, owner, Date.parse(owner.backendStarted), true);
    if (!outputs) return result;
    const files = roots(home, snapshot.tasks.keys());
    for (const [id, previous] of snapshot.tasks) {
      if (!await valid()) break;
      const file = files.get(id);
      if (!previous || !file) continue;
      const latest = await inspect(home, id, file, signal).catch(() => undefined);
      if (!latest || latest.file !== previous.file) continue;
      if (latest.id !== previous.id || latest.state === "stopped") { result.pending--; continue; }
      if (outputs.has(id)) {
        if (latest.size > previous.size && latest.outputAt >= Date.parse(owner.backendStarted)
          && (latest.state === "open" || latest.state === "completed")) {
          result.resumed++;
          result.pending--;
        }
        continue;
      }
      if (latest.state === "completed") { result.pending--; continue; }
      // Only an unchanged orphan or an explicit terminal quota event may
      // proceed. Interrupted/aborted can be a user stop, even during shutdown.
      if (!continueOnce || !options.isIdle || previous.blocked || latest.blocked || (latest.version !== previous.version
        && !(previous.state === "open" && latest.state === "quota" && latest.terminalOffset === previous.size))) continue;
      const key = id + "/" + latest.id;
      if (attempted.has(key)) continue;
      const eligible = async (loadedSince?: number) => {
        if (!await valid()) return false;
        const activity = await options.activity();
        if (activity.activeSessions.some(session => session.id === id)) return false;
        if (!await options.isIdle?.(id, latest.id)) return false;
        if (roots(home, [id]).get(id) !== file || await realpath(file) !== latest.file) return false;
        const expected = loadedSince === undefined ? latest : await inspect(home, id, file, signal,
          { before: latest, since: loadedSince, until: now() });
        return !!expected && await valid() && version(await stat(file)) === expected.version;
      };
      if (!await eligible().catch(() => false)) continue;
      attempted.add(key);
      let live = true;
      let checkedAt: number | undefined;
      let firstCheck = true;
      try {
        const accepted = await continueOnce(id, latest.id, async request => {
          // A normal owner needs one check. An unloaded owner must pass that
          // check first and may consume the resulting permission exactly once.
          if (!live || (request?.loadedOriginal ? checkedAt === undefined : !firstCheck)) return false;
          const loadedSince = checkedAt;
          checkedAt = undefined;
          firstCheck = false;
          if (!await valid()) return false;
          const check = options.sameBackend ? await options.sameBackend(owner, signal) && owner || undefined : await discover();
          const ok = live && check?.backendPid === owner.backendPid && check.backendStarted === owner.backendStarted
            && check.packageId === owner.packageId && await eligible(loadedSince).catch(() => false) && live;
          if (ok && !request?.loadedOriginal) checkedAt = now();
          return ok;
        });
        if (accepted) { result.resumed++; result.pending--; }
      } catch { /* Ambiguous delivery remains pending. Never send it again. */ }
      finally { live = false; }
    }
    return result;
  }

  function recover(ticket: Ticket, stillCurrent: () => Promise<boolean>): Promise<Outcome> {
    if (!current || ticket.id !== current.id || signal.aborted) return Promise.resolve({ resumed: 0, pending: ticket.pending });
    const result = { resumed: 0, pending: current.tasks.size };
    return recovering ??= run(current, stillCurrent, result).catch(() => result);
  }
  return { capture, recover };
}

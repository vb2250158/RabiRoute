import { readdirSync, statSync, watch } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { discoverWindowsCodexDesktopForSwitch, type WindowsCodexDesktopTarget } from "./windowsDesktopRepairLifecycle.js";

type Owner = Pick<WindowsCodexDesktopTarget, "backendPid" | "backendStarted">;
type Cursor = { file: string; id: number };
type Options = {
  home: string;
  signal: AbortSignal;
  onUpdate: () => void;
  discover?: () => Promise<Owner | undefined>;
  alive?: (pid: number) => boolean;
  coalesceMs?: number;
  now?: () => number;
};

function alive(pid: number) {
  try { return process.kill(pid, 0); } catch { return false; }
}

// Keep the row watermark even if the process changes. A new file or a reset
// sequence has a different watermark. Never return log text or thread data.
function inspect(home: string, cursor: Cursor | undefined, owner: Owner | undefined, since: number, baseline = false) {
  const name = readdirSync(home, { withFileTypes: true })
    .filter(entry => entry.isFile() && /^logs_\d+\.sqlite$/.test(entry.name))
    .map(entry => entry.name).sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0];
  if (!name) return;
  const filename = path.join(home, name);
  const stat = statSync(filename, { bigint: true });
  const file = name + ":" + stat.ino + ":" + stat.birthtimeNs;
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    const id = Number(db.prepare("SELECT max(id) AS id FROM logs").get()?.id ?? 0);
    const next = { file, id };
    if (baseline || !id) return { next, total: 0, matched: 0 };
    const after = cursor?.file === file && cursor.id <= id ? cursor.id : 0;
    if (after === id) return { next, total: 0, matched: 0 };
    // Bound the read to this snapshot. Pruning leaves gaps in id, so id
    // differences must never be treated as notification counts.
    const counts = db.prepare(`
      SELECT count(*) AS total,
        count(*) FILTER (WHERE process_uuid GLOB ? AND ts >= ?) AS matched
      FROM logs
      WHERE id > ? AND id <= ? AND ts >= ?
        AND target = 'codex_app_server::outgoing_message'
        AND instr(feedback_log_body || ' ', 'event: account/rateLimits/updated ') > 0
    `).get(owner ? "pid:" + owner.backendPid + ":*" : "",
      owner ? Math.floor(Date.parse(owner.backendStarted) / 1000) : 0, after, id, since);
    return { next, total: Number(counts?.total), matched: Number(counts?.matched) };
  } finally { db.close(); }
}

/** A Desktop notification is only a wake-up hint. Its payload has no account
 * identity or balance. The caller re-reads current usage and owns reconciliation. */
export function watchDesktopQuotaEvents(options: Options): () => void {
  const { home, signal, onUpdate } = options;
  const discover = options.discover ?? discoverWindowsCodexDesktopForSwitch;
  const isAlive = options.alive ?? alive;
  const coalesce = options.coalesceMs ?? 1500;
  const now = options.now ?? Date.now;
  const since = Math.floor(now() / 1000);
  let cursor: Cursor | undefined;
  let owner: Owner | undefined;
  let checkedAt = 0;
  let watcher: ReturnType<typeof watch> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false, reading = false, dirty = false;
  let retry = 0;

  function stop() {
    stopped = true;
    clearTimeout(timer);
    watcher?.close();
    signal.removeEventListener("abort", stop);
  }

  // Leading edge scheduling prevents busy WAL writers postponing a read forever.
  function wake(delay = coalesce) {
    if (stopped) return;
    if (reading) { dirty = true; return; }
    timer ??= setTimeout(scan, delay).unref();
  }

  function attach() {
    if (watcher) return;
    watcher = watch(home, { persistent: false }, (_, name) => {
      if (!name || /^logs_\d+\.sqlite(?:-wal)?$/i.test(name)) wake();
    });
    watcher.on("error", () => {
      watcher?.close();
      watcher = undefined;
      wake();
    });
  }

  async function scan() {
    timer = undefined;
    if (stopped) return;
    reading = true;
    dirty = false;
    let failed = false;
    try {
      attach();
      let batch = inspect(home, cursor, owner, since);
      if (!batch) return;
      // An old PID can remain alive during a restart or be recycled while the
      // PC sleeps. Revalidate unmatched events without spawning PowerShell for
      // every notification from a parallel CLI session.
      const stale = !batch.matched && (cursor?.file !== batch.next.file ||
        now() - checkedAt >= 60_000 || now() < checkedAt);
      if (batch.total && (!owner || !isAlive(owner.backendPid) || stale)) {
        owner = undefined;
        const found = await discover();
        if (stopped) return;
        if (!found || !Number.isSafeInteger(found.backendPid) || found.backendPid < 1 ||
          !Number.isFinite(Date.parse(found.backendStarted))) {
          failed = true;
          return;
        }
        owner = found;
        checkedAt = now();
        // Discovery can span several WAL commits. Recheck the original range
        // against the verified app-server, coalescing intervening updates.
        batch = inspect(home, cursor, owner, since);
        if (!batch) return;
      }
      cursor = batch.next;
      retry = 0;
      if (batch.matched && !stopped) {
        try { void Promise.resolve(onUpdate()).catch(() => {}); }
        catch { /* A consumer failure must not replay a notification. */ }
      }
    } catch { failed = true; }
    finally {
      reading = false;
      if (failed) wake(Math.min(30_000, coalesce * 2 ** Math.min(++retry, 5)));
      else if (dirty) wake();
    }
  }

  if (signal.aborted || (process.platform !== "win32" && !options.discover)) return stop;
  signal.addEventListener("abort", stop, { once: true });
  try {
    attach();
    cursor = inspect(home, undefined, undefined, since, true)?.next;
  } catch { wake(); }
  return stop;
}

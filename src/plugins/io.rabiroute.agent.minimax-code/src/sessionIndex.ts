import { existsSync, watch } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { miniMaxSkillsDirectory } from "./mcode.js";

export function miniMaxIndexPath() {
  return path.resolve(miniMaxSkillsDirectory(), "..", "v2", "sqlite", "runtime-state.sqlite");
}

type State = "running" | "idle" | "waiting";
function executionState(value: unknown): State | undefined {
  switch (String(value).toLowerCase()) {
    case "running": case "busy": case "working": case "in_progress": return "running";
    case "blocked": case "waiting": case "awaiting_user_input": case "waiting_for_approval": return "waiting";
    case "idle": case "completed": case "failed": case "cancelled": case "canceled": case "interrupted": return "idle";
  }
}

// Only the local profile's visible conversations. No transcript, credentials, tool input or child tasks.
export function readMiniMaxIndex(file = miniMaxIndexPath()) {
  if (!existsSync(file)) return;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const rows = db.prepare(`
      SELECT session_id, title, workspace_dir, project_workspace_dir, updated_at_ms, status
      FROM local_runtime_sessions
      WHERE visibility = 'visible' AND archived = 0 AND session_kind = 'conversation'
        AND coalesce(parent_session_id, '') = ''
      ORDER BY updated_at_ms DESC, session_id
    `).all();
    const sessions = [];
    for (const row of rows) {
      const id = row.session_id;
      const cwd = row.workspace_dir || row.project_workspace_dir;
      if (typeof id !== "string" || !id || typeof cwd !== "string" || !path.isAbsolute(cwd)) continue;
      const time = new Date(Number(row.updated_at_ms));
      const status = executionState(row.status);
      sessions.push({ id, title: typeof row.title === "string" && row.title.trim() ? row.title : id, cwd,
        ...(Number.isFinite(time.getTime()) ? { updatedAt: time.toISOString() } : {}),
        ...(status ? { status } : {}) });
    }
    return sessions;
  } catch (error) {
    // A busy database is not evidence that a conversation disappeared.
    if (/no such (table|column)/i.test(String(error))) return;
    throw error;
  } finally {
    db?.close();
  }
}

// SQLite writes to the WAL between checkpoints. Observe the directory to survive file replacement.
export function watchMiniMaxIndex(notify: () => void, file = miniMaxIndexPath()) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const name = path.basename(file);
  try {
    const watcher = watch(path.dirname(file), { persistent: false }, (_event, changed) => {
      if (changed && changed !== name && changed !== name + "-wal") return;
      // Throttle bursts without starving a continuously streaming turn.
      timer ??= setTimeout(() => { timer = undefined; notify(); }, 100).unref();
    });
    const close = () => { clearTimeout(timer); watcher.close(); };
    watcher.on("error", close);
    return close;
  } catch {
    // New installs may not have an index yet. Background discovery still uses ACP.
    return undefined;
  }
}

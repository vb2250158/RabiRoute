import fs from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { crushSessionDatabasePath, normalizeCrushPath, sameCrushPath } from "./crushPaths.js";

/**
 * Crush sessions live in a per-project SQLite database
 * (`<project>/.crush/crush.db`, table `sessions` from migration
 * `20250424200609_initial.sql`, timestamps in Unix seconds).
 *
 * This reader opens the file with `readOnly: true` and never runs a statement
 * other than SELECT: it must not create the database, apply migrations, or take
 * a write lock while Crush is using it.
 */
export type CrushSessionRow = Readonly<{
  id: string;
  title: string;
  parentThreadId?: string;
  projectPath: string;
  dataDir: string;
  databasePath: string;
  createdAt?: string;
  updatedAt?: string;
  updatedAtEpoch?: number;
}>;

export type CrushSessionRead =
  | Readonly<{ ok: true; rows: CrushSessionRow[]; dropped: number }>
  | Readonly<{ ok: false; error: string }>;

/** Top-level sessions only; child (sub-agent) sessions cannot be continued by `crush run --session`. */
export const CRUSH_SESSION_QUERY =
  "select id, title, coalesce(parent_session_id, '') as parent_session_id, created_at, updated_at"
  + " from sessions where coalesce(parent_session_id, '') = '' order by updated_at desc";
const CRUSH_EXACT_SESSION_QUERY = "select id, title, parent_session_id, created_at, updated_at from sessions where id = ?";
const CRUSH_CHILD_SESSION_QUERY = "select id, title, parent_session_id, created_at, updated_at from sessions where parent_session_id = ? order by updated_at desc";

type SqliteModule = typeof import("node:sqlite");
let sqliteLoader: Promise<SqliteModule> | undefined;

async function loadSqlite(): Promise<SqliteModule> {
  if (!sqliteLoader) {
    sqliteLoader = import("node:sqlite").catch(error => {
      sqliteLoader = undefined;
      throw error;
    });
  }
  return sqliteLoader;
}

/** Node < 22.5 has no `node:sqlite`; the caller reports that instead of silently skipping sessions. */
export async function crushSqliteAvailable(): Promise<boolean> {
  try {
    await loadSqlite();
    return true;
  } catch {
    return false;
  }
}

function isoFromEpochSeconds(input: unknown): string | undefined {
  const seconds = typeof input === "number" ? input : typeof input === "bigint" ? Number(input) : Number.NaN;
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  const time = new Date(seconds * 1000);
  return Number.isNaN(time.getTime()) ? undefined : time.toISOString();
}

function epochFromRow(input: unknown): number | undefined {
  const seconds = typeof input === "number" ? input : typeof input === "bigint" ? Number(input) : Number.NaN;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
}

export function sessionRowFromRecord(
  record: unknown,
  context: { projectPath: string; dataDir: string; databasePath: string }
): CrushSessionRow | undefined {
  if (!record || typeof record !== "object") return undefined;
  const row = record as Record<string, unknown>;
  const id = typeof row.id === "string" ? row.id.trim() : "";
  if (!id) return undefined;
  const updatedAtEpoch = epochFromRow(row.updated_at);
  const updatedAt = isoFromEpochSeconds(row.updated_at);
  const createdAt = isoFromEpochSeconds(row.created_at);
  const title = typeof row.title === "string" && row.title.trim() ? row.title.trim() : id;
  const parentThreadId = typeof row.parent_session_id === "string" && row.parent_session_id.trim() || undefined;
  return {
    id,
    title,
    ...(parentThreadId ? { parentThreadId } : {}),
    projectPath: context.projectPath,
    dataDir: context.dataDir,
    databasePath: context.databasePath,
    ...(createdAt ? { createdAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(updatedAtEpoch !== undefined ? { updatedAtEpoch } : {})
  };
}

/**
 * A project without `<data_dir>/crush.db` simply has no sessions: returning early
 * is what guarantees the scan never creates a database.
 */
export async function readCrushSessionDatabase(
  dataDir: string,
  projectPath: string,
  options: { databasePath?: string; sessionId?: string; parentThreadId?: string; includeChildren?: boolean } = {}
): Promise<CrushSessionRead> {
  const databasePath = options.databasePath ?? crushSessionDatabasePath(dataDir);
  if (!fs.existsSync(databasePath)) return { ok: true, rows: [], dropped: 0 };
  let sqlite: SqliteModule;
  try {
    sqlite = await loadSqlite();
  } catch (error) {
    return { ok: false, error: `当前 Node 运行时不提供 node:sqlite（${(error as Error).message}），无法只读读取 Crush 会话库。` };
  }
  let database: DatabaseSync | undefined;
  try {
    database = new sqlite.DatabaseSync(databasePath, { readOnly: true });
    const records: unknown[] = options.sessionId !== undefined
      ? database.prepare(CRUSH_EXACT_SESSION_QUERY).all(options.sessionId)
      : options.parentThreadId !== undefined
        ? database.prepare(CRUSH_CHILD_SESSION_QUERY).all(options.parentThreadId)
        : database.prepare(CRUSH_SESSION_QUERY).all();
    const rows: CrushSessionRow[] = [];
    let dropped = 0;
    for (const record of records) {
      const row = sessionRowFromRecord(record, { projectPath, dataDir, databasePath });
      if (!row) { dropped += 1; continue; }
      if (!row.parentThreadId || options.includeChildren || options.parentThreadId !== undefined) rows.push(row);
    }
    return { ok: true, rows, dropped };
  } catch (error) {
    return { ok: false, error: `只读打开 ${databasePath} 失败：${(error as Error).message}` };
  } finally {
    try { database?.close(); } catch { /* closing a read-only handle never changes the owner's data. */ }
  }
}

type CrushHistoryEntry = { sequence: number; record: { type: "message"; role: "user" | "assistant"; content: string; timestamp?: string } };

function storedMessageText(parts: unknown): string {
  if (typeof parts !== "string") return "";
  let value: unknown;
  try { value = JSON.parse(parts); } catch { return ""; }
  if (!Array.isArray(value)) return "";
  return value.flatMap(part => part?.type === "text" && part.data?.hidden !== true && typeof part.data?.text === "string"
    ? [part.data.text] : []).join("\n").trim();
}

/** Crush stores text in tagged message parts. Row IDs provide a stable older-page cursor as a turn appends rows. */
export async function readCrushHistory(session: CrushSessionRow, cursor: string | undefined, limit: number) {
  let before = Number.MAX_SAFE_INTEGER;
  if (cursor !== undefined) {
    let decoded: unknown;
    try { decoded = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")); } catch { /* invalid cursor below */ }
    if (!Array.isArray(decoded) || decoded[0] !== session.id || !Number.isSafeInteger(decoded[1]) || decoded[1] < 1) {
      throw new Error("Crush 历史游标与该会话不匹配。");
    }
    before = decoded[1];
  }
  const sqlite = await loadSqlite();
  const database = new sqlite.DatabaseSync(session.databasePath, { readOnly: true });
  try {
    const columns = database.prepare("pragma table_info(messages)").all();
    const excludeSummary = columns.some(column => column.name === "is_summary_message") ? " and is_summary_message = 0" : "";
    const query = database.prepare("select rowid as sequence, role, parts, created_at from messages"
      + " where session_id = ? and rowid < ? and role in ('user', 'assistant')" + excludeSummary + " order by rowid desc limit ?");
    const entries: CrushHistoryEntry[] = [];
    const batch = Math.max(32, limit + 1);
    while (entries.length <= limit) {
      const rows = query.all(session.id, before, batch);
      for (const row of rows) {
        if (typeof row.sequence !== "number" || (row.role !== "user" && row.role !== "assistant")) continue;
        before = row.sequence;
        const content = storedMessageText(row.parts);
        if (content) entries.push({ sequence: before, record: { type: "message", role: row.role, content, timestamp: isoFromEpochSeconds(row.created_at) } });
        if (entries.length > limit) break;
      }
      if (rows.length < batch) break;
    }
    const page = entries.slice(0, limit).reverse();
    const nextCursor = entries.length > limit ? Buffer.from(JSON.stringify([session.id, page[0].sequence]), "utf8").toString("base64url") : undefined;
    return { sessionId: session.id, source: "crush", direction: "older" as const, entries: page, nextCursor };
  } finally { database.close(); }
}

export type CrushSessionLocate =
  | Readonly<{ state: "found"; row: CrushSessionRow }>
  | Readonly<{ state: "missing" }>
  | Readonly<{ state: "unavailable"; error: string }>;

export type CrushProjectCandidate = Readonly<{ projectPath: string; dataDir: string }>;

/**
 * The session's own project decides the working directory, so the exact id is
 * resolved against every known project before any model turn runs.
 */
export async function locateCrushSession(
  sessionId: string,
  candidates: readonly CrushProjectCandidate[],
  read: typeof readCrushSessionDatabase = readCrushSessionDatabase,
  includeChildren = false
): Promise<CrushSessionLocate> {
  const wanted = sessionId.trim();
  if (!wanted) return { state: "missing" };
  let unavailable: string | undefined;
  let found: CrushSessionRow | undefined;
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const key = normalizeCrushPath(candidate.dataDir);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const result = await read(candidate.dataDir, candidate.projectPath, { sessionId: wanted, includeChildren });
    if (!result.ok) { unavailable ??= result.error; continue; }
    const row = result.rows.find(item => item.id === wanted && (includeChildren || !item.parentThreadId));
    if (!row) continue;
    if (found) return { state: "unavailable", error: "多个 Crush 项目包含相同会话 ID，请在原端核对项目数据库。" };
    found = row;
  }
  if (found) return { state: "found", row: found };
  return unavailable ? { state: "unavailable", error: unavailable } : { state: "missing" };
}

export type CrushSessionResolution =
  | Readonly<{ state: "found"; row: CrushSessionRow }>
  | Readonly<{ state: "missing" }>
  | Readonly<{ state: "ambiguous"; candidates: CrushSessionRow[] }>;

/**
 * Id is identity; the title is only used to find a session when no id is saved.
 * Multiple same-named sessions resolve to the unique most recently updated one,
 * and only a tie requires the user to choose.
 */
export function resolveCrushSession(
  rows: readonly CrushSessionRow[],
  input: { id?: string; name?: string; projectPath?: string }
): CrushSessionResolution {
  const id = input.id?.trim();
  if (id) {
    const exact = rows.find(row => row.id === id);
    return exact ? { state: "found", row: exact } : { state: "missing" };
  }
  const name = input.name?.trim().toLowerCase();
  if (!name) return { state: "missing" };
  const scoped = input.projectPath?.trim()
    ? rows.filter(row => sameCrushPath(row.projectPath, input.projectPath))
    : rows;
  const matches = scoped.filter(row => row.title.toLowerCase() === name);
  if (matches.length === 0) return { state: "missing" };
  if (matches.length === 1) return { state: "found", row: matches[0] as CrushSessionRow };
  const ordered = [...matches].sort((left, right) => (right.updatedAtEpoch ?? 0) - (left.updatedAtEpoch ?? 0));
  const newest = ordered[0] as CrushSessionRow;
  const runnerUp = ordered[1] as CrushSessionRow;
  if ((newest.updatedAtEpoch ?? 0) === (runnerUp.updatedAtEpoch ?? 0)) {
    return { state: "ambiguous", candidates: ordered };
  }
  return { state: "found", row: newest };
}

export type CrushSessionCandidate = Readonly<{ id?: string; name: string; projectPath?: string; updatedAt?: string }>;

export function toCrushScanSessions(rows: readonly CrushSessionRow[]): CrushSessionCandidate[] {
  return rows.map(row => ({
    id: row.id,
    name: row.title,
    projectPath: row.projectPath,
    ...(row.updatedAt ? { updatedAt: row.updatedAt } : {})
  }));
}

/** Newest first, so a UI page and the "pick the latest same-named session" rule agree. */
export function sortCrushSessions(rows: readonly CrushSessionRow[]): CrushSessionRow[] {
  return [...rows].sort((left, right) => (right.updatedAtEpoch ?? 0) - (left.updatedAtEpoch ?? 0));
}

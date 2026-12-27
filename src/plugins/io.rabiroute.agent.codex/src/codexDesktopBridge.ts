import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { deliveryIdFromPrompt, deliveryUserMessagesFromRollout } from "@rabiroute/host-api/shared/deliveryIdentity";
import { findRolloutDeliveryReceipt } from "./agentRequests/rolloutReceipt.js";
import { CodexDesktopProgress, type CodexDesktopProgressMessage, type CodexDesktopTurnOutcome } from "./codexDesktopProgress.js";
import net from "node:net";
import type { Duplex } from "node:stream";
import { connectWindowsDesktopPipe } from "./windowsDesktopPipe.js";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createCodexWorkspaceMatcher } from "@rabiroute/host-api/codexTaskIdentity";
import { CODEX_DESKTOP_LATE_RECEIPT_WINDOW_MS } from "@rabiroute/host-api/agentAdapters/codexContracts";
import type { CodexDesktopSandbox, CodexDesktopReasoningEffort, CodexDesktopDelivery } from "@rabiroute/host-api/agentAdapters/codexContracts";
export { CODEX_DESKTOP_LATE_RECEIPT_WINDOW_MS } from "@rabiroute/host-api/agentAdapters/codexContracts";
export type { CodexDesktopSandbox, CodexDesktopReasoningEffort, CodexDesktopDelivery } from "@rabiroute/host-api/agentAdapters/codexContracts";


/** A proof about this entire queued delivery, not merely its final IPC request. */
export class CodexDesktopPromptNotSentError extends Error {
  readonly code = "CODEX_DESKTOP_PROMPT_NOT_SENT";
  readonly promptFrameWritten = false;
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "CodexDesktopPromptNotSentError";
  }
}
type PromptWriteAttempt = { promptWriteAttempted: boolean; observerGeneration: number; requestId?: string; expectedOwner?: string };

class CodexDesktopOwnerUnavailableError extends Error {}

export type CodexDesktopThread = {
  id: string;
  /** Name shown in the Codex Desktop left sidebar; empty when the index has no Name. */
  title: string;
  /** Raw SQLite metadata retained only for diagnostics; never use for name decisions. */
  stateTitle?: string;
  parentThreadId?: string;
  isSubagent?: true;
  agentNickname?: string;
  agentRole?: string;
  cwd: string;
  updatedAt: string;
  rolloutPath: string;
  firstUserMessage: string;
  archived?: boolean;
};

type CodexDesktopThreadRow = {
  id?: unknown;
  title?: unknown;
  cwd?: unknown;
  rollout_path?: unknown;
  updated_at?: unknown;
  updated_at_ms?: unknown;
  recency_at?: unknown;
  recency_at_ms?: unknown;
  archived?: unknown;
  first_user_message?: unknown;
  source?: unknown;
  parent_thread_id?: unknown;
  agent_nickname?: unknown;
  agent_role?: unknown;
};

type IpcResponse = {
  type: "response";
  requestId: string;
  handledByClientId?: string;
  resultType: "success" | "error";
  method?: string;
  result?: unknown;
  error?: string;
};

type IpcMessage = IpcResponse | {
  type: "broadcast";
  method: string;
  version?: number;
  sourceClientId?: string;
  params?: unknown;
} | {
  type: "client-discovery-request";
  requestId: string;
};

type PendingRequest = {
  resolve: (response: IpcResponse) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

const desktopIpcProtocolVersion = {
  followerSteerTurn: 1,
  followerStartTurn: 2
} as const;


export type CodexDesktopDeliveryStage =
  | "queued"
  | "queue_released"
  | "model_checked"
  | "model_rejected"
  | "steer_requested"
  | "steer_accepted"
  | "steer_rejected"
  | "start_fallback"
  | "start_requested"
  | "start_accepted"
  | "start_rejected"
  | "delivery_receipt_confirmed"
  | "delivery_receipt_missing"
  | "delivery_unconfirmed"
  | "delivery_accepted"
  | "owner_load_retry";

export type CodexDesktopDeliveryEvent = {
  stage: CodexDesktopDeliveryStage;
  threadId: string;
  deliveryMarker?: string;
  method?: "thread-follower-steer-turn" | "thread-follower-start-turn";
  action?: "started" | "steered";
  attempt?: number;
  openedThread?: boolean;
  payloadShape?: "turnStart.request+context";
  protocolVersion?: number;
  error?: string;
  requestId?: string;
  elapsedMs?: number;
  receiptWaitMs?: number;
  model?: string;
  modelSource?: "request" | "desktop-default";
  outcome?: "accepted" | "rejected" | "timeout" | "confirmed" | "unconfirmed";
  /** Set only when an open-turn timeout is reconciled after the caller was already released. */
  late?: true;
};

export type CodexDesktopBridgeOptions = {
  pipePaths?: string[];
  platform?: NodeJS.Platform;
  connectVerifiedWindowsPipe?: typeof connectWindowsDesktopPipe;
  requestTimeoutMs?: number;
  /** How long a timed-out open turn keeps watching for the original acceptance. `0` disables the watch. */
  lateStartReconcileMs?: number;
  deliveryReceiptGraceMs?: number;
  deliveryReceiptPollMs?: number;
  deliveryReceiptReader?: (threadId: string, marker: string, signal?: AbortSignal) => boolean | Promise<boolean>;
  loadRetryAttempts?: number;
  loadRetryDelayMs?: number;
  ownerLoadTimeoutMs?: number;
  openThread?: (threadId: string) => Promise<void>;
  onBroadcast?: (message: Extract<IpcMessage, { type: "broadcast" }>) => void;
  onThreadActivity?: (threadId: string | null, active: boolean) => void;
  onDeliveryEvent?: (event: CodexDesktopDeliveryEvent) => void;
};

type CodexDesktopTurnDelivery = {
  readActiveForQueue?: () => Promise<boolean>;
  queueActivityPath?: string;
  assertAuthorized?: () => void | Promise<void>;
  threadId: string;
  prompt: string;
  cwd: string;
  sandbox: CodexDesktopSandbox;
  model?: string;
  reasoningEffort?: CodexDesktopReasoningEffort;
  imagePaths?: string[];
};

type CodexSidebarTaskIndexRow = {
  id?: unknown;
  thread_name?: unknown;
  updated_at?: unknown;
};

function desktopThreadActivity(change: unknown): boolean | undefined {
  const update = change as {
    type?: string;
    status?: string;
    threadRuntimeStatus?: { type?: string };
    conversationState?: {
      threadRuntimeStatus?: { type?: string };
      turnHistory?: { history?: { entitiesByKey?: Record<string, { status?: string }> } };
    };
    patches?: { path?: unknown[]; value?: unknown }[];
  } | undefined;
  if (!update) return;
  const runtime = (status: unknown) => status === "active" ? true : status === "idle" ? false : undefined;
  const turn = (status: unknown) => status === "inProgress" ? true
    : status === "completed" || status === "failed" || status === "interrupted" ? false : undefined;
  const current = runtime((update.conversationState ?? update).threadRuntimeStatus?.type);
  if (current !== undefined) return current;
  if (update.type === "snapshot") {
    const turns = Object.values(update.conversationState?.turnHistory?.history?.entitiesByKey ?? {});
    if (turns.some(item => turn(item?.status) === true)) return true;
    return turns.some(item => turn(item?.status) === false) ? false : undefined;
  }
  let activity = turn(update.status);
  let runtimeActivity: boolean | undefined;
  for (const patch of Array.isArray(update.patches) ? update.patches : []) {
    if (!Array.isArray(patch?.path)) continue;
    const [root, history, entities, key, field] = patch.path;
    if (root === "threadRuntimeStatus" && patch.path.length <= 2) {
      const value = history === "type" ? patch.value : (patch.value as { type?: string } | undefined)?.type;
      runtimeActivity = runtime(value) ?? runtimeActivity;
    }
    if (root !== "turnHistory" || history !== "history" || entities !== "entitiesByKey"
      || typeof key !== "string" || !key.startsWith("tail:")) continue;
    const value = patch.path.length === 4 ? (patch.value as { status?: string } | undefined)?.status
      : patch.path.length === 5 && field === "status" ? patch.value : undefined;
    activity = turn(value) ?? activity;
  }
  return runtimeActivity ?? activity;
}

function nonEmptyString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function numericTime(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function rowUpdatedAtMs(row: CodexDesktopThreadRow): number {
  return numericTime(row.recency_at_ms)
    || numericTime(row.updated_at_ms)
    || numericTime(row.recency_at) * 1000
    || numericTime(row.updated_at) * 1000;
}

function codexDesktopSessionIndexPath(): string {
  const codexHome = process.env.CODEX_HOME?.trim() || path.join(os.homedir(), ".codex");
  return path.join(codexHome, "session_index.jsonl");
}

type CodexSidebarTaskName = Readonly<{ title: string; updatedAt: string }>;
type CodexSidebarNameIndex = ReadonlyMap<string, CodexSidebarTaskName>;
const codexSidebarNameSnapshots = new Map<string, { revision: string; names: CodexSidebarNameIndex }>();

function codexSidebarIndexRevision(stat: fs.BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

function parseCodexSidebarTaskNames(sessionIndexContent: string): CodexSidebarNameIndex {
  const latestById = new Map<string, CodexSidebarTaskName>();
  for (const line of sessionIndexContent.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as CodexSidebarTaskIndexRow;
      const id = nonEmptyString(row.id);
      const title = nonEmptyString(row.thread_name);
      const updatedAt = nonEmptyString(row.updated_at);
      if (!id || !title) continue;
      const current = latestById.get(id);
      const candidateTime = Date.parse(updatedAt);
      const currentTime = current ? Date.parse(current.updatedAt) : Number.NEGATIVE_INFINITY;
      if (!current
        || !Number.isFinite(currentTime)
        || (Number.isFinite(candidateTime) && candidateTime >= currentTime)) {
        latestById.set(id, { title, updatedAt });
      }
    } catch {
      // Ignore incomplete records while Desktop is appending the index.
    }
  }
  return latestById;
}

function projectCodexSidebarTaskNames(threads: CodexDesktopThread[], latestById: CodexSidebarNameIndex): CodexDesktopThread[] {
  return threads.map((thread) => {
    const sidebar = latestById.get(thread.id);
    return {
      ...thread,
      stateTitle: thread.stateTitle ?? thread.title,
      title: sidebar?.title ?? "",
      updatedAt: sidebar?.updatedAt || thread.updatedAt
    };
  });
}

/**
 * Applies the task names shown by Codex Desktop's left sidebar. SQLite
 * `threads.title` is only owner state metadata and may contain the first
 * prompt, so it must never overwrite the sidebar name exposed to callers.
 */
export function applyCodexSidebarTaskNamesForTest(
  threads: CodexDesktopThread[],
  sessionIndexContent: string
): CodexDesktopThread[] {
  return projectCodexSidebarTaskNames(threads, parseCodexSidebarTaskNames(sessionIndexContent));
}

function applyCodexSidebarTaskNames(
  threads: CodexDesktopThread[],
  sessionIndexPath = codexDesktopSessionIndexPath()
): CodexDesktopThread[] {
  const indexPath = path.resolve(sessionIndexPath);
  if (!fs.existsSync(indexPath)) {
    codexSidebarNameSnapshots.delete(indexPath);
    return projectCodexSidebarTaskNames(threads, new Map());
  }
  // Retain the original per-read file access/error contract even on a cache hit.
  const handle = fs.openSync(indexPath, "r");
  let revision: string;
  try {
    revision = codexSidebarIndexRevision(fs.fstatSync(handle, { bigint: true }));
  } finally {
    fs.closeSync(handle);
  }
  const cached = codexSidebarNameSnapshots.get(indexPath);
  if (cached?.revision === revision) return projectCodexSidebarTaskNames(threads, cached.names);
  codexSidebarNameSnapshots.delete(indexPath);
  const names = parseCodexSidebarTaskNames(fs.readFileSync(indexPath, "utf8"));
  try {
    if (codexSidebarIndexRevision(fs.statSync(indexPath, { bigint: true })) === revision) {
      codexSidebarNameSnapshots.set(indexPath, { revision, names });
    }
  } catch {
    // The read succeeded; a changed/unavailable path simply cannot publish a reusable snapshot.
  }
  return projectCodexSidebarTaskNames(threads, names);
}

export function listCodexDesktopThreadsFromRowsForTest(
  rows: CodexDesktopThreadRow[],
  options: { query?: string; limit?: number; offset?: number; allowedWorkspaces?: string[]; includeArchived?: boolean } = {}
): CodexDesktopThread[] {
  const query = options.query?.trim().toLocaleLowerCase() ?? "";
  const workspaceAllowed = createCodexWorkspaceMatcher(options.allowedWorkspaces);
  const limit = Math.max(1, Math.min(10_000, Math.floor(options.limit ?? 20) || 20));
  const offset = Math.max(0, Math.floor(options.offset ?? 0) || 0);
  const byId = new Map<string, CodexDesktopThread>();

  for (const row of rows) {
    const id = nonEmptyString(row.id);
    const title = nonEmptyString(row.title) || id;
    const cwd = nonEmptyString(row.cwd);
    let rolloutPath = nonEmptyString(row.rollout_path);
    const updatedAtMs = rowUpdatedAtMs(row);
    const archived = Number(row.archived ?? 0) !== 0;
    if (!id || (archived && !options.includeArchived)) continue;
    if (query && !title.toLocaleLowerCase().includes(query)) continue;
    if (!workspaceAllowed(cwd)) continue;

    // Desktop can retain the compressed path after restoring the same rollout as JSONL.
    // Resolve only that exact sibling, and prove its task identity before exposing it.
    if (rolloutPath.endsWith(".jsonl.zst")) {
      let originalMissing = false;
      try { fs.statSync(rolloutPath); }
      catch (error) { originalMissing = (error as NodeJS.ErrnoException).code === "ENOENT"; }
      if (originalMissing) {
        const restoredPath = rolloutPath.slice(0, -4);
        let handle: number | undefined;
        try {
          handle = fs.openSync(restoredPath, "r");
          if (fs.fstatSync(handle).isFile()) {
            const header = Buffer.alloc(64 * 1024);
            const length = fs.readSync(handle, header, 0, header.length, 0);
            const end = header.indexOf(10, 0);
            if (end >= 0 && end < length) {
              const record = JSON.parse(header.subarray(0, end).toString("utf8").replace(/^\uFEFF/, ""));
              if (record.type === "session_meta" && record.payload?.id === id) rolloutPath = restoredPath;
            }
          }
        } catch {
          // Preserve the recorded path and its normal diagnostic when identity is unproved.
        } finally {
          if (handle !== undefined) fs.closeSync(handle);
        }
      }
    }

    let subagent: { thread_spawn?: Record<string, unknown> } | undefined;
    try { subagent = JSON.parse(nonEmptyString(row.source) || '{}')?.subagent; } catch { /* Plain source names are valid. */ }
    const spawn = subagent?.thread_spawn ?? {};
    const parentThreadId = nonEmptyString(row.parent_thread_id) || nonEmptyString(spawn.parent_thread_id);
    const agentNickname = nonEmptyString(row.agent_nickname) || nonEmptyString(spawn.agent_nickname);
    const agentRole = nonEmptyString(row.agent_role) || nonEmptyString(spawn.agent_role);
    const candidate = {
      id,
      title,
      cwd,
      rolloutPath,
      firstUserMessage: nonEmptyString(row.first_user_message),
      updatedAt: new Date(updatedAtMs).toISOString(),
      archived,
      ...(parentThreadId || subagent != null ? { isSubagent: true as const } : {}),
      ...(parentThreadId ? {parentThreadId} : {}),
      ...(agentNickname ? {agentNickname} : {}),
      ...(agentRole ? {agentRole} : {})
    };
    const current = byId.get(id);
    if (!current || Date.parse(candidate.updatedAt) > Date.parse(current.updatedAt)) byId.set(id, candidate);
  }

  return [...byId.values()]
    .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
    .slice(offset, offset + limit);
}

function codexStateRoots(): string[] {
  const codexHome = process.env.CODEX_HOME?.trim() || path.join(os.homedir(), ".codex");
  const sqliteHome = process.env.CODEX_SQLITE_HOME?.trim();
  return [...new Set([sqliteHome, codexHome].filter(Boolean) as string[])];
}

export function findCodexDesktopStateDatabase(): string | null {
  const candidates: Array<{ filePath: string; version: number; modifiedAt: number }> = [];
  for (const root of codexStateRoots()) {
    if (!fs.existsSync(root)) continue;
    for (const name of fs.readdirSync(root)) {
      const match = /^state_(\d+)\.sqlite$/.exec(name);
      if (!match) continue;
      const filePath = path.join(root, name);
      const stat = fs.statSync(filePath);
      candidates.push({ filePath, version: Number(match[1]), modifiedAt: stat.mtimeMs });
    }
  }
  candidates.sort((left, right) => right.version - left.version || right.modifiedAt - left.modifiedAt);
  return candidates[0]?.filePath ?? null;
}

// Cache immutable index pages only while both SQLite and its write-ahead log
// are unchanged. Binding, delivery and transcript reads keep their exact owners.
const indexPages = new Map<string, CodexDesktopThreadRow[]>();
let indexVersion = "";
function readDesktopThreadRows(databasePath: string, limit = 10_000, offset = 0,
  filter: { rootsOnly?: boolean; parentSessionId?: string; activitySinceMs?: number } = {}): CodexDesktopThreadRow[] {
  const version = () => [databasePath, databasePath + "-wal"].map(file => {
    const info = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
    return info && [file, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
  }).join("|");
  const stamp = version();
  if (stamp !== indexVersion) { indexPages.clear(); indexVersion = stamp; }
  const key = JSON.stringify([limit, offset, filter.rootsOnly, filter.parentSessionId, filter.activitySinceMs]);
  const cached = indexPages.get(key);
  if (cached) return cached;
  const rows = queryDesktopThreadRows(databasePath, limit, offset, filter);
  if (version() === stamp) {
    if (indexPages.size >= 24) indexPages.delete(indexPages.keys().next().value!);
    indexPages.set(key, rows);
  }
  return rows;
}

function queryDesktopThreadRows(databasePath: string, limit = 10_000, offset = 0,
  filter: { rootsOnly?: boolean; parentSessionId?: string; activitySinceMs?: number } = {}): CodexDesktopThreadRow[] {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const columns = new Set(database.prepare("PRAGMA table_info(threads)").all().map(column => column.name));
    const hasSource = columns.has('source');
    const hasEdges = Boolean(database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='thread_spawn_edges'").get());
    const sourceParent = "CASE WHEN json_valid(source) THEN json_extract(source, '$.subagent.thread_spawn.parent_thread_id') END";
    const sourceRelations = hasSource
      ? `SELECT ${sourceParent} AS parent_thread_id, id AS child_thread_id FROM threads
         WHERE ${sourceParent} IS NOT NULL ${hasEdges ? 'AND NOT EXISTS (SELECT 1 FROM thread_spawn_edges e WHERE e.child_thread_id=threads.id)' : ''}`
      : 'SELECT NULL AS parent_thread_id, id AS child_thread_id FROM threads WHERE 0';
    const relations = hasEdges
      ? `SELECT parent_thread_id, child_thread_id FROM thread_spawn_edges UNION ALL ${sourceRelations}` : sourceRelations;
    // Only descendant traversal needs the JSON fallback relation for every thread.
    // Normal pages already project JSON parents when converting the returned rows.
    const edgeTable = filter.parentSessionId ? 'relations' : hasEdges ? 'thread_spawn_edges' : undefined;
    const clauses: string[] = [], parameters: (string | number)[] = [];
    if (hasSource) clauses.push("CASE WHEN json_valid(t.source) THEN json_extract(t.source, '$.subagent.other') IS NOT 'guardian' ELSE 1 END");
    if (filter.rootsOnly) {
      if (edgeTable) clauses.push('r.parent_thread_id IS NULL');
      // Unary + disqualifies the low-selectivity archived index. Otherwise SQLite
      // sorts every unarchived row before returning even the first 50 roots.
      clauses.push('+t.archived=0');
      if (hasSource) clauses.push("CASE WHEN json_valid(t.source) THEN COALESCE(json_type(t.source, '$.subagent'),'null')='null' ELSE 1 END");
    }
    if (filter.activitySinceMs !== undefined) {
      clauses.push(`MAX(COALESCE(t.updated_at_ms, 0), t.updated_at * 1000,
        COALESCE(t.recency_at_ms, 0), t.recency_at * 1000) >= ?`);
      parameters.push(filter.activitySinceMs);
    }
    const descendants = filter.parentSessionId
      ? ', descendants(id) AS (SELECT child_thread_id FROM relations WHERE parent_thread_id=? UNION SELECT r.child_thread_id FROM relations r JOIN descendants d ON r.parent_thread_id=d.id)' : '';
    if (filter.parentSessionId) {
      parameters.push(filter.parentSessionId,filter.parentSessionId);
      clauses.push('t.id IN (SELECT id FROM descendants)', 't.id<>?');
    }
    // Keep the completeness check and page in one snapshot. Modern databases can
    // use the recency index directly. Older rows still need the timestamp fallback.
    database.exec("BEGIN");
    const missingRecency = database.prepare("SELECT 1 FROM threads WHERE recency_at_ms IS NULL OR recency_at_ms = 0 LIMIT 1").get();
    const recency = missingRecency
      ? "COALESCE(NULLIF(t.recency_at_ms, 0), NULLIF(t.updated_at_ms, 0), t.recency_at * 1000, t.updated_at * 1000)"
      : "t.recency_at_ms";
    const optionalColumn = (name:string) => columns.has(name) ? `t.${name}` : 'NULL';
    return database.prepare(`
      WITH RECURSIVE relations(parent_thread_id,child_thread_id) AS (${relations}) ${descendants}
      SELECT t.id, t.title, t.cwd, t.rollout_path, t.updated_at, t.updated_at_ms,
             t.recency_at, t.recency_at_ms, t.archived, t.first_user_message,
             ${optionalColumn('source')} AS source, ${edgeTable ? 'r.parent_thread_id' : 'NULL AS parent_thread_id'},
             ${optionalColumn('agent_nickname')} AS agent_nickname, ${optionalColumn('agent_role')} AS agent_role
      FROM threads t ${edgeTable ? 'LEFT JOIN ' + edgeTable + ' r ON r.child_thread_id=t.id' : ''}
      ${clauses.length ? 'WHERE '+clauses.join(' AND ') : ''}
      ORDER BY ${recency} DESC
      LIMIT ? OFFSET ?
    `).all(...parameters,limit,offset) as CodexDesktopThreadRow[];
  } finally { database.close(); }
}

export function listCodexDesktopActivityCandidates(sinceMs: number, databasePath = findCodexDesktopStateDatabase()): CodexDesktopThread[] {
  if (!databasePath) throw new Error("Codex Desktop task index is unavailable.");
  const rows = readDesktopThreadRows(databasePath, -1, 0, { rootsOnly: true, activitySinceMs: sinceMs });
  return applyCodexSidebarTaskNames(listCodexDesktopThreadsFromRowsForTest(rows, { limit: rows.length }));
}

export function listCodexDesktopWorkspaces(databasePath = findCodexDesktopStateDatabase()): string[] {
  if (!databasePath) return [];
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const rows = database.prepare(`
      SELECT id, cwd, archived FROM threads
      ORDER BY COALESCE(NULLIF(recency_at_ms, 0), NULLIF(updated_at_ms, 0), recency_at * 1000, updated_at * 1000) DESC
      LIMIT 10000
    `).all() as Pick<CodexDesktopThreadRow, "id" | "cwd" | "archived">[];
    return [...new Set(rows
      .filter(row => nonEmptyString(row.id) && Number(row.archived ?? 0) === 0)
      .map(row => nonEmptyString(row.cwd))
      .filter(Boolean))];
  } finally {
    database.close();
  }
}

export function listCodexDesktopThreads(options: {
  query?: string;
  limit?: number;
  offset?: number;
  allowedWorkspaces?: string[];
  databasePath?: string;
  sessionIndexPath?: string;
} = {}): CodexDesktopThread[] {
  const databasePath = options.databasePath ?? findCodexDesktopStateDatabase();
  if (!databasePath) return [];
  const query = options.query?.trim().toLocaleLowerCase() ?? "";
  const limit = Math.max(1, Math.min(10_000, Math.floor(options.limit ?? 20) || 20));
  const offset = Math.max(0, Math.floor(options.offset ?? 0) || 0);
  // Stop once the requested page is full. Grow only for filtered or archived rows.
  let count = query ? 10_000 : Math.min(10_000, Math.max(256, offset + limit));
  for (;;) {
    const rows = readDesktopThreadRows(databasePath, count);
    const threads = listCodexDesktopThreadsFromRowsForTest(rows, { ...options, query: '', limit: 10_000, offset: 0 });
    if (count === 10_000 || rows.length < count || threads.length >= offset + limit) {
      const page = query ? threads : threads.slice(offset, offset + limit);
      const titled = applyCodexSidebarTaskNames(page, options.sessionIndexPath);
      return query ? titled.filter(thread => thread.title.toLocaleLowerCase().includes(query)).slice(offset, offset + limit) : titled;
    }
    count = Math.min(10_000, count * 2);
  }
}

/** Native API pages advance the SQLite source offset, including entries beyond legacy scan budgets. */
export function listCodexNativeSessionPage(options: {
  query?: string;
  rootsOnly?: boolean;
  parentSessionId?: string;
  limit?: number;
  offset?: number;
  databasePath?: string;
  sessionIndexPath?: string;
} = {}): { items: CodexDesktopThread[]; nextOffset: number | null } {
  const databasePath = options.databasePath ?? findCodexDesktopStateDatabase();
  if (!databasePath) return { items: [], nextOffset: null };
  const limit = options.limit ?? 50;
  let offset = options.offset ?? 0;
  if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(offset) || offset < 0) throw new Error("Native session page requires a positive limit and non-negative offset.");
  const query = options.query?.trim().toLocaleLowerCase() ?? "";
  const items: CodexDesktopThread[] = [];
  const batchSize = Math.min(Math.max(limit, 50), 500);
  for (;;) {
    const rows = readDesktopThreadRows(databasePath, batchSize, offset, options);
    if (!rows.length) return { items, nextOffset: null };
    const projected = applyCodexSidebarTaskNames(listCodexDesktopThreadsFromRowsForTest(rows, {
      limit: rows.length, includeArchived: true
    }), options.sessionIndexPath);
    const byId = new Map(projected.map(row => [row.id, row]));
    for (let index = 0; index < rows.length; index++) {
      const row = byId.get(nonEmptyString(rows[index]!.id));
      if (!row || query && !`${row.title}\n${row.id}\n${row.cwd}`.toLocaleLowerCase().includes(query)) continue;
      if (items.length >= limit) return { items, nextOffset: offset + index };
      items.push(row);
    }
    offset += rows.length;
    if (rows.length < batchSize) return { items, nextOffset: null };
  }
}

export function readCodexDesktopThread(
  threadId: string,
  databasePath = findCodexDesktopStateDatabase(),
  sessionIndexPath = codexDesktopSessionIndexPath()
): CodexDesktopThread | null {
  return readCodexDesktopThreadsByIds([threadId], databasePath, sessionIndexPath)[0] ?? null;
}

/** Read execution and receipt facts from the Desktop database by exact identity. */
export function readCodexDesktopOwnerThread(
  threadId: string,
  databasePath = findCodexDesktopStateDatabase()
): CodexDesktopThread | null {
  const thread = readCodexDesktopStateThreadsByIds([threadId], databasePath)[0];
  return thread ? { ...thread, title: "" } : null;
}

/** Handle creation visibility via changes to the Desktop database or its WAL. */
export async function waitForCodexDesktopOwnerThread(
  threadId: string, signal?: AbortSignal, databasePath = findCodexDesktopStateDatabase()
): Promise<CodexDesktopThread> {
  if (!databasePath) throw new Error("Codex Desktop task index is unavailable.");
  const deadline = AbortSignal.timeout(getTimeoutMs("agent.codex.bindingIndexReady", 10_000));
  const lifetime = signal ? AbortSignal.any([signal, deadline]) : deadline;
  lifetime.throwIfAborted();
  const databaseName = path.basename(databasePath);
  return new Promise((resolve, reject) => {
    const watcher = fs.watch(path.dirname(databasePath), { persistent: false }, (_event, fileName) => {
      if (fileName === null || fileName === databaseName || fileName === `${databaseName}-wal`) read();
    });
    const cleanup = () => {
      watcher.close();
      lifetime.removeEventListener("abort", onAbort);
    };
    const fail = (error: unknown) => { cleanup(); reject(error); };
    const onAbort = () => fail(lifetime.reason);
    function read() {
      try {
        const exact = readCodexDesktopOwnerThread(threadId, databasePath);
        if (!exact) return;
        cleanup();
        resolve(exact);
      } catch (error) {
        fail(error);
      }
    }
    watcher.once("error", fail);
    lifetime.addEventListener("abort", onAbort, { once: true });
    if (lifetime.aborted) onAbort();
    else read();
  });
}

/** The first message may replace a blank task's sidebar name; preserve that name only when needed. */
export function readCodexDesktopDeliveryThread(
  threadId: string,
  databasePath = findCodexDesktopStateDatabase(),
  sessionIndexPath = codexDesktopSessionIndexPath()
): CodexDesktopThread | null {
  const thread = readCodexDesktopOwnerThread(threadId, databasePath);
  if (!thread || thread.archived || thread.firstUserMessage) return thread;
  return applyCodexSidebarTaskNames([thread], sessionIndexPath)[0] ?? null;
}

/** Resolve only requested history/task references, sharing one database and sidebar-index read. */
export function readCodexDesktopThreadsByIds(
  threadIds: string[],
  databasePath = findCodexDesktopStateDatabase(),
  sessionIndexPath = codexDesktopSessionIndexPath()
): CodexDesktopThread[] {
  const threads = readCodexDesktopStateThreadsByIds(threadIds, databasePath);
  return threads.length ? applyCodexSidebarTaskNames(threads, sessionIndexPath) : threads;
}

export function readCodexDesktopStateThreadsByIds(threadIds: string[], databasePath = findCodexDesktopStateDatabase()): CodexDesktopThread[] {
  if (!databasePath || !threadIds.length) return [];
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const query = database.prepare(`
      SELECT id, title, cwd, rollout_path, updated_at, updated_at_ms,
             recency_at, recency_at_ms, archived, first_user_message
      FROM threads WHERE id = ? LIMIT 1
    `);
    const rows = [...new Set(threadIds)].flatMap(id => {
      const row = query.get(id) as CodexDesktopThreadRow | undefined;
      return row ? [row] : [];
    });
    return listCodexDesktopThreadsFromRowsForTest(rows, {
      limit: rows.length, includeArchived: true
    });
  } finally {
    database.close();
  }
}

export function codexDesktopDeepLinkForTest(threadId: string): string {
  return `codex://threads/${encodeURIComponent(threadId)}`;
}

export async function openCodexDesktopThread(threadId: string): Promise<void> {
  await activateCodexDesktop(codexDesktopDeepLinkForTest(threadId));
}

/** Dispatch through the OS-registered app. Native IPC verifies the owner afterwards. */
export async function activateCodexDesktop(deepLink = "codex://"): Promise<void> {
  const command = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(command, [deepLink], {
    detached: true,
    windowsHide: true,
    stdio: "ignore"
  });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  child.unref();
}

function encodeFrame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

function wait(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

const lateStartEvidenceMs = 10 * 60 * 1000;
const lateStartAcceptances = new Map<string, number>();
const desktopDeliverySubscribers = new Set<(event: CodexDesktopDeliveryEvent) => void>();
// Queue ownership stays with each transport, but a recovery bridge must see
// queued user input even when it observes the owner on a separate connection.
const pendingDeliveries = new Map<string, number>();

export function trackDesktopDelivery(threadId: string) {
  pendingDeliveries.set(threadId, (pendingDeliveries.get(threadId) ?? 0) + 1);
  return () => {
    const count = pendingDeliveries.get(threadId) ?? 0;
    if (count <= 1) pendingDeliveries.delete(threadId);
    else pendingDeliveries.set(threadId, count - 1);
  };
}

export function desktopDeliveryPending(threadId: string) {
  return pendingDeliveries.has(threadId);
}

function lateStartKey(threadId: string, marker: string): string {
  return `${threadId}\0${marker}`;
}

/** True when the same original delivery was confirmed after its caller was released. */
export function codexDesktopLateStartAccepted(threadId: string, marker: string): boolean {
  if (!threadId || !marker) return false;
  const expiresAt = lateStartAcceptances.get(lateStartKey(threadId, marker));
  if (expiresAt == null) return false;
  if (Date.now() > expiresAt) {
    lateStartAcceptances.delete(lateStartKey(threadId, marker));
    return false;
  }
  return true;
}

export function noteCodexDesktopLateStartForTest(threadId: string, marker: string, ttlMs = lateStartEvidenceMs): () => void {
  const key = lateStartKey(threadId, marker);
  lateStartAcceptances.set(key, Date.now() + ttlMs);
  return () => lateStartAcceptances.delete(key);
}

export function subscribeCodexDesktopDelivery(listener: (event: CodexDesktopDeliveryEvent) => void): () => void {
  desktopDeliverySubscribers.add(listener);
  return () => desktopDeliverySubscribers.delete(listener);
}

function responseError(response: IpcResponse, method: string): Error | null {
  return response.resultType === "success"
    ? null
    : new Error(`Codex Desktop IPC ${method} failed: ${response.error || "unknown-error"}`);
}

function diagnosticErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isDesktopOwnerLoading(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return text.includes("no-client-found") || text.includes("IPC has no confirmed receiver for the selected chat")
    || text.includes("no rollout found for thread id");
}

function isInactiveTurn(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return text.includes("SteerTurnInactiveError")
    || text.includes("NoActiveTurn")
    || text.includes("active turn already ended")
    || text.includes("no active turn to steer")
    || text.includes("not being streamed");
}

function isTurnDeliveryTimeout(error: unknown, method: "thread-follower-steer-turn" | "thread-follower-start-turn"): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return text.includes(`IPC request timed out: ${method}`)
    || text.includes(`${method}-timeout`);
}

export function agentDeliveryMarkerForTest(prompt: string): string {
  return deliveryIdFromPrompt(prompt);
}

function rolloutTailContainsMarker(filePath: string, marker: string, maxBytes = 4 * 1024 * 1024): boolean {
  if (!marker || !fs.existsSync(filePath)) return false;
  const stat = fs.statSync(filePath);
  const length = Math.min(stat.size, maxBytes);
  if (length <= 0) return false;
  const handle = fs.openSync(filePath, "r");
  try {
    const buffer = Buffer.alloc(length);
    fs.readSync(handle, buffer, 0, length, Math.max(0, stat.size - length));
    return deliveryUserMessagesFromRollout(buffer.toString("utf8"))
      .some(prompt => deliveryIdFromPrompt(prompt) === marker);
  } finally {
    fs.closeSync(handle);
  }
}

export function codexDesktopRolloutContainsDeliveryMarker(threadId: string, marker: string): boolean {
  const thread = readCodexDesktopOwnerThread(threadId);
  return Boolean(thread?.rolloutPath && rolloutTailContainsMarker(thread.rolloutPath, marker));
}

export async function codexDesktopDeliveryReceiptConfirmed(threadId: string, deliveryId: string, signal?: AbortSignal): Promise<boolean> {
  const thread = readCodexDesktopOwnerThread(threadId);
  if (!thread?.rolloutPath) return false;
  return findRolloutDeliveryReceipt(thread.rolloutPath, deliveryId, thread.id, signal);
}

function defaultDeliveryReceiptReader(threadId: string, marker: string, signal?: AbortSignal): Promise<boolean> {
  return codexDesktopDeliveryReceiptConfirmed(threadId, marker, signal);
}

export class CodexDesktopBridge {
  private readonly options: Required<Pick<CodexDesktopBridgeOptions,
    "requestTimeoutMs" | "lateStartReconcileMs" | "deliveryReceiptGraceMs" | "deliveryReceiptPollMs" | "deliveryReceiptReader" | "loadRetryAttempts" | "loadRetryDelayMs" | "openThread">> & CodexDesktopBridgeOptions;
  private socket: Duplex | null = null;
  private connecting: Promise<void> | null = null;
  private readonly desktopClients = new Set<string>();
  private clientId = "initializing-client";
  private readBuffer = Buffer.alloc(0);
  private nextFrameLength: number | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly lateArrivals = new Map<string, { timer: NodeJS.Timeout; onResponse: (response: IpcResponse) => void }>();
  private lateWatchGeneration = 0;
  private readonly lateStartKeys = new Set<string>();
  private readonly activeThreads = new Set<string>();
  private readonly ownerLoadWaiters = new Map<string, (error?: Error) => void>();
  private readonly queuedIdleWaiters = new Map<string, (error?: Error) => void>();
  private readonly activeThreadSinceMs = new Map<string, number>();
  private readonly deliveryQueues = new Map<string, Promise<CodexDesktopDelivery>>();
  private readonly receiptObservers = new Set<AbortController>();
  private readonly lateRolloutWatches = new Map<string, AbortController>();
  private readonly progressWatchers = new Map<string, {
    reader: CodexDesktopProgress;
    onMessage: (message: CodexDesktopProgressMessage) => void;
    onOutcome?: (outcome: CodexDesktopTurnOutcome) => void;
  }>();

  constructor(options: CodexDesktopBridgeOptions = {}) {
    this.options = {
      ...options,
      requestTimeoutMs: options.requestTimeoutMs ?? getTimeoutMs("backend.codexDesktopBridge.owner.requestTimeoutMs", 30_000),
      lateStartReconcileMs: Math.max(0, options.lateStartReconcileMs ?? CODEX_DESKTOP_LATE_RECEIPT_WINDOW_MS),
      deliveryReceiptGraceMs: Math.max(0, options.deliveryReceiptGraceMs ?? 5_000),
      deliveryReceiptPollMs: Math.max(10, options.deliveryReceiptPollMs ?? 250),
      deliveryReceiptReader: options.deliveryReceiptReader ?? defaultDeliveryReceiptReader,
      loadRetryAttempts: Math.max(1, options.loadRetryAttempts ?? 24),
      loadRetryDelayMs: Math.max(1, options.loadRetryDelayMs ?? 1_000),
      openThread: options.openThread ?? openCodexDesktopThread
    };
  }

  private pipePaths(): string[] {
    if (this.options.pipePaths?.length) return this.options.pipePaths;
    return [...new Set([
      process.env.CODEX_DESKTOP_IPC_PATH?.trim(),
      ...(process.platform === "win32" ? ["\\\\.\\pipe\\codex-ipc"] : [
        path.join(process.env.CODEX_HOME?.trim() || path.join(os.homedir(), ".codex"), "ipc", "ipc.sock"),
        // Older Desktop versions own the per-user temporary socket instead.
        path.join(os.tmpdir(), "codex-ipc", `ipc-${process.getuid?.() ?? "user"}.sock`)
      ])
    ].filter(Boolean) as string[])];
  }

  private write(message: unknown, promptAttempt?: PromptWriteAttempt): void {
    const frame = encodeFrame(message);
    if (!this.socket?.writable) throw new Error("Codex Desktop IPC is not connected");
    // Once socket.write is entered, even a synchronous throw cannot prove that
    // no bytes reached the peer. Initialization/discovery are not prompt frames.
    if (promptAttempt) promptAttempt.promptWriteAttempted = true;
    this.socket.write(frame);
  }

  private handleData(data: Buffer): void {
    this.readBuffer = Buffer.concat([this.readBuffer, data]);
    for (;;) {
      if (this.nextFrameLength == null) {
        if (this.readBuffer.length < 4) return;
        this.nextFrameLength = this.readBuffer.readUInt32LE(0);
        this.readBuffer = this.readBuffer.subarray(4);
      }
      if (this.readBuffer.length < this.nextFrameLength) return;
      const frame = this.readBuffer.subarray(0, this.nextFrameLength);
      this.readBuffer = this.readBuffer.subarray(this.nextFrameLength);
      this.nextFrameLength = null;
      this.handleMessage(JSON.parse(frame.toString("utf8")) as IpcMessage);
    }
  }

  private notifyThreadActivity(threadId: string | null, active: boolean): void {
    try { this.options.onThreadActivity?.(threadId, active); }
    catch { /* A UI notification must not affect Desktop IPC or delivery. */ }
  }

  private handleMessage(message: IpcMessage): void {
    if (message.type === "client-discovery-request") {
      this.write({
        type: "client-discovery-response",
        requestId: message.requestId,
        response: { canHandle: false }
      });
      return;
    }
    if (message.type === "broadcast") {
      if (message.method === "client-status-changed") {
        const status = message.params as { clientId?: string; clientType?: string; status?: string } | null;
        if (status?.clientId && status.clientId === message.sourceClientId) {
          if (status.status === "connected" && status.clientType === "desktop") {
            this.desktopClients.add(status.clientId);
            for (const wake of this.ownerLoadWaiters.values()) wake();
          } else this.desktopClients.delete(status.clientId);
        }
        return;
      }
      if (message.method === "thread-stream-state-changed" && message.params && typeof message.params === "object") {
        const params = message.params as { conversationId?: unknown; threadId?: unknown; change?: unknown };
        const threadId = nonEmptyString(params.conversationId) || nonEmptyString(params.threadId);
        if (threadId && message.sourceClientId && this.desktopClients.has(message.sourceClientId)) {
          this.ownerLoadWaiters.get(threadId)?.();
        }
        const watcher = this.progressWatchers.get(threadId);
        if (watcher) {
          try {
            const result = watcher.reader.read(message);
            for (const item of result.messages) watcher.onMessage(item);
            if (result.closed) {
              this.unfollowProgress(threadId);
              if (result.outcome) watcher.onOutcome?.(result.outcome);
            }
            else if (result.resubscribe) {
              this.setProgressFollowing(threadId, false);
              this.setProgressFollowing(threadId, true);
            }
          } catch {
            // Observation cannot affect the existing Desktop session, transport or delivery.
            this.progressWatchers.delete(threadId);
          }
        }
        const activity = desktopThreadActivity(params.change ?? params);
        if (threadId && activity === true) {
          const wasActive = this.activeThreads.has(threadId);
          this.activeThreads.add(threadId);
          this.activeThreadSinceMs.set(threadId, Date.now());
          if (!wasActive) this.notifyThreadActivity(threadId, true);
        } else if (threadId && activity === false) {
          this.activeThreads.delete(threadId);
          this.activeThreadSinceMs.delete(threadId);
          this.queuedIdleWaiters.get(threadId)?.();
          this.notifyThreadActivity(threadId, false);
        }
      }
      this.options.onBroadcast?.(message);
      return;
    }
    if (message.type === "response") {
      const late = this.lateArrivals.get(message.requestId);
      if (late) {
        this.lateArrivals.delete(message.requestId);
        clearTimeout(late.timer);
        late.onResponse(message);
        return;
      }
    }
    const pending = this.pending.get(message.requestId);
    if (!pending) return;
    this.pending.delete(message.requestId);
    clearTimeout(pending.timer);
    pending.resolve(message);
  }

  private rejectPending(error: Error): void {
    for (const finish of this.queuedIdleWaiters.values()) finish(error);
    for (const [requestId, pending] of this.pending) {
      this.pending.delete(requestId);
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  private cancelLateArrival(requestId: string): void {
    const late = this.lateArrivals.get(requestId);
    if (!late) return;
    clearTimeout(late.timer);
    this.lateArrivals.delete(requestId);
  }

  private clearLateState(): void {
    this.lateWatchGeneration += 1;
    for (const observer of this.receiptObservers) observer.abort();
    this.receiptObservers.clear();
    this.lateRolloutWatches.clear();
    for (const requestId of [...this.lateArrivals.keys()]) this.cancelLateArrival(requestId);
    for (const key of this.lateStartKeys) lateStartAcceptances.delete(key);
    this.lateStartKeys.clear();
  }

  private confirmLateStart(params: CodexDesktopTurnDelivery, requestId: string,
    method: CodexDesktopDeliveryEvent["method"] = "thread-follower-start-turn",
    action: "started" | "steered" = "started"): void {
    const marker = this.deliveryMarker(params);
    if (!marker) return;
    const key = lateStartKey(params.threadId, marker);
    if (this.lateStartKeys.has(key)) return;
    this.lateStartKeys.add(key);
    lateStartAcceptances.set(key, Date.now() + lateStartEvidenceMs);
    this.cancelLateArrival(requestId);
    this.lateRolloutWatches.get(key)?.abort();
    this.deliveryEvent(params, "delivery_receipt_confirmed", {
      method,
      requestId,
      outcome: "confirmed",
      action,
      late: true
    });
  }

  private watchLateRollout(params: CodexDesktopTurnDelivery, requestId: string | undefined,
    method: CodexDesktopDeliveryEvent["method"] = "thread-follower-start-turn",
    action: "started" | "steered" = "started", generation = this.lateWatchGeneration): void {
    const marker = this.deliveryMarker(params);
    const key = marker ? lateStartKey(params.threadId, marker) : "";
    if (!marker || !requestId || generation !== this.lateWatchGeneration || this.options.lateStartReconcileMs <= 0 || this.lateStartKeys.has(key) || this.lateRolloutWatches.has(key)) return;
    const deadline = Date.now() + this.options.lateStartReconcileMs;
    const observer = new AbortController();
    this.receiptObservers.add(observer);
    this.lateRolloutWatches.set(key, observer);
    // One-shot deadlines only: each read is armed from the previous miss until the window ends.
    void (async () => {
      while (!observer.signal.aborted && generation === this.lateWatchGeneration && !this.lateStartKeys.has(key) && Date.now() < deadline) {
        if (await this.readReceiptBeforeDeadline(params, deadline, observer, true)) {
          if (observer.signal.aborted || generation !== this.lateWatchGeneration) return;
          this.confirmLateStart(params, requestId, method, action);
          return;
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0 || generation !== this.lateWatchGeneration) return;
        await this.waitForReceiptPoll(Math.min(this.options.deliveryReceiptPollMs, remaining), observer.signal, true);
      }
    })().catch(() => undefined).finally(() => {
      observer.abort();
      this.receiptObservers.delete(observer);
      if (this.lateRolloutWatches.get(key) === observer) this.lateRolloutWatches.delete(key);
    });
  }

  private async connectPath(pipePath: string): Promise<void> {
    const socket = this.windowsDesktop()
      ? await (this.options.connectVerifiedWindowsPipe ?? connectWindowsDesktopPipe)(pipePath)
      : await new Promise<net.Socket>((resolve, reject) => {
        const client = net.connect(pipePath);
        client.once("error", reject);
        client.once("connect", () => { client.off("error", reject); client.unref(); resolve(client); });
      });
    this.desktopClients.clear();
    this.socket = socket;
    this.readBuffer = Buffer.alloc(0);
    this.nextFrameLength = null;
    socket.on("data", (data: Buffer) => { if (this.socket === socket) this.handleData(data); });
    socket.on("error", error => { if (this.socket === socket) this.rejectPending(error); });
    socket.on("close", () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.clientId = "initializing-client";
      this.activeThreads.clear();
      this.activeThreadSinceMs.clear();
      this.progressWatchers.clear();
      this.rejectPending(new Error("Codex Desktop IPC connection closed"));
      this.notifyThreadActivity(null, false);
    });
  }

  private windowsDesktop(): boolean {
    return (this.options.platform ?? process.platform) === "win32";
  }

  async threadOwner(threadId: string): Promise<string> {
    const response = await this.request("thread-owner-discovery", { hostId: "local", conversationId: threadId });
    if (response.resultType !== "success" || !response.handledByClientId || !this.desktopClients.has(response.handledByClientId)) {
      throw new CodexDesktopOwnerUnavailableError("Codex Desktop IPC has no confirmed receiver for the selected chat.");
    }
    return response.handledByClientId;
  }

  async connect(): Promise<void> {
    if (this.socket?.writable && this.clientId !== "initializing-client") return;
    if (this.connecting) return this.connecting;
    this.connecting = (async () => {
      const errors: string[] = [];
      for (const pipePath of this.pipePaths()) {
        try {
          await this.connectPath(pipePath);
          const response = await this.request("initialize", { clientType: "rabiroute" }, 0, true);
          const result = response.result as { clientId?: unknown } | undefined;
          if (response.resultType !== "success" || typeof result?.clientId !== "string") {
            throw new Error(response.error || "initialize did not return clientId");
          }
          this.clientId = result.clientId;
          return;
        } catch (error) {
          this.socket?.destroy();
          this.socket = null;
          errors.push(`${pipePath}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      throw new Error(`Codex Desktop 未就绪。RabiRoute 只连接 Desktop IPC，不会启动备用 Runtime。${errors.length ? ` ${errors.join("; ")}` : ""}`);
    })();
    try {
      await this.connecting;
    } finally {
      this.connecting = null;
    }
  }

  private async request(method: string, params: unknown, version = 1, beforeInitialized = false, requestId = randomUUID(), assertAuthorized?: () => void | Promise<void>, lateArrival?: { holdMs: number; onResponse: (response: IpcResponse) => void }, promptAttempt?: PromptWriteAttempt): Promise<IpcResponse> {
    if (!beforeInitialized) await this.connect();
    const connection = this.socket;
    const targetClientId = promptAttempt && this.windowsDesktop()
      ? await this.threadOwner((params as { conversationId: string }).conversationId) : undefined;
    if (promptAttempt?.expectedOwner && promptAttempt.expectedOwner !== targetClientId) {
      throw new CodexDesktopOwnerUnavailableError("Desktop IPC owner changed after the idle snapshot.");
    }
    await assertAuthorized?.();
    if (connection !== this.socket || (targetClientId && !this.desktopClients.has(targetClientId))) {
      throw new CodexDesktopOwnerUnavailableError("Desktop IPC receiver changed before dispatch.");
    }
    const response = new Promise<IpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        if (lateArrival && lateArrival.holdMs > 0) {
          const lateTimer = setTimeout(() => this.lateArrivals.delete(requestId), lateArrival.holdMs);
          lateTimer.unref?.();
          this.lateArrivals.set(requestId, { timer: lateTimer, onResponse: lateArrival.onResponse });
        }
        reject(new Error(`Codex Desktop IPC request timed out: ${method}`));
      }, getTimeoutMs("agent.codex.ipc", this.options.requestTimeoutMs));
      this.pending.set(requestId, { resolve, reject, timer });
    });
    try {
      if (promptAttempt) promptAttempt.requestId = requestId;
      this.write({ type: "request", requestId, sourceClientId: this.clientId, targetClientId, version, method, params }, promptAttempt);
    } catch (error) {
      const pending = this.pending.get(requestId);
      if (pending) { clearTimeout(pending.timer); this.pending.delete(requestId); }
      // The response promise has not escaped; do not leave a later timer rejection.
      void response.catch(() => {});
      throw error;
    }
    return response;
  }

  async isReady(threadId?: string): Promise<boolean> {
    try {
      await this.connect();
      if (threadId && this.windowsDesktop()) await this.threadOwner(threadId);
      return true;
    } catch {
      return false;
    }
  }

  isThreadActive(threadId: string): boolean {
    return this.activeThreads.has(threadId);
  }

  private setProgressFollowing(threadId: string, following: boolean): void {
    this.write({ type: "broadcast", sourceClientId: this.clientId, version: 1,
      method: "thread-stream-following-changed", params: { conversationId: threadId, hostId: "local", following } });
  }

  private unfollowProgress(threadId: string): void {
    this.progressWatchers.delete(threadId);
    if (this.socket?.writable) this.setProgressFollowing(threadId, false);
  }

  async watchProgress(threadId: string, turnId: string, onMessage: (message: CodexDesktopProgressMessage) => void,
    onOutcome?: (outcome: CodexDesktopTurnOutcome) => void): Promise<void> {
    await this.connect();
    if (this.progressWatchers.get(threadId)?.reader.turnId === turnId) return;
    if (this.progressWatchers.has(threadId)) this.unfollowProgress(threadId);
    this.progressWatchers.set(threadId, { reader: new CodexDesktopProgress(threadId, turnId), onMessage, onOutcome });
    try { this.setProgressFollowing(threadId, true); }
    catch (error) { this.progressWatchers.delete(threadId); throw error; }
  }

  threadActiveSince(threadId: string): number | null {
    return this.activeThreadSinceMs.get(threadId) ?? null;
  }

  private turnInput(prompt: string, imagePaths: string[] = []): Array<Record<string, unknown>> {
    return [
      { type: "text", text: prompt, text_elements: [] },
      ...imagePaths.map((imagePath) => ({ type: "localImage", path: imagePath }))
    ];
  }

  private imageAttachments(imagePaths: string[] = []): Array<Record<string, unknown>> {
    return imagePaths.map((imagePath) => ({
      id: randomUUID(),
      src: imagePath,
      localPath: imagePath,
      filename: path.basename(imagePath),
      uploadStatus: "idle"
    }));
  }

  private emitDeliveryEvent(event: CodexDesktopDeliveryEvent): void {
    try {
      this.options.onDeliveryEvent?.(event);
    } catch {
      // Diagnostics must not alter the Desktop-owner delivery result.
    }
    for (const listener of desktopDeliverySubscribers) {
      try { listener(event); } catch { /* Recovery listeners cannot change the Desktop result. */ }
    }
  }

  private deliveryMarker(params: CodexDesktopTurnDelivery): string | undefined {
    return agentDeliveryMarkerForTest(params.prompt) || undefined;
  }

  private deliveryEvent(
    params: CodexDesktopTurnDelivery,
    stage: CodexDesktopDeliveryStage,
    extra: Omit<CodexDesktopDeliveryEvent, "stage" | "threadId" | "deliveryMarker"> = {}
  ): void {
    this.emitDeliveryEvent({
      stage,
      threadId: params.threadId,
      ...(this.deliveryMarker(params) ? { deliveryMarker: this.deliveryMarker(params) } : {}),
      ...extra
    });
  }

  private readReceiptBeforeDeadline(params: CodexDesktopTurnDelivery, deadline: number,
    observer: AbortController, background = false): Promise<boolean> {
    if (observer.signal.aborted) return Promise.resolve(false);
    return new Promise(resolve => {
      let completed = false;
      let timer: NodeJS.Timeout;
      const finish = (confirmed: boolean): void => {
        if (completed) return;
        completed = true;
        clearTimeout(timer);
        observer.signal.removeEventListener("abort", onAbort);
        resolve(confirmed && !observer.signal.aborted);
      };
      const onAbort = (): void => finish(false);
      observer.signal.addEventListener("abort", onAbort, { once: true });
      // A zero grace still permits the original immediate receipt check.
      timer = setTimeout(() => observer.abort(), Math.max(0, deadline - Date.now()));
      if (background) timer.unref();
      void Promise.resolve().then(() => observer.signal.aborted ? false : this.options.deliveryReceiptReader(
        params.threadId, this.deliveryMarker(params)!, observer.signal
      )).then(confirmed => finish(confirmed === true), () => finish(false));
    });
  }

  private waitForReceiptPoll(delayMs: number, signal: AbortSignal, background = false): Promise<void> {
    if (signal.aborted || delayMs <= 0) return Promise.resolve();
    return new Promise(resolve => {
      const finish = (): void => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolve();
      };
      const timer = setTimeout(finish, delayMs);
      if (background) timer.unref();
      signal.addEventListener("abort", finish, { once: true });
    });
  }

  private async confirmDeliveryReceipt(params: CodexDesktopTurnDelivery): Promise<boolean> {
    const marker = agentDeliveryMarkerForTest(params.prompt);
    if (!marker) return false;
    const deadline = Date.now() + this.options.deliveryReceiptGraceMs;
    const observer = new AbortController();
    this.receiptObservers.add(observer);
    try {
      do {
        if (await this.readReceiptBeforeDeadline(params, deadline, observer)) return true;
        if (observer.signal.aborted || Date.now() >= deadline) return false;
        await this.waitForReceiptPoll(Math.min(this.options.deliveryReceiptPollMs, Math.max(1, deadline - Date.now())), observer.signal);
      } while (true);
    } finally {
      observer.abort();
      this.receiptObservers.delete(observer);
    }
  }

  private async deliveryReceiptConfirmed(params: CodexDesktopTurnDelivery): Promise<boolean> {
    const marker = this.deliveryMarker(params);
    if (!marker) return true;
    const startedAt = Date.now();
    const confirmed = await this.confirmDeliveryReceipt(params);
    this.deliveryEvent(params, confirmed ? "delivery_receipt_confirmed" : "delivery_receipt_missing", {
      elapsedMs: Date.now() - startedAt,
      receiptWaitMs: this.options.deliveryReceiptGraceMs,
      outcome: confirmed ? "confirmed" : "unconfirmed"
    });
    return confirmed;
  }

  private unconfirmedDelivery(params: CodexDesktopTurnDelivery, method: CodexDesktopDeliveryEvent["method"], error?: unknown): Error {
    const message = `Codex Desktop delivery unconfirmed for ${params.threadId}: ${method}. The message may already be accepted; no automatic resend was attempted. Read the original task before retrying.${error ? ` Original error: ${diagnosticErrorMessage(error)}` : ""}`;
    this.deliveryEvent(params, "delivery_unconfirmed", { method, outcome: "unconfirmed", error: message });
    const result = new Error(message);
    result.name = "CodexDesktopDeliveryUnconfirmedError";
    return result;
  }

  private async steer(params: CodexDesktopTurnDelivery, attempt: PromptWriteAttempt): Promise<boolean> {
    const imageAttachments = this.imageAttachments(params.imagePaths);
    const method = "thread-follower-steer-turn";
    const requestId = randomUUID();
    const startedAt = Date.now();
    this.deliveryEvent(params, "steer_requested", { method, requestId, protocolVersion: desktopIpcProtocolVersion.followerSteerTurn });
    try {
      const response = await this.request(method, {
        conversationId: params.threadId,
        input: this.turnInput(params.prompt, params.imagePaths),
        attachments: [],
        restoreMessage: {
          id: randomUUID(),
          text: params.prompt,
          context: {
            prompt: params.prompt,
            addedFiles: [],
            fileAttachments: [],
            imageAttachments,
            workspaceRoots: [params.cwd]
          },
          cwd: params.cwd,
          createdAt: Date.now()
        }
      }, desktopIpcProtocolVersion.followerSteerTurn, false, requestId, params.assertAuthorized, undefined, attempt);
      const error = responseError(response, method);
      if (error) throw error;
      this.deliveryEvent(params, "steer_accepted", { method, requestId, elapsedMs: Date.now() - startedAt, outcome: "accepted" });
      return false;
    } catch (error) {
      const timedOut = isTurnDeliveryTimeout(error, method);
      this.deliveryEvent(params, "steer_rejected", { method, requestId, elapsedMs: Date.now() - startedAt, outcome: timedOut ? "timeout" : "rejected", error: diagnosticErrorMessage(error) });
      if (timedOut) {
        if (this.deliveryMarker(params) && await this.deliveryReceiptConfirmed(params)) return true;
        this.watchLateRollout(params, requestId, method, "steered", attempt.observerGeneration);
        throw this.unconfirmedDelivery(params, method, error);
      }
      throw error;
    }
  }

  private checkStartModel(params: CodexDesktopTurnDelivery): void {
    // Omission is Desktop's native default-selection contract. A missing stream
    // snapshot is not proof that the owner has no configured default model.
    if (params.model === undefined) {
      this.deliveryEvent(params, "model_checked", { modelSource: "desktop-default" });
      return;
    }
    const model = nonEmptyString(params.model);
    if (model) {
      this.deliveryEvent(params, "model_checked", { model, modelSource: "request" });
      return;
    }
    const failure = new Error("Codex Desktop 显式指定的模型名称为空；请省略 model 使用 Agent 默认设置，或指定有效模型。");
    failure.name = "CodexDesktopModelSettingsError";
    this.deliveryEvent(params, "model_rejected", { modelSource: "request", error: failure.message });
    throw failure;
  }

  private startTurnEnvelope(params: CodexDesktopTurnDelivery): Record<string, unknown> {
    const request: Record<string, unknown> = {
      threadId: params.threadId,
      clientUserMessageId: randomUUID(),
      input: this.turnInput(params.prompt, params.imagePaths),
      cwd: params.cwd
    };
    const model = nonEmptyString(params.model);
    if (model) {
      const effort = params.reasoningEffort ?? "medium";
      request.model = model;
      request.effort = effort;
      request.collaborationMode = {
        mode: "default",
        settings: {
          model,
          reasoning_effort: effort,
          developer_instructions: ""
        }
      };
    }
    return {
      request,
      context: {
        attachments: [],
        commentAttachments: []
      }
    };
  }

  private async start(params: CodexDesktopTurnDelivery, attempt: PromptWriteAttempt): Promise<boolean> {
    this.checkStartModel(params);
    const method = "thread-follower-start-turn";
    const requestId = randomUUID();
    const startedAt = Date.now();
    const marker = this.deliveryMarker(params);
    let bufferedLate: IpcResponse | undefined;
    const acceptLate = (response: IpcResponse): void => {
      if (attempt.observerGeneration === this.lateWatchGeneration && !responseError(response, method)) this.confirmLateStart(params, requestId);
    };
    this.deliveryEvent(params, "start_requested", {
      method,
      requestId,
      payloadShape: "turnStart.request+context",
      protocolVersion: desktopIpcProtocolVersion.followerStartTurn
    });
    try {
      const response = await this.request(method, {
        conversationId: params.threadId,
        turnStart: this.startTurnEnvelope(params)
      }, desktopIpcProtocolVersion.followerStartTurn, false, requestId, params.assertAuthorized, marker && this.options.lateStartReconcileMs > 0
        ? { holdMs: this.options.lateStartReconcileMs, onResponse: (response) => { bufferedLate = response; acceptLate(response); } }
        : undefined, attempt);
      const error = responseError(response, method);
      if (error) throw error;
      this.cancelLateArrival(requestId);
      this.deliveryEvent(params, "start_accepted", { method, requestId, elapsedMs: Date.now() - startedAt, outcome: "accepted", action: "started" });
      return false;
    } catch (error) {
      const timedOut = isTurnDeliveryTimeout(error, method);
      this.deliveryEvent(params, "start_rejected", { method, requestId, elapsedMs: Date.now() - startedAt, outcome: timedOut ? "timeout" : "rejected", error: diagnosticErrorMessage(error) });
      if (timedOut) {
        if (marker && await this.deliveryReceiptConfirmed(params)) {
          this.cancelLateArrival(requestId);
          return true;
        }
        if (bufferedLate) acceptLate(bufferedLate);
        this.watchLateRollout(params, requestId, method, "started", attempt.observerGeneration);
        throw this.unconfirmedDelivery(params, method, error);
      }
      this.cancelLateArrival(requestId);
      throw error;
    }
  }

  private waitForOriginalTurn(threadId: string, readActive: () => Promise<boolean>, activityPath?: string): Promise<void> {
    return new Promise((resolve, reject) => {
      let watcher: fs.FSWatcher | undefined;
      const finish = (error?: Error) => {
        if (this.queuedIdleWaiters.get(threadId) !== finish) return;
        this.queuedIdleWaiters.delete(threadId);
        watcher?.close();
        clearTimeout(deadline);
        if (error) reject(error);
        else resolve();
      };
      const deadline = setTimeout(() => finish(new Error("Codex 排队等待当前轮结束超时。")), getTimeoutMs("codex.desktop.queuedTurn", 600_000));
      this.queuedIdleWaiters.set(threadId, finish);
      let reading = false, refreshRequested = false;
      const refresh = () => {
        if (reading) { refreshRequested = true; return; }
        reading = true;
        void readActive().then(active => { if (!active) finish(); }, error => finish(error instanceof Error ? error : new Error(String(error)))).finally(() => {
          reading = false;
          if (refreshRequested && this.queuedIdleWaiters.get(threadId) === finish) {
            refreshRequested = false;
            refresh();
          }
        });
      };
      if (activityPath && fs.existsSync(activityPath)) {
        try { watcher = fs.watch(activityPath, { persistent: false }, refresh); }
        catch (error) { finish(error instanceof Error ? error : new Error(String(error))); return; }
        watcher.on("error", finish);
      }
      refresh();
    });
  }

  private async deliverToOwner(params: CodexDesktopTurnDelivery, attempt: PromptWriteAttempt): Promise<"started" | "steered"> {
    if (params.readActiveForQueue) {
      await this.waitForOriginalTurn(params.threadId, params.readActiveForQueue, params.queueActivityPath);
    } else {
      try {
        const steerReceiptConfirmed = await this.steer(params, attempt);
        if (steerReceiptConfirmed || await this.deliveryReceiptConfirmed(params)) return "steered";
        // A delayed rollout is not proof of non-delivery. Starting again can duplicate accepted input.
        this.watchLateRollout(params, attempt.requestId, "thread-follower-steer-turn", "steered", attempt.observerGeneration);
        throw this.unconfirmedDelivery(params, "thread-follower-steer-turn");
      } catch (error) {
        if (error instanceof Error && error.name === "CodexDesktopDeliveryUnconfirmedError") throw error;
        if (!isInactiveTurn(error)) throw error;
        this.deliveryEvent(params, "start_fallback", {
          method: "thread-follower-steer-turn",
          error: diagnosticErrorMessage(error)
        });
      }
    }
    const startReceiptConfirmed = await this.start(params, attempt);
    if (!startReceiptConfirmed && !await this.deliveryReceiptConfirmed(params)) {
      this.watchLateRollout(params, attempt.requestId, "thread-follower-start-turn", "started", attempt.observerGeneration);
      throw this.unconfirmedDelivery(params, "thread-follower-start-turn");
    }
    return "started";
  }

  private async openWindowsThread(threadId: string): Promise<void> {
    const timeout = this.options.ownerLoadTimeoutMs ?? getTimeoutMs("agent.codex.desktopOwnerLoad", 20_000);
    let changed = false;
    let cancel: Error | undefined;
    let timedOut = false;
    let resume: (() => void) | undefined;
    const wake = (error?: Error) => {
      changed = true;
      cancel ??= error;
      resume?.();
    };
    this.ownerLoadWaiters.set(threadId, wake);
    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      wake();
    }, timeout);
    try {
      // Subscribe before opening: Desktop may publish the snapshot before the
      // platform launcher returns. Events only wake verification of the exact owner.
      await this.options.openThread(threadId);
      for (;;) {
        if (cancel) throw cancel;
        changed = false;
        const finalCheck = timedOut;
        try {
          await this.threadOwner(threadId);
          if (cancel) throw cancel;
          return;
        } catch (error) {
          if (finalCheck || !(error instanceof CodexDesktopOwnerUnavailableError)) throw error;
        }
        if (!changed) await new Promise<void>(resolve => { resume = resolve; });
        resume = undefined;
      }
    } finally {
      clearTimeout(timeoutHandle);
      this.ownerLoadWaiters.delete(threadId);
    }
  }

  private async deliverNow(params: CodexDesktopTurnDelivery, promptAttempt: PromptWriteAttempt): Promise<CodexDesktopDelivery> {
    let openedThread = false;
    let lastError: unknown;
    const deliveryStartedAtMs = Date.now();
    const windows = this.windowsDesktop();
    const attempts = windows ? 2 : this.options.loadRetryAttempts;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        const action = await this.deliverToOwner(params, promptAttempt);
        const wasActive = this.activeThreads.has(params.threadId);
        this.activeThreads.add(params.threadId);
        this.activeThreadSinceMs.set(params.threadId, deliveryStartedAtMs);
        if (!wasActive) this.notifyThreadActivity(params.threadId, true);
        this.deliveryEvent(params, "delivery_accepted", { action, openedThread, elapsedMs: Date.now() - deliveryStartedAtMs });
        return { threadId: params.threadId, action, openedThread, transport: "desktop-ipc" };
      } catch (error) {
        lastError = error;
        if (error instanceof Error && error.name === "CodexDesktopDeliveryUnconfirmedError") throw error;
        if (windows) {
          if (openedThread || promptAttempt.promptWriteAttempted || !(error instanceof CodexDesktopOwnerUnavailableError)) throw error;
          openedThread = true;
          await this.openWindowsThread(params.threadId);
          continue;
        }
        if (!isDesktopOwnerLoading(error)) throw error;
        if (!openedThread) {
          openedThread = true;
          await this.options.openThread(params.threadId);
        }
        this.deliveryEvent(params, "owner_load_retry", {
          attempt: attempt + 1,
          openedThread,
          error: diagnosticErrorMessage(error)
        });
        if (attempt + 1 < attempts) await wait(this.options.loadRetryDelayMs);
      }
    }
    throw new Error(`Codex Desktop 只请求打开一次任务 ${params.threadId}，但当前窗口没有加载该任务 owner（工作目录：${params.cwd}）。消息未投递，也没有启动备用 Runtime。请在 Codex Desktop 左侧手动打开目标任务后重试；如果仍停在项目层，请回到 RabiRoute 重新选择任务。原始错误：${lastError instanceof Error ? lastError.message : String(lastError)}`);
  }

  /** A switch recovery must never steer, open a window, queue, or retry on a different owner. */
  async startIdleOwner(owner: string, params: Pick<CodexDesktopTurnDelivery, "threadId" | "prompt" | "cwd"> & {
    assertAuthorized: () => Promise<void>;
  }): Promise<boolean> {
    if (!owner || !this.windowsDesktop() || !this.desktopClients.has(owner)) return false;
    const input: CodexDesktopTurnDelivery = { ...params, sandbox: "read-only" };
    if (!this.deliveryMarker(input)) return false;
    const confirmed = await this.start(input, {
      promptWriteAttempted: false, observerGeneration: this.lateWatchGeneration, expectedOwner: owner
    });
    return confirmed || await this.deliveryReceiptConfirmed(input);
  }

  async deliver(params: CodexDesktopTurnDelivery): Promise<CodexDesktopDelivery> {
    const promptAttempt: PromptWriteAttempt = { promptWriteAttempted: false, observerGeneration: this.lateWatchGeneration };
    const queuedAt = Date.now();
    this.deliveryEvent(params, "queued");
    const key = params.threadId;
    const previous = this.deliveryQueues.get(key);
    const scheduled = (previous ? previous.catch(() => undefined) : Promise.resolve())
      .then(() => {
        this.deliveryEvent(params, "queue_released", { elapsedMs: Date.now() - queuedAt });
        return this.deliverNow(params, promptAttempt);
      });
    this.deliveryQueues.set(key, scheduled);
    const release = trackDesktopDelivery(key);
    try {
      return await scheduled;
    } catch (error) {
      if (!promptAttempt.promptWriteAttempted) throw new CodexDesktopPromptNotSentError(error);
      throw error;
    } finally {
      release();
      if (this.deliveryQueues.get(key) === scheduled) this.deliveryQueues.delete(key);
    }
  }

  close(): void {
    this.clearLateState();
    for (const wake of this.ownerLoadWaiters.values()) wake(new Error("Codex Desktop bridge closed"));
    this.socket?.destroy();
    this.socket = null;
    this.clientId = "initializing-client";
    this.activeThreads.clear();
    this.activeThreadSinceMs.clear();
    this.progressWatchers.clear();
    this.rejectPending(new Error("Codex Desktop bridge closed"));
  }
}

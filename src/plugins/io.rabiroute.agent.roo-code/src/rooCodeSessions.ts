import type { AgentScanSession } from "@rabiroute/host-api/agentAdapters/managerTypes";

/**
 * `roo list sessions --format json` prints `{ workspace, sessions: TaskSessionEntry[] }`.
 *
 * Shape of an entry (from `packages/core/src/task-history/index.ts`):
 * `{ id, task, ts, workspace?, mode?, status?: "active" | "completed" | "delegated" }`
 * where `id` is the task UUID, `task` is the first task text and `ts` is epoch ms.
 *
 * The CLI filters entries to the workspace passed with `-w` and sorts them newest
 * first; nothing here re-guesses that ordering except for a documented tie case.
 * Everything below parses defensively: an unknown or extra field is ignored, never
 * guessed, so a CLI upgrade cannot silently produce a fake session identity.
 */
export type RooCodeSessionRecord = Readonly<{
  sessionId: string;
  name: string;
  workspace: string;
  updatedAt: string;
  updatedAtMs: number;
  mode: string;
  status: string;
  /** Roo Code has no user-set task title, so a session name is always the task text. */
  userNamed: false;
}>;

export type RooCodeSessionList = Readonly<{
  workspace: string;
  records: readonly RooCodeSessionRecord[];
}>;

/** Mirrors the CLI's own `formatSessionTitle` truncation used by its text output. */
export const ROO_CODE_SESSION_TITLE_LIMIT = 120;

export function rooCodeSessionTitle(task: string | undefined): string {
  const compact = (task ?? "").replace(/\s+/g, " ").trim();
  if (!compact) return "";
  return compact.length <= ROO_CODE_SESSION_TITLE_LIMIT ? compact : `${compact.slice(0, ROO_CODE_SESSION_TITLE_LIMIT - 3)}...`;
}

/**
 * The CLI validates `--session-id` / `--create-with-session-id` as UUIDs before it does
 * anything else, so an id that fails this pattern would only produce a CLI startup
 * error. Checking it up front turns that into an actionable message.
 */
const ROO_CODE_SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isRooCodeSessionId(value: string | undefined): boolean {
  return ROO_CODE_SESSION_ID_PATTERN.test(value?.trim() ?? "");
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function toRecord(value: unknown): RooCodeSessionRecord | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const sessionId = text(row.id);
  if (!sessionId) return undefined;
  const ts = typeof row.ts === "number" && Number.isFinite(row.ts) ? row.ts : 0;
  const workspace = text(row.workspace);
  return {
    sessionId,
    name: rooCodeSessionTitle(text(row.task)),
    workspace,
    updatedAt: ts > 0 ? new Date(ts).toISOString() : "",
    updatedAtMs: ts,
    mode: text(row.mode),
    status: text(row.status),
    userNamed: false
  };
}

/**
 * Parses the documented JSON object. Returns `undefined` when the payload is not the
 * documented shape at all (so the caller can report "could not read sessions" instead of
 * presenting an empty list as "no sessions exist").
 */
export function parseRooCodeSessionsJson(stdout: string): RooCodeSessionList | undefined {
  const trimmed = stdout.trim();
  if (!trimmed) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const payload = parsed as Record<string, unknown>;
  if (!Array.isArray(payload.sessions)) return undefined;
  const workspace = text(payload.workspace);
  const records: RooCodeSessionRecord[] = [];
  const seen = new Set<string>();
  for (const entry of payload.sessions) {
    const record = toRecord(entry);
    if (!record || seen.has(record.sessionId)) continue;
    seen.add(record.sessionId);
    records.push(record);
  }
  return { workspace, records };
}

/** Same normalization rule the shared scan layer uses for comparable paths. */
export function normalizeRooCodePath(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "";
  const unified = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? unified.toLowerCase() : unified;
}

/**
 * Maps real CLI session rows to the shared scan contract.
 *
 * A record without a readable `ts` keeps an empty `updatedAt` rather than an invented
 * timestamp, and a record without a task text falls back to its UUID so the UI never
 * shows an empty, unselectable row.
 */
export function toRooCodeScanSessions(
  records: readonly RooCodeSessionRecord[],
  options: Readonly<{ projectPath?: string }> = {}
): AgentScanSession[] {
  const wanted = options.projectPath?.trim() ? normalizeRooCodePath(options.projectPath) : "";
  return records
    .filter(record => (wanted ? normalizeRooCodePath(record.workspace) === wanted : true))
    .map(record => ({
      id: record.sessionId,
      name: record.name || record.sessionId,
      ...(record.workspace ? { projectPath: record.workspace } : {}),
      ...(record.updatedAt ? { updatedAt: record.updatedAt } : {}),
      ...(record.status ? { status: record.status } : {}),
      userNamed: false
    }));
}

/**
 * Merges several workspace-scoped listings (the CLI can only list one workspace per
 * call) into one newest-first list, keeping the newest row per session id.
 */
export function mergeRooCodeSessionLists(lists: readonly RooCodeSessionList[]): RooCodeSessionRecord[] {
  const bySessionId = new Map<string, RooCodeSessionRecord>();
  for (const list of lists) {
    for (const record of list.records) {
      const existing = bySessionId.get(record.sessionId);
      if (!existing || record.updatedAtMs > existing.updatedAtMs) bySessionId.set(record.sessionId, record);
    }
  }
  return [...bySessionId.values()].sort((left, right) => right.updatedAtMs - left.updatedAtMs);
}

export type RooCodeSessionTarget =
  | Readonly<{ mode: "resume"; sessionId: string; reason: "id" | "name" }>
  | Readonly<{ mode: "create"; reason: "no-id" | "unknown-id" | "archived-id" }>
  | Readonly<{ mode: "ambiguous"; reason: "duplicate-latest"; candidates: readonly string[] }>
  | Readonly<{ mode: "invalid-id"; sessionId: string }>;

/**
 * Owner-first resolution of one delivery target, kept pure so every branch is testable
 * without a CLI.
 *
 * Order (matching the shared Agent P0 contract, and the CLI's own workspace rule):
 * 1. A saved id that is not a UUID can never be resumed: the CLI rejects it before
 *    starting, so this is reported as `invalid-id` instead of silently creating a task.
 * 2. A saved UUID that still exists inside this workspace wins outright; the saved
 *    name, the recorded task text and the row workspace can never invalidate a live id.
 * 3. An id that is gone falls back to the explicitly saved name + workspace. The newest
 *    readable `ts` wins; a tie is reported as ambiguous instead of picking by array order.
 * 4. Zero matches (or no saved id at all) means create — the caller owns that commit
 *    point, never a scan.
 */
export function resolveRooCodeSessionTarget(input: Readonly<{
  savedId?: string;
  savedName?: string;
  workspace?: string;
  records: readonly RooCodeSessionRecord[];
}>): RooCodeSessionTarget {
  const records = [...input.records];
  const savedId = input.savedId?.trim() ?? "";
  if (savedId) {
    if (!isRooCodeSessionId(savedId)) return { mode: "invalid-id", sessionId: savedId };
    const exact = records.find(record => record.sessionId === savedId);
    if (exact) return { mode: "resume", sessionId: exact.sessionId, reason: "id" };
  }

  const wantedName = input.savedName?.trim() ?? "";
  const wantedWorkspace = normalizeRooCodePath(input.workspace);
  if (!wantedName) {
    return savedId
      ? { mode: "create", reason: "archived-id" }
      : { mode: "create", reason: "no-id" };
  }

  const byName = records.filter(record => {
    if (record.name !== wantedName) return false;
    if (wantedWorkspace && normalizeRooCodePath(record.workspace) !== wantedWorkspace) return false;
    return true;
  });
  if (byName.length === 0) {
    return savedId ? { mode: "create", reason: "archived-id" } : { mode: "create", reason: "no-id" };
  }

  const newestFirst = [...byName].sort((left, right) => right.updatedAtMs - left.updatedAtMs);
  const newest = newestFirst[0];
  const rivals = newestFirst.filter(record => record.updatedAtMs === newest.updatedAtMs);
  if (rivals.length > 1) {
    return {
      mode: "ambiguous",
      reason: "duplicate-latest",
      candidates: rivals.map(record => record.sessionId)
    };
  }
  return { mode: "resume", sessionId: newest.sessionId, reason: "name" };
}

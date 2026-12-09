import type { AgentScanSession } from "@rabiroute/host-api/agentAdapters/managerTypes";

/**
 * `cline history --json` prints an array of Cline `SessionHistoryRecord` values.
 *
 * Shape of record (from `@cline/core` `types/sessions.d.ts`):
 * `SessionHistoryRecord = SessionRef & Omit<SessionRuntimeRecordShape, "source"|"status">`
 * with `sessionId`, `cwd`, `workspaceRoot`, `startedAt`, `updatedAt`, `endedAt`,
 * `exitCode`, `status`, `provider`, `model`, `prompt`, `metadata.title`,
 * `isSubagent`, `interactive`.
 *
 * Everything below parses defensively: an unknown or extra field is ignored, never
 * guessed, so a CLI upgrade cannot silently produce a fake session identity.
 */
export type ClineHistoryRecord = Readonly<{
  sessionId: string;
  name: string;
  workspace: string;
  updatedAt: string;
  updatedAtMs: number;
  status: string;
  provider: string;
  model: string;
  isSubagent: boolean;
  userNamed: boolean;
}>;

const CLINE_TITLE_LIMIT = 40;

/** Mirrors `apps/cli/src/utils/history-format.ts` `formatHistoryTitle` ordering. */
export function clineHistoryTitle(prompt: string | undefined, metadataTitle: string | undefined): { name: string; userNamed: boolean } {
  const rawTitle = metadataTitle?.trim() || prompt?.trim() || "";
  if (!rawTitle) return { name: "", userNamed: false };
  const collapsed = rawTitle.replace(/\s+/g, " ");
  const name = collapsed.length <= CLINE_TITLE_LIMIT ? collapsed : `${collapsed.slice(0, CLINE_TITLE_LIMIT)}...`;
  // `metadata.title` is a title the user (or `history update --title`) set; a bare
  // prompt is only the first message and must not be treated as a chosen name.
  return { name, userNamed: Boolean(metadataTitle?.trim()) };
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function toRecord(value: unknown): ClineHistoryRecord | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const sessionId = text(row.sessionId);
  if (!sessionId) return undefined;
  const metadata = row.metadata && typeof row.metadata === "object" ? (row.metadata as Record<string, unknown>) : undefined;
  const { name, userNamed } = clineHistoryTitle(text(row.prompt), text(metadata?.title));
  const workspace = text(row.workspaceRoot) || text(row.cwd);
  const updatedAt = text(row.updatedAt) || text(row.startedAt);
  const updatedAtMs = Date.parse(updatedAt);
  return {
    sessionId,
    name: name || sessionId,
    workspace,
    updatedAt,
    updatedAtMs: Number.isFinite(updatedAtMs) ? updatedAtMs : 0,
    status: text(row.status),
    provider: text(row.provider),
    model: text(row.model),
    isSubagent: row.isSubagent === true,
    userNamed
  };
}

/**
 * Parses the documented JSON array. Returns `undefined` when the payload is not a
 * JSON array at all (so the caller can report "could not read history" instead of
 * presenting an empty list as "no sessions").
 */
export function parseClineHistoryJson(stdout: string): ClineHistoryRecord[] | undefined {
  const trimmed = stdout.trim();
  if (!trimmed) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const records: ClineHistoryRecord[] = [];
  const seen = new Set<string>();
  for (const entry of parsed) {
    const record = toRecord(entry);
    if (!record || seen.has(record.sessionId)) continue;
    seen.add(record.sessionId);
    records.push(record);
  }
  return records;
}

/** The session id `cline history` reports as most recently updated, if any. */
export function latestClineSessionId(records: readonly ClineHistoryRecord[], sinceMs = 0): string {
  let best: ClineHistoryRecord | undefined;
  for (const record of records) {
    if (record.isSubagent) continue;
    if (record.updatedAtMs < sinceMs) continue;
    if (!best || record.updatedAtMs > best.updatedAtMs) best = record;
  }
  return best?.sessionId ?? "";
}

/**
 * Maps real CLI history rows to the shared scan contract.
 *
 * `subagent` sessions are filtered out: they belong to a parent turn and cannot be
 * a delivery target. A record without a readable `updatedAt` keeps an empty string
 * rather than an invented timestamp.
 */
export function toClineScanSessions(
  records: readonly ClineHistoryRecord[],
  options: Readonly<{ projectPath?: string }> = {}
): AgentScanSession[] {
  const wanted = options.projectPath?.trim() ? normalizeClinePath(options.projectPath) : "";
  return records
    .filter(record => !record.isSubagent)
    .filter(record => (wanted ? normalizeClinePath(record.workspace) === wanted : true))
    .map(record => ({
      id: record.sessionId,
      name: record.name,
      ...(record.workspace ? { projectPath: record.workspace } : {}),
      ...(record.updatedAt ? { updatedAt: record.updatedAt } : {}),
      ...(record.status ? { status: record.status } : {}),
      userNamed: record.userNamed
    }));
}

/** Same normalization rule the shared scan layer uses for comparable paths. */
export function normalizeClinePath(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "";
  const unified = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? unified.toLowerCase() : unified;
}

export type ClineSessionTarget =
  | Readonly<{ mode: "resume"; sessionId: string; reason: "id" | "name" }>
  | Readonly<{ mode: "create"; reason: "no-id" | "unknown-id" | "archived-id" }>
  | Readonly<{ mode: "ambiguous"; reason: "duplicate-latest"; candidates: readonly string[] }>;

/**
 * Owner-first resolution of one delivery target, kept pure so every branch is
 * testable without a CLI.
 *
 * Order (matching the shared Agent P0 contract):
 * 1. A saved full session id that still exists in `cline history` wins outright; the
 *    saved name, the row title and the row workspace can never invalidate a live id.
 * 2. An id that no longer exists falls back to the explicitly saved name + workspace.
 *    The newest readable `updatedAt` wins; a tie is reported as ambiguous instead of
 *    picking by array order.
 * 3. Zero matches (or no saved id at all) means create — the caller owns that
 *    idempotent commit point, never a scan.
 */
export function resolveClineSessionTarget(input: Readonly<{
  savedId?: string;
  savedName?: string;
  workspace?: string;
  records: readonly ClineHistoryRecord[];
}>): ClineSessionTarget {
  const records = input.records.filter(record => !record.isSubagent);
  const savedId = input.savedId?.trim() ?? "";
  if (savedId) {
    const exact = records.find(record => record.sessionId === savedId);
    if (exact) return { mode: "resume", sessionId: exact.sessionId, reason: "id" };
  }

  const wantedName = input.savedName?.trim() ?? "";
  const wantedWorkspace = normalizeClinePath(input.workspace);
  if (!wantedName) {
    return savedId
      ? { mode: "create", reason: "archived-id" }
      : { mode: "create", reason: "no-id" };
  }

  const byName = records.filter(record => {
    if (record.name !== wantedName) return false;
    if (wantedWorkspace && normalizeClinePath(record.workspace) !== wantedWorkspace) return false;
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

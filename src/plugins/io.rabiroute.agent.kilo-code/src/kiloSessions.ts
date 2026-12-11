import type { AgentScanSession } from "@rabiroute/host-api/agentAdapters/managerTypes";

/**
 * `kilo session list --format json` prints a JSON array of real session rows.
 *
 * Row shape (from `packages/opencode/src/cli/cmd/session.ts` `formatSessionJSON`):
 * `{ id, title, updated, created, projectId, directory, status, project? }`.
 * `updated` and `created` are epoch milliseconds; `status` is
 * `{ type: "idle" | "busy" | "scheduled", scheduledAt? }`; `project`
 * is present only for the `--all` / `listGlobal` form.
 *
 * The CLI prints nothing at all when the list is empty (`if (sessions.length === 0) return`),
 * which is why an empty stdout is a valid "zero sessions" result here.
 *
 * Everything is parsed defensively: an unknown or extra field is ignored, never
 * guessed, so a CLI upgrade cannot silently produce a fake session identity.
 */
export type KiloSessionRecord = Readonly<{
  sessionId: string;
  name: string;
  workspace: string;
  updatedAt: string;
  updatedAtMs: number;
  createdMs: number;
  status: string;
  projectId: string;
  projectName: string;
}>;

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function epochMs(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function statusType(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (!value || typeof value !== "object") return "";
  return text((value as Record<string, unknown>).type);
}

function toRecord(value: unknown): KiloSessionRecord | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  const sessionId = text(row.id);
  if (!sessionId) return undefined;
  const project = row.project && typeof row.project === "object" && !Array.isArray(row.project)
    ? (row.project as Record<string, unknown>)
    : undefined;
  const updatedAtMs = epochMs(row.updated);
  const title = text(row.title);
  return {
    sessionId,
    // An empty title would render as a blank dropdown row, so the opaque id is the
    // fallback and the display name is never invented.
    name: title || sessionId,
    workspace: text(row.directory),
    updatedAt: updatedAtMs > 0 ? new Date(updatedAtMs).toISOString() : "",
    updatedAtMs,
    createdMs: epochMs(row.created),
    status: statusType(row.status),
    projectId: text(row.projectId),
    projectName: project ? text(project.name) || text(project.worktree) : ""
  };
}

/**
 * Parses the documented JSON array. Returns `undefined` when the payload is not a
 * JSON array at all, so the caller can report "could not read the session list"
 * instead of presenting a broken read as "no sessions".
 *
 * An empty payload is a legitimate empty list: that is exactly what the CLI emits
 * when the project has no sessions yet.
 */
export function parseKiloSessionListJson(stdout: string): KiloSessionRecord[] | undefined {
  const trimmed = stdout.trim();
  if (!trimmed) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const records: KiloSessionRecord[] = [];
  const seen = new Set<string>();
  for (const entry of parsed) {
    const record = toRecord(entry);
    if (!record || seen.has(record.sessionId)) continue;
    seen.add(record.sessionId);
    records.push(record);
  }
  return records;
}

/** Same normalization rule the shared scan layer uses for comparable paths. */
export function normalizeKiloPath(value: string | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return "";
  const unified = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? unified.toLowerCase() : unified;
}

/**
 * Maps real CLI rows to the shared scan contract.
 *
 * Kilo Code generates a session title from the first prompt unless `--title` was
 * passed, and the list has no field that distinguishes the two. `userNamed` is
 * therefore left unset rather than asserted: the UI shows the native title as it
 * is, and name lookup matches that exact string.
 */
export function toKiloScanSessions(
  records: readonly KiloSessionRecord[],
  options: Readonly<{ projectPath?: string }> = {}
): AgentScanSession[] {
  const wanted = options.projectPath?.trim() ? normalizeKiloPath(options.projectPath) : "";
  return records
    .filter(record => (wanted ? normalizeKiloPath(record.workspace) === wanted : true))
    .map(record => ({
      id: record.sessionId,
      name: record.name,
      ...(record.workspace ? { projectPath: record.workspace } : {}),
      ...(record.updatedAt ? { updatedAt: record.updatedAt } : {}),
      ...(record.status ? { status: record.status } : {})
    }));
}

export type KiloSessionTarget =
  | Readonly<{ mode: "resume"; sessionId: string; workspace: string; reason: "id" | "id-unverified" | "name" }>
  | Readonly<{ mode: "create"; reason: "no-id" }>
  | Readonly<{ mode: "ambiguous"; reason: "duplicate-latest"; candidates: readonly string[] }>;

/**
 * The bounded list supplies the saved session's working directory. The CLI
 * attempts the original ID even if the list omits it. A name may be resolved
 * or created only when no ID was supplied.
 */
export function resolveKiloSessionTarget(input: Readonly<{
  savedId?: string;
  savedName?: string;
  workspace?: string;
  records: readonly KiloSessionRecord[];
}>): KiloSessionTarget {
  const records = input.records;
  const savedId = input.savedId?.trim() ?? "";
  if (savedId) {
    const exact = records.find(record => record.sessionId === savedId);
    if (exact) return { mode: "resume", sessionId: exact.sessionId, workspace: exact.workspace, reason: "id" };
    return { mode: "resume", sessionId: savedId, workspace: input.workspace?.trim() ?? "", reason: "id-unverified" };
  }

  const wantedName = input.savedName?.trim() ?? "";
  const wantedWorkspace = normalizeKiloPath(input.workspace);
  if (!wantedName) {
    return { mode: "create", reason: "no-id" };
  }

  const byName = records.filter(record => {
    if (record.name !== wantedName) return false;
    if (wantedWorkspace && normalizeKiloPath(record.workspace) !== wantedWorkspace) return false;
    return true;
  });
  if (byName.length === 0) return { mode: "create", reason: "no-id" };

  const newestFirst = [...byName].sort((left, right) => right.updatedAtMs - left.updatedAtMs);
  const newest = newestFirst[0];
  const rivals = newestFirst.filter(record => record.updatedAtMs === newest.updatedAtMs);
  if (rivals.length > 1) {
    return { mode: "ambiguous", reason: "duplicate-latest", candidates: rivals.map(record => record.sessionId) };
  }
  return { mode: "resume", sessionId: newest.sessionId, workspace: newest.workspace, reason: "name" };
}

import {
  KIRO_EXIT_AGENT_UNAVAILABLE,
  isKiroSessionId,
  kiroFailureError,
  normalizeKiroWorkspace,
  type KiroLedger,
  type KiroSessionRecord
} from "./kiroCliDiscovery.js";

/**
 * Pure delivery planning for the Kiro CLI adapter.
 *
 * Contract sources (checked 2026-12-09):
 * - https://kiro.dev/docs/cli/headless/ : `--no-interactive`, stdin instructions,
 *   `--output-format stream-json`, `--trust-all-tools`, `--trust-tools=`, `--resume-id`,
 *   `--agent`, `--model`, `--v2`/`--v3`, `--mode default|spec`, exit codes 0/1/3/4.
 * - https://kiro.dev/docs/cli/chat/session-management/ : UUID session ids, `--resume-id`.
 *
 * The prompt is handed to the child on stdin instead of argv on purpose: Kiro documents that a
 * piped stdin becomes the whole instruction, and that keeps long multi-line UTF-8 messages away
 * from Windows command-line length limits and cmd.exe re-quoting.
 */

export const KIRO_BASE_ARGS = ["chat", "--no-interactive", "--output-format", "stream-json"] as const;

export type KiroAgentEngine = "" | "v2" | "v3";
export type KiroSessionMode = "" | "default" | "spec";

export type KiroDeliveryPlan = {
  args: string[];
  /** Always "stdin": the instruction never enters argv. */
  promptChannel: "stdin";
  warnings: string[];
};

export type KiroDeliveryPlanInput = {
  sessionId?: string;
  agentEngine?: string;
  sessionMode?: string;
  agent?: string;
  model?: string;
  trustAllTools?: boolean;
  trustTools?: string;
};

/** Splits a comma/space separated `--trust-tools` list the way Kiro documents it. */
export function parseKiroToolList(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  return [...new Set(raw.split(/[,\s]+/).map(item => item.trim()).filter(Boolean))];
}

export function normalizeKiroAgentEngine(value: string | undefined): KiroAgentEngine {
  const normalized = value?.trim().toLowerCase();
  return normalized === "v2" || normalized === "v3" ? normalized : "";
}

export function normalizeKiroSessionMode(value: string | undefined): KiroSessionMode {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "default" || normalized === "vibe") return "default";
  if (normalized === "spec") return "spec";
  return "";
}

/**
 * Builds the exact argv for one admitted delivery.
 *
 * `--mode` is only emitted on V3: Kiro documents that V2 runs ignore it, and a V3 run whose
 * session does not offer the mode stops with exit code 4. Emitting it only where it can work
 * keeps the failure signal meaningful instead of hidden behind a silently ignored flag.
 */
export function buildKiroDeliveryPlan(input: KiroDeliveryPlanInput): KiroDeliveryPlan {
  const args: string[] = [...KIRO_BASE_ARGS];
  const warnings: string[] = [];
  const engine = normalizeKiroAgentEngine(input.agentEngine);
  if (engine) args.push(engine === "v3" ? "--v3" : "--v2");
  else warnings.push("未指定 Kiro agent harness（--v2/--v3），本次运行沿用 Kiro 的默认引擎；升级后默认值可能变化。");

  const requestedSession = input.sessionId?.trim() ?? "";
  if (requestedSession) {
    if (!isKiroSessionId(requestedSession)) throw kiroFailureError({
      kind: "session-not-found", message: "Kiro 会话 ID 无效。请重新选择会话。"
    });
    args.push("--resume-id", requestedSession);
  }

  const mode = normalizeKiroSessionMode(input.sessionMode);
  if (mode) {
    if (engine === "v3") args.push("--mode", mode);
    else warnings.push("会话模式只对 Kiro V3 生效（CLI 3.5.0+），已跳过 --mode。");
  }

  if (input.agent?.trim()) args.push("--agent", input.agent.trim());
  if (input.model?.trim()) args.push("--model", input.model.trim());

  const tools = parseKiroToolList(input.trustTools);
  if (input.trustAllTools) args.push("--trust-all-tools");
  else if (tools.length) args.push(`--trust-tools=${tools.join(",")}`);
  else warnings.push("未配置工具信任策略：无交互运行中任何需要审批的工具调用都会被拒绝。请设置 --trust-tools 或 --trust-all-tools。");

  return { args, promptChannel: "stdin", warnings };
}

export type KiroStreamOutcome = {
  sessionId?: string;
  /** Assistant text as far as the JSONL records expose it; display only. */
  text: string;
  error?: { stage?: string; message: string; errorType?: string; sessionId?: string };
  interrupted: boolean;
  recordCount: number;
};

const TEXT_KEYS = ["text", "content", "message", "response", "output", "delta"] as const;
const TEXT_TYPES = /assistant|response|message|text|delta|content/i;

/**
 * Reads `--output-format stream-json` output.
 *
 * The docs publish the terminal `runError` record and its `sessionId`/`stage`/`errorType` fields;
 * the remaining event names are not published, so this parser never depends on a specific type
 * name. It collects every session id it can prove and treats the last `runError` as the end of
 * the run, exactly as the documentation instructs.
 */
export function parseKiroStreamJson(stdout: string): KiroStreamOutcome {
  const outcome: KiroStreamOutcome = { text: "", interrupted: false, recordCount: 0 };
  const textParts: string[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (!record || typeof record !== "object") continue;
    outcome.recordCount += 1;
    const row = record as Record<string, unknown>;
    const type = typeof row.type === "string" ? row.type : "";
    const data = row.data && typeof row.data === "object" ? row.data as Record<string, unknown> : undefined;
    const sessionId = pickSessionId(row) ?? (data ? pickSessionId(data) : undefined);
    if (sessionId) outcome.sessionId = sessionId;

    if (/runError/i.test(type)) {
      outcome.error = {
        ...(data && typeof data.stage === "string" ? { stage: data.stage } : {}),
        message: (data && typeof data.message === "string" ? data.message : "")
          || (typeof row.message === "string" ? row.message : "Kiro run failed."),
        ...(data && typeof data.errorType === "string" ? { errorType: data.errorType } : {}),
        ...(data && typeof data.sessionId === "string" ? { sessionId: data.sessionId } : {})
      };
      continue;
    }
    if (/interrupt|cancel/i.test(type)) {
      outcome.interrupted = true;
      continue;
    }
    if (!TEXT_TYPES.test(type)) continue;
    for (const key of TEXT_KEYS) {
      const value = row[key] ?? data?.[key];
      if (typeof value === "string" && value.trim()) {
        textParts.push(value);
        break;
      }
    }
  }
  outcome.text = textParts.join("\n").trim();
  return outcome;
}

function pickSessionId(row: Record<string, unknown>): string | undefined {
  for (const key of ["sessionId", "session_id", "conversationId"]) {
    const value = row[key];
    if (isKiroSessionId(value)) return String(value).trim();
  }
  return undefined;
}

/**
 * Last-resort session id recovery from plain text.
 *
 * Kiro prints the resume hint (`kiro-cli chat --resume-id <ID>`) on exit and `[cloud] session <id>`
 * for cloud runs, so a session id can still be learned when a JSONL record was truncated.
 */
export function extractKiroSessionId(stdout: string | undefined, stderr: string | undefined): string | undefined {
  for (const output of [stderr, stdout]) {
    const id = /^(?:Resume with:\s*kiro-cli chat --resume-id|\[cloud\] session)\s+([^\s]+)\s*$/im.exec(output ?? "")?.[1];
    if (isKiroSessionId(id)) return id;
  }
  return undefined;
}

export type KiroDeliveryTarget =
  | Readonly<{ mode: "resume"; sessionId: string; reason: "id" | "name" }>
  | Readonly<{ mode: "create"; reason: "no-id" | "unknown-id" | "archived-id" }>
  | Readonly<{ mode: "ambiguous"; reason: "duplicate-latest"; candidates: readonly string[] }>;

/**
 * Owner-first target resolution, pure so every branch is testable without a CLI.
 *
 * Order (matching the shared Agent P0 contract):
 * 1. A saved full session id wins outright. The saved name, the row title and the row workspace
 *    can never invalidate a live id.
 * 2. An id that no longer resolves falls back to the saved name + normalized workspace; the
 *    newest readable `updatedAt` wins and a tie is reported as ambiguous instead of picking by
 *    array order.
 * 3. Zero matches means create — the caller owns that idempotent commit point, never a scan.
 */
export function resolveKiroDeliveryTarget(input: Readonly<{
  savedId?: string;
  savedName?: string;
  workspace?: string;
  records: readonly KiroSessionRecord[];
}>): KiroDeliveryTarget {
  const savedId = input.savedId?.trim() ?? "";
  if (isKiroSessionId(savedId)) {
    const exact = input.records.find(record => record.sessionId === savedId);
    if (exact) return { mode: "resume", sessionId: exact.sessionId, reason: "id" };
  }

  const wantedName = input.savedName?.trim() ?? "";
  if (!wantedName) {
    return { mode: "create", reason: savedId ? "archived-id" : "no-id" };
  }

  const wantedWorkspace = normalizeKiroWorkspace(input.workspace);
  const byName = input.records.filter(record => {
    if (record.name !== wantedName) return false;
    if (wantedWorkspace && normalizeKiroWorkspace(record.workspace) !== wantedWorkspace) return false;
    return true;
  });
  if (byName.length === 0) {
    return { mode: "create", reason: savedId ? "archived-id" : "unknown-id" };
  }

  const newestFirst = [...byName].sort((left, right) => right.updatedAtMs - left.updatedAtMs);
  const newest = newestFirst[0];
  if (!newest) return { mode: "create", reason: savedId ? "archived-id" : "unknown-id" };
  const rivals = newestFirst.filter(record => record.updatedAtMs === newest.updatedAtMs);
  if (newest.updatedAtMs > 0 && rivals.length > 1) {
    return { mode: "ambiguous", reason: "duplicate-latest", candidates: rivals.map(record => record.sessionId) };
  }
  return { mode: "resume", sessionId: newest.sessionId, reason: "name" };
}

/** Ledger rows in the same shape the resolver consumes. */
export function ledgerSessions(ledger: KiroLedger): KiroSessionRecord[] {
  return Object.values(ledger.workspaces).map(entry => {
    const updatedAtMs = Date.parse(entry.updatedAt);
    return {
      sessionId: entry.sessionId,
      name: entry.name?.trim() || `Kiro ${entry.sessionId.slice(0, 8)}`,
      ...(entry.workspace ? { workspace: entry.workspace } : {}),
      ...(Number.isFinite(updatedAtMs) ? { updatedAt: entry.updatedAt } : {}),
      updatedAtMs: Number.isFinite(updatedAtMs) ? updatedAtMs : 0,
      userNamed: Boolean(entry.name?.trim())
    };
  });
}

/** De-duplicates records by session id, preferring a user-chosen name and the newest timestamp. */
export function mergeKiroSessions(...groups: readonly (readonly KiroSessionRecord[])[]): KiroSessionRecord[] {
  const byId = new Map<string, KiroSessionRecord>();
  for (const group of groups) {
    for (const record of group) {
      const previous = byId.get(record.sessionId);
      if (!previous) {
        byId.set(record.sessionId, record);
        continue;
      }
      byId.set(record.sessionId, {
        sessionId: record.sessionId,
        name: previous.userNamed ? previous.name : record.name,
        ...(previous.workspace ?? record.workspace ? { workspace: previous.workspace ?? record.workspace } : {}),
        ...(previous.updatedAt ?? record.updatedAt ? { updatedAt: previous.updatedAt ?? record.updatedAt } : {}),
        updatedAtMs: Math.max(previous.updatedAtMs, record.updatedAtMs),
        userNamed: previous.userNamed || record.userNamed
      });
    }
  }
  return [...byId.values()].sort((left, right) => right.updatedAtMs - left.updatedAtMs);
}

export const KIRO_AGENT_UNAVAILABLE_EXIT = KIRO_EXIT_AGENT_UNAVAILABLE;

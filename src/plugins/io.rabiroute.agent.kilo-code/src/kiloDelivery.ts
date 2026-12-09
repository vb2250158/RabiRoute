import { notifyKilo, readKiloSessionList, type KiloSessionListResult } from "./kiloCli.js";
import { normalizeKiloPath, resolveKiloSessionTarget } from "./kiloSessions.js";

/**
 * The single real delivery path for this adapter.
 *
 * One `kilo run --format json` child process per message. When the Route saved a
 * session id or a session name, the target is resolved first through the owner's
 * own `kilo session list --format json`; a live id is used verbatim, a dead id
 * falls back to the saved name + workspace, and only zero matches create a new
 * session. Confirming the id first matters because `kilo run --session <unknown>`
 * exits 1 with "Session not found" instead of recovering.
 *
 * Scanning never reaches this function: `resolveKiloSessionTarget` is a pure
 * lookup and the create decision happens only at this delivery commit point.
 */
export type KiloDeliveryEnv = Readonly<{
  sessionId?: string;
  sessionName?: string;
  workspace?: string;
}>;

export type KiloDeliveryRequest = Readonly<{
  sessionId?: string;
  sessionName?: string;
  workspace?: string;
}>;

export type KiloDeliveryDeps = Readonly<{
  listSessions?: () => Promise<KiloSessionListResult>;
  deliver?: (message: string, options: Readonly<{ sessionId?: string; title?: string; cwd?: string }>) => Promise<unknown>;
}>;

export type KiloDeliveryOutcome = Readonly<{
  mode: "resume" | "create";
  reason: string;
  sessionId: string;
  workspace: string;
  /** `degraded` when the session's own directory differs from the configured workspace. */
  sessionLookup: "ok" | "degraded";
}>;

function readDeliveryRequest(env: Readonly<Record<string, string | undefined>>): KiloDeliveryEnv {
  return {
    sessionId: env.KILO_SESSION_ID?.trim() ?? "",
    sessionName: env.KILO_SESSION_NAME?.trim() ?? "",
    workspace: env.KILO_CWD?.trim() ?? ""
  };
}

export async function deliverKiloMessage(
  message: string,
  options: Readonly<{ env?: Record<string, string | undefined>; request?: KiloDeliveryRequest; deps?: KiloDeliveryDeps }> = {}
): Promise<KiloDeliveryOutcome> {
  const env = options.env ?? process.env;
  const deps = options.deps ?? {};
  const deliver = deps.deliver ?? notifyKilo;
  const configuration = readDeliveryRequest(env);
  const saved = {
    sessionId: options.request?.sessionId?.trim() || configuration.sessionId || "",
    sessionName: options.request?.sessionName?.trim() || configuration.sessionName || "",
    workspace: options.request?.workspace?.trim() || configuration.workspace || ""
  };
  const wantsTargeting = Boolean(saved.sessionId || saved.sessionName);

  if (!wantsTargeting) {
    await deliver(message, saved.workspace ? { cwd: saved.workspace } : {});
    return { mode: "create", reason: "no-id", sessionId: "", workspace: saved.workspace, sessionLookup: "ok" };
  }

  const listed = await (deps.listSessions ?? (() => readKiloSessionList()))();

  if (!listed.ok) {
    // A saved id is still the task identity: an unreadable list is not proof that
    // the id is gone, so the CLI is asked to continue it rather than silently
    // creating a different session.
    if (saved.sessionId) {
      await deliver(message, { sessionId: saved.sessionId, ...(saved.workspace ? { cwd: saved.workspace } : {}) });
      return { mode: "resume", reason: "id-unverified", sessionId: saved.sessionId, workspace: saved.workspace, sessionLookup: "degraded" };
    }
    throw Object.assign(
      new Error(`无法读取 Kilo Code 会话列表来解析名称「${saved.sessionName}」：${listed.error}。请先启用 Kilo Code CLI，或直接填写完整会话 ID。`),
      { code: "lookup-failed", kiloListError: listed.error }
    );
  }

  const target = resolveKiloSessionTarget({
    savedId: saved.sessionId,
    savedName: saved.sessionName,
    workspace: saved.workspace,
    records: listed.records
  });

  if (target.mode === "ambiguous") {
    throw Object.assign(
      new Error(
        `名称「${saved.sessionName}」在最新时间上并列匹配到多个 Kilo Code 会话：${target.candidates.join("、")}。请在 Route 里直接填写完整会话 ID。`
      ),
      { code: "session-ambiguous", candidates: target.candidates }
    );
  }

  if (target.mode === "resume") {
    // A resumed Kilo session keeps its own project directory and the CLI runs the
    // turn there, so the native directory wins over the configured workspace.
    const workspace = target.workspace || saved.workspace;
    const mismatch = Boolean(saved.workspace) && Boolean(target.workspace)
      && normalizeKiloPath(saved.workspace) !== normalizeKiloPath(target.workspace);
    await deliver(message, { sessionId: target.sessionId, ...(workspace ? { cwd: workspace } : {}) });
    return {
      mode: "resume",
      reason: target.reason,
      sessionId: target.sessionId,
      workspace,
      sessionLookup: mismatch ? "degraded" : "ok"
    };
  }

  // Zero matches: this is the only create commit point, and the saved name becomes
  // the session title so a later name lookup can find it again.
  await deliver(message, {
    ...(saved.sessionName ? { title: saved.sessionName } : {}),
    ...(saved.workspace ? { cwd: saved.workspace } : {})
  });
  return { mode: "create", reason: target.reason, sessionId: "", workspace: saved.workspace, sessionLookup: "ok" };
}

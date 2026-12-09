import { notifyCline, readClineHistory, type ClineHistoryReadResult } from "./clineCli.js";
import { resolveClineSessionTarget } from "./clineSessions.js";

/**
 * The single real delivery path for this adapter.
 *
 * One `cline` child process per message. When the Route saved a session id or a
 * session name, the target is resolved first through the owner's own
 * `cline history --json`; a live id is used verbatim, a dead id falls back to the
 * saved name + workspace, and only zero matches create a new session.
 *
 * Scanning never reaches this function: `resolveClineSessionTarget` is a pure
 * lookup and the create decision happens only at this delivery commit point.
 */
export type ClineDeliveryEnv = Readonly<{
  sessionId?: string;
  sessionName?: string;
  workspace?: string;
}>;

export type ClineDeliveryDeps = Readonly<{
  readHistory?: () => Promise<ClineHistoryReadResult>;
  deliver?: (message: string, options: Readonly<{ sessionId?: string }>) => Promise<void>;
}>;

export type ClineDeliveryOutcome = Readonly<{
  mode: "resume" | "create";
  reason: string;
  sessionId: string;
}>;

function readDeliveryEnv(env: Readonly<Record<string, string | undefined>>): ClineDeliveryEnv {
  return {
    sessionId: env.CLINE_SESSION_ID?.trim() ?? "",
    sessionName: env.CLINE_SESSION_NAME?.trim() ?? "",
    workspace: env.CLINE_CWD?.trim() ?? ""
  };
}

export async function deliverClineMessage(
  message: string,
  options: Readonly<{ env?: Record<string, string | undefined>; deps?: ClineDeliveryDeps }> = {}
): Promise<ClineDeliveryOutcome> {
  const env = options.env ?? process.env;
  const deps = options.deps ?? {};
  const deliver = deps.deliver ?? notifyCline;
  const saved = readDeliveryEnv(env);
  const wantsTargeting = Boolean(saved.sessionId || saved.sessionName);

  if (!wantsTargeting) {
    await deliver(message, {});
    return { mode: "create", reason: "no-id", sessionId: "" };
  }

  const history = deps.readHistory
    ? await deps.readHistory()
    : await readClineHistory();

  if (!history.ok) {
    // A saved id is still the task identity: an unreadable list is not proof that the
    // id is gone, so the CLI is asked to continue it rather than silently creating a
    // different session.
    if (saved.sessionId) {
      await deliver(message, { sessionId: saved.sessionId });
      return { mode: "resume", reason: "id-unverified", sessionId: saved.sessionId };
    }
    throw new Error(`无法读取 Cline 会话列表来解析名称「${saved.sessionName}」：${history.error}。请先启用 Cline CLI，或直接填写完整会话 ID。`);
  }

  const target = resolveClineSessionTarget({
    savedId: saved.sessionId,
    savedName: saved.sessionName,
    workspace: saved.workspace,
    records: history.records
  });

  if (target.mode === "ambiguous") {
    throw new Error(
      `名称「${saved.sessionName}」在最新时间上并列匹配到多个 Cline 会话：${target.candidates.join("、")}。请在 Route 里直接填写完整会话 ID。`
    );
  }
  if (target.mode === "resume") {
    await deliver(message, { sessionId: target.sessionId });
    return { mode: "resume", reason: target.reason, sessionId: target.sessionId };
  }
  await deliver(message, {});
  return { mode: "create", reason: target.reason, sessionId: "" };
}

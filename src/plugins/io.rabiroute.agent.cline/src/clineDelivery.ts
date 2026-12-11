import { notifyCline, readClineHistory, type ClineHistoryReadResult } from "./clineCli.js";
import { resolveClineSessionTarget } from "./clineSessions.js";

/**
 * The single real delivery path for this adapter.
 *
 * A saved session ID goes directly to the native CLI. History lookup is only
 * needed for legacy name bindings; a missing ID cannot change an existing target.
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
  deliver?: (message: string, options: Readonly<{ sessionId?: string }>) => Promise<string | void>;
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
  if (saved.sessionId) {
    await deliver(message, { sessionId: saved.sessionId });
    return { mode: "resume", reason: "id", sessionId: saved.sessionId };
  }

  if (!saved.sessionName) {
    const id = await deliver(message, {});
    return { mode: "create", reason: "no-id", sessionId: id ?? "" };
  }

  const history = deps.readHistory
    ? await deps.readHistory()
    : await readClineHistory();

  if (!history.ok) {
    throw new Error(`无法读取 Cline 会话列表来解析名称「${saved.sessionName}」：${history.error}。请先启用 Cline CLI，或直接填写完整会话 ID。`);
  }

  const target = resolveClineSessionTarget({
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
  const id = await deliver(message, {});
  return { mode: "create", reason: target.reason, sessionId: id ?? "" };
}

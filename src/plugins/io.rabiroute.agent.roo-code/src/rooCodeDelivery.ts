import {
  notifyRooCode,
  readRooCodeSessions,
  type RooCodeNotifyOutcome,
  type RooCodeSessionsReadResult
} from "./rooCodeCli.js";
import { resolveRooCodeSessionTarget, type RooCodeSessionRecord } from "./rooCodeSessions.js";

/**
 * The single real delivery path for this adapter.
 *
 * One `roo` child process per message. When the Route saved a session id or a session
 * name, the target is resolved first through the owner's own
 * `roo list sessions --format json -w <workspace>`; a live id is used verbatim, a dead
 * id falls back to the saved name + workspace, and only zero matches create a new task.
 *
 * Scanning never reaches this function: `resolveRooCodeSessionTarget` is a pure lookup
 * and the create decision happens only at this delivery commit point.
 */
export type RooCodeDeliveryEnv = Readonly<{
  sessionId: string;
  sessionName: string;
  workspace: string;
}>;

export type RooCodeDeliveryDeps = Readonly<{
  readSessions?: (options: { workspace: string }) => Promise<RooCodeSessionsReadResult>;
  deliver?: (message: string, options: { sessionId?: string; sessionReason?: "id" | "name" }) => Promise<RooCodeNotifyOutcome>;
}>;

export type RooCodeDeliveryOutcome = Readonly<{
  mode: "resume" | "create";
  reason: string;
  sessionId: string;
}>;

export function readRooCodeDeliveryEnv(env: Readonly<Record<string, string | undefined>>): RooCodeDeliveryEnv {
  return {
    sessionId: env.ROO_SESSION_ID?.trim() ?? "",
    sessionName: env.ROO_SESSION_NAME?.trim() ?? "",
    workspace: env.ROO_CWD?.trim() ?? ""
  };
}

function reasonLabel(reason: string): string {
  switch (reason) {
    case "id": return "按已保存的会话 ID";
    case "name": return "按保存的名称 + 工作目录";
    case "id-unverified": return "会话列表不可读，按已保存的会话 ID 直接续接";
    case "created": return "新建任务";
    case "archived-id": return "原会话已不在该工作区，新建任务";
    case "no-id": return "没有可续接的会话，新建任务";
    case "unknown-id": return "会话已不存在，新建任务";
    default: return reason;
  }
}

export async function deliverRooCodeMessage(
  message: string,
  options: Readonly<{ env?: Record<string, string | undefined>; deps?: RooCodeDeliveryDeps }> = {}
): Promise<RooCodeDeliveryOutcome> {
  const env = options.env ?? process.env;
  const deps = options.deps ?? {};
  const deliver = deps.deliver ?? notifyRooCode;
  const saved = readRooCodeDeliveryEnv(env);
  const wantsTargeting = Boolean(saved.sessionId || saved.sessionName);

  if (!wantsTargeting) {
    const outcome = await deliver(message, {});
    return { mode: "create", reason: reasonLabel(outcome.sessionReason), sessionId: outcome.sessionId };
  }

  const readSessions = deps.readSessions ?? readRooCodeSessions;
  const listed = await readSessions({ workspace: saved.workspace });

  if (!listed.ok) {
    // A saved id is still the task identity: an unreadable list is not proof that the id
    // is gone, so the CLI is asked to continue it rather than silently creating a
    // different task. The CLI itself reports a workspace mismatch as an actionable error.
    if (saved.sessionId) {
      const outcome = await deliver(message, { sessionId: saved.sessionId, sessionReason: "id" });
      return { mode: "resume", reason: reasonLabel("id-unverified"), sessionId: outcome.sessionId };
    }
    throw new Error(`无法读取 Roo Code 会话列表来解析名称「${saved.sessionName}」：${listed.error}。请先启用 Roo Code CLI，或直接填写完整会话 ID。`);
  }

  const records: readonly RooCodeSessionRecord[] = listed.list.records;
  const target = resolveRooCodeSessionTarget({
    savedId: saved.sessionId,
    savedName: saved.sessionName,
    workspace: saved.workspace,
    records
  });

  if (target.mode === "invalid-id") {
    throw new Error(
      `保存的会话 ID「${target.sessionId}」不是 UUID：Roo Code CLI 只接受 UUID 形式的会话 ID（--session-id/--create-with-session-id 都会先校验）。请重新从会话列表里选择，或改为按名称查找。`
    );
  }
  if (target.mode === "ambiguous") {
    throw new Error(
      `名称「${saved.sessionName}」在最新时间上并列匹配到多个 Roo Code 会话：${target.candidates.join("、")}。请在 Route 里直接填写完整会话 ID。`
    );
  }
  if (target.mode === "resume") {
    const outcome = await deliver(message, { sessionId: target.sessionId, sessionReason: target.reason });
    return { mode: "resume", reason: reasonLabel(target.reason), sessionId: outcome.sessionId };
  }
  const outcome = await deliver(message, {});
  return { mode: "create", reason: reasonLabel(target.reason || "created"), sessionId: outcome.sessionId };
}

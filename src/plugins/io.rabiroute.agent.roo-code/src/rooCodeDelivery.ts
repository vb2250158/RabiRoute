import {
  notifyRooCode,
  readRooCodeSessions,
  type RooCodeNotifyOptions,
  type RooCodeNotifyOutcome,
  type RooCodeSessionsReadResult
} from "./rooCodeCli.js";
import { resolveRooCodeSessionTarget, type RooCodeSessionRecord } from "./rooCodeSessions.js";

/**
 * The single real delivery path for this adapter.
 *
 * A saved ID goes directly to the native CLI. Its workspace-scoped listing is only used
 * to resolve a configured name when there is no ID.
 */
export type RooCodeDeliveryEnv = Readonly<{
  sessionId: string;
  sessionName: string;
  workspace: string;
}>;

export type RooCodeDeliveryDeps = Readonly<{
  readSessions?: (options: { workspace: string }) => Promise<RooCodeSessionsReadResult>;
  deliver?: (message: string, options: RooCodeNotifyOptions) => Promise<RooCodeNotifyOutcome>;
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
    case "created": return "新建任务";
    default: return reason;
  }
}

export async function deliverRooCodeMessage(
  message: string,
  options: Readonly<{ env?: Record<string, string | undefined>; deps?: RooCodeDeliveryDeps; sessionId?: string; workspace?: string }> = {}
): Promise<RooCodeDeliveryOutcome> {
  const env = options.env ?? process.env;
  const deps = options.deps ?? {};
  const deliver = deps.deliver ?? notifyRooCode;
  const saved = readRooCodeDeliveryEnv(env);
  const sessionId = options.sessionId?.trim() || saved.sessionId;
  const workspace = options.workspace?.trim() || saved.workspace;
  let records: readonly RooCodeSessionRecord[] = [];
  if (!sessionId && saved.sessionName) {
    const readSessions = deps.readSessions ?? readRooCodeSessions;
    const listed = await readSessions({ workspace });
    if (!listed.ok) throw new Error(`无法读取 Roo Code 会话列表来解析名称「${saved.sessionName}」：${listed.error}。请先启用 Roo Code CLI，或直接填写完整会话 ID。`);
    records = listed.list.records;
  }
  const target = resolveRooCodeSessionTarget({ savedId: sessionId, savedName: saved.sessionName, workspace, records });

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
  if (target.mode === "not-found") {
    throw new Error(`当前工作目录找不到名为「${target.name}」的 Roo Code 会话。请重新选择已有会话，或清空会话名称和 ID 后新建。`);
  }
  if (target.mode === "resume") {
    const outcome = await deliver(message, { sessionId: target.sessionId, sessionReason: target.reason, workspace });
    return { mode: "resume", reason: reasonLabel(target.reason), sessionId: outcome.sessionId };
  }
  const outcome = await deliver(message, { workspace });
  return { mode: "create", reason: reasonLabel(outcome.sessionReason), sessionId: outcome.sessionId };
}

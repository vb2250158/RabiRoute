import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  filterNativeAgentThreads,
  pageNativeAgentThreadMessages,
  type NativeThreadMessageEntry,
} from "@rabiroute/host-api/agentAdapters/managerNativeOperations";
import { EndpointDeliveryNotSentError } from "@rabiroute/host-api/agentRequests/deliveryFailure";
import type { NativeOwnerDelivery } from "@rabiroute/host-api/agentRequests/nativeOwnerDelivery";
import { normalizePathForComparison } from "@rabiroute/host-api/shared/pathPolicy";
import type { AgentThreadSummary } from "@rabiroute/host-api/agentThreads";
import type { AgentAdapterInvocation } from "@rabiroute/plugin-sdk";
import { assertSafeSessionId, OpencodeCliError, resolveOpencodeBin, runOpencodeTurn, type OpencodeRunner } from "./opencodeCli.js";

/**
 * OpenCode 把会话存在本地 SQLite（`~/.local/share/opencode/opencode.db`）：
 * - `session`：id / title / directory / parent_id / time_created / time_updated / time_archived
 * - `message`：id / session_id / time_created / data（JSON，含 role）
 * - `part`：id / message_id / data（JSON；正文在 `{ type: "text", text }`）
 *
 * 只读打开。列表与历史都交给共享的 `filterNativeAgentThreads` /
 * `pageNativeAgentThreadMessages` 处理分页与游标，本文件只负责端自己的 SQL 与投影。
 *
 * 会话续接交给同一 OpenCode CLI，原生数据库只用于核对目标和读取历史。
 */

type SqlRow = Record<string, unknown>;
type ListInput = Parameters<typeof filterNativeAgentThreads>[1];
type SendInput = { threadId: string; prompt: string; cwd?: string; imagePaths?: string[]; model?: string; reasoningEffort?: string };

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function parseData(value: unknown): Record<string, unknown> {
  if (typeof value !== "string") return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/**
 * 数据库位置。OpenCode 在 Windows 上也默认写 `~/.local/share/opencode`（Go 程序的 XDG 习惯），
 * 所以按「显式 XDG → 家目录 XDG → 平台默认」依次找，取第一个存在的。
 */
export function opencodeDatabasePath(
  env: Readonly<Record<string, string | undefined>> = process.env,
  homedir = os.homedir()
): string {
  const candidates: string[] = [];
  const xdg = env.XDG_DATA_HOME?.trim();
  if (xdg) candidates.push(path.join(xdg, "opencode", "opencode.db"));
  candidates.push(path.join(homedir, ".local", "share", "opencode", "opencode.db"));
  if (process.platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim() || path.join(homedir, "AppData", "Local");
    candidates.push(path.join(localAppData, "opencode", "opencode.db"));
  }
  return candidates.find(candidate => existsSync(candidate)) ?? candidates[0];
}

function threadSummary(row: SqlRow, parentCwd?: string): AgentThreadSummary {
  const id = text(row.id);
  if (!id) throw new Error("The OpenCode session row is missing its id.");
  const archivedAt = Number(row.time_archived);
  const updatedAt = Number(row.time_updated ?? row.time_created);
  return {
    id,
    title: text(row.title) ?? id,
    ...(Number.isFinite(updatedAt) ? { updatedAt: new Date(updatedAt).toISOString() } : {}),
    ...(text(row.directory) ?? parentCwd ? { cwd: text(row.directory) ?? parentCwd! } : {}),
    ...(Number.isFinite(archivedAt) && archivedAt > 0 ? { archived: true } : {}),
    ...(text(row.parent_id) ? { parentThreadId: text(row.parent_id)! } : {}),
    ...(archivedAt > 0 || text(row.parent_id) || !text(row.directory) ? { readOnly: true } : {}),
  };
}

/** 读一页会话：默认只给顶层会话（`parent_id is null`），子会话走 threads.members。 */
function readSessionRows(database: DatabaseSync, onlyTopLevel: boolean): SqlRow[] {
  const where = onlyTopLevel ? "where s.parent_id is null" : "";
  return database.prepare(`select s.id, s.title, s.directory, s.parent_id, s.time_created, s.time_updated, s.time_archived
    from session s ${where} order by s.time_updated desc`).all() as SqlRow[];
}

/** 把 message + part 拼成共享分页契约要的条目：正文只在 part 的 text 段里。 */
function readMessageEntries(database: DatabaseSync, sessionId: string): NativeThreadMessageEntry[] {
  const rows = database.prepare(`select m.id, m.time_created, m.data as message_data, p.data as part_data
    from message m left join part p on p.message_id = m.id and p.session_id = m.session_id
    where m.session_id = ? order by m.time_created asc, p.time_created asc`).all(sessionId) as SqlRow[];

  const byMessage = new Map<string, { at: number; role: "user" | "assistant"; texts: string[] }>();
  for (const row of rows) {
    const id = text(row.id);
    if (!id) continue;
    const role = parseData(row.message_data).role;
    if (role !== "assistant" && role !== "user") continue;
    const entry = byMessage.get(id) ?? { at: Number(row.time_created) || 0, role, texts: [] };
    const part = parseData(row.part_data);
    if (part.type === "text" && !part.synthetic && !part.ignored && typeof part.text === "string" && part.text.trim()) entry.texts.push(part.text);
    byMessage.set(id, entry);
  }

  return [...byMessage.entries()]
    .filter(([, entry]) => entry.texts.length > 0)
    .map(([id, entry], index) => ({
      sequence: index + 1,
      record: {
        type: "message" as const,
        role: entry.role,
        content: entry.texts.join("\n"),
        ...(Number.isFinite(entry.at) && entry.at > 0 ? { timestamp: new Date(entry.at).toISOString() } : {}),
        id,
      },
    }));
}

export function createOpencodeNativeThreads(file = opencodeDatabasePath(), runner?: OpencodeRunner, lifetime?: AbortSignal,
  readOnly: () => boolean = () => false) {
  const active = new Set<string>();
  /** 每次调用都新开只读连接，避免长时间持锁。 */
  function withDatabase<T>(read: (database: DatabaseSync) => T, invocation?: AgentAdapterInvocation): T {
    invocation?.assertCurrent?.();
    if (!existsSync(file)) throw new Error("OpenCode 的本地数据库不可读，请先在该应用里创建会话。");
    const database = new DatabaseSync(file, { readOnly: true });
    try {
      return read(database);
    } finally {
      database.close();
    }
  }

  /** 共享过滤要求 query 与 allowedWorkspaces 存在；调用方没给时补默认，避免形态不全就崩。 */
  function listQuery(input: Partial<ListInput>): ListInput {
    return {
      limit: 50, offset: 0,
      ...input,
      query: typeof input.query === "string" ? input.query : "",
      allowedWorkspaces: Array.isArray(input.allowedWorkspaces) ? input.allowedWorkspaces : [],
    };
  }

  function readThread(threadId: string, invocation?: AgentAdapterInvocation) {
    return withDatabase(database => {
      const row = database.prepare(`select id, title, directory, parent_id, time_created, time_updated, time_archived
        from session where id = ?`).get(threadId) as SqlRow | undefined;
      if (!row) throw new Error(`OpenCode 找不到会话 ${threadId}。`);
      return threadSummary(row);
    }, invocation);
  }

  async function send(input: SendInput, invocation?: AgentAdapterInvocation, authorize?: () => void | Promise<void>) {
    const { threadId, prompt, cwd, imagePaths, model, reasoningEffort } = input;
    let started = false;
    let reserved = false;
    try {
      lifetime?.throwIfAborted();
      invocation?.signal?.throwIfAborted();
      if (assertSafeSessionId(threadId) !== threadId || !prompt.trim()) throw new Error("请指定原 OpenCode 会话和消息。");
      if (reasoningEffort !== undefined) throw new Error("OpenCode 使用原会话的推理设置。");
      if (active.has(threadId)) throw new Error("OpenCode 正在处理这个会话的消息，请在本轮结束后继续。");
      active.add(threadId);
      reserved = true;
      await authorize?.();
      const thread = readThread(threadId, invocation);
      const directory = thread.cwd;
      if (thread.readOnly || !directory || !path.isAbsolute(directory)) throw new Error("请选择有工作目录的未归档 OpenCode 主会话。");
      if (cwd && normalizePathForComparison(cwd) !== normalizePathForComparison(directory)) {
        throw new Error("工作目录与 OpenCode 原会话不一致。");
      }
      const bin = resolveOpencodeBin();
      if (readOnly()) throw new Error("Manager is read-only.");
      lifetime?.throwIfAborted();
      invocation?.signal?.throwIfAborted();
      started = true;
      const { parsed, failure } = await runOpencodeTurn({
        bin, directory, sessionId: threadId, message: prompt, model, files: imagePaths
      }, runner);
      if (failure) throw failure;
      return { threadId, action: "started" as const, openedThread: false, transport: "process" as const,
        acceptedBy: "opencode_cli", ...(parsed.finishedMessageId ? { nativeReceiptId: parsed.finishedMessageId } : {}) };
    } catch (error) {
      if (!started || (error instanceof OpencodeCliError && error.code === "OPENCODE_CLI_MISSING" && !error.details)) {
        throw new EndpointDeliveryNotSentError(error);
      }
      throw Object.assign(new Error("OpenCode 未确认本次投递，请先核对原会话的消息记录。", { cause: error }),
        { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: threadId });
    } finally {
      if (reserved) active.delete(threadId);
    }
  }

  return {
    "threads.list": (input: Partial<ListInput>, invocation?: AgentAdapterInvocation) =>
      !existsSync(file) ? [] : filterNativeAgentThreads(withDatabase(database => readSessionRows(database, true)
        .map(row => threadSummary(row)), invocation), listQuery(input)),

    "threads.members": (input: Partial<ListInput> & { parentThreadId: string }, invocation?: AgentAdapterInvocation) =>
      withDatabase(database => {
        const parent = database.prepare("select id, directory from session where id = ?").get(input.parentThreadId) as SqlRow | undefined;
        const parentCwd = parent ? text(parent.directory) : undefined;
        const rows = database.prepare(`select id, title, directory, parent_id, time_created, time_updated, time_archived
          from session where parent_id = ? order by time_updated desc`).all(input.parentThreadId) as SqlRow[];
        return filterNativeAgentThreads(rows.map(row => threadSummary(row, parentCwd)), listQuery(input));
      }, invocation),

    "threads.read": ({ threadId }: { threadId: string }, invocation?: AgentAdapterInvocation) => readThread(threadId, invocation),

    "threads.history": ({ sessionId, cursor, limit }: { sessionId: string; cursor?: string; limit?: number },
      invocation?: AgentAdapterInvocation) =>
      withDatabase(database => pageNativeAgentThreadMessages(
        sessionId, "opencode-native-session", readMessageEntries(database, sessionId), { cursor, limit }
      ), invocation),

    "threads.send": send,
    async "endpoint.execute"(_payload: unknown, invocation?: AgentAdapterInvocation) {
      const args = invocation?.nativeArgs as [NativeOwnerDelivery, unknown, () => void | Promise<void>] | undefined;
      if (!args || typeof args[2] !== "function") throw new EndpointDeliveryNotSentError("缺少 OpenCode 的原始投递授权。");
      const [delivery, , authorize] = args;
      const { cwd, model, reasoningEffort, localImages } = delivery.executionOptions;
      return send({ threadId: delivery.target.sessionId, prompt: delivery.prompt, cwd, model, reasoningEffort,
        imagePaths: localImages?.map(image => image.path) }, invocation, authorize);
    },
  };
}

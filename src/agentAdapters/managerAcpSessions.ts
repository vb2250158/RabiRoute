import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { EndpointDeliveryNotSentError } from "../agentRequests/deliveryFailure.js";
import type { NativeOwnerDelivery } from "../agentRequests/nativeOwnerDelivery.js";
import type { AgentThreadSummary } from "../agentThreads.js";
import { stopChildProcessTree } from "../runtime/windowsProcessTree.js";
import { normalizeComparablePath } from "./managerScanShared.js";
import { pageNativeAgentThreadMessages, type AgentNativeOperation, type NativeThreadMessageEntry } from "./managerNativeOperations.js";

type AcpCapabilities = { loadSession?: boolean; sessionCapabilities?: { list?: object; resume?: object } };
type Session = { sessionId: string; cwd: string; title?: string; updatedAt?: string };
type AcpUpdate = { sessionUpdate?: string; messageId?: string; content?: { type?: string; text?: string } };
type AcpFrame = { id?: number | string; method?: string; result?: unknown;
  params?: { sessionId?: string; update?: AcpUpdate }; error?: { code?: number } };
type AcpConnection = { capabilities: AcpCapabilities; request<T>(method: string, params: object): Promise<T> };
type AcpOwner = {
  label: string;
  source: string;
  launch(): { executable: string; args: readonly string[] };
  readTimeoutMs?: number;
  sendTimeoutMs?: number;
  shutdownGraceMs?: number;
};

function launchAcp({ executable, args }: ReturnType<AcpOwner["launch"]>): ChildProcessWithoutNullStreams {
  const options = { cwd: os.homedir(), windowsHide: true, stdio: "pipe" as const };
  if (process.platform !== "win32" || !/\.(cmd|bat)$/i.test(executable)) return spawn(executable, args, options);
  // Fixed provider arguments only. Prompts and session parameters stay in JSON-RPC stdin.
  if (!args.every(arg => /^[\w=-]+$/.test(arg)) || /["%\r\n]/.test(executable)) {
    throw new Error("ACP command shim requires a native executable or fixed launcher arguments.");
  }
  return spawn(process.env.ComSpec || "cmd.exe", ["/d", "/v:off", "/s", "/c", `""${executable}" ${args.join(" ")}"`],
    { ...options, windowsVerbatimArguments: true });
}

async function withAcp<T>(owner: AcpOwner, signal: AbortSignal, work: (connection: AcpConnection) => Promise<T>,
  onUpdate?: (sessionId: string, update: AcpUpdate) => void): Promise<T> {
  signal.throwIfAborted();
  const child = launchAcp(owner.launch());
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let failure: Error | undefined;
  let nextId = 0;
  function fail(error: Error) {
    failure ??= error;
    for (const item of pending.values()) item.reject(failure);
    pending.clear();
  }
  function write(message: object) { child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`); }
  function request<T>(method: string, params: object): Promise<T> {
    signal.throwIfAborted();
    if (failure) throw failure;
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve: value => resolve(value as T), reject });
      write({ id, method, params });
    });
  }
  const abort = () => fail(new Error(`${owner.label} 的 ACP 请求已取消或超时。`));
  signal.addEventListener("abort", abort, { once: true });
  child.on("error", (error: NodeJS.ErrnoException) => fail(new Error(error.code === "ENOENT"
    ? `未找到 ${owner.label} CLI，请安装支持 ACP 的版本。` : `${owner.label} CLI 启动失败（${error.code ?? "UNKNOWN"}）。`)));
  child.stdin.on("error", () => fail(new Error(`${owner.label} 的 ACP 输入已断开。`)));
  const closed = new Promise<void>(resolve => child.once("close", () => {
    fail(new Error(`${owner.label} 的 ACP 进程已退出。`));
    resolve();
  }));
  lines.on("line", line => {
    if (!line.trim() || failure) return;
    let frame: AcpFrame;
    try { frame = JSON.parse(line); } catch { fail(new Error(`${owner.label} 返回了无效的 ACP 数据。`)); return; }
    if (!frame || typeof frame !== "object") return;
    if (frame.method) {
      const { sessionId, update } = frame.params ?? {};
      if (frame.id !== undefined) {
        // ACP leaves stored tool policy with its owner. A decision needing an interactive user cannot be made here.
        write(frame.method === "session/request_permission"
          ? { id: frame.id, result: { outcome: { outcome: "cancelled" } } }
          : { id: frame.id, error: { code: -32601, message: "Unsupported ACP client method" } });
      } else if (frame.method === "session/update" && typeof sessionId === "string" && update) {
        onUpdate?.(sessionId, update);
      }
      return;
    }
    if (typeof frame.id !== "number") return;
    const current = pending.get(frame.id);
    pending.delete(frame.id);
    if (!current) return;
    if (frame.error) {
      current.reject(new Error(frame.error.code === -32000
        ? `${owner.label} 需要登录，请在原 CLI 登录后刷新。`
        : `${owner.label} 拒绝了 ACP 请求（${frame.error.code ?? "UNKNOWN"}）。`));
    } else current.resolve(frame.result);
  });
  const startup = setTimeout(() => fail(new Error(`${owner.label} 的 ACP 握手超时。`)), 15_000);
  try {
    const init = await request<{ protocolVersion?: number; agentCapabilities?: AcpCapabilities }>("initialize", {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "RabiRoute", version: "1.0.0" }
    });
    clearTimeout(startup);
    if (init?.protocolVersion !== 1) throw new Error(`${owner.label} 当前版本没有协商 ACP v1。`);
    return await work({ capabilities: init.agentCapabilities ?? {}, request });
  } finally {
    clearTimeout(startup);
    signal.removeEventListener("abort", abort);
    lines.close();
    child.stdin.end();
    const terminate = setTimeout(() => void stopChildProcessTree(child).catch(() => child.kill()), owner.shutdownGraceMs ?? 1_000);
    await closed;
    clearTimeout(terminate);
  }
}

function sessionSummary(value: Session): AgentThreadSummary {
  return { id: value.sessionId, title: value.title || value.sessionId, cwd: value.cwd, updatedAt: value.updatedAt };
}

async function findSessions(connection: AcpConnection, owner: AcpOwner, count: number, accepts: (session: Session) => boolean) {
  if (!connection.capabilities.sessionCapabilities?.list) throw new Error(`${owner.label} 当前版本未发布 ACP 会话列表。`);
  const rows = new Map<string, Session>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await connection.request<{ sessions?: Session[]; nextCursor?: string }>("session/list", { cursor });
    if (!Array.isArray(page?.sessions)) throw new Error(`${owner.label} 未返回有效的会话列表。`);
    for (const row of page.sessions) {
      if (typeof row?.sessionId === "string" && row.sessionId && typeof row.cwd === "string" && path.isAbsolute(row.cwd) && accepts(row)) {
        rows.set(row.sessionId, row);
      }
    }
    cursor = page.nextCursor || undefined;
    if (cursor && seen.has(cursor)) throw new Error(`${owner.label} 返回了重复的会话游标。`);
    if (cursor) seen.add(cursor);
  } while (cursor && rows.size < count);
  return [...rows.values()].slice(0, count);
}

function collectHistory(sessionId: string, source: string, cursor: string | undefined, limit: number | undefined) {
  const size = Number.isFinite(limit) ? Math.max(1, Math.min(200, Math.trunc(limit!))) : 50;
  // Validate and decode the same scoped cursor used by the history response below.
  pageNativeAgentThreadMessages(sessionId, source, [], { cursor, limit: size });
  const before = cursor ? JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))[2] as number : Infinity;
  const entries: NativeThreadMessageEntry[] = [];
  let sequence = 0;
  let previous: NativeThreadMessageEntry | undefined;
  return {
    update(update: AcpUpdate) {
      const role = update.sessionUpdate === "user_message_chunk" ? "user" : update.sessionUpdate === "agent_message_chunk" ? "assistant" : undefined;
      if (!role || update.content?.type !== "text" || typeof update.content.text !== "string" || !update.content.text) {
        if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") previous = undefined;
        return;
      }
      if (previous && previous.record.role === role && previous.record.id === update.messageId) {
        previous.record.content += update.content.text;
        return;
      }
      sequence++;
      if (sequence >= before) { previous = undefined; return; }
      previous = { sequence, record: { type: "message", role, content: update.content.text, id: update.messageId } };
      entries.push(previous);
      if (entries.length > size + 1) entries.shift();
    },
    result: () => pageNativeAgentThreadMessages(sessionId, source, entries, { cursor, limit: size })
  };
}

export function createAcpSessionOperations(owner: AcpOwner, lifecycle: AbortSignal): Record<string, AgentNativeOperation> {
  const signalFor = (request: AbortSignal | undefined, sending = false) => AbortSignal.any([lifecycle,
    AbortSignal.timeout(sending ? owner.sendTimeoutMs ?? 300_000 : owner.readTimeoutMs ?? 25_000), ...(request ? [request] : [])]);
  async function read(connection: AcpConnection, id: string): Promise<AgentThreadSummary> {
    const match = (await findSessions(connection, owner, 1, row => row.sessionId === id)).map(sessionSummary)[0];
    if (!match || match.id !== id) throw Object.assign(new Error(`${owner.label} 找不到这个原会话。`), { code: "AGENT_SESSION_NOT_FOUND", statusCode: 404 });
    return match;
  }
  async function load(connection: AcpConnection, session: AgentThreadSummary, cwd: string | undefined, light = false) {
    if (!session.cwd || !path.isAbsolute(session.cwd) || !(await stat(session.cwd).catch(() => undefined))?.isDirectory()) {
      throw new Error(`${owner.label} 原会话的工作目录在本机不可用。`);
    }
    if (cwd && normalizeComparablePath(cwd) !== normalizeComparablePath(session.cwd)) throw new Error(`${owner.label} 原会话与指定工作目录不一致。`);
    if (session.archived) throw new Error(`${owner.label} 的原会话已归档。`);
    const method = light && connection.capabilities.sessionCapabilities?.resume ? "session/resume" : "session/load";
    if (method === "session/load" && !connection.capabilities.loadSession) throw new Error(`${owner.label} 当前版本未发布 ACP 会话读取。`);
    const response = await connection.request<{ sessionId?: string }>(method, { sessionId: session.id, cwd: session.cwd, mcpServers: [] });
    if (response?.sessionId !== undefined && response.sessionId !== session.id) throw new Error(`${owner.label} 返回的会话与原目标不一致。`);
  }
  async function send(input: { threadId: string; prompt: string; cwd?: string; imagePaths?: string[] }, signal?: AbortSignal,
    authorize?: () => void | Promise<void>) {
    let submitted = false;
    const operationSignal = signalFor(signal, true);
    try {
      if (input.imagePaths?.length) throw new Error(`${owner.label} 的此入口支持文本消息。`);
      return await withAcp(owner, operationSignal, async connection => {
        const session = await read(connection, input.threadId);
        await load(connection, session, input.cwd, true);
        await authorize?.();
        operationSignal.throwIfAborted();
        submitted = true;
        const response = await connection.request<{ stopReason?: string; sessionId?: string }>("session/prompt", {
          sessionId: session.id, prompt: [{ type: "text", text: input.prompt }]
        });
        if (response?.sessionId && response.sessionId !== session.id || !["end_turn", "max_tokens", "max_turn_requests", "refusal"].includes(response?.stopReason ?? "")) {
          throw new Error(`${owner.label} 未返回原会话的正式完成回执。`);
        }
        return { threadId: session.id, action: "started" as const, transport: "acp" as const, openedThread: false, acceptedBy: `${owner.source}_acp_session` };
      });
    } catch (error) {
      if (!submitted) throw new EndpointDeliveryNotSentError(error);
      throw Object.assign(new Error(`${owner.label} 投递待确认，请核对原会话 ${input.threadId}。${error instanceof Error ? ` ${error.message}` : ""}`, { cause: error }),
        { code: "AGENT_DELIVERY_UNCONFIRMED" });
    }
  }
  return {
    async "threads.list"({ query, offset, limit, allowedWorkspaces }, invocation) {
      const text = query.trim().toLowerCase();
      const workspaces = new Set<string>(allowedWorkspaces.map(normalizeComparablePath));
      return withAcp(owner, signalFor(invocation?.signal), async connection => {
        const rows = await findSessions(connection, owner, offset + limit, row =>
          (!workspaces.size || workspaces.has(normalizeComparablePath(row.cwd))) &&
          (!text || [row.sessionId, row.cwd, row.title].some(value => typeof value === "string" && value.toLowerCase().includes(text))));
        return rows.slice(offset).map(sessionSummary);
      });
    },
    "threads.read": ({ threadId }, invocation) => withAcp(owner, signalFor(invocation?.signal), connection => read(connection, threadId)),
    "threads.history": ({ sessionId, cursor, limit }, invocation) => {
      const history = collectHistory(sessionId, owner.source, cursor, limit);
      let loading = false;
      return withAcp(owner, signalFor(invocation?.signal), async connection => {
        const session = await read(connection, sessionId);
        loading = true;
        await load(connection, session, undefined);
        return history.result();
      }, (id, update) => { if (loading && id === sessionId) history.update(update); });
    },
    "threads.send": (input, invocation) => send(input, invocation?.signal, invocation?.assertCurrent),
    "endpoint.execute"(_payload, invocation) {
      const args = invocation?.nativeArgs as [NativeOwnerDelivery, unknown, () => void | Promise<void>] | undefined;
      if (!args) throw new Error(`${owner.label} 缺少原会话投递上下文。`);
      const [delivery, , authorize] = args;
      const { cwd, localImages } = delivery.executionOptions;
      return send({ threadId: delivery.target.sessionId, prompt: delivery.prompt, cwd,
        imagePaths: localImages?.map(image => image.path) }, invocation?.signal, authorize);
    }
  };
}

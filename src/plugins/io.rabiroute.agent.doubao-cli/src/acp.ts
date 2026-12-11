import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

export const adapterType = "doubaoCli";
export const cliDocs = "https://www.npmjs.com/package/@bytedance/doubao-cli";

export function cliExecutable(env = process.env): string {
  if (process.platform === "win32" && env.LOCALAPPDATA) {
    const installed = path.join(env.LOCALAPPDATA, "doubao_cli", "app", "current", "doubao.exe");
    return existsSync(installed) ? installed : "doubao.exe";
  }
  return "doubao";
}

type Capabilities = { loadSession?: boolean; sessionCapabilities?: { list?: object } };
type InitializeResult = { protocolVersion?: number; agentCapabilities?: Capabilities };
type Session = { sessionId: string; title?: string; cwd?: string; updatedAt?: string };
type RpcMessage = {
  id?: number | string;
  method?: string;
  result?: unknown;
  error?: { code?: number; message?: string };
  params?: {
    sessionId?: string;
    update?: { sessionUpdate?: string; messageId?: string; content?: { type?: string; text?: string } };
  };
};
type Connection = {
  capabilities: Capabilities;
  request<T>(method: string, params: object): Promise<T>;
};

export class DoubaoAuthRequired extends Error {
  constructor() {
    super("请在运行 RabiRoute 的电脑上执行 doubao login，登录后刷新会话列表。");
  }
}

export type AcpOptions = {
  cwd?: string;
  signal?: AbortSignal;
  executable?: string;
  executableArgs?: readonly string[];
  onReady?(): void;
  onUpdate?(message: RpcMessage): void;
  onPermissionRequest?(): void;
  beforePrompt?(): void | Promise<void>;
};

async function withAcp<T>(options: AcpOptions, run: (connection: Connection) => Promise<T>): Promise<T> {
  const timeout = AbortSignal.timeout(300_000);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  signal.throwIfAborted();
  const child = spawn(options.executable ?? cliExecutable(), [...options.executableArgs ?? [], "acp", "serve"], {
    cwd: options.cwd ?? os.homedir(),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true
  });
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout });
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let failure: Error | undefined;
  let sequence = 0;

  function fail(error: Error): void {
    failure ??= error;
    for (const request of pending.values()) request.reject(failure);
    pending.clear();
  }

  function write(message: object): void {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }

  function request<Result>(method: string, params: object): Promise<Result> {
    signal.throwIfAborted();
    if (failure) return Promise.reject(failure);
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve: value => resolve(value as Result), reject });
      write({ id, method, params });
    });
  }

  const abort = () => fail(new Error("豆包 CLI 的连接已取消或超时。"));
  signal.addEventListener("abort", abort, { once: true });
  child.on("error", (error: NodeJS.ErrnoException) => fail(new Error(
    error.code === "ENOENT" ? "未找到豆包 CLI。请安装官方 @bytedance/doubao-cli。" : "豆包 CLI 无法启动。"
  )));
  child.stdin.on("error", () => fail(new Error("豆包 CLI 已断开连接。")));
  const closed = new Promise<void>(resolve => child.once("close", () => {
    fail(new Error("豆包 CLI 已退出。请运行 doubao acp --help 检查当前版本。"));
    resolve();
  }));
  lines.on("line", line => {
    let message: RpcMessage;
    try {
      message = JSON.parse(line) as RpcMessage;
    } catch {
      fail(new Error("豆包 CLI 返回了无法解析的 ACP 数据。"));
      return;
    }
    if (!message || typeof message !== "object" || failure) return;
    if (message.method) {
      if (message.id != null) {
        if (message.method === "session/request_permission") options.onPermissionRequest?.();
        const response = message.method === "session/request_permission"
          ? { result: { outcome: { outcome: "cancelled" } } }
          : { error: { code: -32601, message: "Unsupported client method" } };
        write({ id: message.id, ...response });
      } else {
        options.onUpdate?.(message);
      }
      return;
    }
    if (typeof message.id !== "number") return;
    const current = pending.get(message.id);
    pending.delete(message.id);
    if (!current) return;
    if (!message.error) {
      current.resolve(message.result);
      return;
    }
    const { code, message: detail = "" } = message.error;
    current.reject(code === -32000 && /not logged in|login|authenticate|登录/i.test(detail)
      ? new DoubaoAuthRequired()
      : new Error(`豆包 CLI 拒绝了该操作（ACP ${code ?? "error"}）。`));
  });

  const startup = setTimeout(() => fail(new Error("豆包 CLI 的 ACP 握手超时。")), 15_000);
  try {
    const init = await request<InitializeResult>("initialize", {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "RabiRoute", version: "1.0.0" }
    });
    clearTimeout(startup);
    if (init?.protocolVersion !== 1) throw new Error("当前豆包 CLI 不支持 ACP v1。");
    options.onReady?.();
    return await run({ capabilities: init.agentCapabilities ?? {}, request });
  } finally {
    clearTimeout(startup);
    signal.removeEventListener("abort", abort);
    lines.close();
    child.stdin.end();
    const terminate = setTimeout(() => {
      child.kill();
      child.stdout.destroy();
      child.stderr.destroy();
    }, 500);
    await closed;
    clearTimeout(terminate);
  }
}

export async function listDoubaoSessions(options: AcpOptions = {}, limit = 100, accepts: (session: Session) => boolean = () => true) {
  return withAcp(options, async ({ capabilities, request }) => {
    if (!capabilities.sessionCapabilities?.list) throw new Error("当前豆包 CLI 未提供会话列表。");
    const sessions = new Map<string, Session>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await request<{ sessions?: Session[]; nextCursor?: string }>("session/list", { cursor });
      if (!Array.isArray(page?.sessions)) throw new Error("豆包 CLI 未返回有效的会话列表。");
      for (const session of page.sessions) {
        if (typeof session?.sessionId === "string" && session.sessionId.trim() && accepts(session)) sessions.set(session.sessionId, session);
      }
      cursor = page.nextCursor;
      if (cursor && cursors.has(cursor)) throw new Error("豆包 CLI 重复返回了同一个会话分页游标。");
      if (cursor) cursors.add(cursor);
    } while (cursor && sessions.size < limit && cursors.size < 10);
    return { sessions: [...sessions.values()].slice(0, limit), truncated: Boolean(cursor) || sessions.size > limit };
  });
}

async function loadDoubaoSession(connection: Connection, cwd: string, sessionId: string): Promise<void> {
  if (!connection.capabilities.loadSession) throw new Error("当前豆包 CLI 不支持加载已绑定会话。");
  await connection.request("session/load", { cwd, sessionId, mcpServers: [] });
}

export async function readDoubaoHistory(options: AcpOptions & { cwd: string; sessionId: string; limit: number; cursor?: string }) {
  const { cwd, sessionId, limit, cursor } = options;
  const before = cursor === undefined ? Infinity : Number(cursor);
  if (before !== Infinity && (!Number.isSafeInteger(before) || before < 1)) throw new Error("豆包会话历史游标无效。");
  if (cursor !== undefined && !/^\d+$/.test(cursor)) throw new Error("豆包会话历史游标无效。");
  type Entry = { sequence: number; record: { type: "message"; role: "user" | "assistant"; content: string } };
  const entries: Entry[] = [];
  let sequence = 0;
  let previous: { role: Entry["record"]["role"]; messageId?: string } | undefined;
  await withAcp({ ...options, onUpdate(message) {
    const update = message.method === "session/update" && message.params?.sessionId === sessionId ? message.params.update : undefined;
    if (!update || update.content?.type !== "text" || typeof update.content.text !== "string" || !update.content.text) return;
    const role = update.sessionUpdate === "user_message_chunk" ? "user" : update.sessionUpdate === "agent_message_chunk" ? "assistant" : undefined;
    if (!role) return;
    const messageId = typeof update.messageId === "string" && update.messageId ? update.messageId : undefined;
    if (previous?.role === role && previous.messageId === messageId) {
      if (sequence < before) entries[entries.length - 1].record.content += update.content.text;
      return;
    }
    previous = { role, messageId };
    if (++sequence >= before) return;
    entries.push({ sequence, record: { type: "message", role, content: update.content.text } });
    if (entries.length > limit) entries.shift();
  } }, connection => loadDoubaoSession(connection, cwd, sessionId));
  const first = entries[0]?.sequence ?? 1;
  return { sessionId, source: "doubao-acp-history", direction: "older" as const,
    entries, nextCursor: first > 1 ? String(first) : null };
}

export async function sendDoubaoTurn(options: AcpOptions & { cwd: string; sessionId: string; prompt: string }) {
  const { cwd, sessionId, prompt } = options;
  if (!path.isAbsolute(cwd) || !sessionId.trim() || !prompt.trim()) {
    throw new Error("请绑定完整的豆包会话 ID、选择本机工作目录并填写消息。");
  }
  const chunks: string[] = [];
  let permissionRequested = false;
  let prompting = false;
  return withAcp({ ...options, onPermissionRequest() { if (prompting) permissionRequested = true; }, onUpdate(message) {
    const update = message.params?.update;
    if (prompting && message.method === "session/update" && message.params?.sessionId === sessionId
      && update?.sessionUpdate === "agent_message_chunk" && update.content?.type === "text"
      && typeof update.content.text === "string") chunks.push(update.content.text);
  } }, async connection => {
    await loadDoubaoSession(connection, cwd, sessionId);
    await options.beforePrompt?.();
    options.signal?.throwIfAborted();
    prompting = true;
    let stopReason: string | undefined;
    try {
      const result = await connection.request<{ stopReason?: string }>("session/prompt", { sessionId, prompt: [{ type: "text", text: prompt }] });
      stopReason = result?.stopReason;
      if (!stopReason) throw new Error("豆包 CLI 未返回本轮状态。");
    } catch (error) {
      if (error instanceof DoubaoAuthRequired) throw error;
      throw Object.assign(new Error("豆包投递结果待确认，请先查看所绑定会话再重试。"), {
        code: "AGENT_DELIVERY_UNCONFIRMED", sessionId, cause: error
      });
    }
    if (stopReason !== "end_turn" || permissionRequested) throw new Error("豆包未完成本轮，请在原会话查看状态。");
    return { sessionId, text: chunks.join("") };
  });
}

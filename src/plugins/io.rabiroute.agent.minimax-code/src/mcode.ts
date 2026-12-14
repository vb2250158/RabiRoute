import { spawn } from "node:child_process";
import { statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import type { NativeThreadMessageEntry } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";

export function miniMaxSkillsDirectory(env = process.env, home = os.homedir()) {
  const dataDir = env.MINIMAX_DATA_DIR?.trim() || env.MAVIS_DATA_DIR?.trim() || path.join(home, ".minimax");
  return path.resolve(dataDir, "skills");
}

export const agentType = "minimaxCode";
export const label = "MiniMax Code";
export const installUrl = "https://github.com/MiniMax-AI/minimax-code/blob/main/docs/installation.md";
export type Launch = { command: string; args: string[]; path: string };

/**
 * The owner refused the message because the session already runs a turn.
 * The runtime rejected it before any prompt frame was created, so nothing was sent.
 */
export class McodeTargetBusyError extends Error {
  readonly code = "AGENT_DELIVERY_TARGET_BUSY";
  readonly sessionId: string;
  constructor(sessionId: string, message: string) {
    super(message);
    this.name = "McodeTargetBusyError";
    this.sessionId = sessionId;
  }
}

function loginRequired() {
  return Object.assign(new Error("MiniMax Code 需要登录。请运行 mcode login，登录后刷新会话。"),
    { code: "MINIMAX_CODE_LOGIN_REQUIRED" });
}

function isFile(file: string): boolean {
  try { const info = statSync(file); return info.isFile() && info.size > 0; } catch { return false; }
}

/** Desktop installation is evidence of presence only. ACP and exec require the CLI. */
export function findMiniMaxDesktop(env = process.env, platform = process.platform, home = os.homedir()) {
  const roots = platform === "win32"
    ? [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs"), env.ProgramFiles]
    : platform === "darwin" ? ["/Applications", path.join(home, "Applications")] : [];
  const relative = platform === "win32" ? "MiniMax Code/MiniMax Code.exe" : "MiniMax Code.app/Contents/MacOS/MiniMax Code";
  for (const root of roots) {
    if (!root || !path.isAbsolute(root) || /^[\\/]{2}/.test(root)) continue;
    const file = path.join(root, relative);
    if (isFile(file)) return file;
  }
}

export function findMcode(env = process.env): Launch | undefined {
  const configured = env.RABI_MINIMAX_CODE_BIN?.trim();
  const npmEntry = path.join("node_modules", "@minimax-ai", "code", "cli.js");
  const pathEntries = (env.PATH ?? env.Path ?? "").split(path.delimiter)
    .map(folder => folder.trim().replace(/^"|"$/g, "")).filter(path.isAbsolute);
  const nodeName = process.platform === "win32" ? "node.exe" : "node";
  const nodeCandidates = [
    env.RABI_MINIMAX_CODE_NODE?.trim(),
    ...pathEntries.map(folder => path.join(folder, nodeName)),
    env.ProgramFiles && path.join(env.ProgramFiles, "nodejs", nodeName)
  ];
  const [major, minor] = process.versions.node.split(".").map(Number);
  const compatibleRuntime = (major === 22 && minor >= 19) || (major >= 24 && major < 27);
  const node = nodeCandidates.find(file => file && path.isAbsolute(file) && isFile(file))
    ?? (compatibleRuntime ? process.execPath : undefined);
  const roots = [
    ...pathEntries,
    ...(env.APPDATA ? [path.join(env.APPDATA, "npm")] : []),
    path.join(os.homedir(), ".minimax-code"), path.join(os.homedir(), ".local", "bin"),
    ...(env.LOCALAPPDATA ? [path.join(env.LOCALAPPDATA, "RabiRoute", "tools", "minimax-code")] : [])
  ];
  const candidates = configured ? [configured] : roots.flatMap(folder => [
    path.join(folder, npmEntry),
    path.join(folder, process.platform === "win32" ? "mcode.exe" : "mcode")
  ]);
  for (const file of candidates) {
    if (!path.isAbsolute(file) || !isFile(file)) continue;
    const ext = path.extname(file).toLowerCase();
    // Invoke the official npm entry directly. No shell receives a task or a session ID.
    if (ext === ".js" || ext === ".mjs") {
      if (node) return { command: node, args: [file], path: file };
      continue;
    }
    if (ext === ".cmd" || ext === ".bat") {
      const entry = path.join(path.dirname(file), npmEntry);
      if (node && isFile(entry)) return { command: node, args: [entry], path: entry };
      continue;
    }
    if (process.platform !== "win32" || ext === ".exe") return { command: file, args: [], path: file };
  }
  return undefined;
}

function launchMcode(launch: Launch, cwd: string, args: string[], env?: NodeJS.ProcessEnv) {
  const child = spawn(launch.command, [...launch.args, ...args], { cwd, env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  if (process.platform === "win32" && child.pid) {
    try {
      const normal = os.constants.priority.PRIORITY_NORMAL;
      // The catalog worker runs below normal. Its CLI child needs normal priority to initialize reliably.
      if (os.getPriority(child.pid) > normal) os.setPriority(child.pid, normal);
    } catch { /* The child can exit before its priority is queried. */ }
  }
  return child;
}

async function stop(child: ReturnType<typeof launchMcode>): Promise<void> {
  try { await stopChildProcessTree(child); } catch { child.kill("SIGTERM"); }
}

export type NativeSession = { sessionId: string; cwd: string; title?: string; updatedAt?: string };

type Init = {
  protocolVersion?: number;
  agentInfo?: { version?: string };
  agentCapabilities?: { loadSession?: boolean; sessionCapabilities?: { list?: object } };
};
type Notification = {
  method?: string;
  params?: { sessionId?: string; update?: {
    sessionUpdate?: string; messageId?: string; content?: { type?: string; text?: string };
  } };
};
type Request = <T>(method: string, params: object) => Promise<T>;

async function withMcodeAcp<T>(
  launch: Launch, callerSignal: AbortSignal | undefined, cwd: string,
  read: (init: Init, request: Request) => Promise<T>, onNotification?: (message: Notification) => void
): Promise<T> {
  const timeout = AbortSignal.timeout(75_000);
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout;
  signal.throwIfAborted();
  const child = launchMcode(launch, cwd, ["acp"], { ...process.env, MCODE_OFFLINE: "1" });
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout });
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  let sequence = 0;
  let disconnected: Error | undefined;
  let pending: { id: number; resolve(result: unknown): void; reject(error: Error): void } | undefined;
  const fail = (error: Error) => { disconnected ??= error; pending?.reject(disconnected); pending = undefined; };
  const abort = () => fail(new Error("MiniMax Code 未及时返回会话数据。请刷新会话。"));
  signal.addEventListener("abort", abort, { once: true });
  child.once("error", () => fail(new Error("MiniMax Code 无法启动。请检查 Node.js 和 mcode 的安装。")));
  child.stdin.on("error", () => fail(new Error("MiniMax Code 会话接口无法接收请求。")));
  child.once("close", () => fail(new Error("MiniMax Code 提前关闭了会话接口。")));
  const write = (value: object) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n");
  lines.on("line", line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message?.method) {
      if (message.id !== undefined) write({ id: message.id, error: { code: -32601, message: "Unsupported read-only client method" } });
      else onNotification?.(message);
      return;
    }
    if (!pending || message?.id !== pending.id) return;
    const current = pending;
    pending = undefined;
    if (message.error) current.reject(message.error.code === -32000 && /authentication required/i.test(message.error.message ?? "")
      ? loginRequired() : new Error("MiniMax Code 拒绝读取会话。请检查原会话和登录状态。"));
    else current.resolve(message.result);
  });
  function request<Result>(method: string, params: object): Promise<Result> {
    signal.throwIfAborted();
    if (disconnected) return Promise.reject(disconnected);
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      pending = { id, resolve: result => resolve(result as Result), reject };
      write({ id, method, params });
    });
  }
  try {
    const init = await request<Init>("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "RabiRoute", version: "1.0.0" } });
    if (init?.protocolVersion !== 1) throw new Error("MiniMax Code 未使用 ACP 1。请更新官方 mcode。");
    return await read(init, request);
  } finally {
    signal.removeEventListener("abort", abort);
    lines.close();
    child.stdin.end();
    await Promise.race([closed, delay(750, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) {
      await Promise.race([stop(child), delay(2000, undefined, { ref: false })]);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    }
    child.stdout.destroy();
    child.stderr.destroy();
    child.stdin.destroy();
  }
}

export async function listMcodeSessions(launch: Launch, signal?: AbortSignal, allPages = false): Promise<{
  version?: string; sessions: NativeSession[]; hasMore: boolean;
}> {
  return withMcodeAcp(launch, signal, os.homedir(), async (init, request) => {
    if (!init.agentCapabilities?.sessionCapabilities?.list) throw new Error("此 MiniMax Code 版本未提供会话列表。请更新官方 mcode。");
    const sessions = new Map<string, NativeSession>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await request<{ sessions?: NativeSession[]; nextCursor?: string }>("session/list", cursor ? { cursor } : {});
      if (!Array.isArray(page?.sessions)) throw new Error("MiniMax Code 返回了无法识别的会话列表。");
      for (const row of page.sessions) {
        if (typeof row?.sessionId === "string" && row.sessionId && typeof row.cwd === "string" && path.isAbsolute(row.cwd)) {
          sessions.set(row.sessionId, row);
        }
      }
      cursor = typeof page.nextCursor === "string" ? page.nextCursor : undefined;
      if (cursor && cursors.has(cursor)) throw new Error("MiniMax Code 重复返回相同的会话列表游标。");
      if (cursor) cursors.add(cursor);
    } while (allPages && cursor);
    return { version: init.agentInfo?.version, sessions: [...sessions.values()], hasMore: Boolean(cursor) };
  });
}

export async function readMcodeHistory(
  launch: Launch, session: Pick<NativeSession, "sessionId" | "cwd">, signal?: AbortSignal
): Promise<NativeThreadMessageEntry[]> {
  const { sessionId, cwd } = session;
  const entries: NativeThreadMessageEntry[] = [];
  let previousMessageId: string | undefined;
  return withMcodeAcp(launch, signal, cwd, async (init, request) => {
    if (!init.agentCapabilities?.loadSession) throw new Error("此 MiniMax Code 版本未提供会话历史。请更新官方 mcode。");
    const loaded = await request<{ sessionId?: string }>("session/load", { sessionId, cwd, mcpServers: [] });
    if (loaded?.sessionId && loaded.sessionId !== sessionId) throw new Error("MiniMax Code 返回了不同的会话。");
    return entries;
  }, message => {
    if (message.method !== "session/update" || message.params?.sessionId !== sessionId) return;
    const update = message.params.update;
    if (update?.content?.type !== "text" || typeof update.content.text !== "string" || !update.content.text) return;
    const role = update.sessionUpdate === "user_message_chunk" ? "user"
      : update.sessionUpdate === "agent_message_chunk" ? "assistant" : undefined;
    if (!role) return;
    const previous = entries.at(-1);
    if (previous?.record.role === role && previousMessageId === update.messageId) {
      previous.record.content += update.content.text;
    } else {
      entries.push({ sequence: entries.length + 1, record: { type: "message", role, content: update.content.text } });
      previousMessageId = update.messageId;
    }
  });
}

export type Turn = { workspace: string; sessionId: string; prompt: string; signal?: AbortSignal; beforeStart?(): void | Promise<void> };

export function buildExecArguments(sessionId: string, workspace: string): string[] {
  return [
    "exec", `--cwd=${workspace}`, `--session=${sessionId}`, "--permission", "smart",
    "--input", "-", "--input-format", "json", "--output-format", "json"
  ];
}

export async function runMcodeTurn(launch: Launch, turn: Turn): Promise<{ sessionId: string; turnId: string }> {
  if (!turn.sessionId.trim() || !path.isAbsolute(turn.workspace)) throw new Error("请选择 MiniMax Code 的完整会话和工作目录。");
  const signal = turn.signal ? AbortSignal.any([turn.signal, AbortSignal.timeout(600_000)]) : AbortSignal.timeout(600_000);
  signal.throwIfAborted();
  await turn.beforeStart?.();
  signal.throwIfAborted();
  const child = launchMcode(launch, turn.workspace, buildExecArguments(turn.sessionId, turn.workspace));
  let stdout = "";
  let diagnostic = "";
  let oversized = false;
  let startFailed = false;
  let ioFailed = false;
  let stopping: Promise<void> | undefined;
  const abort = () => { stopping ??= stop(child); };
  const closed = new Promise<number | null>(resolve => child.once("close", resolve));
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => { diagnostic = (diagnostic + chunk).slice(-4096); });
  child.stdout.on("data", (chunk: string) => {
    if (stdout.length + chunk.length > 4 * 1024 * 1024) { oversized = true; abort(); return; }
    stdout += chunk;
  });
  child.once("error", () => { startFailed = true; });
  child.stdin.on("error", () => { ioFailed = true; });
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  else child.stdin.end(JSON.stringify({ prompt: turn.prompt }));
  try {
    const exitCode = await closed;
    if (startFailed) throw new Error("MiniMax Code 无法启动。请检查官方 mcode 安装和会话工作目录。");
    if (exitCode !== 0 && diagnostic.includes("Sign in to MiniMax to use Agent features")) {
      throw loginRequired();
    }
    let result;
    try { result = JSON.parse(stdout); } catch { /* No native completion was returned. */ }
    if (!oversized && result?.schemaVersion === 1 && result.type === "exec.result" && result.sessionId === turn.sessionId) {
      // The owner refused the message before creating a turn, so no prompt frame crossed the boundary.
      if (result.status === "failed" && result.error?.code === "local_session_busy") {
        throw new McodeTargetBusyError(turn.sessionId, "MiniMax Code 会话正在运行，本轮结束后才能投递。");
      }
      if (typeof result.turnId === "string" && result.turnId) {
        if (result.status === "succeeded" && exitCode === 0) return { sessionId: result.sessionId, turnId: result.turnId };
        if (result.status === "blocked") throw new Error("MiniMax Code 会话正在等待操作。请在原会话处理提示。");
        if (typeof result.status === "string" && result.status !== "succeeded") {
          throw new Error("MiniMax Code 本轮未完成。请在原会话查看状态和诊断。");
        }
      }
    }
    throw Object.assign(new Error(ioFailed
      ? "MiniMax Code 提前关闭输入。请在原会话确认消息状态。"
      : "MiniMax Code 未返回可核对的结果。请先在原会话查看本轮状态。"),
    { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: turn.sessionId });
  } finally {
    signal.removeEventListener("abort", abort);
    await stopping;
  }
}

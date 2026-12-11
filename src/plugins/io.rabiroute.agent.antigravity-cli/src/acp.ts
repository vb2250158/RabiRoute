import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { acpProcessEnvironment } from "./windowsProxy.js";
import type { NativeThreadMessageEntry } from "@rabiroute/host-api/agentAdapters/managerNativeOperations";

export const cliAdapterType = "antigravityCli";
export const cliDownload = "https://antigravity.google/docs/cli/tutorial/";

export function cliExecutable(env = process.env): string {
  const executable = env.ANTIGRAVITY_ACP_EXE?.trim();
  if (executable && path.isAbsolute(executable)) return executable;
  const localCopy = env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "RabiRoute", "tools", "antigravity-cli", "agy.exe");
  if (localCopy && existsSync(localCopy)) return localCopy;
  const installed = process.platform === "win32" && env.LOCALAPPDATA
    ? path.join(env.LOCALAPPDATA, "agy", "bin", "agy.exe")
    : path.join(os.homedir(), ".local", "bin", "agy");
  return existsSync(installed) ? installed : "agy";
}

type Session = { sessionId: string; cwd: string; title?: string; updatedAt?: string };
type Init = {
  protocolVersion: number;
  authMethods?: { id: string }[];
  agentCapabilities?: { loadSession?: boolean; sessionCapabilities?: { list?: object; resume?: object } };
};
type Message = {
  id?: number | string;
  method?: string;
  params?: { sessionId?: string; update?: { sessionUpdate?: string; messageId?: string; content?: { type?: string; text?: string } } };
  result?: unknown;
  error?: { code?: number };
};

class AcpError extends Error {
  constructor(method: string, readonly rpcCode?: number) {
    super(rpcCode === -32000 ? "Antigravity CLI 需要登录。请在官方 agy 中完成登录，或配置 Gemini API Key。"
      : `Antigravity ACP ${method} failed${rpcCode === undefined ? "" : ` (${rpcCode})`}.`);
  }
}

type Connection = {
  init: Init;
  request<T>(method: string, params: object): Promise<T>;
  onMessage(handler: (message: Message) => void): void;
};

type SelectValue = { value: string };
type ConfigOption = { id: string; category?: string; currentValue?: string; options?: (SelectValue | { options: SelectValue[] })[] };
type SessionConfig = { sessionId?: string; configOptions?: ConfigOption[] };

async function selectModel(connection: Connection, sessionId: string, state: SessionConfig, modelId: string): Promise<void> {
  const model = state.configOptions?.find(option => option.category === "model");
  const models = model?.options?.flatMap(option => "options" in option ? option.options : [option]) ?? [];
  const separator = modelId.lastIndexOf("-");
  const selected = models.find(option => option.value === modelId) ?? models.find(option => option.value === modelId.slice(0, separator));
  if (!model || !selected) throw new Error("当前 Antigravity 登录没有提供所选模型。");
  async function setOption(option: ConfigOption, value: string): Promise<SessionConfig> {
    if (option.currentValue === value) return state;
    const updated = await connection.request<SessionConfig>("session/set_config_option", { sessionId, configId: option.id, value });
    if (!updated.configOptions?.some(item => item.id === option.id && item.currentValue === value)) {
      throw new Error("Antigravity CLI 未确认所选模型设置。");
    }
    return updated;
  }
  state = await setOption(model, selected.value);
  if (modelId === selected.value) return;
  const effort = state.configOptions?.find(option => option.id === "thought_level");
  const value = modelId.slice(separator + 1);
  if (!effort?.options?.flatMap(option => "options" in option ? option.options : [option]).some(option => option.value === value)) {
    throw new Error("当前模型没有提供所选推理档位。");
  }
  await setOption(effort, value);
}

export type AcpOptions = {
  cwd?: string; signal?: AbortSignal; useApiKey?: boolean; executable?: string; env?: NodeJS.ProcessEnv;
  onPermissionRequest?(): void;
};

export async function withAcp<T>(options: AcpOptions, run: (connection: Connection) => Promise<T>): Promise<T> {
  const sourceEnv = options.env ?? process.env;
  if (options.useApiKey && !sourceEnv.GEMINI_API_KEY?.trim()) {
    throw new Error("为 Rabi 自动执行配置 GEMINI_API_KEY 后再重试。Antigravity CLI 支持 Google AI Studio 签发的 Gemini API Key。");
  }
  const signal = AbortSignal.any([AbortSignal.timeout(600_000), ...(options.signal ? [options.signal] : [])]);
  signal.throwIfAborted();
  const env = options.env ?? await acpProcessEnvironment(sourceEnv, signal);
  signal.throwIfAborted();
  const child = spawn(options.executable ?? cliExecutable(env), ["acp"], {
    cwd: options.cwd ?? os.homedir(), env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true
  });
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout });
  const pending = new Map<number, { method: string; resolve(result: unknown): void; reject(error: Error): void }>();
  let messageHandler: (message: Message) => void = () => {};
  let sequence = 0;
  let closed: Error | undefined;
  function fail(error: Error): void {
    closed ??= error;
    for (const item of pending.values()) item.reject(closed);
    pending.clear();
  }
  function write(message: object): void {
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }
  function request<Result>(method: string, params: object): Promise<Result> {
    signal.throwIfAborted();
    if (closed) return Promise.reject(closed);
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      pending.set(id, { method, resolve: result => resolve(result as Result), reject });
      write({ id, method, params });
    });
  }
  const abort = () => fail(new Error("Antigravity ACP request cancelled or timed out."));
  signal.addEventListener("abort", abort, { once: true });
  child.on("error", error => fail(new Error((error as NodeJS.ErrnoException).code === "ENOENT"
    ? "未找到 Antigravity CLI。请从 Google 安装带 ACP 的 agy。"
    : "Antigravity ACP process could not start.")));
  child.stdin.on("error", () => fail(new Error("Antigravity ACP closed its input stream.")));
  const exited = new Promise<void>(resolve => child.once("close", () => {
    fail(new Error("Antigravity ACP disconnected. Run `agy acp --help` to check the installed CLI."));
    resolve();
  }));
  lines.on("line", line => {
    let message: Message;
    try { message = JSON.parse(line) as Message; }
    catch { fail(new Error("Antigravity returned invalid ACP output. Run `agy acp --help` to check the installed CLI.")); return; }
    if (!message || typeof message !== "object") return;
    if (message.method) {
      if (message.id != null) {
        // The CLI owns its tools. This client cancels requests requiring UI approval.
        if (message.method === "session/request_permission") options.onPermissionRequest?.();
        const reply = message.method === "session/request_permission"
          ? { result: { outcome: { outcome: "cancelled" } } }
          : { error: { code: -32601, message: "Unsupported client method" } };
        write({ id: message.id, ...reply });
      } else if (!closed) messageHandler(message);
      return;
    }
    if (typeof message.id !== "number") return;
    const item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id);
    if (message.error) item.reject(new AcpError(item.method, message.error.code));
    else item.resolve(message.result);
  });
  const startupTimer = setTimeout(() => fail(new Error("Antigravity ACP did not initialize in time.")), 30_000);
  try {
    const init = await request<Init>("initialize", {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "rabiroute", version: "1.0.0" }
    });
    clearTimeout(startupTimer);
    if (init?.protocolVersion !== 1) throw new Error("Antigravity CLI did not negotiate ACP version 1.");
    if (options.useApiKey) {
      const methodId = "gemini-api-key";
      if (!init.authMethods?.some(method => method.id === methodId)) throw new Error("此版本的 Antigravity ACP 未声明 Gemini API Key 登录方式。");
      await request("authenticate", { methodId });
    }
    return await run({ init, request, onMessage: handler => { messageHandler = handler; } });
  } finally {
    clearTimeout(startupTimer);
    signal.removeEventListener("abort", abort);
    lines.close();
    child.stdin.end();
    const terminate = setTimeout(() => {
      child.kill();
      child.stdout.destroy();
      child.stderr.destroy();
    }, 400);
    await exited;
    clearTimeout(terminate);
  }
}

export async function listSessions(connection: Connection, cwd?: string): Promise<Session[]> {
  if (!connection.init.agentCapabilities?.sessionCapabilities?.list) throw new Error("此版本的 Antigravity ACP 未提供会话列表。");
  const sessions = new Map<string, Session>();
  const cursors = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await connection.request<{ sessions: Session[]; nextCursor?: string }>("session/list", { cwd, cursor });
    if (!Array.isArray(page?.sessions)) throw new Error("Antigravity ACP returned an invalid session list.");
    for (const session of page.sessions) {
      if (session?.sessionId && path.isAbsolute(session.cwd ?? "")) sessions.set(session.sessionId, session);
    }
    cursor = page.nextCursor;
    if (cursor && cursors.has(cursor)) throw new Error("Antigravity ACP repeated a session list cursor.");
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return [...sessions.values()];
}

export async function readSessionMessages(options: AcpOptions & { cwd: string; sessionId: string }): Promise<NativeThreadMessageEntry[]> {
  const { cwd, sessionId } = options;
  return withAcp(options, async connection => {
    if (!connection.init.agentCapabilities?.loadSession) throw new Error("此版本的 Antigravity ACP 未提供会话历史。");
    const entries: NativeThreadMessageEntry[] = [];
    let previousMessageId: string | undefined;
    connection.onMessage(message => {
      if (message.method !== "session/update" || message.params?.sessionId !== sessionId) return;
      const update = message.params.update;
      if (update?.content?.type !== "text" || !update.content.text) return;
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
    const loaded = await connection.request<SessionConfig>("session/load", { cwd, sessionId, mcpServers: [] });
    if (loaded?.sessionId && loaded.sessionId !== sessionId) throw new Error("Antigravity ACP 返回了不同的会话。");
    return entries;
  });
}

export async function runTurn(options: AcpOptions & {
  cwd: string; sessionId?: string; prompt: string; modelId?: string;
  assertCurrent?(): void; beforePrompt?(): void | Promise<void>; failOnPermissionRequest?: boolean;
}) {
  const { cwd, prompt } = options;
  if (!path.isAbsolute(cwd) || !prompt.trim()) throw new Error("请选择工作目录并填写要发送的消息。");
  let prompting = false;
  let permissionRequested = false;
  return withAcp({ ...options, onPermissionRequest: () => {
    if (prompting) permissionRequested = true;
    options.onPermissionRequest?.();
  } }, async connection => {
    options.assertCurrent?.();
    const sessionOptions = { cwd, mcpServers: [] };
    let sessionId = options.sessionId;
    let state: SessionConfig;
    if (sessionId) {
      const capabilities = connection.init.agentCapabilities;
      const method = capabilities?.sessionCapabilities?.resume ? "session/resume" : capabilities?.loadSession ? "session/load" : undefined;
      if (!method) throw new Error("此版本的 Antigravity ACP 无法继续现有会话。");
      state = await connection.request<SessionConfig>(method, { ...sessionOptions, sessionId });
      if (state?.sessionId && state.sessionId !== sessionId) throw new Error("Antigravity ACP 返回了不同的会话。");
    } else {
      state = await connection.request<SessionConfig>("session/new", sessionOptions);
      sessionId = state?.sessionId;
      if (typeof sessionId !== "string" || !sessionId) throw new Error("Antigravity ACP did not return a new session ID.");
    }
    if (options.modelId) await selectModel(connection, sessionId, state, options.modelId);
    const output: string[] = [];
    connection.onMessage(message => {
      const update = message.params?.update;
      if (message.method === "session/update" && message.params?.sessionId === sessionId
        && update?.sessionUpdate === "agent_message_chunk" && update.content?.type === "text"
        && typeof update.content.text === "string") output.push(update.content.text);
    });
    options.assertCurrent?.();
    await options.beforePrompt?.();
    prompting = true;
    let result: { stopReason: string };
    try {
      result = await connection.request<{ stopReason: string }>("session/prompt", { sessionId, prompt: [{ type: "text", text: prompt }] });
      if (typeof result?.stopReason !== "string") throw new Error("Antigravity ACP returned no turn status.");
    } catch (error) {
      if (error instanceof AcpError) throw Object.assign(error, { sessionId });
      throw Object.assign(new Error(`Antigravity CLI 会话 ${sessionId} 的投递结果待确认。请在原会话检查后再重试。`), {
        code: "AGENT_DELIVERY_UNCONFIRMED", sessionId
      });
    }
    if (permissionRequested && options.failOnPermissionRequest) {
      throw Object.assign(new Error("Antigravity CLI 本轮需要权限确认，请在原会话查看。"), { sessionId, code: "AGENT_PERMISSION_REQUIRED" });
    }
    return { sessionId, text: output.join(""), stopReason: result.stopReason, ...(options.modelId ? { modelId: options.modelId } : {}) };
  });
}

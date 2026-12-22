import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { config } from "@rabiroute/host-api/config";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";

/** Owner-visible facts of the last real delivery. The JSON file is the durable copy. */
export type OpencodeCliState = {
  agentAdapterType: "opencode";
  owner: "opencode-local-session";
  bound: boolean;
  monitorThreadId?: string;
  monitorThreadName: string;
  monitorThreadSource: string;
  monitorProjectPath?: string;
  model?: string;
  sessionLookup?: "ok" | "degraded";
  notificationCount?: number;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorCode?: string;
  lastNotificationErrorAt?: string;
  lastReplyPreview?: string;
  lastCost?: number;
  lastExitCode?: number | null;
  lastPromptPath?: string;
  lastSessionId?: string;
  statePath?: string;
};

export type OpencodeFailureCode =
  | "OPENCODE_CLI_MISSING"
  | "OPENCODE_SESSION_REQUIRED"
  | "OPENCODE_SESSION_NOT_FOUND"
  | "OPENCODE_SESSION_MISMATCH"
  | "OPENCODE_WORKDIR_MISSING"
  | "OPENCODE_AUTH_REQUIRED"
  | "OPENCODE_LOOKUP_FAILED"
  | "OPENCODE_TIMEOUT"
  | "OPENCODE_CLI_ERROR"
  | "OPENCODE_OUTPUT_UNREADABLE"
  | "OPENCODE_STATE_UNAVAILABLE";

/** Delivery failures stay machine-readable so the WebGUI can explain the next action. */
export class OpencodeCliError extends Error {
  readonly code: OpencodeFailureCode;
  readonly details?: Readonly<Record<string, unknown>>;
  constructor(code: OpencodeFailureCode, message?: string, details?: Record<string, unknown>) {
    super(message ?? code);
    this.name = "OpencodeCliError";
    this.code = code;
    if (details) this.details = details;
  }
}

export type OpencodeRunEvent = {
  type?: string;
  timestamp?: number;
  sessionID?: string;
  part?: { type?: string; text?: string; cost?: number; messageID?: string; sessionID?: string; reason?: string };
  error?: { name?: string; data?: { message?: string; statusCode?: number; responseBody?: string } };
};

export type OpencodeRunResult = {
  sessionId?: string;
  conflictingSessionId?: string;
  finishedSessionId?: string;
  finishedMessageId?: string;
  texts: string[];
  errorMessage?: string;
  errorName?: string;
  cost?: number;
  eventCount: number;
  unparsedLines: number;
};

/** Native executables receive independent argv; a Windows .cmd shim needs the command host. */
export function isWindowsCommandScript(command: string): boolean {
  if (process.platform !== "win32") return false;
  const extension = path.extname(command).toLowerCase();
  return extension === ".cmd" || extension === ".bat";
}

export function opencodeDataDir(): string {
  const explicit = process.env.OPENCODE_DATA_DIR?.trim();
  if (explicit) return explicit;
  if (process.platform === "win32") {
    return path.join(process.env.USERPROFILE?.trim() || os.homedir(), ".local", "share", "opencode");
  }
  return path.join(process.env.XDG_DATA_HOME?.trim() || path.join(os.homedir(), ".local", "share"), "opencode");
}

export function opencodeAuthFile(dataDir = opencodeDataDir()): string {
  return path.join(dataDir, "auth.json");
}

/** Only provider names leave this module; credential values never enter state or logs. */
export function readOpencodeAuthProviders(file = opencodeAuthFile()): { path: string; providers: string[]; readable: boolean } {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) return { path: file, providers: [], readable: false };
    return { path: file, providers: Object.keys(value as Record<string, unknown>).filter(name => Boolean(name.trim())).sort(), readable: true };
  } catch {
    return { path: file, providers: [], readable: false };
  }
}

function npmOpencodeExecutable(): string | undefined {
  const appData = process.env.APPDATA?.trim();
  if (!appData) return undefined;
  const candidates = [
    path.join(appData, "npm", "node_modules", "opencode-ai", "bin", "opencode.exe"),
    path.join(appData, "npm", "opencode.cmd")
  ];
  return candidates.find(candidate => fs.existsSync(candidate));
}

/** Resolution order is explicit configuration, then the npm global install, then PATH. */
export function resolveOpencodeBin(explicit?: string): string {
  const configured = explicit?.trim() || process.env.OPENCODE_CLI_BIN?.trim();
  if (configured) return configured;
  return npmOpencodeExecutable() ?? "opencode";
}

export function opencodeTimeoutMs(): number {
  const value = Number(process.env.OPENCODE_CLI_TIMEOUT_MS);
  return getTimeoutMs("agent.opencode.command", Number.isFinite(value) && value > 0 ? value : 15 * 60 * 1000);
}

export function opencodeProbeTimeoutMs(): number {
  const value = Number(process.env.OPENCODE_CLI_PROBE_TIMEOUT_MS);
  return getTimeoutMs("agent.opencode.probe", Number.isFinite(value) && value > 0 ? value : 10_000);
}

/** `opencode run` reads the prompt from stdin, so no message text enters argv or a shell. */
export function buildRunArguments(input: { sessionId: string; directory: string; model?: string; agent?: string; files?: readonly string[] }): string[] {
  const args = ["run", "--session", input.sessionId, "--dir", input.directory, "--format", "json"];
  if (input.model?.trim()) args.push("--model", input.model.trim());
  if (input.agent?.trim()) args.push("--agent", input.agent.trim());
  for (const file of input.files ?? []) {
    if (file.trim()) args.push("--file", file.trim());
  }
  return args;
}

export function buildLookupArguments(sessionId: string): string[] {
  return ["db", `select id, directory from session where id = '${sessionId}'`, "--format", "json"];
}

export function assertSafeSessionId(sessionId: string): string {
  const value = sessionId.trim();
  if (!value) throw new OpencodeCliError("OPENCODE_SESSION_REQUIRED", "请先选择要投递的 opencode 会话。");
  if (!/^[A-Za-z0-9_-]{3,200}$/.test(value)) {
    throw new OpencodeCliError("OPENCODE_SESSION_REQUIRED", "opencode 会话 ID 只能包含字母、数字、下划线和连字符。");
  }
  return value;
}

/** Every JSONL line is one event; unreadable lines are counted, never invented into content. */
export function parseRunOutput(stdout: string): OpencodeRunResult {
  const result: OpencodeRunResult = { texts: [], eventCount: 0, unparsedLines: 0 };
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let event: OpencodeRunEvent;
    try {
      event = JSON.parse(trimmed) as OpencodeRunEvent;
    } catch {
      result.unparsedLines += 1;
      continue;
    }
    if (!event || typeof event !== "object") {
      result.unparsedLines += 1;
      continue;
    }
    result.eventCount += 1;
    const sessionId = typeof event.sessionID === "string" ? event.sessionID.trim() : "";
    for (const id of [sessionId, event.part?.sessionID]) {
      if (typeof id !== "string" || !id.trim()) continue;
      result.sessionId ??= id.trim();
      if (result.sessionId !== id.trim()) result.conflictingSessionId ??= id.trim();
    }
    if (event.type === "text" && typeof event.part?.text === "string") result.texts.push(event.part.text);
    if (event.type === "error" && event.error) {
      result.errorName = event.error.name;
      result.errorMessage = event.error.data?.message || event.error.name || "opencode 运行失败";
    }
    // A tool step can be followed by another model step. A truncated run has no final receipt.
    if (event.type === "step_start" || event.type === "step_finish") {
      const complete = event.type === "step_finish" && event.part?.reason !== "tool-calls";
      result.finishedSessionId = complete ? sessionId : undefined;
      result.finishedMessageId = complete && typeof event.part?.messageID === "string" ? event.part.messageID.trim() : undefined;
    }
    if (event.type === "step_finish") {
      if (typeof event.part?.cost === "number") result.cost = event.part.cost;
    }
  }
  return result;
}

/** Diagnostic text is matched against the CLI's own words; nothing is guessed. */
export function classifyOpencodeFailure(input: {
  stderr: string;
  stdout: string;
  parsed?: OpencodeRunResult;
  exitCode: number | null;
  timedOut?: boolean;
}): OpencodeCliError {
  if (input.timedOut) return new OpencodeCliError("OPENCODE_TIMEOUT", "opencode 投递超时，已终止本次进程。");
  const text = `${input.stderr}\n${input.stdout}`;
  const parsed = input.parsed ?? parseRunOutput(input.stdout);
  const detail = (parsed.errorMessage || firstLines(input.stderr) || firstLines(input.stdout) || `opencode 退出码 ${input.exitCode}`).trim();
  if (/Session not found/i.test(text)) return new OpencodeCliError("OPENCODE_SESSION_NOT_FOUND", `opencode 找不到该会话：${detail}`, { detail });
  if (/Failed to change directory/i.test(text)) return new OpencodeCliError("OPENCODE_WORKDIR_MISSING", `opencode 无法进入会话目录：${detail}`, { detail });
  if (/api_key_expired|authentication_error|ProviderAuthError|\b401\b/i.test(text)) {
    return new OpencodeCliError("OPENCODE_AUTH_REQUIRED", `opencode 凭据无效或已过期：${detail}`, { detail });
  }
  if (/UnknownError/.test(text) && /Unexpected server error/i.test(text)) {
    return new OpencodeCliError("OPENCODE_CLI_ERROR", `opencode 返回错误：${detail}`, { detail });
  }
  if (/ENOENT|not recognized as an internal or external command/i.test(text)) {
    return new OpencodeCliError("OPENCODE_CLI_MISSING", "找不到 opencode 可执行文件，请填写 CLI 路径或安装 opencode。", { detail });
  }
  return new OpencodeCliError("OPENCODE_CLI_ERROR", `opencode 投递失败：${detail}`, { detail, exitCode: input.exitCode });
}

function firstLines(value: string, count = 6): string {
  return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, count).join(" ");
}

export type OpencodeProcessOutcome = { stdout: string; stderr: string; code: number | null; signal: NodeJS.Signals | null; timedOut: boolean };

/** The admitted delivery owns the child until both the process and its stdio close. */
export function waitForOpencodeProcess(child: ChildProcess, timeoutMs: number, stopProcessTree = stopChildProcessTree): Promise<OpencodeProcessOutcome> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let spawnError: Error | undefined;
    let timedOut = false;
    let termination: Promise<void> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      termination = Promise.resolve().then(() => stopProcessTree(child));
      void termination.catch(() => {});
    }, timeoutMs);
    child.stdout?.on("data", data => { stdout += data.toString(); });
    child.stderr?.on("data", data => { stderr += data.toString(); });
    child.once("error", error => { spawnError = error; });
    child.once("close", async (code, signal) => {
      clearTimeout(timer);
      if (termination) {
        try { await termination; }
        catch (cause) { reject(new OpencodeCliError("OPENCODE_TIMEOUT", `opencode 超时后进程树未能结束：${(cause as Error).message}`)); return; }
      }
      if (spawnError) {
        reject(new OpencodeCliError("OPENCODE_CLI_MISSING", `无法启动 opencode：${spawnError.message}`));
        return;
      }
      resolve({ stdout, stderr, code, signal, timedOut });
    });
  });
}

export type OpencodeRunner = (input: { command: string; args: string[]; cwd?: string; stdin?: string; timeoutMs: number }) => Promise<OpencodeProcessOutcome>;
type Runner = OpencodeRunner;

export const spawnOpencode: Runner = ({ command, args, cwd, stdin, timeoutMs }) => {
  const script = isWindowsCommandScript(command);
  const child = spawn(script ? process.env.ComSpec || "cmd.exe" : command,
    script ? ["/d", "/s", "/c", quoteCommandLine(command, args)] : args, {
      cwd,
      shell: false,
      windowsHide: true,
      ...(script ? { windowsVerbatimArguments: true } : {}),
      stdio: ["pipe", "pipe", "pipe"]
    });
  const outcome = waitForOpencodeProcess(child, timeoutMs);
  child.stdin?.on("error", () => { /* A closed pipe surfaces through the exit code. */ });
  child.stdin?.end(stdin ?? undefined);
  return outcome;
};

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
/** Only configuration argv crosses cmd.exe; message text always travels on stdin. */
function quoteCommandLine(command: string, args: readonly string[]): string {
  const quote = (value: string) => `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
  return `"${[command.replace(CMD_META, "^$1"), ...args.map(quote)].join(" ")}"`;
}

export type SessionDirectoryLookup =
  | { state: "found"; directory: string }
  | { state: "missing" }
  | { state: "unavailable"; message: string };

/** One authoritative read decides the session's own directory before any model turn. */
export async function lookupSessionDirectory(sessionId: string, options: { bin?: string; runner?: Runner } = {}): Promise<SessionDirectoryLookup> {
  const id = assertSafeSessionId(sessionId);
  try {
    const outcome = await (options.runner ?? spawnOpencode)({
      command: resolveOpencodeBin(options.bin), args: buildLookupArguments(id), timeoutMs: opencodeProbeTimeoutMs()
    });
    if (outcome.timedOut || outcome.code !== 0) {
      return { state: "unavailable", message: firstLines(outcome.stderr || outcome.stdout) || `opencode db 退出码 ${outcome.code}` };
    }
    const rows: unknown = JSON.parse(outcome.stdout.trim() || "[]");
    if (!Array.isArray(rows) || rows.length === 0) return { state: "missing" };
    const directory = (rows[0] as { directory?: unknown }).directory;
    if (typeof directory !== "string" || !directory.trim()) return { state: "missing" };
    return { state: "found", directory: directory.trim() };
  } catch (error) {
    if (error instanceof OpencodeCliError) return { state: "unavailable", message: error.message };
    return { state: "unavailable", message: error instanceof Error ? error.message : String(error) };
  }
}

function stateFile(override?: string): string {
  const explicit = override?.trim();
  return explicit ? explicit : path.join(config.dataDir, "opencode-agent-state.json");
}

async function persistState(state: OpencodeCliState, file: string): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(temporary, JSON.stringify({ ...state, statePath: file }, null, 2), { encoding: "utf8", mode: 0o600 });
    await fsp.rename(temporary, file);
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => {});
    throw new OpencodeCliError("OPENCODE_STATE_UNAVAILABLE", `无法写入投递状态文件：${(error as Error).message}`);
  }
}

export type OpencodeDeliveryRequest = {
  message: string;
  sessionId?: string;
  sessionName?: string;
  directory?: string;
  model?: string;
  agent?: string;
  files?: readonly string[];
  bin?: string;
  /** Test and smoke entries may keep their own state file; production uses the Route data dir. */
  stateFile?: string;
};

export type OpencodeDeliveryReceipt = {
  sessionId: string;
  sessionName: string;
  directory: string;
  replyPreview?: string;
  cost?: number;
  statePath: string;
  nativeReceiptId?: string;
};

/** The route and Agent sessions use the same CLI invocation and native completion evidence. */
export async function runOpencodeTurn(
  input: Pick<OpencodeDeliveryRequest, "model" | "agent" | "files" | "message"> & {
    bin: string; sessionId: string; directory: string;
  },
  runner: OpencodeRunner = spawnOpencode
) {
  const { sessionId, directory, bin, message } = input;
  const outcome = await runner({
    command: bin, args: buildRunArguments(input), cwd: directory, stdin: message, timeoutMs: opencodeTimeoutMs()
  });
  const parsed = parseRunOutput(outcome.stdout);
  let failure: OpencodeCliError | undefined;
  if (outcome.timedOut || outcome.signal || outcome.code !== 0 || parsed.errorMessage) {
    failure = classifyOpencodeFailure({ stderr: outcome.stderr, stdout: outcome.stdout, parsed, exitCode: outcome.code, timedOut: outcome.timedOut });
  } else {
    const otherSessionId = parsed.sessionId === sessionId ? parsed.conflictingSessionId : parsed.sessionId;
    if (otherSessionId) failure = new OpencodeCliError("OPENCODE_SESSION_MISMATCH",
      `OpenCode 返回了会话 ${otherSessionId}，与请求的 ${sessionId} 不一致。请核对原会话的消息记录。`, { sessionId, otherSessionId });
    else if (parsed.finishedSessionId !== sessionId) failure = new OpencodeCliError("OPENCODE_OUTPUT_UNREADABLE",
      `OpenCode 已退出，但未返回会话 ${sessionId} 的完成事件。请核对原会话的消息记录。`, { sessionId });
  }
  return { parsed, failure, exitCode: outcome.code };
}

let deliveryQueue: Promise<unknown> = Promise.resolve();

/** Concurrent messages are serialised: one owner session must never run two turns at once. */
export function deliverOpencode(request: OpencodeDeliveryRequest, options: { runner?: Runner; report?: (state: OpencodeCliState) => void } = {}): Promise<OpencodeDeliveryReceipt> {
  const run = deliveryQueue.catch(() => undefined).then(() => deliverInternal(request, options));
  deliveryQueue = run.catch(() => undefined);
  return run;
}

async function deliverInternal(request: OpencodeDeliveryRequest, options: { runner?: Runner; report?: (state: OpencodeCliState) => void }): Promise<OpencodeDeliveryReceipt> {
  const sessionId = assertSafeSessionId(request.sessionId ?? "");
  const message = request.message;
  if (!message.trim()) throw new OpencodeCliError("OPENCODE_CLI_ERROR", "投递内容为空，未执行 opencode。");
  const bin = resolveOpencodeBin(request.bin);
  const statePath = stateFile(request.stateFile);
  const report = options.report ?? ((state: OpencodeCliState) => { try { reportAgentState("opencode", state as unknown as Record<string, unknown>); } catch { /* reporting never owns delivery */ } });
  const base: OpencodeCliState = {
    agentAdapterType: "opencode", owner: "opencode-local-session", bound: true,
    monitorThreadId: sessionId, monitorThreadName: request.sessionName?.trim() || "opencode",
    monitorThreadSource: bin, monitorProjectPath: request.directory?.trim() || undefined,
    model: request.model?.trim() || undefined, statePath
  };
  const lookup = await lookupSessionDirectory(sessionId, { bin, runner: options.runner });
  let directory: string;
  let sessionLookup: "ok" | "degraded" = "ok";
  if (lookup.state === "missing") {
    const failed: OpencodeCliState = { ...base, bound: false, sessionLookup: "ok", lastNotificationError: "opencode 找不到该会话。", lastNotificationErrorCode: "OPENCODE_SESSION_NOT_FOUND", lastNotificationErrorAt: new Date().toISOString() };
    await persistState(failed, statePath).catch(() => {});
    report(failed);
    throw new OpencodeCliError("OPENCODE_SESSION_NOT_FOUND", `opencode 找不到会话 ${sessionId}；请在 Rabi 设置里重新扫描并选择会话。`);
  }
  if (lookup.state === "found") {
    directory = lookup.directory;
    if (request.directory?.trim() && path.resolve(request.directory.trim()) !== path.resolve(directory)) {
      sessionLookup = "degraded";
    }
  } else {
    const fallback = request.directory?.trim();
    if (!fallback || !fs.existsSync(fallback)) {
      const failed: OpencodeCliState = { ...base, bound: false, sessionLookup: "degraded", lastNotificationError: `无法读取会话目录：${lookup.message}`, lastNotificationErrorCode: "OPENCODE_LOOKUP_FAILED", lastNotificationErrorAt: new Date().toISOString() };
      await persistState(failed, statePath).catch(() => {});
      report(failed);
      throw new OpencodeCliError("OPENCODE_LOOKUP_FAILED", `无法读取 opencode 会话目录，且没有可用的工作目录：${lookup.message}`);
    }
    directory = fallback;
    sessionLookup = "degraded";
  }

  const promptPath = path.join(config.dataDir, "opencode-prompts", `${Date.now()}-${randomUUID().slice(0, 8)}.txt`);
  await fsp.mkdir(path.dirname(promptPath), { recursive: true });
  await fsp.writeFile(promptPath, message, "utf8");

  const delivering: OpencodeCliState = { ...base, monitorProjectPath: directory, sessionLookup, lastPromptPath: promptPath, notificationCount: (await readPersistedCount(statePath)) };
  report(delivering);

  const { parsed, failure, exitCode } = await runOpencodeTurn({ ...request, sessionId, directory, bin }, options.runner);
  if (failure) {
    const failed: OpencodeCliState = {
      ...delivering, bound: false, lastNotificationError: failure.message, lastNotificationErrorCode: failure.code,
      lastNotificationErrorAt: new Date().toISOString(), lastExitCode: exitCode
    };
    await persistState(failed, statePath).catch(() => {});
    report(failed);
    throw failure;
  }
  const replyPreview = parsed.texts.join("\n").trim().slice(0, 1200) || undefined;
  const delivered: OpencodeCliState = {
    ...delivering,
    notificationCount: (delivering.notificationCount ?? 0) + 1,
    lastNotificationAt: new Date().toISOString(),
    lastNotificationError: undefined, lastNotificationErrorCode: undefined, lastNotificationErrorAt: undefined,
    lastReplyPreview: replyPreview, lastCost: parsed.cost, lastExitCode: exitCode,
    lastSessionId: sessionId
  };
  await persistState(delivered, statePath);
  report(delivered);
  return { sessionId, sessionName: delivering.monitorThreadName, directory, replyPreview, cost: parsed.cost, statePath,
    ...(parsed.finishedMessageId ? { nativeReceiptId: parsed.finishedMessageId } : {}) };
}

async function readPersistedCount(file: string): Promise<number> {
  try {
    const value: unknown = JSON.parse(await fsp.readFile(file, "utf8"));
    const count = (value as { notificationCount?: unknown })?.notificationCount;
    return typeof count === "number" && Number.isFinite(count) && count >= 0 ? count : 0;
  } catch {
    return 0;
  }
}

export function opencodeConfigurationFromEnvironment(): OpencodeDeliveryRequest {
  return {
    message: "",
    sessionId: process.env.OPENCODE_THREAD_ID?.trim(),
    sessionName: process.env.OPENCODE_THREAD_NAME?.trim(),
    directory: process.env.OPENCODE_CWD?.trim(),
    model: process.env.OPENCODE_MODEL?.trim(),
    bin: process.env.OPENCODE_CLI_BIN?.trim()
  };
}

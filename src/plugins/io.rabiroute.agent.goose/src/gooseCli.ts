import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { config } from "@rabiroute/host-api/config";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import {
  assertSafeGooseOptionValue,
  assertSafeGooseSessionId,
  assertSafeGooseSessionName,
  buildGooseRunArgs,
  classifyGooseFailure,
  isWindowsCommandScript,
  parseGooseRunOutput,
  readGooseConfigFile,
  resolveGooseLaunch,
  resolveGoosePaths,
  type GooseFailureClass
} from "./gooseContract.js";
import { readGooseSessionsFromSqlite, type GooseProcessOutcome } from "./gooseDiscovery.js";

/** Owner-visible facts of the last real delivery. The JSON file is the durable copy. */
export type GooseCliState = {
  agentAdapterType: "goose";
  owner: "goose-cli-session";
  bound: boolean;
  monitorThreadId?: string;
  monitorThreadName: string;
  monitorThreadSource: string;
  monitorProjectPath?: string;
  provider?: string;
  model?: string;
  gooseMode?: string;
  sessionMode?: "resume" | "create";
  sessionLookup?: "ok" | "degraded";
  notificationCount?: number;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorCode?: GooseFailureCode;
  lastNotificationErrorAt?: string;
  lastReplyPreview?: string;
  lastStatus?: string;
  lastTotalTokens?: number;
  lastCostUsd?: number;
  lastSessionId?: string;
  nativeSessionName?: string;
  lastExitCode?: number | null;
  lastPromptPath?: string;
  lastStdoutPreview?: string;
  lastStderrPreview?: string;
  statePath?: string;
};

export type GooseFailureCode =
  | "GOOSE_CLI_MISSING"
  | "GOOSE_SESSION_REQUIRED"
  | "GOOSE_SESSION_NOT_FOUND"
  | "GOOSE_WORKDIR_MISSING"
  | "GOOSE_AUTH_REQUIRED"
  | "GOOSE_CONFIG_INVALID"
  | "GOOSE_TIMEOUT"
  | "GOOSE_CLI_ERROR"
  | "GOOSE_OUTPUT_UNREADABLE"
  | "AGENT_DELIVERY_UNCONFIRMED"
  | "GOOSE_STATE_UNAVAILABLE";

/** Delivery failures stay machine-readable so the WebGUI can explain the next action. */
export class GooseCliError extends Error {
  readonly code: GooseFailureCode;
  readonly details?: Readonly<Record<string, unknown>>;
  constructor(code: GooseFailureCode, message?: string, details?: Record<string, unknown>) {
    super(message ?? code);
    this.name = "GooseCliError";
    this.code = code;
    if (details) this.details = details;
  }
}

const FAILURE_CODES: Readonly<Record<GooseFailureClass, GooseFailureCode>> = {
  "not-installed": "GOOSE_CLI_MISSING",
  auth: "GOOSE_AUTH_REQUIRED",
  config: "GOOSE_CONFIG_INVALID",
  session: "GOOSE_SESSION_NOT_FOUND",
  workspace: "GOOSE_WORKDIR_MISSING",
  timeout: "GOOSE_TIMEOUT",
  input: "GOOSE_CLI_ERROR",
  turn: "GOOSE_CLI_ERROR",
  result: "GOOSE_OUTPUT_UNREADABLE"
};

/** Host configuration is authoritative through the route's environment projection. */
function runtimeConfig(): {
  gooseCwd?: string;
  gooseSessionId?: string;
  gooseSessionName?: string;
  gooseBin?: string;
  gooseProvider?: string;
  gooseModel?: string;
  gooseMode?: string;
  gooseTimeoutMs?: number | string;
} {
  return config as unknown as {
    gooseCwd?: string;
    gooseSessionId?: string;
    gooseSessionName?: string;
    gooseBin?: string;
    gooseProvider?: string;
    gooseModel?: string;
    gooseMode?: string;
    gooseTimeoutMs?: number | string;
  };
}

function envOrConfig(envValue: string | undefined, configuredValue: string | undefined): string {
  return envValue?.trim() || configuredValue?.trim() || "";
}

export function gooseSessionId(): string {
  return envOrConfig(process.env.RABIROUTE_GOOSE_SESSION_ID, runtimeConfig().gooseSessionId);
}

export function gooseSessionName(): string {
  return envOrConfig(process.env.RABIROUTE_GOOSE_SESSION_NAME, runtimeConfig().gooseSessionName);
}

export function gooseCwd(): string {
  return envOrConfig(process.env.RABIROUTE_GOOSE_CWD, runtimeConfig().gooseCwd);
}

export function gooseProvider(): string {
  return envOrConfig(process.env.RABIROUTE_GOOSE_PROVIDER, runtimeConfig().gooseProvider);
}

export function gooseModel(): string {
  return envOrConfig(process.env.RABIROUTE_GOOSE_MODEL, runtimeConfig().gooseModel);
}

/** An explicit `GOOSE_MODE` override only; an empty value keeps goose's own setting. */
export function gooseModeOverride(): string {
  return envOrConfig(process.env.RABIROUTE_GOOSE_MODE, runtimeConfig().gooseMode);
}

export function gooseBin(): string {
  return envOrConfig(process.env.RABIROUTE_GOOSE_BIN, runtimeConfig().gooseBin);
}

export function gooseTimeoutMs(): number {
  const envValue = Number(process.env.RABIROUTE_GOOSE_TIMEOUT_MS);
  const routeValue = Number(runtimeConfig().gooseTimeoutMs);
  const selected = Number.isFinite(envValue) && envValue > 0 ? envValue : Number.isFinite(routeValue) && routeValue > 0 ? routeValue : 15 * 60 * 1000;
  return getTimeoutMs("agent.goose.command", selected);
}

export function gooseProbeTimeoutMs(): number {
  const envValue = Number(process.env.RABIROUTE_GOOSE_PROBE_TIMEOUT_MS);
  return getTimeoutMs("agent.goose.probe", Number.isFinite(envValue) && envValue > 0 ? envValue : 15_000);
}

type Runner = (input: {
  command: string;
  args: string[];
  cwd?: string;
  stdin?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
}) => Promise<GooseProcessOutcome>;

/** Configuration argv crosses cmd.exe only for a `.cmd`/`.bat` shim; the prompt always travels on stdin. */
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

function quoteCommandScriptArgument(value: string): string {
  const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
}

/** The admitted delivery owns the child until both the process and its stdio close. */
export function waitForGooseProcess(child: ChildProcess, timeoutMs: number, stopProcessTree = stopChildProcessTree): Promise<GooseProcessOutcome> {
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
        catch (cause) {
          reject(new GooseCliError("GOOSE_TIMEOUT", `goose 超时后进程树未能结束：${(cause as Error).message}`));
          return;
        }
      }
      if (spawnError) {
        reject(new GooseCliError("GOOSE_CLI_MISSING", `无法启动 goose：${spawnError.message}`));
        return;
      }
      resolve({ stdout, stderr, code, signal, timedOut });
    });
  });
}

export const spawnGoose: Runner = ({ command, args, cwd, stdin, env, timeoutMs }) => {
  const script = isWindowsCommandScript(command);
  const child = spawn(
    script ? process.env.ComSpec || "cmd.exe" : command,
    script
      ? ["/d", "/s", "/c", `"${[command.replace(CMD_META, "^$1"), ...args.map(quoteCommandScriptArgument)].join(" ")}"`]
      : args,
    {
      cwd,
      shell: false,
      windowsHide: true,
      env: env ?? process.env,
      ...(script ? { windowsVerbatimArguments: true } : {}),
      stdio: ["pipe", "pipe", "pipe"]
    }
  );
  const outcome = waitForGooseProcess(child, timeoutMs);
  child.stdin?.on("error", () => { /* A closed pipe surfaces through the exit code. */ });
  child.stdin?.end(stdin ?? undefined);
  return outcome;
};

function stateFile(override?: string): string {
  const explicit = override?.trim();
  return explicit ? explicit : path.join(config.dataDir, "goose-agent-state.json");
}

/** Prompt copies live beside the other Agent prompts; an explicit directory keeps tests isolated. */
function goosePromptDir(): string {
  const explicit = process.env.RABIROUTE_GOOSE_PROMPT_DIR?.trim();
  return explicit ? path.resolve(explicit) : path.join(config.dataDir, "goose-prompts");
}

async function persistState(state: GooseCliState, file: string): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(temporary, JSON.stringify({ ...state, statePath: file }, null, 2), { encoding: "utf8", mode: 0o600 });
    await fsp.rename(temporary, file);
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => {});
    throw new GooseCliError("GOOSE_STATE_UNAVAILABLE", `无法写入投递状态文件：${(error as Error).message}`);
  }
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

function truncate(value: string, maxLength = 1200): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length <= maxLength ? trimmed : `${trimmed.slice(0, maxLength)}...`;
}

export type SessionWorkspaceLookup =
  | { state: "found"; workingDir: string }
  | { state: "missing" }
  | { state: "unavailable"; message: string };

/**
 * Reads one session's own working directory from goose's SQLite store.
 *
 * This is the same read-only source the scan uses; it never creates a session.
 * When the store cannot be read the caller falls back to the Route directory.
 */
export function lookupGooseSessionWorkspace(sessionId: string, options: Readonly<{ dbPath?: string }> = {}): SessionWorkspaceLookup {
  try {
    const paths = resolveGoosePaths();
    const dbPath = options.dbPath?.trim() || paths.sessionsDb;
    if (!fs.existsSync(dbPath)) return { state: "unavailable", message: `goose 会话库不存在：${dbPath}` };
    const { rows } = readGooseSessionsFromSqlite(dbPath, { limit: 2000 });
    const found = rows.find(row => row.id === sessionId);
    if (!found) return { state: "missing" };
    if (!found.workingDir) return { state: "unavailable", message: "goose 会话没有记录 working_dir。" };
    return { state: "found", workingDir: found.workingDir };
  } catch (error) {
    return { state: "unavailable", message: error instanceof Error ? error.message : String(error) };
  }
}

export type GooseDeliveryRequest = {
  message: string;
  sessionId?: string;
  sessionName?: string;
  directory?: string;
  provider?: string;
  model?: string;
  mode?: string;
  bin?: string;
  /** Test and smoke entries may keep their own state file; production uses the Route data dir. */
  stateFile?: string;
  /** Session workspace lookup override for tests. */
  lookupWorkspace?: (sessionId: string) => SessionWorkspaceLookup;
  /** Create-mode session-ID read-back override for tests. */
  lookupCreatedSessionId?: (name: string, directory: string) => Promise<string>;
};

export type GooseDeliveryReceipt = {
  sessionId: string;
  sessionName: string;
  directory: string;
  mode: "resume" | "create";
  replyPreview?: string;
  status?: string;
  totalTokens?: number;
  costUsd?: number;
  statePath: string;
};

let deliveryQueue: Promise<unknown> = Promise.resolve();

type GooseExecutionOptions = { runner?: Runner; report?: (state: GooseCliState) => void; assertCurrent?: () => void };

/** Concurrent messages are serialised: one goose session must never run two turns at once. */
export function deliverGoose(request: GooseDeliveryRequest, options: GooseExecutionOptions = {}): Promise<GooseDeliveryReceipt> {
  const run = deliveryQueue.catch(() => undefined).then(() => {
    options.assertCurrent?.();
    return deliverInternal(request, options);
  });
  deliveryQueue = run.catch(() => undefined);
  return run;
}

function failureCodeFor(classification: GooseFailureClass): GooseFailureCode {
  return FAILURE_CODES[classification];
}

/** Runs one real delivery through the goose CLI and records the outcome for the card. */
async function deliverInternal(request: GooseDeliveryRequest, options: GooseExecutionOptions): Promise<GooseDeliveryReceipt> {
  const message = request.message;
  if (!message.trim()) throw new GooseCliError("GOOSE_CLI_ERROR", "投递内容为空，未执行 goose。");
  const launch = resolveGooseLaunch({ ...(request.bin?.trim() ? { configuredBin: request.bin.trim() } : {}) });
  const bin = launch.command;
  const statePath = stateFile(request.stateFile);
  const report = options.report ?? ((state: GooseCliState) => {
    try { reportAgentState("goose", state as unknown as Record<string, unknown>); }
    catch { /* reporting never owns delivery */ }
  });
  const provider = assertSafeGooseOptionValue("provider", request.provider ?? "");
  const model = assertSafeGooseOptionValue("model", request.model ?? "");
  const mode = request.mode?.trim() || "";
  const requestedSessionId = request.sessionId?.trim() || "";
  let sessionId = "";
  if (requestedSessionId) {
    try { sessionId = assertSafeGooseSessionId(requestedSessionId); }
    catch (error) {
      throw new GooseCliError("GOOSE_SESSION_REQUIRED", error instanceof Error ? error.message : String(error));
    }
  }
  const sessionName = assertSafeGooseSessionName(request.sessionName || "Rabi Session");

  const base: GooseCliState = {
    agentAdapterType: "goose",
    owner: "goose-cli-session",
    bound: Boolean(sessionId),
    ...(sessionId ? { monitorThreadId: sessionId } : {}),
    monitorThreadName: sessionName,
    monitorThreadSource: bin,
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(mode ? { gooseMode: mode } : {}),
    statePath
  };

  let directory = request.directory?.trim() || "";
  let sessionLookup: "ok" | "degraded" = "ok";
  if (sessionId) {
    const lookup = (request.lookupWorkspace ?? lookupGooseSessionWorkspace)(sessionId);
    if (lookup.state === "missing") {
      const failed: GooseCliState = {
        ...base,
        bound: false,
        lastNotificationError: "goose 找不到该会话。",
        lastNotificationErrorCode: "GOOSE_SESSION_NOT_FOUND",
        lastNotificationErrorAt: new Date().toISOString()
      };
      await persistState(failed, statePath).catch(() => {});
      report(failed);
      throw new GooseCliError("GOOSE_SESSION_NOT_FOUND", `goose 找不到会话 ${sessionId}；请在 Rabi 设置里重新扫描并选择会话。`);
    }
    if (lookup.state === "found") {
      const sessionDir = lookup.workingDir;
      if (directory && path.resolve(directory) !== path.resolve(sessionDir)) sessionLookup = "degraded";
      directory = directory || sessionDir;
    } else if (!directory) {
      const failed: GooseCliState = {
        ...base,
        bound: false,
        sessionLookup: "degraded",
        lastNotificationError: `无法读取会话目录：${lookup.message}`,
        lastNotificationErrorCode: "GOOSE_CLI_ERROR",
        lastNotificationErrorAt: new Date().toISOString()
      };
      await persistState(failed, statePath).catch(() => {});
      report(failed);
      throw new GooseCliError("GOOSE_WORKDIR_MISSING", `无法读取 goose 会话目录，且没有可用的工作目录：${lookup.message}`);
    }
  }
  if (!directory) directory = process.cwd();
  if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) {
    const failed: GooseCliState = {
      ...base,
      bound: false,
      lastNotificationError: `工作目录不存在：${directory}`,
      lastNotificationErrorCode: "GOOSE_WORKDIR_MISSING",
      lastNotificationErrorAt: new Date().toISOString()
    };
    await persistState(failed, statePath).catch(() => {});
    report(failed);
    throw new GooseCliError("GOOSE_WORKDIR_MISSING", `goose 的工作目录不存在：${directory}`);
  }

  // goose's JSON reply omits the new ID. Use a native name unique to this invocation.
  const nativeSessionName = sessionId ? undefined : `${sessionName.slice(0, 98)} [${randomUUID().slice(0, 18)}]`;
  const plan = buildGooseRunArgs({
    ...(nativeSessionName ? { name: nativeSessionName } : { sessionId }),
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {})
  });

  const promptPath = path.join(goosePromptDir(), `${Date.now()}-${randomUUID().slice(0, 8)}.txt`);
  await fsp.mkdir(path.dirname(promptPath), { recursive: true });
  await fsp.writeFile(promptPath, message, "utf8");

  const delivering: GooseCliState = {
    ...base,
    bound: Boolean(sessionId),
    monitorProjectPath: directory,
    sessionMode: plan.mode,
    sessionLookup,
    ...(nativeSessionName ? { nativeSessionName } : {}),
    lastPromptPath: promptPath,
    notificationCount: await readPersistedCount(statePath)
  };
  report(delivering);

  // An explicit mode is a process-level override only; the user's config.yaml stays untouched.
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  if (mode) childEnv.GOOSE_MODE = mode;

  let outcome: GooseProcessOutcome;
  try {
    options.assertCurrent?.();
    outcome = await (options.runner ?? spawnGoose)({
      command: bin,
      args: plan.args,
      cwd: directory,
      stdin: message,
      env: childEnv,
      timeoutMs: gooseTimeoutMs()
    });
  } catch (error) {
    if (error instanceof GooseCliError) {
      const failed: GooseCliState = {
        ...delivering,
        bound: false,
        lastNotificationError: error.message,
        lastNotificationErrorCode: error.code,
        lastNotificationErrorAt: new Date().toISOString()
      };
      await persistState(failed, statePath).catch(() => {});
      report(failed);
      throw error;
    }
    throw error;
  }

  const parsed = parseGooseRunOutput(outcome.stdout);
  if (outcome.timedOut || outcome.signal || (outcome.code !== null && outcome.code !== 0) || parsed.unparsedText || (parsed.status && /fail|error|cancel/i.test(parsed.status))) {
    const classified = classifyGooseFailure({
      exitCode: outcome.code,
      signal: outcome.signal,
      stderr: outcome.stderr,
      stdout: outcome.stdout,
      timedOut: outcome.timedOut,
      ...(parsed.status ? { status: parsed.status } : {})
    });
    const failure = classified
      ?? { class: "result" as const, message: "goose 没有返回可解析的成功结果。", repair: "查看状态文件的 stdout/stderr 预览，确认 goose 版本与 provider。" };
    const code = failure.class === "result" && parsed.unparsedText && !outcome.timedOut && !outcome.signal
      ? "GOOSE_OUTPUT_UNREADABLE" as const
      : failureCodeFor(failure.class);
    const failed: GooseCliState = {
      ...delivering,
      bound: false,
      lastNotificationError: `${failure.message} ${failure.repair}`.trim(),
      lastNotificationErrorCode: code,
      lastNotificationErrorAt: new Date().toISOString(),
      lastExitCode: outcome.code,
      lastStdoutPreview: truncate(outcome.stdout, 2000),
      lastStderrPreview: truncate(outcome.stderr, 2000),
      ...(parsed.status ? { lastStatus: parsed.status } : {}),
      lastSessionId: sessionId || undefined
    };
    await persistState(failed, statePath).catch(() => {});
    report(failed);
    throw new GooseCliError(code, `${failure.message} ${failure.repair}`.trim(), { detail: failure.message, class: failure.class });
  }

  const replyPreview = parsed.responseText?.slice(0, 1200);
  const createdSessionId = nativeSessionName
    ? await (request.lookupCreatedSessionId ?? resolveCreatedSessionId)(nativeSessionName, directory)
    : "";
  const effectiveSessionId = sessionId || createdSessionId;
  if (!effectiveSessionId) {
    const message = `goose CLI 已退出，尚未读到新会话 ID。请在 goose 中核对会话「${nativeSessionName}」。`;
    const uncertain: GooseCliState = {
      ...delivering,
      lastNotificationError: message,
      lastNotificationErrorCode: "AGENT_DELIVERY_UNCONFIRMED",
      lastNotificationErrorAt: new Date().toISOString(),
      lastExitCode: outcome.code
    };
    await persistState(uncertain, statePath).catch(() => {});
    report(uncertain);
    throw new GooseCliError("AGENT_DELIVERY_UNCONFIRMED", message);
  }
  const delivered: GooseCliState = {
    ...delivering,
    bound: Boolean(effectiveSessionId),
    ...(effectiveSessionId ? { monitorThreadId: effectiveSessionId } : {}),
    notificationCount: (delivering.notificationCount ?? 0) + 1,
    lastNotificationAt: new Date().toISOString(),
    lastNotificationError: undefined,
    lastNotificationErrorCode: undefined,
    lastNotificationErrorAt: undefined,
    ...(replyPreview ? { lastReplyPreview: replyPreview } : {}),
    ...(parsed.status ? { lastStatus: parsed.status } : {}),
    ...(parsed.totalTokens === undefined ? {} : { lastTotalTokens: parsed.totalTokens }),
    ...(parsed.costUsd === undefined ? {} : { lastCostUsd: parsed.costUsd }),
    lastExitCode: outcome.code,
    ...(effectiveSessionId ? { lastSessionId: effectiveSessionId } : {}),
    ...(parsed.unparsedText ? { lastStdoutPreview: truncate(parsed.unparsedText, 2000) } : {})
  };
  await persistState(delivered, statePath);
  report(delivered);
  return {
    sessionId: effectiveSessionId,
    sessionName: delivered.monitorThreadName,
    directory,
    mode: plan.mode,
    ...(replyPreview ? { replyPreview } : {}),
    ...(parsed.status ? { status: parsed.status } : {}),
    ...(parsed.totalTokens === undefined ? {} : { totalTokens: parsed.totalTokens }),
    ...(parsed.costUsd === undefined ? {} : { costUsd: parsed.costUsd }),
    statePath
  };
}

/**
 * Reads back the native ID using the creation's exact name and directory.
 *
 * goose writes the session before the turn completes, so the fresh row is
 * normally already present. A short bounded retry covers the index lag.
 */
async function resolveCreatedSessionId(name: string, directory: string): Promise<string> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const paths = resolveGoosePaths();
      if (fs.existsSync(paths.sessionsDb)) {
        const { rows } = readGooseSessionsFromSqlite(paths.sessionsDb, { limit: 200 });
        const matches = rows.filter(row => row.name === name && row.workingDir
          && path.relative(directory, row.workingDir) === "");
        if (matches.length === 1) return matches[0]!.id;
        if (matches.length > 1) return "";
      }
    } catch {
      return "";
    }
    await new Promise<void>(resolve => { setTimeout(resolve, 250); });
  }
  return "";
}

export function gooseDeliveryConfiguration(): Omit<GooseDeliveryRequest, "message"> {
  return {
    sessionId: gooseSessionId() || undefined,
    sessionName: gooseSessionName() || undefined,
    directory: gooseCwd() || undefined,
    provider: gooseProvider() || undefined,
    model: gooseModel() || undefined,
    mode: gooseModeOverride() || undefined,
    bin: gooseBin() || undefined
  };
}

/** A Route-level preflight used by the card: names the exact reason a delivery would fail. */
export function gooseDeliveryPreflight(): { ok: boolean; reason?: string } {
  const launch = resolveGooseLaunch({ ...(gooseBin() ? { configuredBin: gooseBin() } : {}) });
  if (launch.kind === "file" && !fs.existsSync(launch.command)) {
    return { ok: false, reason: `goose 可执行文件不存在：${launch.command}` };
  }
  const paths = resolveGoosePaths();
  const configFile = readGooseConfigFile(paths.configFile);
  if (configFile.exists && !configFile.readable) {
    return { ok: false, reason: `goose 配置文件无法读取：${paths.configFile}` };
  }
  return { ok: true };
}

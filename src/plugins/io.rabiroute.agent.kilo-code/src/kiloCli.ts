import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { config } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import { KILO_CLI_COMMAND, KILO_SESSION_LIMIT, type KiloFailure, type KiloFailureKind } from "./kiloDiscovery.js";
import { parseKiloSessionListJson, type KiloSessionRecord } from "./kiloSessions.js";

/**
 * Delivery state for this adapter. Kilo Code keeps a durable session that
 * `kilo run --session <id>` continues, so this records the session actually
 * addressed plus the id a create-mode delivery produced.
 */
export type KiloDeliveryState = {
  agentAdapterType: "kiloCode";
  monitorThreadName: string;
  monitorThreadSource: string;
  monitorProjectPath: string;
  bound: boolean;
  deliveryMode: "kilo-cli-one-shot";
  sessionId?: string;
  sessionReason?: "id" | "name" | "created";
  /** `degraded` when the saved workspace and the session's own directory differ. */
  sessionLookup?: "ok" | "degraded";
  autoApprove: boolean;
  notificationCount?: number;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorCode?: KiloFailureKind;
  lastNotificationErrorAt?: string;
  lastPromptPath?: string;
  lastReceiptPath?: string;
  lastExitCode?: number | null;
  lastSignal?: NodeJS.Signals | null;
  lastTimedOut?: boolean;
  lastReplyPreview?: string;
  lastStderrPreview?: string;
  lastNewSessionId?: string;
  statePath?: string;
};

/** Delivery failures stay machine-readable so the WebGUI can explain the next action. */
export class KiloCliError extends Error {
  readonly code: KiloFailureKind;
  readonly details?: Readonly<Record<string, unknown>>;
  constructor(code: KiloFailureKind, message?: string, details?: Record<string, unknown>) {
    super(message ?? code);
    this.name = "KiloCliError";
    this.code = code;
    if (details) this.details = details;
  }
}

export function kiloFailureError(failure: KiloFailure): KiloCliError {
  return new KiloCliError(failure.kind, failure.message, failure.detail ? { detail: failure.detail } : undefined);
}

export type KiloRunPlan = {
  bin: string;
  args: string[];
  cwd: string;
  usesCommandShim: boolean;
  /**
   * The message always travels on stdin. `kilo run` consumes non-TTY stdin as
   * prompt input, so no message text ever enters argv, a shell or a command line
   * length limit.
   */
  promptMode: "stdin";
  sessionId: string;
  autoApprove: boolean;
};

export type KiloRunEvents = {
  sessionId: string;
  texts: string[];
  errors: string[];
  eventTypes: Record<string, number>;
  eventCount: number;
  unparsedLines: number;
  cost?: number;
};

export type KiloSessionListResult =
  | Readonly<{ ok: true; records: readonly KiloSessionRecord[] }>
  | Readonly<{ ok: false; error: string }>;

const KILO_RECEIPT_LIMIT = 200_000;
const KILO_PREVIEW_LIMIT = 1200;

let notificationQueue: Promise<unknown> = Promise.resolve();
let memoryState: KiloDeliveryState | undefined;

/** Route field wins (`KILO_BIN`), then PATH's `kilo`. */
export function kiloBinary(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const configured = env.KILO_BIN?.trim();
  return configured || KILO_CLI_COMMAND;
}

export function kiloCwd(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.KILO_CWD?.trim() ?? "";
}

export function kiloTimeoutMs(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const value = Number(env.KILO_TIMEOUT_MS);
  return getTimeoutMs("agent.kiloCode.command", Number.isFinite(value) && value > 0 ? value : 15 * 60 * 1000);
}

export function kiloProbeTimeoutMs(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const value = Number(env.KILO_TIMEOUT_MS_PROBE);
  return getTimeoutMs("agent.kiloCode.probe", Number.isFinite(value) && value > 0 ? value : 20_000);
}

function flag(raw: string | undefined, fallback: boolean): boolean {
  const value = raw?.trim().toLowerCase();
  if (!value) return fallback;
  if (["0", "false", "off", "no"].includes(value)) return false;
  if (["1", "true", "on", "yes"].includes(value)) return true;
  return fallback;
}

/**
 * A headless `kilo run` auto-rejects every permission ask and then fails with
 * "pass --auto for autonomous use", so the default for this product is to pass
 * `--auto`. Turning it off is an explicit, visible choice: only turns that need
 * no tool approval can then complete.
 */
export function kiloAutoApprove(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return flag(env.KILO_AUTO_APPROVE, true);
}

/** Extra argv is an explicit Route value; nothing is added that widens CLI permissions. */
export function parseKiloExtraArgs(raw: string | undefined): string[] {
  const value = raw?.trim();
  if (!value) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    throw new KiloCliError("cli-error", "KILO_ARGS 必须是 JSON 字符串数组，例如 [\"--pure\"]。", {
      detail: error instanceof Error ? error.message : String(error)
    });
  }
  if (!Array.isArray(parsed) || !parsed.every(item => typeof item === "string")) {
    throw new KiloCliError("cli-error", "KILO_ARGS 必须是 JSON 字符串数组。");
  }
  return [...parsed];
}

/**
 * Builds one delivery command.
 *
 * `--dir` is deliberately not passed: the child already runs with `cwd` set to the
 * target directory, which is the same thing `--dir` would do (`process.chdir`).
 * `--session` is only added for a target the caller already confirmed, because the
 * CLI exits 1 with "Session not found" for an unknown id.
 */
export function buildKiloRunPlan(
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
  options: Readonly<{ sessionId?: string; cwd?: string; title?: string }> = {}
): KiloRunPlan {
  const bin = kiloBinary(env);
  const id = options.sessionId?.trim() ?? "";
  const args = ["run", "--format", "json"];
  if (id) args.push("--session", id);
  const title = options.title?.trim() ?? "";
  // `--title` only names a session the run creates; the CLI ignores it when resuming.
  if (title && !id) args.push("--title", title);
  const model = env.KILO_MODEL?.trim();
  if (model) args.push("--model", model);
  const agent = env.KILO_AGENT?.trim();
  if (agent) args.push("--agent", agent);
  const autoApprove = kiloAutoApprove(env);
  if (autoApprove) args.push("--auto");
  args.push(...parseKiloExtraArgs(env.KILO_ARGS));
  return {
    bin,
    args,
    cwd: options.cwd?.trim() || kiloCwd(env),
    usesCommandShim: platform === "win32" && /\.(cmd|bat)$/i.test(bin),
    promptMode: "stdin",
    sessionId: id,
    autoApprove
  };
}

// A .cmd shim crosses cmd's launch and the command script's forwarding pass.
// With the message on stdin no message content ever enters this codec, but the
// configuration argv still has to survive it.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
function commandScriptArgument(value: string): string {
  const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(CMD_META, '^$1').replace(CMD_META, '^$1');
}

function truncate(value: string, maxLength = KILO_PREVIEW_LIMIT): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
}

function errorText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (!value || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  const data = record.data && typeof record.data === "object" ? (record.data as Record<string, unknown>) : undefined;
  return (
    text(data?.message) ||
    text(record.message) ||
    text(record.name) ||
    (Object.keys(record).length > 0 ? JSON.stringify(record).slice(0, 600) : "")
  );
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Parses the documented `--format json` NDJSON stream defensively.
 *
 * Every line is one `{type, timestamp, sessionID, ...data}` event. Unknown shapes
 * stay opaque and are counted, never turned into invented content.
 */
export function parseKiloRunEvents(stdout: string): KiloRunEvents {
  const result: KiloRunEvents = { sessionId: "", texts: [], errors: [], eventTypes: {}, eventCount: 0, unparsedLines: 0 };
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let event: unknown;
    try {
      event = JSON.parse(trimmed);
    } catch {
      result.unparsedLines += 1;
      continue;
    }
    if (!event || typeof event !== "object" || Array.isArray(event)) {
      result.unparsedLines += 1;
      continue;
    }
    const record = event as Record<string, unknown>;
    result.eventCount += 1;
    const type = text(record.type);
    if (type) result.eventTypes[type] = (result.eventTypes[type] ?? 0) + 1;
    if (!result.sessionId) {
      const session = text(record.sessionID);
      if (session) result.sessionId = session;
    }
    const part = record.part && typeof record.part === "object" ? (record.part as Record<string, unknown>) : undefined;
    if (type === "text" && part) {
      const body = text(part.text);
      if (body) result.texts.push(body);
    }
    if (type === "step_finish" && part && typeof part.cost === "number" && Number.isFinite(part.cost)) {
      result.cost = part.cost;
    }
    if (type === "error") {
      const detail = errorText(record.error);
      result.errors.push(detail || "error");
    }
  }
  return result;
}

export function classifyKiloFailure(input: {
  stderr: string;
  stdout: string;
  parsed?: KiloRunEvents;
  exitCode: number | null;
  timedOut?: boolean;
}): KiloCliError {
  if (input.timedOut) {
    return new KiloCliError("timeout", "Kilo Code CLI 超过超时时间未完成，已终止本次执行；可以用原提示词文件重试。");
  }
  const parsed = input.parsed ?? parseKiloRunEvents(input.stdout);
  const combined = `${input.stderr}\n${input.stdout}`;
  const detail = truncate(
    parsed.errors[0] || firstLines(input.stderr) || firstLines(input.stdout) || `kilo 退出码 ${input.exitCode}`,
    800
  );
  if (/Session not found/i.test(combined)) {
    return new KiloCliError("session-not-found", `Kilo Code 找不到该会话：${detail}`, { detail });
  }
  if (/Failed to change directory/i.test(combined)) {
    return new KiloCliError("workspace-missing", `Kilo Code 无法进入工作目录：${detail}`, { detail });
  }
  if (/auto-rejected permission|pass --auto for autonomous use|permission requested:/i.test(combined)) {
    return new KiloCliError(
      "permission-required",
      `Kilo Code 在非交互模式下拒绝了权限询问，本次执行被判定为失败：${detail}。在 Route 里启用「自动批准（--auto）」，或改用需要工具调用的回合更少的任务。`,
      { detail }
    );
  }
  if (/run ended without an assistant message/i.test(combined)) {
    return new KiloCliError("no-output", `Kilo Code 结束但没有产出任何助手消息：${detail}`, { detail });
  }
  if (/ENOENT|not recognized as an internal or external command|could not be found/i.test(combined)) {
    return new KiloCliError("not-installed", "找不到 kilo 可执行文件，请填写 CLI 路径或执行 `npm install -g @kilocode/cli`。", { detail });
  }
  if (/\b401\b|\b403\b|ProviderAuthError|ProviderAuthMissing|invalid api key|no credentials|not authenticated|unauthori[sz]ed|api key expired/i.test(combined)) {
    return new KiloCliError("auth-required", `Kilo Code 凭据无效或缺失：${detail}。先运行 \`kilo auth login\`。`, { detail });
  }
  return new KiloCliError("cli-error", `Kilo Code 执行失败：${detail}`, { detail, exitCode: input.exitCode });
}

function firstLines(value: string, count = 6): string {
  return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, count).join(" ");
}

export type KiloProcessOutcome = {
  stdout: string;
  stderr: string;
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
};

/** The admitted request owns the child until its process and stdio both close. */
export function waitForKiloProcess(child: ChildProcess, timeoutMs: number, stopProcessTree = stopChildProcessTree): Promise<KiloProcessOutcome> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let processError: Error | undefined;
    let termination: Promise<void> | undefined;
    const timer = setTimeout(() => {
      termination = Promise.resolve().then(() => stopProcessTree(child));
      void termination.catch(() => undefined);
    }, timeoutMs);

    child.stdout?.on("data", (data: Buffer) => { stdout += data.toString(); });
    child.stderr?.on("data", (data: Buffer) => { stderr += data.toString(); });
    child.once("error", error => { processError = error; });
    child.once("close", async (code, signal) => {
      clearTimeout(timer);
      if (termination) {
        try { await termination; }
        catch (cause) {
          reject(new KiloCliError("timeout", `Kilo Code CLI 超时后进程树未能结束：${(cause as Error).message}`));
          return;
        }
        resolve({ stdout, stderr, code, signal, timedOut: true });
        return;
      }
      if (processError) {
        reject(new KiloCliError(
          "not-installed",
          `无法启动 Kilo Code CLI：${processError.message}。执行 \`npm install -g @kilocode/cli\` 安装，或在 Route 里填写 CLI 路径。`
        ));
        return;
      }
      resolve({ stdout, stderr, code, signal, timedOut: false });
    });
  });
}

function spawnKilo(plan: KiloRunPlan, prompt: string, timeoutMs: number): Promise<KiloProcessOutcome> {
  const commandLine = plan.usesCommandShim
    ? [plan.bin.replace(CMD_META, "^$1"), ...plan.args.map(commandScriptArgument)].join(" ")
    : "";
  const child = spawn(
    plan.usesCommandShim ? process.env.ComSpec || "cmd.exe" : plan.bin,
    plan.usesCommandShim ? ["/d", "/s", "/c", `"${commandLine}"`] : plan.args,
    {
      cwd: plan.cwd,
      env: process.env,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      ...(plan.usesCommandShim ? { windowsVerbatimArguments: true } : {})
    }
  );
  const outcome = waitForKiloProcess(child, timeoutMs);
  child.stdin?.on("error", () => { /* A closed pipe surfaces through the exit code. */ });
  child.stdin?.end(prompt, "utf8");
  return outcome;
}

function runKiloCommand(
  bin: string,
  args: readonly string[],
  timeoutMs: number,
  cwd?: string
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const usesCommandShim = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
  const commandLine = usesCommandShim ? [bin.replace(CMD_META, "^$1"), ...args.map(commandScriptArgument)].join(" ") : "";
  return new Promise(resolve => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      resolve({ code, stdout, stderr });
    };
    let child: ChildProcess;
    try {
      child = spawn(
        usesCommandShim ? process.env.ComSpec || "cmd.exe" : bin,
        usesCommandShim ? ["/d", "/s", "/c", `"${commandLine}"`] : [...args],
        {
          ...(cwd ? { cwd } : {}),
          env: process.env,
          shell: false,
          windowsHide: true,
          ...(usesCommandShim ? { windowsVerbatimArguments: true } : {})
        }
      );
    } catch (error) {
      stderr = error instanceof Error ? error.message : String(error);
      finish(null);
      return;
    }
    const timer = setTimeout(() => { finish(null); void stopChildProcessTree(child).catch(() => undefined); }, timeoutMs);
    child.stdout?.on("data", (data: Buffer) => { stdout += data.toString(); });
    child.stderr?.on("data", (data: Buffer) => { stderr += data.toString(); });
    child.once("error", error => { stderr ||= error.message; clearTimeout(timer); finish(null); });
    child.once("close", code => { clearTimeout(timer); finish(code); });
    child.stdin?.on("error", () => { /* A closed pipe surfaces through the exit code. */ });
    child.stdin?.end();
  });
}

/**
 * Reads the real saved-session list across all projects.
 *
 * `--all` is required: without it `kilo session list` is scoped to the process
 * directory, so a session that belongs to another workspace would look missing.
 * This is read-only; only `kilo session delete` mutates sessions.
 */
export async function readKiloSessionList(
  options: Readonly<{ bin?: string; limit?: number; timeoutMs?: number; cwd?: string }> = {}
): Promise<KiloSessionListResult> {
  const bin = options.bin?.trim() || kiloBinary();
  const limit = options.limit ?? KILO_SESSION_LIMIT;
  const timeoutMs = options.timeoutMs ?? kiloProbeTimeoutMs();
  const args = ["session", "list", "--format", "json", "--all", "-n", String(limit)];
  const result = await runKiloCommand(bin, args, timeoutMs, options.cwd);
  if (result.code !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim();
    return {
      ok: false,
      error: detail
        ? `kilo session list 退出码 ${result.code ?? "null"}：${truncate(detail, 600)}`
        : `kilo session list 失败（退出码 ${result.code ?? "null"}）`
    };
  }
  const records = parseKiloSessionListJson(result.stdout);
  if (!records) return { ok: false, error: "无法解析 `kilo session list --format json` 的输出：它不是会话数组。" };
  return { ok: true, records };
}

export async function exportKiloSession(sessionId: string): Promise<unknown> {
  if (!/^ses_[A-Za-z0-9_-]+$/.test(sessionId)) throw new Error("An exact Kilo Code session ID is required.");
  const result = await runKiloCommand(kiloBinary(), ["export", sessionId], kiloProbeTimeoutMs());
  if (result.code !== 0) throw new Error(`Kilo Code session export failed (${result.code ?? "timeout"}): ${truncate(result.stderr.trim(), 600)}`);
  try { return JSON.parse(result.stdout); }
  catch { throw new Error("Kilo Code CLI did not return a JSON session export."); }
}

function statePathFor(dataDir = config.dataDir): string {
  return path.join(dataDir, "kilo-code-state.json");
}

function baseState(source = "", cwd = ""): KiloDeliveryState {
  return {
    agentAdapterType: "kiloCode",
    monitorThreadName: "Kilo Code",
    monitorThreadSource: source,
    monitorProjectPath: cwd,
    bound: false,
    deliveryMode: "kilo-cli-one-shot",
    autoApprove: kiloAutoApprove(),
    statePath: statePathFor()
  };
}

function readState(): KiloDeliveryState {
  memoryState ??= baseState(kiloBinary(), kiloCwd());
  return memoryState;
}

function writeState(state: KiloDeliveryState): void {
  memoryState = state;
  reportAgentState("kiloCode", state);
}

function auditWrite(event: string, kind: string, id: string, outcome: "committed" | "failed", error?: unknown): void {
  recordDataMutationAudit({
    level: outcome === "failed" ? "error" : "info",
    group: "agent-session",
    event,
    owner: "kiloCode",
    action: "write-delivery-record",
    target: { type: `kilo-${kind}`, id },
    dataSource: { kind: "ledger", id },
    outcome,
    ...(error === undefined ? {} : { error })
  });
}

function writeFileAudited(filePath: string, body: string, kind: string): void {
  const id = path.basename(filePath);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, body, "utf8");
    auditWrite(`kilo_${kind}_written`, kind, id, "committed");
  } catch (error) {
    auditWrite(`kilo_${kind}_write_failed`, kind, id, "failed", error);
    throw new KiloCliError("cli-error", `无法写入 Kilo Code ${kind === "prompt" ? "提示词" : "回执"}文件：${(error as Error).message}`);
  }
}

function appendReceiptAudited(filePath: string, item: unknown): void {
  const id = path.basename(filePath);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${JSON.stringify(item)}\n`, "utf8");
    auditWrite("kilo_receipt_appended", "receipt", id, "committed");
  } catch (error) {
    auditWrite("kilo_receipt_append_failed", "receipt", id, "failed", error);
    // A receipt ledger failure must not turn a completed run into a lost delivery.
  }
}

export type KiloNotifyOptions = Readonly<{
  sessionId?: string;
  title?: string;
  cwd?: string;
}>;

/**
 * One real delivery: a single `kilo run --format json` child process.
 *
 * A saved session id continues that session; without one the CLI creates a new
 * session and the created ID is read back from the event stream.
 */
export function notifyKilo(message: string, options: KiloNotifyOptions = {}): Promise<KiloDeliveryState> {
  const run = notificationQueue.catch(() => undefined).then(() => notifyKiloInternal(message, options));
  notificationQueue = run.catch(() => undefined);
  return run;
}

async function notifyKiloInternal(message: string, options: KiloNotifyOptions): Promise<KiloDeliveryState> {
  if (!message.trim()) throw new KiloCliError("cli-error", "投递内容为空，未执行 Kilo Code CLI。");
  const state = readState();
  const plan = buildKiloRunPlan(process.env, process.platform, {
    ...(options.sessionId?.trim() ? { sessionId: options.sessionId.trim() } : {}),
    ...(options.cwd?.trim() ? { cwd: options.cwd.trim() } : {}),
    ...(options.title?.trim() ? { title: options.title.trim() } : {})
  });
  if (!plan.cwd) {
    throw new KiloCliError("workspace-missing", "还没有选择 Kilo Code 的工作目录：请在 Route 里指定本轮执行目录。");
  }
  if (!fs.existsSync(plan.cwd)) {
    throw new KiloCliError("workspace-missing", `Kilo Code 工作目录不存在：${plan.cwd}。请在 Route 里重新选择工作目录。`);
  }

  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`;
  const promptPath = path.join(config.dataDir, "kilo-code-prompts", `${id}.txt`);
  const receiptPath = path.join(config.dataDir, "kilo-code-receipts.jsonl");
  writeFileAudited(promptPath, message, "prompt");

  const running: KiloDeliveryState = {
    ...state,
    monitorThreadSource: plan.bin,
    monitorProjectPath: plan.cwd,
    autoApprove: plan.autoApprove,
    lastPromptPath: promptPath,
    lastReceiptPath: receiptPath,
    ...(plan.sessionId ? { bound: true, sessionId: plan.sessionId, sessionReason: "id" as const } : {})
  };

  let outcome: KiloProcessOutcome;
  try {
    outcome = await spawnKilo(plan, message, kiloTimeoutMs());
  } catch (error) {
    // A spawn failure with a missing cwd is a workspace problem, not a missing CLI:
    // the same ENOENT would otherwise send the user to reinstall the wrong thing.
    if (error instanceof KiloCliError && error.code === "not-installed" && !fs.existsSync(plan.cwd)) {
      const failure = new KiloCliError("workspace-missing", `Kilo Code 工作目录不存在：${plan.cwd}。请在 Route 里重新选择工作目录。`);
      writeState({
        ...running,
        lastNotificationError: failure.message,
        lastNotificationErrorCode: failure.code,
        lastNotificationErrorAt: new Date().toISOString()
      });
      throw failure;
    }
    throw error;
  }
  const parsed = parseKiloRunEvents(outcome.stdout);
  const receipt = {
    id,
    time: now.toISOString(),
    bin: plan.bin,
    // The message never sits in argv, so the whole argv is safe to record.
    args: plan.args,
    promptMode: plan.promptMode,
    sessionId: plan.sessionId,
    reportedSessionId: parsed.sessionId || null,
    cwd: plan.cwd,
    autoApprove: plan.autoApprove,
    promptPath,
    exitCode: outcome.code,
    signal: outcome.signal,
    timedOut: outcome.timedOut,
    outlierLines: parsed.unparsedLines,
    events: parsed.eventCount,
    eventTypes: parsed.eventTypes,
    stdout: truncate(outcome.stdout, KILO_RECEIPT_LIMIT),
    stderr: truncate(outcome.stderr, KILO_RECEIPT_LIMIT)
  };
  appendReceiptAudited(receiptPath, receipt);

  const failed = outcome.timedOut
    || Boolean(outcome.signal)
    || (outcome.code !== null && outcome.code !== 0)
    || parsed.errors.length > 0;
  if (failed) {
    const failure = classifyKiloFailure({
      stderr: outcome.stderr,
      stdout: outcome.stdout,
      parsed,
      exitCode: outcome.code,
      timedOut: outcome.timedOut
    });
    writeState({
      ...running,
      bound: Boolean(plan.sessionId),
      lastNotificationError: failure.message,
      lastNotificationErrorCode: failure.code,
      lastNotificationErrorAt: new Date().toISOString(),
      lastExitCode: outcome.code,
      lastSignal: outcome.signal,
      lastTimedOut: outcome.timedOut,
      lastStderrPreview: truncate(outcome.stderr)
    });
    throw failure;
  }

  if (!parsed.sessionId || (plan.sessionId && plan.sessionId !== parsed.sessionId)) {
    const message = parsed.sessionId
      ? "Kilo Code 返回的会话 ID 与原绑定不一致。请先核对原会话。"
      : "Kilo Code CLI 已退出，未返回本轮会话 ID。请先在 Kilo Code 中核对本轮消息。";
    writeState({
      ...running,
      lastNotificationError: message,
      lastNotificationErrorCode: undefined,
      lastNotificationErrorAt: new Date().toISOString(),
      lastExitCode: outcome.code,
      lastSignal: outcome.signal,
      lastTimedOut: false
    });
    throw Object.assign(new Error(message), { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: plan.sessionId || undefined });
  }

  const delivered: KiloDeliveryState = {
    ...running,
    bound: true,
    sessionId: parsed.sessionId,
    ...(plan.sessionId
      ? { sessionReason: "id" as const }
      : { sessionReason: "created" as const, lastNewSessionId: parsed.sessionId }),
    notificationCount: (state.notificationCount ?? 0) + 1,
    lastNotificationAt: new Date().toISOString(),
    lastNotificationError: undefined,
    lastNotificationErrorCode: undefined,
    lastNotificationErrorAt: undefined,
    lastExitCode: outcome.code,
    lastSignal: outcome.signal,
    lastTimedOut: false,
    lastReplyPreview: truncate(parsed.texts.join("\n").trim()) || undefined,
    lastStderrPreview: truncate(outcome.stderr)
  };
  writeState(delivered);
  return delivered;
}

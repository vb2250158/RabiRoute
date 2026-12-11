import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { config } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import { ROO_CODE_CLI_COMMAND, rooCodeProvider, type RooCodeProvider } from "./rooCodeDiscovery.js";
import { parseRooCodeSessionsJson, type RooCodeSessionList } from "./rooCodeSessions.js";

/** Control-event codes the CLI emits for a delivery that did not complete. */
const FAILED_CONTROL_CODES = new Set([
  "task_failed",
  "task_aborted",
  "task_error",
  "client_error",
  "no_active_task",
  "task_busy",
  "cancel_error"
]);

/**
 * Delivery state. Roo Code can continue a saved task through `--session-id`, so this
 * state records the session that was actually addressed plus the id a create-mode
 * delivery produced.
 */
export type RooCodeDeliveryState = {
  agentAdapterType: "rooCode";
  monitorThreadName: string;
  monitorThreadSource: string;
  monitorProjectPath: string;
  bound: boolean;
  deliveryMode: "roo-code-cli-print" | "roo-code-cli-stdin-stream";
  sessionId?: string;
  sessionReason?: "id" | "name" | "created";
  provider?: RooCodeProvider;
  notificationCount?: number;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorAt?: string;
  lastPromptPath?: string;
  lastReceiptPath?: string;
  lastExitCode?: number | null;
  lastSignal?: NodeJS.Signals | null;
  lastTimedOut?: boolean;
  lastStdoutPreview?: string;
  lastStderrPreview?: string;
  statePath?: string;
};

/**
 * Both documented transports are one `roo` process per delivery. Message content never
 * enters argv: `print` mode reads it through `--prompt-file`, and `stdin-stream` mode
 * reads it as an NDJSON `message` command.
 */
export type RooCodeExecPlan = {
  bin: string;
  args: string[];
  cwd: string;
  usesCommandShim: boolean;
  transport: "print" | "stdin-stream";
  sessionId: string;
  /** NDJSON lines written to stdin for `stdin-stream` mode, empty for `print` mode. */
  stdinLines: readonly string[];
};

export type RooCodeJsonlSummary = {
  lines: number;
  events: number;
  errorMessages: string[];
  controlCodes: string[];
  lastText: string;
  resultSuccess?: boolean;
};

export type RooCodeSessionsReadResult = Readonly<{ ok: true; list: RooCodeSessionList } | { ok: false; error: string }>;

const ROO_CODE_RECEIPT_LIMIT = 200_000;
const ROO_CODE_PREVIEW_LIMIT = 1200;
let notificationQueue: Promise<void> = Promise.resolve();
let memoryState: RooCodeDeliveryState | undefined;

function baseState(source = "", cwd = ""): RooCodeDeliveryState {
  return {
    agentAdapterType: "rooCode",
    monitorThreadName: "Roo Code CLI",
    monitorThreadSource: source,
    monitorProjectPath: cwd,
    bound: false,
    deliveryMode: "roo-code-cli-print",
    statePath: path.join(config.dataDir, "roo-code-state.json")
  };
}

function readState(): RooCodeDeliveryState {
  memoryState ??= baseState(rooCodeBinary(), rooCodeWorkspace());
  return memoryState;
}

function writeState(state: RooCodeDeliveryState): void {
  memoryState = state;
  reportAgentState("rooCode", state);
}

/** Route field wins (mapped to `ROO_BIN`), then PATH's `roo`. */
export function rooCodeBinary(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const configured = env.ROO_BIN?.trim();
  return configured || ROO_CODE_CLI_COMMAND;
}

export function rooCodeWorkspace(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.ROO_CWD?.trim() || config.codexCwd;
}

export function rooCodeTimeoutMs(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const value = Number(env.ROO_TIMEOUT_MS);
  return getTimeoutMs("agent.rooCode.command", Number.isFinite(value) && value > 0 ? value : 15 * 60 * 1000);
}

/** Extra argv is an explicit Route value; nothing is added that widens CLI permissions. */
export function parseRooCodeExtraArgs(raw: string | undefined): string[] {
  const value = raw?.trim();
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (Array.isArray(parsed) && parsed.every(item => typeof item === "string")) return [...parsed];
    throw new Error("ROO_ARGS must be a JSON array of strings.");
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error("ROO_ARGS must be a JSON array of strings.", { cause: error });
    throw error;
  }
}

function booleanFlag(raw: string | undefined): boolean {
  const value = raw?.trim().toLowerCase() ?? "";
  return value === "1" || value === "true" || value === "on" || value === "yes";
}

/** Flags shared by both transports: workspace, provider, model, mode and explicit extras. */
function commonFlags(env: Readonly<Record<string, string | undefined>>): string[] {
  const args = ["-w", rooCodeWorkspace(env), "--provider", rooCodeProvider(env)];
  const model = env.ROO_MODEL?.trim();
  if (model) args.push("--model", model);
  const mode = env.ROO_MODE?.trim();
  if (mode) args.push("--mode", mode);
  // Only an explicit Route value enables approval; the CLI's own default is left alone.
  if (booleanFlag(env.ROO_REQUIRE_APPROVAL)) args.push("--require-approval");
  args.push(...parseRooCodeExtraArgs(env.ROO_ARGS));
  return args;
}

/**
 * Create-mode delivery.
 *
 * `--prompt-file` keeps the whole message out of argv (Windows still caps a command line
 * at 32767 characters) and is documented for `--print`. `--output-format json` makes the
 * run non-interactive and returns one `{"type":"result"}` object.
 *
 * `--create-with-session-id` is what makes the next delivery able to continue this task:
 * the id is chosen here instead of being read back from a list whose newest entry may
 * already belong to someone else.
 */
export function buildRooCodeCreatePlan(
  promptPath: string,
  sessionIdToCreate: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform
): RooCodeExecPlan {
  const bin = rooCodeBinary(env);
  const created = sessionIdToCreate.trim();
  const args = ["--print", "--output-format", "json", "--prompt-file", promptPath];
  if (created) args.push("--create-with-session-id", created);
  args.push(...commonFlags(env));
  return {
    bin,
    args,
    cwd: rooCodeWorkspace(env),
    usesCommandShim: platform === "win32" && /\.(cmd|bat)$/i.test(bin),
    transport: "print",
    sessionId: created,
    stdinLines: []
  };
}

/**
 * Resume-mode delivery.
 *
 * The CLI refuses a prompt together with `--session-id` (that form only opens the TUI),
 * so the documented programmatic way to add content to an existing task is
 * `--print --stdin-prompt-stream` plus an NDJSON `message` command. `shutdown` is
 * deliberately not sent: the CLI cancels an active task when it shuts down.
 */
export function buildRooCodeResumePlan(
  prompt: string,
  sessionId: string,
  requestId: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform
): RooCodeExecPlan {
  const bin = rooCodeBinary(env);
  const id = sessionId.trim();
  const args = [
    "--print",
    "--output-format",
    "stream-json",
    "--stdin-prompt-stream",
    "--session-id",
    id,
    ...commonFlags(env)
  ];
  return {
    bin,
    args,
    cwd: rooCodeWorkspace(env),
    usesCommandShim: platform === "win32" && /\.(cmd|bat)$/i.test(bin),
    transport: "stdin-stream",
    sessionId: id,
    stdinLines: [JSON.stringify({ command: "message", requestId, prompt })]
  };
}

// Configuration argv crosses cmd's launch and the command script's forwarding pass.
// Message content never does: it travels through `--prompt-file` or stdin.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
function commandScriptArgument(value: string): string {
  const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(CMD_META, '^$1').replace(CMD_META, '^$1');
}

function truncate(value: string, maxLength = ROO_CODE_PREVIEW_LIMIT): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
}

function textOf(record: Record<string, unknown>): string {
  for (const key of ["content", "text", "message", "output_text", "delta"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return "";
}

/**
 * Parses both documented output shapes defensively:
 * - `json` mode: one `{"type":"result","success":…,"content":…,"events":[…]}` object;
 * - `stream-json` mode: NDJSON events with `type`, `content`, `code`, `subtype`.
 * Unknown shapes stay opaque instead of being guessed into a success.
 */
export function summarizeRooCodeOutput(stdout: string): RooCodeJsonlSummary {
  const trimmed = stdout.trim();
  const summary: RooCodeJsonlSummary = { lines: 0, events: 0, errorMessages: [], controlCodes: [], lastText: "" };
  if (!trimmed) return summary;

  const pushError = (detail: string): void => {
    const value = detail.trim();
    if (value) summary.errorMessages.push(value.slice(0, 400));
  };

  const consume = (value: unknown): void => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const record = value as Record<string, unknown>;
    summary.events += 1;
    const type = typeof record.type === "string" ? record.type.toLowerCase() : "";
    const subtype = typeof record.subtype === "string" ? record.subtype.toLowerCase() : "";
    const code = typeof record.code === "string" ? record.code : "";
    if (code) summary.controlCodes.push(code);

    if (type === "result") {
      summary.resultSuccess = record.success === true;
      const content = textOf(record);
      if (content) summary.lastText = content;
      if (record.success === false) pushError(content || "Roo Code CLI 报告任务失败（result.success=false）。");
      if (Array.isArray(record.events)) for (const event of record.events) consume(event);
      return;
    }
    if (type === "error") {
      pushError(textOf(record) || (typeof record.error === "string" ? record.error : ""));
      return;
    }
    if (type === "control") {
      if (subtype === "error") pushError(textOf(record) || `控制事件错误（${code || "unknown"}）。`);
      if (subtype === "done" && FAILED_CONTROL_CODES.has(code)) pushError(textOf(record) || `控制事件结束码 ${code}。`);
      if (subtype === "done" && code === "task_completed" && record.success === true) summary.resultSuccess = true;
      return;
    }
    const content = textOf(record);
    if (content) summary.lastText = content;
  };

  // `json` mode is a single object; anything else is treated as NDJSON.
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        summary.lines = 1;
        consume(parsed);
        return summary;
      }
    } catch {
      // Fall through to line-by-line parsing.
    }
  }

  const lines = trimmed.split(/\r?\n/).filter(line => line.trim() !== "");
  summary.lines = lines.length;
  for (const line of lines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    consume(parsed);
  }
  return summary;
}

function auditWrite(event: string, kind: string, id: string, outcome: "committed" | "failed", error?: unknown): void {
  recordDataMutationAudit({
    level: outcome === "failed" ? "error" : "info",
    group: "agent-session",
    event,
    owner: "rooCode",
    action: "write-delivery-record",
    target: { type: `rooCode-${kind}`, id },
    dataSource: { kind: "ledger", id },
    outcome,
    ...(error === undefined ? {} : { error })
  });
}

function writeFileAudited(filePath: string, text: string, kind: string): void {
  const id = path.basename(filePath);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, text, "utf8");
    auditWrite(`rooCode_${kind}_written`, kind, id, "committed");
  } catch (error) {
    auditWrite(`rooCode_${kind}_write_failed`, kind, id, "failed", error);
    throw error;
  }
}

function appendReceiptAudited(filePath: string, item: unknown): void {
  const id = path.basename(filePath);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${JSON.stringify(item)}\n`, "utf8");
    auditWrite("rooCode_receipt_appended", "receipt", id, "committed");
  } catch (error) {
    auditWrite("rooCode_receipt_append_failed", "receipt", id, "failed", error);
    throw error;
  }
}

/** The admitted request owns the child until its process and stdio both close. */
export function waitForRooCodeProcess(child: ChildProcess, timeoutMs: number, stopProcessTree = stopChildProcessTree): Promise<{
  stdout: string; stderr: string; code: number | null; signal: NodeJS.Signals | null; timedOut: boolean;
}> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let processError: Error | undefined;
    let termination: Promise<void> | undefined;
    const timer = setTimeout(() => {
      termination = Promise.resolve().then(() => stopProcessTree(child));
      void termination.catch(() => undefined);
    }, timeoutMs);

    child.stdout?.on("data", data => { stdout += data.toString(); });
    child.stderr?.on("data", data => { stderr += data.toString(); });
    child.once("error", error => { processError = error; });
    child.once("close", async (code, signal) => {
      clearTimeout(timer);
      if (termination) {
        try { await termination; }
        catch (cause) { reject(new Error(`Roo Code CLI timed out after ${timeoutMs}ms. Process tree termination failed.`, { cause })); return; }
        resolve({ stdout, stderr, code, signal, timedOut: true });
        return;
      }
      if (processError) {
        reject(new Error(`Roo Code CLI failed to start. Install it with the official install script or set the Route CLI path. ${processError.message}`));
        return;
      }
      resolve({ stdout, stderr, code, signal, timedOut: false });
    });
  });
}

function spawnRooCode(plan: RooCodeExecPlan, timeoutMs: number) {
  const commandLine = plan.usesCommandShim
    ? [plan.bin.replace(CMD_META, '^$1'), ...plan.args.map(commandScriptArgument)].join(" ")
    : "";
  const child = spawn(
    plan.usesCommandShim ? process.env.ComSpec || "cmd.exe" : plan.bin,
    plan.usesCommandShim ? ["/d", "/s", "/c", `"${commandLine}"`] : [...plan.args],
    {
      cwd: plan.cwd,
      env: process.env,
      shell: false,
      windowsHide: true,
      ...(plan.usesCommandShim ? { windowsVerbatimArguments: true } : {})
    }
  );
  const outcome = waitForRooCodeProcess(child, timeoutMs);
  // Stdin is always closed: `print` mode reads no stdin, and `stdin-stream` mode ends its
  // command loop on EOF, which is also when the CLI settles the running task.
  if (plan.stdinLines.length > 0) child.stdin?.end(`${plan.stdinLines.join("\n")}\n`, "utf8");
  else child.stdin?.end();
  return outcome;
}

function runRooCodeListSessions(bin: string, workspace: string, timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const usesCommandShim = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
  const args = ["list", "sessions", "--format", "json", "-w", workspace];
  const commandLine = usesCommandShim
    ? [bin.replace(CMD_META, '^$1'), ...args.map(commandScriptArgument)].join(" ")
    : "";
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
        usesCommandShim ? ["/d", "/s", "/c", `"${commandLine}"`] : args,
        {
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
    child.stdout?.on("data", data => { stdout += data.toString(); });
    child.stderr?.on("data", data => { stderr += data.toString(); });
    child.once("error", error => { stderr ||= error.message; clearTimeout(timer); finish(null); });
    child.once("close", code => { clearTimeout(timer); finish(code); });
    child.stdin?.end();
  });
}

/**
 * Reads the real saved-session list for one workspace.
 *
 * Read-only: `roo list sessions` only reads `tasks/_index.json` and
 * `tasks/<id>/history_item.json`; it never creates, updates or deletes a task. The CLI
 * filters by `-w`, so callers must pass the workspace they care about.
 */
export async function readRooCodeSessions(
  options: Readonly<{ bin?: string; workspace?: string; timeoutMs?: number }> = {}
): Promise<RooCodeSessionsReadResult> {
  const bin = options.bin?.trim() || rooCodeBinary();
  const workspace = options.workspace?.trim() || rooCodeWorkspace();
  if (!workspace) return { ok: false, error: "没有工作目录：Roo Code CLI 的会话列表按工作区读取，请先选择工作目录。" };
  if (!fs.existsSync(workspace)) return { ok: false, error: `工作目录不存在：${workspace}` };
  const timeoutMs = options.timeoutMs ?? getTimeoutMs("agent.rooCode.sessions", 20_000);
  const result = await runRooCodeListSessions(bin, workspace, timeoutMs);
  if (result.code !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim();
    return { ok: false, error: detail ? `roo list sessions 退出码 ${result.code ?? "null"}：${truncate(detail, 600)}` : `roo list sessions 失败（退出码 ${result.code ?? "null"}）` };
  }
  const list = parseRooCodeSessionsJson(result.stdout);
  if (!list) return { ok: false, error: "无法解析 `roo list sessions --format json` 的输出：它不是 {workspace, sessions[]}。" };
  return { ok: true, list };
}

export type RooCodeNotifyOutcome = Readonly<{ sessionId: string; sessionReason: "id" | "name" | "created" }>;
export type RooCodeNotifyOptions = Readonly<{ sessionId?: string; sessionReason?: "id" | "name"; workspace?: string }>;

export async function notifyRooCode(
  message: string,
  options: RooCodeNotifyOptions = {}
): Promise<RooCodeNotifyOutcome> {
  const previous = notificationQueue.catch(() => undefined);
  const run = previous.then(() => notifyRooCodeInternal(message, options));
  notificationQueue = run.then(() => undefined, () => undefined);
  return run;
}

async function notifyRooCodeInternal(
  message: string,
  options: RooCodeNotifyOptions
): Promise<RooCodeNotifyOutcome> {
  const state = readState();
  const resumeId = options.sessionId?.trim() ?? "";
  // A create-mode delivery chooses the task UUID up front so the next delivery can
  // continue exactly this task instead of guessing from a list's newest entry.
  const createdSessionId = resumeId ? "" : randomUUID();
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(config.dataDir, "roo-code-prompts", `${id}.txt`);
  const receiptPath = path.join(config.dataDir, "roo-code-receipts.jsonl");
  writeFileAudited(promptPath, message, "prompt");

  // Create mode reads the prompt file; resume mode carries it as an NDJSON command.
  const env = options.workspace?.trim() ? { ...process.env, ROO_CWD: options.workspace.trim() } : process.env;
  const plan = resumeId
    ? buildRooCodeResumePlan(message, resumeId, `rabi-${now.getTime()}`, env, process.platform)
    : buildRooCodeCreatePlan(promptPath, createdSessionId, env, process.platform);

  const cwdState: RooCodeDeliveryState = {
    ...state,
    monitorThreadSource: plan.bin,
    monitorProjectPath: plan.cwd,
    deliveryMode: plan.transport === "print" ? "roo-code-cli-print" : "roo-code-cli-stdin-stream",
    lastPromptPath: promptPath,
    provider: rooCodeProvider(process.env),
    ...(resumeId ? { bound: true, sessionId: resumeId, sessionReason: options.sessionReason ?? "id" } : {})
  };
  try {
    if (!fs.existsSync(plan.cwd)) {
      throw new Error(`Roo Code 工作目录不存在：${plan.cwd}。请在 Route 里重新选择工作目录。`);
    }
    const result = await spawnRooCode(plan, rooCodeTimeoutMs());
    const summary = summarizeRooCodeOutput(result.stdout);
    const receipt = {
      id,
      time: now.toISOString(),
      bin: plan.bin,
      args: plan.args,
      transport: plan.transport,
      sessionId: plan.sessionId,
      cwd: plan.cwd,
      promptPath,
      exitCode: result.code,
      signal: result.signal,
      timedOut: result.timedOut,
      eventLines: summary.lines,
      events: summary.events,
      controlCodes: summary.controlCodes,
      resultSuccess: summary.resultSuccess,
      stdout: truncate(result.stdout, ROO_CODE_RECEIPT_LIMIT),
      stderr: truncate(result.stderr, ROO_CODE_RECEIPT_LIMIT)
    };
    appendReceiptAudited(receiptPath, receipt);

    if (result.timedOut) {
      throw Object.assign(new Error(`Roo Code CLI 超过 ${rooCodeTimeoutMs()}ms 未完成。请在原任务核对本次消息。`), {
        code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: resumeId || createdSessionId
      });
    }
    // A control error can arrive with exit code 0 (the CLI keeps streaming and ends on
    // stdin EOF), so the control codes are checked before the exit code is trusted.
    if (summary.errorMessages.length > 0) {
      throw new Error(`Roo Code CLI 报告错误：${truncate(summary.errorMessages[0], 800)}`);
    }
    if (result.code !== 0) {
      const detail = result.stderr.trim() || result.stdout.trim();
      throw new Error(`Roo Code CLI 退出码 ${result.code ?? "null"}：${truncate(detail, 800) || "无输出"}`);
    }
    if (summary.resultSuccess === false) {
      throw new Error("Roo Code CLI 报告任务失败（result.success=false），详情见回执账本。");
    }
    if (summary.resultSuccess !== true) {
      throw Object.assign(new Error("Roo Code CLI 已退出，但未返回任务完成事件。请在原任务核对本次消息。"), {
        code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: resumeId || createdSessionId
      });
    }

    const finalSessionId = resumeId || createdSessionId;
    const finalReason: "id" | "name" | "created" = resumeId ? (options.sessionReason ?? "id") : "created";
    writeState({
      ...cwdState,
      bound: Boolean(finalSessionId),
      ...(finalSessionId ? { sessionId: finalSessionId, sessionReason: finalReason } : {}),
      notificationCount: (state.notificationCount ?? 0) + 1,
      lastNotificationAt: new Date().toISOString(),
      lastNotificationError: undefined,
      lastNotificationErrorAt: undefined,
      lastReceiptPath: receiptPath,
      lastExitCode: result.code,
      lastSignal: result.signal,
      lastTimedOut: false,
      lastStdoutPreview: truncate(summary.lastText || result.stdout),
      lastStderrPreview: truncate(result.stderr)
    });
    return { sessionId: finalSessionId, sessionReason: finalReason };
  } catch (error) {
    writeState({
      ...cwdState,
      lastNotificationError: error instanceof Error ? error.message : String(error),
      lastNotificationErrorAt: new Date().toISOString(),
      lastReceiptPath: receiptPath
    });
    throw error;
  }
}

import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { config } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import { CLINE_CLI_COMMAND, CLINE_HISTORY_LIMIT } from "./clineDiscovery.js";
import { parseClineHistoryJson, type ClineHistoryRecord } from "./clineSessions.js";

/**
 * Delivery state. Unlike a one-shot-only adapter, Cline can continue a saved
 * session through `cline --id`, so this state records the session it actually
 * addressed plus the id a create-mode delivery produced.
 */
export type ClineDeliveryState = {
  agentAdapterType: "cline";
  monitorThreadName: string;
  monitorThreadSource: string;
  monitorProjectPath: string;
  bound: boolean;
  deliveryMode: "cline-cli-oneshot";
  sessionId?: string;
  sessionReason?: "id" | "name" | "created";
  notificationCount?: number;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorAt?: string;
  lastBindingWarning?: string;
  lastPromptPath?: string;
  lastReceiptPath?: string;
  lastExitCode?: number | null;
  lastSignal?: NodeJS.Signals | null;
  lastTimedOut?: boolean;
  lastStdoutPreview?: string;
  lastStderrPreview?: string;
  statePath?: string;
};

export type ClineExecPlan = {
  bin: string;
  args: string[];
  cwd: string;
  usesCommandShim: boolean;
  /**
   * `argv` is the documented one-shot form (`cline "<prompt>"`). `stdin` is used for
   * oversized messages because `--json` explicitly accepts "either a prompt argument
   * or piped stdin", and Windows caps a command line at 32767 characters.
   */
  promptMode: "argv" | "stdin";
  sessionId: string;
};

export type ClineJsonlSummary = {
  lines: number;
  events: number;
  errorMessages: string[];
  lastText: string;
  sessionIds: string[];
};

const CLINE_RECEIPT_LIMIT = 200_000;
const CLINE_PREVIEW_LIMIT = 1200;
/** Leaves headroom under the Windows 32767-character command line for bin and flags. */
const CLINE_ARGV_PROMPT_LIMIT = 24_000;
let notificationQueue: Promise<string | undefined> = Promise.resolve(undefined);
let memoryState: ClineDeliveryState | undefined;

function baseState(source = "", cwd = ""): ClineDeliveryState {
  return {
    agentAdapterType: "cline",
    monitorThreadName: "Cline CLI",
    monitorThreadSource: source,
    monitorProjectPath: cwd,
    bound: false,
    deliveryMode: "cline-cli-oneshot",
    statePath: path.join(config.dataDir, "cline-state.json")
  };
}

function readState(): ClineDeliveryState {
  memoryState ??= baseState(clineBinary(), clineCwd());
  return memoryState;
}

function writeState(state: ClineDeliveryState): void {
  memoryState = state;
  reportAgentState("cline", state);
}

/** Route field wins (mapped to `CLINE_BIN`), then PATH's `cline`. */
export function clineBinary(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const configured = env.CLINE_BIN?.trim();
  return configured || CLINE_CLI_COMMAND;
}

export function clineCwd(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.CLINE_CWD?.trim() || config.codexCwd;
}

export function clineTimeoutMs(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const value = Number(env.CLINE_TIMEOUT_MS);
  return getTimeoutMs("agent.cline.command", Number.isFinite(value) && value > 0 ? value : 15 * 60 * 1000);
}

/** Extra argv is an explicit Route value; nothing is added that widens CLI permissions. */
export function parseClineExtraArgs(raw: string | undefined): string[] {
  const value = raw?.trim();
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (Array.isArray(parsed) && parsed.every(item => typeof item === "string")) return [...parsed];
    throw new Error("CLINE_ARGS must be a JSON array of strings.");
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error("CLINE_ARGS must be a JSON array of strings.", { cause: error });
    throw error;
  }
}

/**
 * Builds one delivery command.
 *
 * `--data-dir` is deliberately never passed: the CLI enables sandbox mode when it is
 * present, and `~/.cline/data` is already selected through the inherited
 * `CLINE_DATA_DIR` environment value. `--json` makes the run non-interactive; the
 * one-shot default (yolo) is left to the CLI rather than widened here.
 */
export function buildClineExecPlan(
  prompt: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
  sessionId = ""
): ClineExecPlan {
  const bin = clineBinary(env);
  const cwd = clineCwd(env);
  const id = sessionId.trim();
  const args = ["--json", "--cwd", cwd];
  const model = env.CLINE_MODEL?.trim();
  if (model) args.push("--model", model);
  if (id) args.push("--id", id);
  else args.push("--verbose");
  args.push(...parseClineExtraArgs(env.CLINE_ARGS));
  const promptMode: ClineExecPlan["promptMode"] = prompt.length > CLINE_ARGV_PROMPT_LIMIT ? "stdin" : "argv";
  if (promptMode === "argv") args.push(prompt);
  return { bin, args, cwd, usesCommandShim: platform === "win32" && /\.(cmd|bat)$/i.test(bin), promptMode, sessionId: id };
}

// Configuration argv crosses cmd's launch and the command script's forwarding pass.
// With `promptMode: "argv"` the prompt is quoted as one more argv part; with `stdin`
// no message content ever enters this codec.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
function commandScriptArgument(value: string): string {
  const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(CMD_META, '^$1').replace(CMD_META, '^$1');
}

function truncate(value: string, maxLength = CLINE_PREVIEW_LIMIT): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
}

/** Parses the documented NDJSON event stream defensively; unknown shapes stay opaque. */
export function summarizeClineJsonl(stdout: string): ClineJsonlSummary {
  const lines = stdout.split(/\r?\n/).filter(line => line.trim() !== "");
  const errorMessages: string[] = [];
  const sessionIds = new Set<string>();
  let events = 0;
  let lastText = "";
  for (const line of lines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    events += 1;
    if (!parsed || typeof parsed !== "object") continue;
    const record = parsed as Record<string, unknown>;
    const type = typeof record.type === "string" ? record.type.toLowerCase() : "";
    // run_start identifies the owner of this CLI run. Hook tasks and history rows can refer to other sessions.
    if (type === "run_start" && typeof record.sessionId === "string" && record.sessionId.trim()) {
      sessionIds.add(record.sessionId.trim());
    }
    if (type.includes("error") || record.error) {
      const detail = typeof record.error === "string" ? record.error : JSON.stringify(record.error ?? record);
      if (detail) errorMessages.push(detail.slice(0, 400));
    }
    for (const key of ["text", "message", "content", "output_text", "delta"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) lastText = value;
    }
  }
  return { lines: lines.length, events, errorMessages, lastText, sessionIds: [...sessionIds] };
}

function auditWrite(event: string, kind: string, id: string, outcome: "committed" | "failed", error?: unknown): void {
  recordDataMutationAudit({
    level: outcome === "failed" ? "error" : "info",
    group: "agent-session",
    event,
    owner: "cline",
    action: "write-delivery-record",
    target: { type: `cline-${kind}`, id },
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
    auditWrite(`cline_${kind}_written`, kind, id, "committed");
  } catch (error) {
    auditWrite(`cline_${kind}_write_failed`, kind, id, "failed", error);
    throw error;
  }
}

function appendReceiptAudited(filePath: string, item: unknown): void {
  const id = path.basename(filePath);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${JSON.stringify(item)}\n`, "utf8");
    auditWrite("cline_receipt_appended", "receipt", id, "committed");
  } catch (error) {
    auditWrite("cline_receipt_append_failed", "receipt", id, "failed", error);
    throw error;
  }
}

/** The admitted request owns the child until its process and stdio both close. */
export function waitForClineProcess(child: ChildProcess, timeoutMs: number, stopProcessTree = stopChildProcessTree): Promise<{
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
        catch (cause) { reject(new Error(`Cline CLI timed out after ${timeoutMs}ms. Process tree termination failed.`, { cause })); return; }
        resolve({ stdout, stderr, code, signal, timedOut: true });
        return;
      }
      if (processError) {
        reject(new Error(`Cline CLI failed to start. Install it with \`npm install -g cline\` or set the Route CLI path. ${processError.message}`));
        return;
      }
      resolve({ stdout, stderr, code, signal, timedOut: false });
    });
  });
}

function spawnCline(plan: ClineExecPlan, prompt: string, timeoutMs: number) {
  const commandLine = plan.usesCommandShim
    ? [plan.bin.replace(CMD_META, '^$1'), ...plan.args.map(commandScriptArgument)].join(" ")
    : "";
  const child = spawn(
    plan.usesCommandShim ? process.env.ComSpec || "cmd.exe" : plan.bin,
    plan.usesCommandShim ? ["/d", "/s", "/c", `"${commandLine}"`] : plan.args,
    {
      cwd: plan.cwd,
      env: process.env,
      shell: false,
      windowsHide: true,
      ...(plan.usesCommandShim ? { windowsVerbatimArguments: true } : {})
    }
  );
  const outcome = waitForClineProcess(child, timeoutMs);
  if (plan.promptMode === "stdin") child.stdin?.end(prompt, "utf8");
  else child.stdin?.end();
  return outcome;
}

export type ClineHistoryReadResult = Readonly<{ ok: true; records: ClineHistoryRecord[] } | { ok: false; error: string }>;

function runClineHistory(bin: string, limit: number, timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const usesCommandShim = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
  const args = ["history", "--json", "--limit", String(limit)];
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
 * Reads the real saved-session list. Read-only: `cline history` never creates,
 * updates or deletes a session (only its `delete`/`update`/`export` subcommands do).
 */
export async function readClineHistory(
  options: Readonly<{ bin?: string; limit?: number; timeoutMs?: number }> = {}
): Promise<ClineHistoryReadResult> {
  const bin = options.bin?.trim() || clineBinary();
  const limit = options.limit ?? CLINE_HISTORY_LIMIT;
  const timeoutMs = options.timeoutMs ?? getTimeoutMs("agent.cline.history", 15_000);
  const result = await runClineHistory(bin, limit, timeoutMs);
  if (result.code !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim();
    return { ok: false, error: detail ? `cline history 退出码 ${result.code ?? "null"}：${truncate(detail, 600)}` : `cline history 失败（退出码 ${result.code ?? "null"}）` };
  }
  const records = parseClineHistoryJson(result.stdout);
  if (!records) return { ok: false, error: "无法解析 `cline history --json` 的输出：它不是 SessionHistoryRecord 数组。" };
  return { ok: true, records };
}

type ClineNotifyOptions = Readonly<{ sessionId?: string; cwd?: string; assertAuthorized?: () => void | Promise<void> }>;

export async function notifyCline(message: string, options: ClineNotifyOptions = {}): Promise<string | undefined> {
  notificationQueue = notificationQueue.catch(() => undefined).then(() => notifyClineInternal(message, options));
  return notificationQueue;
}

async function notifyClineInternal(message: string, options: ClineNotifyOptions): Promise<string | undefined> {
  await options.assertAuthorized?.();
  const state = readState();
  const env = options.cwd?.trim() ? { ...process.env, CLINE_CWD: options.cwd } : process.env;
  const plan = buildClineExecPlan(message, env, process.platform, options.sessionId ?? "");
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(config.dataDir, "cline-prompts", `${id}.txt`);
  const receiptPath = path.join(config.dataDir, "cline-receipts.jsonl");
  writeFileAudited(promptPath, message, "prompt");

  const cwdState: ClineDeliveryState = {
    ...state,
    monitorThreadSource: plan.bin,
    monitorProjectPath: plan.cwd,
    lastPromptPath: promptPath,
    ...(plan.sessionId ? { bound: true, sessionId: plan.sessionId, sessionReason: "id" as const } : {})
  };
  try {
    if (!fs.existsSync(plan.cwd)) {
      throw new Error(`Cline 工作目录不存在：${plan.cwd}。请在 Route 里重新选择工作目录。`);
    }
    const result = await spawnCline(plan, message, clineTimeoutMs());
    const summary = summarizeClineJsonl(result.stdout);
    const receipt = {
      id,
      time: now.toISOString(),
      bin: plan.bin,
      // The prompt itself may sit in argv for short messages; the receipt never stores
      // it twice, only the flags and the mode used to carry it.
      args: plan.promptMode === "argv" ? plan.args.slice(0, -1) : plan.args,
      promptMode: plan.promptMode,
      sessionId: plan.sessionId,
      observedSessionIds: summary.sessionIds,
      cwd: plan.cwd,
      promptPath,
      exitCode: result.code,
      signal: result.signal,
      timedOut: result.timedOut,
      eventLines: summary.lines,
      events: summary.events,
      stdout: truncate(result.stdout, CLINE_RECEIPT_LIMIT),
      stderr: truncate(result.stderr, CLINE_RECEIPT_LIMIT)
    };
    appendReceiptAudited(receiptPath, receipt);

    if (result.timedOut) {
      throw new Error(`Cline CLI 超过 ${clineTimeoutMs()}ms 未完成，已终止该次执行；可以用原提示词文件重试。`);
    }
    if (result.code !== 0) {
      const detail = summary.errorMessages[0] || result.stderr.trim() || result.stdout.trim();
      throw new Error(`Cline CLI 退出码 ${result.code ?? "null"}：${truncate(detail, 800) || "无输出"}`);
    }

    if (plan.sessionId && summary.sessionIds.some(id => id !== plan.sessionId)) {
      throw Object.assign(new Error("Cline CLI 报告的会话与绑定不一致，请先核对原会话里的执行结果。"), {
        code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: plan.sessionId
      });
    }
    const createdSessionId = !plan.sessionId && summary.sessionIds.length === 1 ? summary.sessionIds[0] : undefined;

    writeState({
      ...cwdState,
      bound: Boolean(plan.sessionId || createdSessionId),
      sessionId: plan.sessionId || createdSessionId,
      sessionReason: plan.sessionId ? "id" : createdSessionId ? "created" : undefined,
      lastBindingWarning: plan.sessionId || createdSessionId ? undefined
        : "本轮已执行，但 Cline CLI 未返回可关联的会话 ID。请刷新会话并选择原任务后再续投。",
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
    return plan.sessionId || createdSessionId;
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

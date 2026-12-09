import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { config } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import { TRAE_CLI_COMMAND, TRAE_CLI_LAUNCHER, TRAE_CLI_NATIVE_EXE } from "./traeDiscovery.js";

/**
 * Delivery state is delivery-only: TraeCode CLI `exec` cannot be resumed, so this
 * adapter never claims a bound session or a reusable thread identity.
 */
export type TraeDeliveryState = {
  agentAdapterType: "trae";
  monitorThreadName: string;
  monitorThreadSource: string;
  monitorProjectPath: string;
  bound: false;
  sessionSurface: "none";
  deliveryMode: "one-shot-exec";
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
};

export type TraeExecPlan = {
  bin: string;
  args: string[];
  cwd: string;
  usesCommandShim: boolean;
};

export type TraeJsonlSummary = {
  lines: number;
  events: number;
  errorMessages: string[];
  lastText: string;
};

const TRAE_RECEIPT_LIMIT = 200_000;
const TRAE_PREVIEW_LIMIT = 1200;
let notificationQueue: Promise<void> = Promise.resolve();
let memoryState: TraeDeliveryState | undefined;

function baseState(source = "", cwd = ""): TraeDeliveryState {
  return {
    agentAdapterType: "trae",
    monitorThreadName: "TraeCode CLI",
    monitorThreadSource: source,
    monitorProjectPath: cwd,
    bound: false,
    sessionSurface: "none",
    deliveryMode: "one-shot-exec"
  };
}

function readState(): TraeDeliveryState {
  memoryState ??= baseState(traeBinary(), traeCwd());
  return memoryState;
}

function writeState(state: TraeDeliveryState): void {
  memoryState = state;
  reportAgentState("trae", state);
}

/** Route field wins, then the installer-owned native executable, then PATH. */
export function traeBinary(env: Readonly<Record<string, string | undefined>> = process.env, platform: NodeJS.Platform = process.platform): string {
  const configured = env.TRAE_CLI_BIN?.trim();
  if (configured) return configured;
  const installDir = env.TRAECLI_INSTALL_DIR?.trim() || (platform === "win32" && env.LOCALAPPDATA?.trim()
    ? path.join(env.LOCALAPPDATA.trim(), "Programs", "TraeCLI", "bin")
    : "");
  if (installDir) {
    const nativeExe = path.join(installDir, TRAE_CLI_NATIVE_EXE);
    if (fs.existsSync(nativeExe)) return nativeExe;
    const launcher = path.join(installDir, TRAE_CLI_LAUNCHER);
    if (fs.existsSync(launcher)) return launcher;
  }
  return TRAE_CLI_COMMAND;
}

export function traeCwd(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.TRAE_CWD?.trim() || config.codexCwd;
}

export function traeTimeoutMs(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const value = Number(env.TRAE_CLI_TIMEOUT_MS);
  return getTimeoutMs("agent.trae.command", Number.isFinite(value) && value > 0 ? value : 15 * 60 * 1000);
}

/** Extra argv is an explicit Route value; nothing is added that widens CLI permissions. */
export function parseTraeExtraArgs(raw: string | undefined): string[] {
  const value = raw?.trim();
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (Array.isArray(parsed) && parsed.every(item => typeof item === "string")) return [...parsed];
    throw new Error("TRAE_CLI_ARGS must be a JSON array of strings.");
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error("TRAE_CLI_ARGS must be a JSON array of strings.", { cause: error });
    throw error;
  }
}

/**
 * `exec` reads the prompt from stdin when PROMPT is omitted, so a long UTF-8 message
 * never crosses a Windows command-line length limit or the cmd.exe quoting rules.
 */
export function buildTraeExecPlan(env: Readonly<Record<string, string | undefined>> = process.env, platform: NodeJS.Platform = process.platform): TraeExecPlan {
  const bin = traeBinary(env, platform);
  const profile = env.TRAE_PROFILE?.trim();
  const model = env.TRAE_MODEL?.trim();
  const args = ["exec", "--json", "--color", "never"];
  if (profile) args.push("--profile", profile);
  if (model) args.push("-m", model);
  args.push(...parseTraeExtraArgs(env.TRAE_CLI_ARGS));
  // `-C` must stay a real flag: always append the resolved workspace last so a stray
  // extra argument cannot swallow it.
  args.push("-C", traeCwd(env));
  return { bin, args, cwd: traeCwd(env), usesCommandShim: platform === "win32" && /\.(cmd|bat)$/i.test(bin) };
}

// Configuration argv crosses cmd's launch and the command script's forwarding pass.
// Message content never enters this codec: the prompt only travels on stdin.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
function commandScriptArgument(value: string): string {
  const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(CMD_META, '^$1').replace(CMD_META, '^$1');
}

function truncate(value: string, maxLength = TRAE_PREVIEW_LIMIT): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
}

/** Parses the documented JSONL event stream defensively; unknown shapes stay opaque. */
export function summarizeTraeJsonl(stdout: string): TraeJsonlSummary {
  const lines = stdout.split(/\r?\n/).filter(line => line.trim() !== "");
  const errorMessages: string[] = [];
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
    if (type.includes("error") || record.error) {
      const detail = typeof record.error === "string" ? record.error : JSON.stringify(record.error ?? record);
      if (detail) errorMessages.push(detail.slice(0, 400));
    }
    for (const key of ["text", "message", "content", "output_text", "delta"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) lastText = value;
    }
  }
  return { lines: lines.length, events, errorMessages, lastText };
}

function auditWrite(event: string, kind: string, id: string, outcome: "committed" | "failed", error?: unknown): void {
  recordDataMutationAudit({
    level: outcome === "failed" ? "error" : "info",
    group: "agent-session",
    event,
    owner: "trae",
    action: "write-delivery-record",
    target: { type: `trae-${kind}`, id },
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
    auditWrite(`trae_${kind}_written`, kind, id, "committed");
  } catch (error) {
    auditWrite(`trae_${kind}_write_failed`, kind, id, "failed", error);
    throw error;
  }
}

function appendReceiptAudited(filePath: string, item: unknown): void {
  const id = path.basename(filePath);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${JSON.stringify(item)}\n`, "utf8");
    auditWrite("trae_receipt_appended", "receipt", id, "committed");
  } catch (error) {
    auditWrite("trae_receipt_append_failed", "receipt", id, "failed", error);
    throw error;
  }
}

/** The admitted request owns the child until its process and stdio both close. */
export function waitForTraeProcess(child: ChildProcess, timeoutMs: number, stopProcessTree = stopChildProcessTree): Promise<{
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
        catch (cause) { reject(new Error(`TraeCode CLI timed out after ${timeoutMs}ms. Process tree termination failed.`, { cause })); return; }
        resolve({ stdout, stderr, code, signal, timedOut: true });
        return;
      }
      if (processError) {
        reject(new Error(`TraeCode CLI failed to start. Install TRAE CLI or set the Route CLI path. ${processError.message}`));
        return;
      }
      resolve({ stdout, stderr, code, signal, timedOut: false });
    });
  });
}

function runTraeExec(plan: TraeExecPlan, prompt: string, timeoutMs: number) {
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
  const outcome = waitForTraeProcess(child, timeoutMs);
  // Always stdin: exec reads it when PROMPT is omitted, and no quoting layer sees it.
  child.stdin?.on("error", () => undefined);
  child.stdin?.end(prompt, "utf8");
  return outcome;
}

export async function notifyTrae(message: string): Promise<void> {
  notificationQueue = notificationQueue.catch(() => undefined).then(() => notifyTraeInternal(message));
  return notificationQueue;
}

async function notifyTraeInternal(message: string): Promise<void> {
  const state = readState();
  const plan = buildTraeExecPlan();
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(config.dataDir, "trae-prompts", `${id}.txt`);
  const receiptPath = path.join(config.dataDir, "trae-receipts.jsonl");
  writeFileAudited(promptPath, message, "prompt");

  const cwdState = { ...state, monitorThreadSource: plan.bin, monitorProjectPath: plan.cwd, lastPromptPath: promptPath };
  try {
    if (!fs.existsSync(plan.cwd)) {
      throw new Error(`Trae 工作目录不存在：${plan.cwd}。请在 Route 里重新选择工作目录。`);
    }
    const result = await runTraeExec(plan, message, traeTimeoutMs());
    const summary = summarizeTraeJsonl(result.stdout);
    const receipt = {
      id,
      time: now.toISOString(),
      bin: plan.bin,
      args: plan.args,
      cwd: plan.cwd,
      promptPath,
      exitCode: result.code,
      signal: result.signal,
      timedOut: result.timedOut,
      eventLines: summary.lines,
      events: summary.events,
      stdout: truncate(result.stdout, TRAE_RECEIPT_LIMIT),
      stderr: truncate(result.stderr, TRAE_RECEIPT_LIMIT)
    };
    appendReceiptAudited(receiptPath, receipt);

    if (result.timedOut) {
      throw new Error(`TraeCode CLI 超过 ${traeTimeoutMs()}ms 未完成，已终止该次执行；可以用原提示词文件重试。`);
    }
    if (result.code !== 0) {
      const detail = summary.errorMessages[0] || result.stderr.trim() || result.stdout.trim();
      throw new Error(`TraeCode CLI 退出码 ${result.code ?? "null"}：${truncate(detail, 800) || "无输出"}`);
    }

    writeState({
      ...cwdState,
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

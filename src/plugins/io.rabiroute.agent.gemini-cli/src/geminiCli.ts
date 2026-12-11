import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { config } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import {
  MAX_INLINE_PROMPT_LENGTH,
  buildGeminiArgs,
  classifyGeminiFailure,
  newSessionId,
  parseGeminiHeadlessOutput,
  resolveGeminiLaunch,
  type GeminiLaunch
} from "./geminiCliContract.js";

export type GeminiCliState = {
  agentAdapterType: "geminiCli";
  monitorSessionId?: string;
  monitorSessionName: string;
  monitorSessionSource: string;
  monitorProjectPath?: string;
  notificationCount?: number;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorAt?: string;
  lastPromptPath?: string;
  lastOutputPath?: string;
  lastExitCode?: number | null;
  lastSignal?: NodeJS.Signals | null;
  lastStdoutPreview?: string;
  lastStderrPreview?: string;
  lastResponsePreview?: string;
  lastSessionMode?: "resume" | "create";
};

let notificationQueue: Promise<void> = Promise.resolve();
let memoryState: GeminiCliState = baseState();

// Gemini CLI receives the original message as an independent argv element when it is
// started through Node or a native executable. Windows `.cmd` shims instead receive
// one fixed pickup instruction; the original UTF-8 message stays in a private prompt
// file whose path is passed only through that child's environment.
const SCRIPT_PROMPT =
  "Read the UTF-8 task at the file path in environment variable RABIROUTE_GEMINI_PROMPT_FILE, then follow all instructions in that file.";

/** Host configuration is authoritative through the route's environment projection. */
function runtimeConfig(): { geminiCwd?: string; geminiSessionId?: string; geminiSessionName?: string } {
  return config as unknown as { geminiCwd?: string; geminiSessionId?: string; geminiSessionName?: string };
}

export function resolveGeminiSessionId(envValue: string | undefined, configuredValue: string | undefined): string {
  return envValue?.trim() || configuredValue?.trim() || "";
}

export function resolveGeminiSessionName(envValue: string | undefined, configuredValue: string | undefined): string {
  return envValue?.trim() || configuredValue?.trim() || "";
}

function geminiSessionId(): string {
  return resolveGeminiSessionId(process.env.GEMINI_CLI_SESSION_ID, runtimeConfig().geminiSessionId);
}

function geminiSessionName(): string {
  return resolveGeminiSessionName(process.env.GEMINI_CLI_SESSION_NAME, runtimeConfig().geminiSessionName);
}

function geminiCwd(): string {
  return process.env.GEMINI_CLI_CWD?.trim() || runtimeConfig().geminiCwd?.trim() || config.codexCwd;
}

function geminiApprovalMode(): string {
  return process.env.GEMINI_CLI_APPROVAL_MODE?.trim() || "yolo";
}

function geminiModel(): string {
  return process.env.GEMINI_CLI_MODEL?.trim() || "";
}

function geminiTimeoutMs(): number {
  const configured = Number(process.env.GEMINI_CLI_TIMEOUT_MS);
  return getTimeoutMs("agent.gemini.command", Number.isFinite(configured) && configured > 0 ? configured : 10 * 60 * 1000);
}

function readState(): GeminiCliState {
  return memoryState;
}

function writeState(state: GeminiCliState): void {
  memoryState = state;
  reportAgentState("geminiCli", state);
}

function baseState(): GeminiCliState {
  return {
    agentAdapterType: "geminiCli",
    monitorSessionName: geminiSessionName() || "Gemini CLI",
    monitorSessionSource: sourceDescription(resolveGeminiLaunch()),
    monitorProjectPath: geminiCwd()
  };
}

function sourceDescription(launch: GeminiLaunch): string {
  return launch.kind === "node-entry" ? `${launch.executable} ${launch.entryPath}` : launch.command;
}

function truncate(value: string, maxLength = 4000): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
}

function appendJsonl(filePath: string, item: unknown): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${JSON.stringify(item)}\n`, "utf8");
  } catch (error) {
    recordDataMutationAudit({
      level: "error",
      group: "agent-session",
      event: "gemini_cli_record_append_failed",
      owner: "gemini-cli",
      action: "append-record",
      target: { type: "gemini-cli-record", id: path.basename(filePath) },
      dataSource: { kind: "ledger", id: path.basename(filePath) },
      outcome: "failed",
      error
    });
    throw error;
  }
  recordDataMutationAudit({
    group: "agent-session",
    event: "gemini_cli_record_appended",
    owner: "gemini-cli",
    action: "append-record",
    target: { type: "gemini-cli-record", id: path.basename(filePath) },
    dataSource: { kind: "ledger", id: path.basename(filePath) },
    outcome: "committed"
  });
}

function isWindowsCommandScript(command: string): boolean {
  if (process.platform !== "win32") return false;
  const extension = path.extname(command).toLowerCase();
  return extension === ".cmd" || extension === ".bat";
}

// Configuration argv crosses cmd's launch and the command script's normal %* forwarding pass.
// Trusted working directory, session and model values pass through; message content never
// enters this codec because script launches use the fixed pickup instruction.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
function commandScriptArgument(value: string): string {
  const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
}

/** The admitted request owns the child until its process and stdio both close. */
export function waitForGeminiProcess(child: ChildProcess, timeoutMs: number, stopProcessTree = stopChildProcessTree): Promise<{
  stdout: string; stderr: string; code: number | null; signal: NodeJS.Signals | null; timedOut: boolean;
}> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let processError: Error | undefined;
    let termination: Promise<void> | undefined;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      termination = Promise.resolve().then(() => stopProcessTree(child));
      void termination.catch(() => {});
    }, timeoutMs);

    child.stdout?.on("data", (data) => { stdout += data.toString(); });
    child.stderr?.on("data", (data) => { stderr += data.toString(); });

    child.once("error", error => { processError = error; });
    child.once("close", async (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      if (termination) {
        try { await termination; }
        catch (cause) { reject(new Error(`Gemini CLI timed out after ${timeoutMs}ms. Process tree termination failed.`, { cause })); return; }
      }
      if (processError) {
        reject(new Error(`Gemini CLI failed to start. Set GEMINI_CLI_BIN to the CLI executable path. ${processError.message}`));
        return;
      }
      if (signal && !timedOut) { reject(new Error(`Gemini CLI terminated by ${signal}.`)); return; }
      resolve({ stdout, stderr, code, signal, timedOut });
    });
  });
}

type DeliveryPlan = {
  launch: GeminiLaunch;
  args: string[];
  mode: "resume" | "create";
  sessionId: string;
  cwd: string;
  script: boolean;
  childPrompt: string;
};

type GeminiThreadTarget = { sessionId: string; workspace: string };

export function planGeminiDelivery(message: string, promptPath: string, launch: GeminiLaunch, target?: GeminiThreadTarget): DeliveryPlan {
  const script = launch.kind === "command" && isWindowsCommandScript(launch.command);
  const existing = target ? target.sessionId : geminiSessionId();
  const created = existing ? "" : newSessionId();
  const longMessage = message.length > MAX_INLINE_PROMPT_LENGTH;
  const childPrompt = script
    ? SCRIPT_PROMPT
    : longMessage
      ? `消息内容已写入文件，请使用文件读取工具读取以下路径的完整内容，然后完全按照文件内的指令执行（不要跳过读取步骤，文件中有完整的任务说明）：\n${promptPath}`
      : message;
  const plan = buildGeminiArgs({
    prompt: childPrompt,
    ...(existing ? { sessionId: existing } : { newSessionId: created }),
    model: geminiModel(),
    approvalMode: geminiApprovalMode()
  });
  return {
    launch,
    args: plan.args,
    mode: plan.mode,
    sessionId: existing || created,
    cwd: target ? target.workspace : geminiCwd(),
    script,
    childPrompt
  };
}

function runGeminiCli(plan: DeliveryPlan, promptPath: string): Promise<{
  stdout: string; stderr: string; code: number | null; signal: NodeJS.Signals | null; timedOut: boolean;
}> {
  const cwd = plan.cwd;
  if (plan.script && plan.launch.kind === "command") {
    const commandLine = [plan.launch.command.replace(CMD_META, "^$1"), ...plan.args.map(commandScriptArgument)].join(" ");
    const child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${commandLine}"`], {
      cwd,
      env: { ...process.env, RABIROUTE_GEMINI_PROMPT_FILE: promptPath },
      shell: false,
      windowsVerbatimArguments: true,
      windowsHide: true
    });
    const output = waitForGeminiProcess(child, geminiTimeoutMs());
    child.stdin.end();
    return output;
  }
  const child = plan.launch.kind === "node-entry"
    ? spawn(plan.launch.executable, [plan.launch.entryPath, ...plan.args], {
      cwd, env: process.env, shell: false, windowsHide: true
    })
    : spawn(plan.launch.command, plan.args, {
      cwd, env: process.env, shell: false, windowsHide: true
    });
  const output = waitForGeminiProcess(child, geminiTimeoutMs());
  child.stdin.end();
  return output;
}

export async function notifyGeminiCli(message: string, target?: GeminiThreadTarget, assertCurrent?: () => void): Promise<void> {
  notificationQueue = notificationQueue.catch(() => undefined).then(() => {
    assertCurrent?.();
    return notifyGeminiCliInternal(message, target);
  });
  return notificationQueue;
}

async function notifyGeminiCliInternal(message: string, target?: GeminiThreadTarget): Promise<void> {
  const state = readState();
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(config.dataDir, "gemini-prompts", `${id}.txt`);
  const outputPath = path.join(config.dataDir, "gemini-output.jsonl");
  fs.mkdirSync(path.dirname(promptPath), { recursive: true });
  fs.writeFileSync(promptPath, message, "utf8");

  const launch = resolveGeminiLaunch();
  const plan = planGeminiDelivery(message, promptPath, launch, target);

  try {
    const result = await runGeminiCli(plan, promptPath);
    const parsed = parseGeminiHeadlessOutput(result.stdout);
    const reportedSessionId = parsed.sessionId;
    const sessionMismatch = Boolean(reportedSessionId && reportedSessionId !== plan.sessionId);
    const classified = classifyGeminiFailure({
      exitCode: result.code,
      stderr: result.stderr,
      stdout: result.stdout,
      timedOut: result.timedOut,
      ...(parsed.errorCode === undefined ? {} : { errorCode: parsed.errorCode })
    });
    // A parseable JSON object never carries a success payload together with an error.
    const reportedFailure = parsed.error
      ? classified ?? {
        class: "turn" as const,
        message: parsed.error,
        repair: "查看该次投递的 stderr 摘要，确认登录、目录与会话后重试。"
      }
      : classified;
    const sessionFailure = sessionMismatch
      ? {
        class: "session" as const,
        message: `Gemini CLI 返回的会话 ID ${reportedSessionId} 与请求的 ${plan.sessionId} 不一致，无法保证续投同一会话。`,
        repair: "请先到原会话核对本轮消息。"
      }
      : !reportedSessionId ? {
        class: "session" as const,
        message: "Gemini CLI 已退出，未返回本轮会话 ID，投递结果待确认。",
        repair: "请先到原会话核对本轮消息。"
      } : undefined;
    const failure = reportedFailure ?? sessionFailure;
    const summary = parsed.response ?? parsed.unparsedText ?? result.stdout;
    appendJsonl(outputPath, {
      id,
      time: now.toISOString(),
      cwd: plan.cwd,
      sessionId: reportedSessionId ?? null,
      requestedSessionId: plan.sessionId,
      sessionMode: plan.mode,
      source: sourceDescription(launch),
      promptPath,
      response: parsed.response,
      stats: parsed.stats,
      stdout: truncate(result.stdout),
      stderr: truncate(result.stderr),
      code: result.code,
      signal: result.signal,
      failure: failure ?? null
    });
    if (failure) {
      const message = `${failure.message} ${failure.repair}`;
      writeState({
        ...state,
        monitorSessionId: plan.sessionId,
        monitorSessionName: geminiSessionName() || state.monitorSessionName,
        monitorSessionSource: sourceDescription(launch),
        monitorProjectPath: plan.cwd,
        lastPromptPath: promptPath,
        lastOutputPath: outputPath,
        lastExitCode: result.code,
        lastSignal: result.signal,
        lastStdoutPreview: truncate(result.stdout, 1200),
        lastStderrPreview: truncate(result.stderr, 1200),
        lastResponsePreview: parsed.response ? truncate(parsed.response, 1200) : undefined,
        lastSessionMode: plan.mode,
        lastNotificationError: message,
        lastNotificationErrorAt: new Date().toISOString()
      });
      throw Object.assign(new Error(message), failure === sessionFailure || result.timedOut
        ? { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: plan.sessionId } : {});
    }
    writeState({
      ...state,
      monitorSessionId: reportedSessionId,
      monitorSessionName: geminiSessionName() || state.monitorSessionName,
      monitorSessionSource: sourceDescription(launch),
      monitorProjectPath: plan.cwd,
      notificationCount: (state.notificationCount ?? 0) + 1,
      lastNotificationAt: new Date().toISOString(),
      lastNotificationError: undefined,
      lastNotificationErrorAt: undefined,
      lastPromptPath: promptPath,
      lastOutputPath: outputPath,
      lastExitCode: result.code,
      lastSignal: result.signal,
      lastStdoutPreview: truncate(result.stdout, 1200),
      lastStderrPreview: truncate(result.stderr, 1200),
      lastResponsePreview: truncate(summary, 1200),
      lastSessionMode: plan.mode
    });
  } catch (error) {
    const message_ = error instanceof Error ? error.message : String(error);
    if (!readState().lastNotificationErrorAt || readState().lastNotificationError !== message_) {
      writeState({
        ...state,
        monitorSessionId: plan.sessionId,
        monitorSessionName: geminiSessionName() || state.monitorSessionName,
        monitorSessionSource: sourceDescription(launch),
        monitorProjectPath: plan.cwd,
        lastPromptPath: promptPath,
        lastNotificationError: message_,
        lastNotificationErrorAt: new Date().toISOString(),
        lastSessionMode: plan.mode
      });
    }
    throw error;
  }
}

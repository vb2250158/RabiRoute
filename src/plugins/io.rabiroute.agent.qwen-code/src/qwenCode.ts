import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { config } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import type { AgentDeliveryOptions } from "@rabiroute/host-api/agentAdapters/contracts";
import {
  MAX_INLINE_PROMPT_LENGTH,
  buildQwenArgs,
  classifyQwenFailure,
  isValidSessionId,
  newSessionId,
  parseQwenHeadlessOutput,
  resolveQwenLaunch,
  type QwenLaunch
} from "./qwenCodeContract.js";

export type QwenCodeState = {
  agentAdapterType: "qwenCode";
  monitorSessionId?: string;
  monitorSessionName: string;
  monitorSessionSource: string;
  monitorProjectPath?: string;
  notificationCount?: number;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorAt?: string;
  lastDeliveryUncertain?: boolean;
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
let memoryState: QwenCodeState = baseState();

// Qwen Code receives the original message as an independent argv element when it
// is started through Node or a native executable. Windows `.cmd` shims instead
// receive one fixed pickup instruction; the original UTF-8 message stays in a
// private prompt file whose path is passed only through that child's environment.
const SCRIPT_PROMPT =
  "Read the UTF-8 task at the file path in environment variable RABIROUTE_QWEN_PROMPT_FILE, then follow all instructions in that file.";

/** Host configuration is authoritative through the route's environment projection. */
function runtimeConfig(): { qwenCwd?: string; qwenSessionId?: string; qwenSessionName?: string } {
  return config as unknown as { qwenCwd?: string; qwenSessionId?: string; qwenSessionName?: string };
}

export function resolveQwenSessionId(envValue: string | undefined, configuredValue: string | undefined): string {
  return envValue?.trim() || configuredValue?.trim() || "";
}

export function resolveQwenSessionName(envValue: string | undefined, configuredValue: string | undefined): string {
  return envValue?.trim() || configuredValue?.trim() || "";
}

function qwenSessionId(): string {
  return resolveQwenSessionId(process.env.QWEN_CODE_SESSION_ID, runtimeConfig().qwenSessionId);
}

function qwenSessionName(): string {
  return resolveQwenSessionName(process.env.QWEN_CODE_SESSION_NAME, runtimeConfig().qwenSessionName);
}

function qwenCwd(): string {
  return process.env.QWEN_CODE_CWD?.trim() || runtimeConfig().qwenCwd?.trim() || config.codexCwd;
}

function qwenApprovalMode(): string {
  return process.env.QWEN_CODE_APPROVAL_MODE?.trim() || "";
}

function qwenModel(): string {
  return process.env.QWEN_CODE_MODEL?.trim() || "";
}

function qwenTimeoutMs(): number {
  const configured = Number(process.env.QWEN_CODE_TIMEOUT_MS);
  return getTimeoutMs("agent.qwen.command", Number.isFinite(configured) && configured > 0 ? configured : 10 * 60 * 1000);
}

function readState(): QwenCodeState {
  return memoryState;
}

function writeState(state: QwenCodeState): void {
  memoryState = state;
  reportAgentState("qwenCode", state);
}

function baseState(): QwenCodeState {
  return {
    agentAdapterType: "qwenCode",
    monitorSessionName: qwenSessionName() || "Qwen Code",
    monitorSessionSource: sourceDescription(resolveQwenLaunch()),
    monitorProjectPath: qwenCwd()
  };
}

function sourceDescription(launch: QwenLaunch): string {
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
      event: "qwen_code_record_append_failed",
      owner: "qwen-code",
      action: "append-record",
      target: { type: "qwen-code-record", id: path.basename(filePath) },
      dataSource: { kind: "ledger", id: path.basename(filePath) },
      outcome: "failed",
      error
    });
    return;
  }
  recordDataMutationAudit({
    group: "agent-session",
    event: "qwen_code_record_appended",
    owner: "qwen-code",
    action: "append-record",
    target: { type: "qwen-code-record", id: path.basename(filePath) },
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
export function waitForQwenProcess(child: ChildProcess, timeoutMs: number, stopProcessTree = stopChildProcessTree): Promise<{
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
        catch (cause) { reject(new Error(`Qwen Code timed out after ${timeoutMs}ms. Process tree termination failed.`, { cause })); return; }
      }
      if (processError) {
        reject(new Error(`Qwen Code failed to start. Set QWEN_CODE_BIN to the CLI executable path. ${processError.message}`));
        return;
      }
      if (signal && !timedOut) { reject(new Error(`Qwen Code terminated by ${signal}.`)); return; }
      resolve({ stdout, stderr, code, signal, timedOut });
    });
  });
}

type DeliveryPlan = {
  launch: QwenLaunch;
  args: string[];
  mode: "resume" | "create";
  sessionId: string;
  cwd: string;
  script: boolean;
  childPrompt: string;
};

export function planQwenDelivery(message: string, promptPath: string, launch: QwenLaunch, options: AgentDeliveryOptions = {}): DeliveryPlan {
  const script = launch.kind === "command" && isWindowsCommandScript(launch.command);
  const existing = options.threadId?.trim() || qwenSessionId();
  // `--session-id` is validated as a UUID by the CLI, so a malformed bound value
  // must fail here instead of starting a run that cannot address any session.
  if (existing && !isValidSessionId(existing)) {
    throw new Error(
      `已绑定的会话 ID "${existing}" 不是合法 UUID，Qwen Code 的 --session-id/--resume 都不接受。请重新扫描会话后重新选择。`
    );
  }
  const created = existing ? "" : newSessionId();
  const longMessage = message.length > MAX_INLINE_PROMPT_LENGTH;
  const childPrompt = script
    ? SCRIPT_PROMPT
    : longMessage
      ? `消息内容已写入文件，请使用文件读取工具读取以下路径的完整内容，然后完全按照文件内的指令执行（不要跳过读取步骤，文件中有完整的任务说明）：\n${promptPath}`
      : message;
  const plan = buildQwenArgs({
    prompt: childPrompt,
    ...(existing ? { sessionId: existing } : { newSessionId: created }),
    model: qwenModel(),
    approvalMode: qwenApprovalMode()
  });
  return {
    launch,
    args: plan.args,
    mode: plan.mode,
    sessionId: existing || created,
    cwd: options.workspace?.trim() || qwenCwd(),
    script,
    childPrompt
  };
}

function runQwenCli(plan: DeliveryPlan, promptPath: string): Promise<{
  stdout: string; stderr: string; code: number | null; signal: NodeJS.Signals | null; timedOut: boolean;
}> {
  const cwd = plan.cwd;
  if (plan.script && plan.launch.kind === "command") {
    const commandLine = [plan.launch.command.replace(CMD_META, "^$1"), ...plan.args.map(commandScriptArgument)].join(" ");
    const child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${commandLine}"`], {
      cwd,
      env: { ...process.env, RABIROUTE_QWEN_PROMPT_FILE: promptPath },
      shell: false,
      windowsVerbatimArguments: true,
      windowsHide: true
    });
    const output = waitForQwenProcess(child, qwenTimeoutMs());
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
  const output = waitForQwenProcess(child, qwenTimeoutMs());
  child.stdin.end();
  return output;
}

export async function notifyQwenCode(message: string, options: AgentDeliveryOptions = {}, assertCurrent?: () => void): Promise<void> {
  notificationQueue = notificationQueue.catch(() => undefined).then(() => {
    assertCurrent?.();
    return notifyQwenCodeInternal(message, options);
  });
  return notificationQueue;
}

async function notifyQwenCodeInternal(message: string, options: AgentDeliveryOptions): Promise<void> {
  const state = readState();
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(config.dataDir, "qwen-prompts", `${id}.txt`);
  const outputPath = path.join(config.dataDir, "qwen-output.jsonl");
  let launch: QwenLaunch | undefined;
  let plan: DeliveryPlan | undefined;
  try {
    launch = resolveQwenLaunch();
    plan = planQwenDelivery(message, promptPath, launch, options);
    fs.mkdirSync(path.dirname(promptPath), { recursive: true });
    fs.writeFileSync(promptPath, message, "utf8");
    const result = await runQwenCli(plan, promptPath);
    const parsed = parseQwenHeadlessOutput(result.stdout);
    const reportedSessionId = parsed.sessionId;
    const sessionMismatch = Boolean(reportedSessionId && reportedSessionId !== plan.sessionId);
    const classified = classifyQwenFailure({
      exitCode: result.code,
      stderr: result.stderr,
      stdout: result.stdout,
      timedOut: result.timedOut,
      ...(parsed.isError === undefined ? {} : { isError: parsed.isError }),
      ...(parsed.error === undefined ? {} : { errorMessage: parsed.error })
    });
    // A parseable JSON result frame never carries a success payload together with an error.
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
        message: `Qwen Code 返回的会话 ID ${reportedSessionId} 与请求的 ${plan.sessionId} 不一致，无法保证续投同一会话。`,
        repair: "重新扫描会话后重新绑定；若持续出现，记录该次输出并向 Qwen Code 反馈。"
      }
      : undefined;
    const missingReceipt = !reportedFailure && !sessionFailure && (parsed.isError !== false || !reportedSessionId);
    const failure = reportedFailure ?? sessionFailure ?? (missingReceipt ? {
      class: "result" as const,
      message: "Qwen Code 未返回包含会话 ID 的终态成功回执。",
      repair: "请在原会话核对这次消息及结果后决定是否重试。"
    } : undefined);
    const uncertain = missingReceipt || sessionMismatch || result.timedOut;
    const summary = parsed.response ?? parsed.unparsedText ?? result.stdout;
    appendJsonl(outputPath, {
      id,
      time: now.toISOString(),
      cwd: plan.cwd,
      sessionId: reportedSessionId,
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
      failure: failure ?? null,
      ...(uncertain ? { uncertain: true } : {})
    });
    if (failure) {
      writeState({
        ...state,
        monitorSessionId: plan.sessionId,
        monitorSessionName: qwenSessionName() || state.monitorSessionName,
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
        lastNotificationError: `${failure.message} ${failure.repair}`,
        lastNotificationErrorAt: new Date().toISOString(),
        lastDeliveryUncertain: uncertain || undefined
      });
      throw Object.assign(new Error(`${failure.message} ${failure.repair}`), {
        code: uncertain ? "AGENT_DELIVERY_UNCONFIRMED" : `QWEN_${failure.class.toUpperCase().replaceAll("-", "_")}`,
        sessionId: plan.sessionId
      });
    }
    writeState({
      ...state,
      monitorSessionId: plan.sessionId,
      monitorSessionName: qwenSessionName() || state.monitorSessionName,
      monitorSessionSource: sourceDescription(launch),
      monitorProjectPath: plan.cwd,
      notificationCount: (state.notificationCount ?? 0) + 1,
      lastNotificationAt: new Date().toISOString(),
      lastNotificationError: undefined,
      lastNotificationErrorAt: undefined,
      lastDeliveryUncertain: undefined,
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
        monitorSessionId: plan?.sessionId || options.threadId || qwenSessionId() || undefined,
        monitorSessionName: qwenSessionName() || state.monitorSessionName,
        monitorSessionSource: launch ? sourceDescription(launch) : state.monitorSessionSource,
        monitorProjectPath: plan?.cwd || options.workspace || qwenCwd(),
        lastPromptPath: promptPath,
        lastNotificationError: message_,
        lastNotificationErrorAt: new Date().toISOString(),
        lastSessionMode: plan?.mode,
        lastDeliveryUncertain: undefined
      });
    }
    throw error;
  }
}

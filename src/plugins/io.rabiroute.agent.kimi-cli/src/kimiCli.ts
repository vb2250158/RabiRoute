import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { config } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import {
  KIMI_CODE_INSTALL_COMMAND,
  MAX_INLINE_PROMPT_LENGTH,
  buildKimiArgs,
  classifyKimiFailure,
  describeKimiSessionState,
  parseKimiSessionHintFromStderr,
  parseKimiStreamJson,
  readKimiAuthState,
  resolveKimiHome,
  resolveKimiLaunch,
  type KimiFailure,
  type KimiLaunch
} from "./kimiCliContract.js";

export type KimiCliState = {
  agentAdapterType: "kimiCli";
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

let deliveryQueue: Promise<void> = Promise.resolve();
let memoryState: KimiCliState = baseState();

// A node entry or native executable receives the original message as an independent
// argv element. Windows `.cmd` shims instead receive one fixed pickup instruction; the
// original UTF-8 message stays in a private prompt file whose path is passed only
// through that child's environment.
const SCRIPT_PROMPT =
  "Read the UTF-8 task at the file path in environment variable RABIROUTE_KIMI_PROMPT_FILE, then follow all instructions in that file.";

/** Host configuration is authoritative through the route's environment projection. */
function runtimeConfig(): { kimiCwd?: string; kimiSessionId?: string; kimiSessionName?: string; codexCwd?: string; dataDir: string } {
  return config as unknown as { kimiCwd?: string; kimiSessionId?: string; kimiSessionName?: string; codexCwd?: string; dataDir: string };
}

export function resolveKimiSessionId(envValue: string | undefined, configuredValue: string | undefined): string {
  return envValue?.trim() || configuredValue?.trim() || "";
}

export function resolveKimiSessionName(envValue: string | undefined, configuredValue: string | undefined): string {
  return envValue?.trim() || configuredValue?.trim() || "";
}

function kimiSessionId(): string {
  return resolveKimiSessionId(process.env.KIMI_CLI_SESSION_ID, runtimeConfig().kimiSessionId);
}

function kimiSessionName(): string {
  return resolveKimiSessionName(process.env.KIMI_CLI_SESSION_NAME, runtimeConfig().kimiSessionName);
}

function kimiCwd(): string {
  return process.env.KIMI_CLI_CWD?.trim() || runtimeConfig().kimiCwd?.trim() || runtimeConfig().codexCwd?.trim() || "";
}

function kimiModel(): string {
  return process.env.KIMI_CLI_MODEL?.trim() || "";
}

function kimiTimeoutMs(): number {
  const configured = Number(process.env.KIMI_CLI_TIMEOUT_MS);
  return getTimeoutMs("agent.kimi.command", Number.isFinite(configured) && configured > 0 ? configured : 10 * 60 * 1000);
}

function readState(): KimiCliState {
  return memoryState;
}

function writeState(state: KimiCliState): void {
  memoryState = state;
  reportAgentState("kimiCli", state);
}

function baseState(): KimiCliState {
  return {
    agentAdapterType: "kimiCli",
    monitorSessionName: kimiSessionName() || "Kimi Code CLI",
    monitorSessionSource: sourceDescription(resolveKimiLaunch()),
    ...(kimiCwd() ? { monitorProjectPath: kimiCwd() } : {})
  };
}

function sourceDescription(launch: KimiLaunch): string {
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
      event: "kimi_cli_record_append_failed",
      owner: "kimi-cli",
      action: "append-record",
      target: { type: "kimi-cli-record", id: path.basename(filePath) },
      dataSource: { kind: "ledger", id: path.basename(filePath) },
      outcome: "failed",
      error
    });
    throw error;
  }
  recordDataMutationAudit({
    group: "agent-session",
    event: "kimi_cli_record_appended",
    owner: "kimi-cli",
    action: "append-record",
    target: { type: "kimi-cli-record", id: path.basename(filePath) },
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
export function waitForKimiProcess(child: ChildProcess, timeoutMs: number, stopProcessTree = stopChildProcessTree): Promise<{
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
        catch (cause) { reject(new Error(`Kimi Code CLI timed out after ${timeoutMs}ms. Process tree termination failed.`, { cause })); return; }
      }
      if (processError) {
        reject(new Error(`Kimi Code CLI failed to start. Set KIMI_CLI_BIN to the CLI executable path. ${processError.message}`));
        return;
      }
      if (signal && !timedOut) { reject(new Error(`Kimi Code CLI terminated by ${signal}.`)); return; }
      resolve({ stdout, stderr, code, signal, timedOut });
    });
  });
}

type DeliveryPlan = {
  launch: KimiLaunch;
  args: string[];
  mode: "resume" | "create";
  sessionId: string;
  expectedSessionId?: string;
  cwd: string;
  script: boolean;
  childPrompt: string;
};

/**
 * Builds one delivery. Throws before spawning anything when the binding cannot
 * be honoured, so a bound route never silently opens a different session.
 */
export function planKimiDelivery(message: string, promptPath: string, launch: KimiLaunch): DeliveryPlan {
  const script = launch.kind === "command" && isWindowsCommandScript(launch.command);
  const configured = kimiSessionId();
  const cwd = kimiCwd();

  if (configured) {
    const state = describeKimiSessionState(resolveKimiHome(), configured);
    if (state === "invalid") {
      throw new Error(
        `已绑定的 Kimi Code 会话 ID “${configured}” 不是合法标识。请在设置里重新扫描并选择会话，或清空会话绑定后保存；适配器不会替你新建会话。`
      );
    }
    if (state === "absent") {
      throw new Error(
        `本地 ~/.kimi-code/sessions 下找不到已绑定的会话 “${configured}”。它可能已被清理或属于另一个 KIMI_CODE_HOME。请重新扫描会话后重新绑定；适配器不会静默新建同名会话。`
      );
    }
  }
  if (configured && !cwd) {
    throw new Error(
      "已绑定 Kimi Code 会话，但路由没有工作目录。--session 按会话自己的工作目录恢复，未设置目录时无法确认目标。请在设置里填写项目目录后重试。"
    );
  }

  const longMessage = message.length > MAX_INLINE_PROMPT_LENGTH;
  const childPrompt = script
    ? SCRIPT_PROMPT
    : longMessage
      ? `消息内容已写入文件，请使用文件读取工具读取以下路径的完整内容，然后完全按照文件内的指令执行（不要跳过读取步骤，文件中有完整的任务说明）：\n${promptPath}`
      : message;
  const plan = buildKimiArgs({
    prompt: childPrompt,
    ...(configured ? { sessionId: configured } : {}),
    model: kimiModel()
  });
  return {
    launch,
    args: plan.args,
    mode: plan.mode,
    sessionId: configured,
    ...(configured ? { expectedSessionId: configured } : {}),
    cwd,
    script,
    childPrompt
  };
}

function runKimiCli(plan: DeliveryPlan, promptPath: string): Promise<{
  stdout: string; stderr: string; code: number | null; signal: NodeJS.Signals | null; timedOut: boolean;
}> {
  const spawnOptions = {
    cwd: plan.cwd || process.cwd(),
    shell: false,
    windowsHide: true
  };
  if (plan.script && plan.launch.kind === "command") {
    const commandLine = [plan.launch.command.replace(CMD_META, "^$1"), ...plan.args.map(commandScriptArgument)].join(" ");
    const child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${commandLine}"`], {
      ...spawnOptions,
      env: { ...process.env, RABIROUTE_KIMI_PROMPT_FILE: promptPath },
      windowsVerbatimArguments: true
    });
    const output = waitForKimiProcess(child, kimiTimeoutMs());
    child.stdin.end();
    return output;
  }
  const child = plan.launch.kind === "node-entry"
    ? spawn(plan.launch.executable, [plan.launch.entryPath, ...plan.args], { ...spawnOptions, env: process.env })
    : spawn(plan.launch.command, plan.args, { ...spawnOptions, env: process.env });
  const output = waitForKimiProcess(child, kimiTimeoutMs());
  child.stdin.end();
  return output;
}

export async function notifyKimiCli(message: string): Promise<void> {
  deliveryQueue = deliveryQueue.catch(() => undefined).then(() => notifyKimiCliInternal(message));
  return deliveryQueue;
}

async function notifyKimiCliInternal(message: string): Promise<void> {
  const state = readState();
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(runtimeConfig().dataDir, "kimi-prompts", `${id}.txt`);
  const outputPath = path.join(runtimeConfig().dataDir, "kimi-output.jsonl");
  fs.mkdirSync(path.dirname(promptPath), { recursive: true });
  fs.writeFileSync(promptPath, message, "utf8");

  const launch = resolveKimiLaunch();
  let plan: DeliveryPlan;
  try {
    plan = planKimiDelivery(message, promptPath, launch);
  } catch (error) {
    // A binding that cannot be honoured fails before any process starts, so the
    // caller never mistakes a refused plan for a failed-but-attempted delivery.
    const message_ = error instanceof Error ? error.message : String(error);
    writeState({
      ...state,
      monitorSessionId: kimiSessionId() || state.monitorSessionId,
      monitorSessionName: kimiSessionName() || state.monitorSessionName,
      monitorSessionSource: sourceDescription(launch),
      ...(kimiCwd() ? { monitorProjectPath: kimiCwd() } : {}),
      lastPromptPath: promptPath,
      lastNotificationError: message_,
      lastNotificationErrorAt: new Date().toISOString()
    });
    throw error;
  }

  try {
    const result = await runKimiCli(plan, promptPath);
    const parsed = parseKimiStreamJson(result.stdout);
    const reportedSessionId = parsed.sessionId ?? parseKimiSessionHintFromStderr(result.stderr);
    const sessionMismatch = Boolean(
      plan.expectedSessionId && reportedSessionId && reportedSessionId !== plan.expectedSessionId
    );
    const classified: KimiFailure | undefined = classifyKimiFailure({
      exitCode: result.code,
      stderr: result.stderr,
      stdout: result.stdout,
      timedOut: result.timedOut,
      ...(parsed.errorCode === undefined ? {} : { errorCode: parsed.errorCode }),
      ...(parsed.error === undefined ? {} : { errorMessage: parsed.error })
    });
    const sessionFailure = sessionMismatch
      ? {
        class: "session" as const,
        message: `Kimi Code CLI 返回的会话 ID ${reportedSessionId} 与请求的 ${plan.expectedSessionId} 不一致，无法保证续投同一会话。`,
        repair: "请先到原会话核对本轮消息。"
      }
      : !reportedSessionId ? {
        class: "session" as const,
        message: "Kimi Code CLI 已退出，未返回本轮会话 ID，投递结果待确认。",
        repair: "请先在 Kimi Code 中检查本轮消息。"
      } : undefined;
    const failure = classified ?? sessionFailure;
    const summary = parsed.response ?? parsed.unparsedText ?? result.stdout;
    appendJsonl(outputPath, {
      id,
      time: now.toISOString(),
      cwd: plan.cwd,
      sessionId: reportedSessionId ?? null,
      requestedSessionId: plan.sessionId || undefined,
      sessionMode: plan.mode,
      source: sourceDescription(launch),
      promptPath,
      response: parsed.response,
      version: parsed.version,
      retries: parsed.retries,
      toolCalls: parsed.toolCalls,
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
        ...(plan.sessionId ? { monitorSessionId: plan.sessionId } : {}),
        monitorSessionName: kimiSessionName() || state.monitorSessionName,
        monitorSessionSource: sourceDescription(launch),
        ...(plan.cwd ? { monitorProjectPath: plan.cwd } : {}),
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
      throw Object.assign(new Error(message), failure === sessionFailure
        ? { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: plan.sessionId || undefined } : {});
    }
    writeState({
      ...state,
      ...(reportedSessionId ? { monitorSessionId: reportedSessionId } : {}),
      monitorSessionName: kimiSessionName() || state.monitorSessionName,
      monitorSessionSource: sourceDescription(launch),
      ...(plan.cwd ? { monitorProjectPath: plan.cwd } : {}),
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
        ...(plan.sessionId ? { monitorSessionId: plan.sessionId } : {}),
        monitorSessionName: kimiSessionName() || state.monitorSessionName,
        monitorSessionSource: sourceDescription(launch),
        ...(plan.cwd ? { monitorProjectPath: plan.cwd } : {}),
        lastPromptPath: promptPath,
        lastNotificationError: message_,
        lastNotificationErrorAt: new Date().toISOString(),
        lastSessionMode: plan.mode
      });
    }
    throw error;
  }
}

/** Kept for the card's "install failed" alert: an uninstalled CLI never reaches delivery. */
export function describeMissingKimiInstall(): string {
  return `未发现 Kimi Code CLI 可执行入口。执行 ${KIMI_CODE_INSTALL_COMMAND}，或使用官方安装脚本，然后重启 RabiRoute。`;
}

/** Whether this machine can authenticate a headless run right now. */
export function describeKimiAuthBlock(): string | undefined {
  const auth = readKimiAuthState(resolveKimiHome());
  return auth.loggedIn ? undefined : auth.message;
}

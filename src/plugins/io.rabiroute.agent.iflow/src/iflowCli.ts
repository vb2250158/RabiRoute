import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import fs from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { config } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import {
  IFLOW_CLI_INSTALL_COMMAND,
  IFLOW_PROMPT_PICKUP_VARIABLE,
  classifyIflowFailure,
  iflowFailure,
  isIflowDeliveryFailure,
  planIflowDelivery,
  readIflowAuthState,
  resolveIflowHome,
  resolveIflowLaunch,
  resolveIflowLaunchTarget,
  verifyIflowSessionRecord,
  type IflowDeliveryPlan,
  type IflowLaunch
} from "./iflowCliContract.js";

/**
 * Delivery is a single path: one non-interactive iFlow CLI process started in
 * the configured project directory, addressed by the bound session.
 *
 * The iFlow CLI owns its sessions, credentials and config. This module only
 * reads them, or asks the official CLI to run one turn. It never writes into
 * `~/.iflow` and never invents a resume flag.
 */

export type IflowCliState = {
  agentAdapterType: "iflow";
  monitorSessionId?: string;
  monitorSessionName: string;
  monitorSessionSource: string;
  monitorProjectPath?: string;
  iflowHome?: string;
  iflowProjectKey?: string;
  bound?: boolean;
  notificationCount?: number;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorAt?: string;
  lastNotificationRepair?: string;
  lastPromptPath?: string;
  lastOutputPath?: string;
  lastExitCode?: number | null;
  lastSignal?: NodeJS.Signals | null;
  lastStdoutPreview?: string;
  lastStderrPreview?: string;
  lastResponsePreview?: string;
  lastSessionMode?: "resume" | "create";
  lastSessionRecordPath?: string;
  lastSessionRecordAppended?: boolean;
  lastDeliveryEvidence?: "cli-exit";
};

let notificationQueue: Promise<void> = Promise.resolve();
let memoryState: IflowCliState = baseState();

type IflowRuntimeConfig = {
  iflowCliBin?: string;
  iflowHome?: string;
  iflowCwd?: string;
  iflowSessionId?: string;
  iflowSessionName?: string;
  iflowResumeArgs?: string;
  iflowPromptArgs?: string;
  iflowApprovalMode?: string;
  iflowModel?: string;
  iflowTimeoutMs?: number;
};

/** Host configuration is authoritative through the route's environment projection. */
function runtimeConfig(): IflowRuntimeConfig {
  return config as unknown as IflowRuntimeConfig;
}

function firstNonEmpty(...values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

export function resolveIflowSessionId(envValue: string | undefined, configuredValue: string | undefined): string {
  return firstNonEmpty(envValue, configuredValue);
}

function iflowSessionId(): string {
  return resolveIflowSessionId(process.env.IFLOW_SESSION_ID, runtimeConfig().iflowSessionId);
}

function iflowSessionName(): string {
  return firstNonEmpty(process.env.IFLOW_SESSION_NAME, runtimeConfig().iflowSessionName);
}

function iflowWorkspace(): string {
  return firstNonEmpty(process.env.IFLOW_CWD, runtimeConfig().iflowCwd, config.codexCwd);
}

function iflowModel(): string {
  return firstNonEmpty(process.env.IFLOW_MODEL, runtimeConfig().iflowModel);
}

function iflowApprovalMode(): string {
  return firstNonEmpty(process.env.IFLOW_APPROVAL_MODE, runtimeConfig().iflowApprovalMode, "yolo");
}

function iflowResumeTemplate(): string {
  return firstNonEmpty(process.env.IFLOW_RESUME_ARGS, runtimeConfig().iflowResumeArgs);
}

function iflowPromptTemplate(): string {
  return firstNonEmpty(process.env.IFLOW_PROMPT_ARGS, runtimeConfig().iflowPromptArgs);
}

function iflowTimeoutMs(): number {
  const configured = Number(process.env.IFLOW_CLI_TIMEOUT_MS ?? runtimeConfig().iflowTimeoutMs);
  return getTimeoutMs("agent.iflow.command", Number.isFinite(configured) && configured > 0 ? configured : 10 * 60 * 1000);
}

function resolvedHome() {
  return resolveIflowHome({
    configured: firstNonEmpty(process.env.RABIROUTE_IFLOW_HOME, runtimeConfig().iflowHome)
  });
}

function readState(): IflowCliState {
  return memoryState;
}

function writeState(state: IflowCliState): void {
  memoryState = state;
  reportAgentState("iflow", state);
}

function baseState(): IflowCliState {
  const home = resolvedHome();
  return {
    agentAdapterType: "iflow",
    monitorSessionName: iflowSessionName() || "iFlow CLI",
    monitorSessionSource: sourceDescription(resolveIflowLaunch()),
    monitorProjectPath: iflowWorkspace(),
    iflowHome: home.home,
    bound: Boolean(iflowSessionId())
  };
}

function sourceDescription(launch: IflowLaunch): string {
  return launch.kind === "node-entry" ? `${launch.executable} ${launch.entryPath}` : launch.command;
}

function truncate(value: string, maxLength = 4000): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
}

/**
 * Adapter-owned local writes (delivery ledger append, per-delivery prompt file)
 * are audited through the shared mutation audit. The audit never changes the
 * delivery result: a diagnostics failure must not rewrite what the CLI returned.
 */
function auditWrite(event: string, kind: "ledger" | "prompt", id: string, outcome: "committed" | "failed", error?: unknown): void {
  recordDataMutationAudit({
    level: outcome === "failed" ? "error" : "info",
    group: "agent-session",
    event,
    owner: "iflow",
    action: "write-adapter-record",
    target: { type: `iflow-${kind}`, id },
    dataSource: { kind: "ledger", id },
    outcome,
    ...(error === undefined ? {} : { error: error instanceof Error ? error.message : String(error) })
  });
}

function appendJsonl(filePath: string, item: unknown): void {
  const recordId = path.basename(filePath);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${JSON.stringify(item)}\n`, "utf8");
  } catch (error) {
    auditWrite("iflow_delivery_record_append_failed", "ledger", recordId, "failed", error);
    // The child already ran; a failed local record must not rewrite the delivery result.
    return;
  }
  auditWrite("iflow_delivery_record_appended", "ledger", recordId, "committed");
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
export function waitForIflowProcess(
  child: ChildProcess, timeoutMs: number, stopProcessTree = stopChildProcessTree, requestSignal?: AbortSignal
): Promise<{
  stdout: string; stderr: string; code: number | null; signal: NodeJS.Signals | null; timedOut: boolean;
}> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let processError: Error | undefined;
    let termination: Promise<void> | undefined;
    let timedOut = false;
    const stop = () => {
      termination ??= Promise.resolve().then(() => stopProcessTree(child));
      void termination.catch(() => {});
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    requestSignal?.addEventListener("abort", stop, { once: true });
    if (requestSignal?.aborted) stop();

    child.stdout?.on("data", (data) => { stdout += data.toString(); });
    child.stderr?.on("data", (data) => { stderr += data.toString(); });

    child.once("error", error => { processError = error; });
    child.once("close", async (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      requestSignal?.removeEventListener("abort", stop);
      if (termination) {
        let terminationFailed = false;
        try { await termination; }
        catch { terminationFailed = true; }
        if (terminationFailed) {
          reject(iflowFailure(
            "IFLOW_TIMEOUT",
            `iFlow CLI 在 ${timeoutMs}ms 后超时，且进程树未能确认终止。`,
            "检查残留的 iflow 进程后重试；不要直接重复投递，先确认该次任务是否仍在执行。"
          ));
          return;
        }
        if (requestSignal?.aborted && !timedOut) {
          reject(iflowFailure("IFLOW_CANCELLED", "iFlow CLI 投递已取消。", "在原会话检查是否已收到消息。"));
          return;
        }
        reject(iflowFailure(
          "IFLOW_TIMEOUT",
          `iFlow CLI 在 ${timeoutMs}ms 后超时，已终止本次进程树。`,
          "超时表示本轮可能未完成，重试会开始新的一轮；先确认该会话当前状态。"
        ));
        return;
      }
      if (processError) {
        reject(iflowFailure(
          "IFLOW_SPAWN_FAILED",
          `iFlow CLI 启动失败：${processError.message}`,
          "核对路线字段 iflowCliBin（IFLOW_CLI_BIN）是否指向真实可执行文件，并确认当前用户有权执行它。"
        ));
        return;
      }
      if (signal) {
        reject(iflowFailure("IFLOW_CANCELLED", `iFlow CLI 被 ${signal} 终止。`, "检查是否被其他进程或系统策略终止，然后重试。"));
        return;
      }
      resolve({ stdout, stderr, code, signal, timedOut });
    });
  });
}

function runIflowCli(plan: IflowDeliveryPlan, promptPath: string, signal?: AbortSignal): Promise<{
  stdout: string; stderr: string; code: number | null; signal: NodeJS.Signals | null; timedOut: boolean;
}> {
  if (plan.useCommandScript && plan.launch.kind === "command") {
    const commandLine = [plan.launch.command.replace(CMD_META, "^$1"), ...plan.args.map(commandScriptArgument)].join(" ");
    const child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${commandLine}"`], {
      cwd: plan.workspace,
      env: { ...process.env, [IFLOW_PROMPT_PICKUP_VARIABLE]: promptPath },
      shell: false,
      windowsVerbatimArguments: true,
      windowsHide: true
    });
    const output = waitForIflowProcess(child, iflowTimeoutMs(), stopChildProcessTree, signal);
    child.stdin?.end();
    return output;
  }
  const child = plan.launch.kind === "node-entry"
    ? spawn(plan.launch.executable, [plan.launch.entryPath, ...plan.args], {
      cwd: plan.workspace, env: { ...process.env, ...(promptPath ? { [IFLOW_PROMPT_PICKUP_VARIABLE]: promptPath } : {}) }, shell: false, windowsHide: true
    })
    : spawn(plan.launch.command, plan.args, {
      cwd: plan.workspace, env: { ...process.env, ...(promptPath ? { [IFLOW_PROMPT_PICKUP_VARIABLE]: promptPath } : {}) }, shell: false, windowsHide: true
    });
  const output = waitForIflowProcess(child, iflowTimeoutMs(), stopChildProcessTree, signal);
  child.stdin?.end();
  return output;
}

export async function sendIflowSessionTurn(input: {
  home: string; cwd: string; sessionId: string; prompt: string; signal: AbortSignal;
  beforeStart?(): void | Promise<void>;
}, launch = resolveIflowLaunchTarget()) {
  input.signal.throwIfAborted();
  const auth = readIflowAuthState(input.home);
  if (auth.loggedIn === false) throw new Error(auth.message);
  const plan = planIflowDelivery({ launch, home: input.home, workspace: input.cwd, sessionId: input.sessionId,
    message: input.prompt, resumeTemplate: JSON.stringify(["--resume", "{sessionId}"]),
    promptTemplate: "", approvalMode: "", model: "" });
  let isolated: string | undefined;
  try {
    let promptPath = "";
    if (plan.prompt !== input.prompt) {
      isolated = await mkdtemp(path.join(os.tmpdir(), "rabi-iflow-prompt-"));
      promptPath = path.join(isolated, "prompt.txt");
      await writeFile(promptPath, input.prompt, "utf8");
    }
    await input.beforeStart?.();
    input.signal.throwIfAborted();
    const result = await runIflowCli(plan, promptPath, input.signal);
    const failure = classifyIflowFailure({ exitCode: result.code, stderr: result.stderr, stdout: result.stdout, timedOut: result.timedOut });
    if (failure) throw new Error(`${failure.message} ${failure.repair}`);
    return { transcriptPath: plan.sessionRecordPath, start: plan.sessionRecordSize, submittedPrompt: plan.prompt };
  } finally {
    if (isolated) await rm(isolated, { recursive: true, force: true }).catch(() => {});
  }
}

export async function notifyIflowCli(message: string): Promise<void> {
  notificationQueue = notificationQueue.catch(() => undefined).then(() => notifyIflowCliInternal(message));
  return notificationQueue;
}

async function notifyIflowCliInternal(message: string): Promise<void> {
  const state = readState();
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(config.dataDir, "iflow-prompts", `${id}.txt`);
  const outputPath = path.join(config.dataDir, "iflow-output.jsonl");
  fs.mkdirSync(path.dirname(promptPath), { recursive: true });
  try {
    fs.writeFileSync(promptPath, message, "utf8");
  } catch (error) {
    auditWrite("iflow_prompt_file_write_failed", "prompt", `${id}.txt`, "failed", error);
    throw error;
  }
  auditWrite("iflow_prompt_file_written", "prompt", `${id}.txt`, "committed");

  const home = resolvedHome();
  const workspace = iflowWorkspace();
  const sessionId = iflowSessionId();
  const sessionName = iflowSessionName() || "iFlow CLI";
  const launch = resolveIflowLaunchTarget();

  try {
    if (launch.kind === "command" && !fs.existsSync(launch.command)) {
      throw iflowFailure(
        "IFLOW_CLI_MISSING",
        "找不到 iFlow CLI 可执行入口。",
        `执行 ${IFLOW_CLI_INSTALL_COMMAND}，或在路线配置里填写 iflowCliBin（IFLOW_CLI_BIN）。`
      );
    }
    const auth = readIflowAuthState(home.home);
    if (!auth.loggedIn) {
      throw iflowFailure(
        "IFLOW_NOT_LOGGED_IN",
        `iFlow CLI 未登录：${auth.message}`,
        `运行一次 iflow 完成登录，或设置 IFLOW_API_KEY 后再投递。当前判定依据：${auth.details.join(" ")}`
      );
    }

    const plan = planIflowDelivery({
      message,
      launch,
      home: home.home,
      workspace,
      sessionId,
      resumeTemplate: iflowResumeTemplate(),
      promptTemplate: iflowPromptTemplate(),
      approvalMode: iflowApprovalMode(),
      model: iflowModel()
    });

    const result = await runIflowCli(plan, promptPath);
    const failure = classifyIflowFailure({
      exitCode: result.code,
      stderr: result.stderr,
      stdout: result.stdout,
      timedOut: result.timedOut
    });
    const recordAfter = plan.sessionId
      ? verifyIflowSessionRecord(plan.home, plan.projectKey, plan.sessionId)
      : undefined;
    const appended = Boolean(recordAfter?.exists && recordAfter.size > plan.sessionRecordSize);
    const summary = (result.stdout || "").trim();

    appendJsonl(outputPath, {
      id,
      time: now.toISOString(),
      home: plan.home,
      projectKey: plan.projectKey,
      cwd: plan.workspace,
      sessionId: plan.sessionId,
      sessionMode: plan.mode,
      deliveryEvidence: failure ? null : "cli-exit",
      source: sourceDescription(launch),
      promptPath,
      sessionRecordPath: plan.sessionRecordPath || undefined,
      sessionRecordAppended: appended,
      stdout: truncate(result.stdout),
      stderr: truncate(result.stderr),
      code: result.code,
      signal: result.signal,
      failure: failure ?? null
    });

    if (failure) {
      writeState({
        ...state,
        monitorSessionId: plan.sessionId || state.monitorSessionId,
        monitorSessionName: sessionName,
        monitorSessionSource: sourceDescription(launch),
        monitorProjectPath: plan.workspace,
        iflowHome: plan.home,
        iflowProjectKey: plan.projectKey,
        bound: Boolean(plan.sessionId),
        lastPromptPath: promptPath,
        lastOutputPath: outputPath,
        lastExitCode: result.code,
        lastSignal: result.signal,
        lastStdoutPreview: truncate(result.stdout, 1200),
        lastStderrPreview: truncate(result.stderr, 1200),
        lastResponsePreview: summary ? truncate(summary, 1200) : undefined,
        lastSessionMode: plan.mode,
        lastSessionRecordPath: plan.sessionRecordPath || undefined,
        lastSessionRecordAppended: appended,
        lastDeliveryEvidence: undefined,
        lastNotificationError: failure.message,
        lastNotificationErrorAt: new Date().toISOString(),
        lastNotificationRepair: failure.repair
      });
      throw new Error(`${failure.message} ${failure.repair}`);
    }

    writeState({
      ...state,
      monitorSessionId: plan.sessionId || state.monitorSessionId,
      monitorSessionName: sessionName,
      monitorSessionSource: sourceDescription(launch),
      monitorProjectPath: plan.workspace,
      iflowHome: plan.home,
      iflowProjectKey: plan.projectKey,
      bound: Boolean(plan.sessionId),
      notificationCount: (state.notificationCount ?? 0) + 1,
      lastNotificationAt: new Date().toISOString(),
      lastNotificationError: undefined,
      lastNotificationErrorAt: undefined,
      lastNotificationRepair: undefined,
      lastPromptPath: promptPath,
      lastOutputPath: outputPath,
      lastExitCode: result.code,
      lastSignal: result.signal,
      lastStdoutPreview: truncate(result.stdout, 1200),
      lastStderrPreview: truncate(result.stderr, 1200),
      lastResponsePreview: summary ? truncate(summary, 1200) : undefined,
      lastSessionMode: plan.mode,
      lastSessionRecordPath: plan.sessionRecordPath || undefined,
      lastSessionRecordAppended: appended,
      // Growth in this file can come from another client using the same session.
      lastDeliveryEvidence: "cli-exit"
    });
  } catch (error) {
    const repair = isIflowDeliveryFailure(error) ? error.repair : undefined;
    if (readState().lastNotificationError !== (error instanceof Error ? error.message : String(error))) {
      writeState({
        ...state,
        monitorSessionName: sessionName,
        monitorSessionSource: sourceDescription(launch),
        monitorProjectPath: workspace || state.monitorProjectPath,
        iflowHome: home.home,
        bound: Boolean(sessionId),
        lastDeliveryEvidence: undefined,
        lastPromptPath: promptPath,
        lastNotificationError: error instanceof Error ? error.message : String(error),
        lastNotificationErrorAt: new Date().toISOString(),
        ...(repair ? { lastNotificationRepair: repair } : {})
      });
    }
    throw error;
  }
}

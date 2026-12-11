import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { config } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import { atomicWriteFileSync } from "@rabiroute/host-api/shared/filePersistence";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import {
  probeQoderVariants,
  qoderVariantProfiles,
  selectDeliveryVariant,
  type QoderVariant,
  type QoderVariantProbe,
  type QoderVariantSelection
} from "./qoderDiscovery.js";
import { createNodeQoderProbe } from "./qoderProbe.js";

/**
 * Delivery is a single path: the Qoder CLI, addressed by session.
 *
 * The Qoder IDE does not expose a message transport. Its `ipc/` directory is
 * empty between launches, `host-actions/result-index` only stores results the
 * IDE itself produced, and `mcp-router.json` describes an MCP router the IDE
 * starts for its own tooling. None of them is a published contract for handing
 * the IDE a user message, so this adapter never improvises one.
 */

export type QoderDeliveryFailureCode =
  | "QODER_HOME_MISSING"
  | "QODER_CLI_MISSING"
  | "QODER_CLI_NOT_SIGNED_IN"
  | "QODER_WORKSPACE_MISSING"
  | "QODER_RESUME_UNVERIFIED"
  | "QODER_PROMPT_UNWRITABLE"
  | "QODER_SPAWN_FAILED"
  | "QODER_TIMEOUT"
  | "QODER_EXIT_ERROR";

export type QoderDeliveryFailure = Error & Readonly<{
  code: QoderDeliveryFailureCode;
  repair: string;
}>;

function failure(code: QoderDeliveryFailureCode, message: string, repair: string): QoderDeliveryFailure {
  return Object.assign(new Error(message), { code, repair });
}

export function isQoderDeliveryFailure(error: unknown): error is QoderDeliveryFailure {
  return error instanceof Error
    && typeof (error as { code?: unknown }).code === "string"
    && typeof (error as { repair?: unknown }).repair === "string";
}

export type QoderCliState = {
  agentAdapterType: "qoder";
  monitorThreadId?: string;
  monitorThreadName: string;
  monitorThreadSource: string;
  monitorProjectPath?: string;
  qoderVariant?: QoderVariant;
  qoderHome?: string;
  notificationCount?: number;
  bound?: boolean;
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
};

let notificationQueue: Promise<void> = Promise.resolve();
let memoryState: QoderCliState = baseState();

function readState(): QoderCliState {
  return memoryState;
}

function writeState(state: QoderCliState): void {
  memoryState = state;
  reportAgentState("qoder", state);
}

function baseState(): QoderCliState {
  return {
    agentAdapterType: "qoder",
    monitorThreadName: qoderSessionName() || "Qoder",
    monitorThreadSource: process.env.QODER_CLI_BIN?.trim() || "qodercli",
    monitorProjectPath: qoderWorkspace()
  };
}

export function qoderVariantSelection(raw: string | undefined = process.env.QODER_VARIANT): QoderVariantSelection {
  const value = raw?.trim().toLowerCase();
  return value === "global" || value === "cn" ? value : "auto";
}

function qoderCliBin(): string {
  return process.env.QODER_CLI_BIN?.trim() || "";
}

function qoderWorkspace(): string {
  return process.env.QODER_CWD?.trim() || config.codexCwd;
}

function qoderSessionName(): string {
  return process.env.QODER_SESSION_NAME?.trim() || "";
}

function qoderSessionId(): string {
  return process.env.QODER_SESSION_ID?.trim() || "";
}

function qoderTimeoutMs(): number {
  const value = Number(process.env.QODER_CLI_TIMEOUT_MS);
  return getTimeoutMs("agent.qoder.command", Number.isFinite(value) && value > 0 ? value : 10 * 60 * 1000);
}

/** JSON array or shell-like text, matching how the other CLI adapters accept custom argv. */
export function parseQoderArgumentTemplate(raw: string | undefined): string[] {
  const value = raw?.trim();
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (Array.isArray(parsed) && parsed.every(item => typeof item === "string")) return parsed;
  } catch {
    // Fall through to shell-like splitting.
  }
  return splitArguments(value);
}

function splitArguments(value: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: "'" | "\"" | null = null;
  let escaping = false;
  for (const char of value) {
    if (escaping) {
      current += char;
      escaping = false;
      continue;
    }
    if (char === "\\") {
      escaping = true;
      continue;
    }
    if ((char === "'" || char === "\"") && quote === null) {
      quote = char;
      continue;
    }
    if (quote === char) {
      quote = null;
      continue;
    }
    if (!quote && /\s/.test(char)) {
      if (current) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (current) args.push(current);
  return args;
}

/**
 * Session-resume argv comes from configuration only.
 *
 * Qoder's CLI logs a parsed `resume=` flag, but the shipped distribution on this
 * machine resolves no `qodercli`, so the concrete flag name is unverified. A
 * fabricated default would either create a fresh session per delivery or fail in
 * a way the user cannot read, so the adapter refuses instead of guessing.
 */
export function resolveQoderResumeArgs(raw: string | undefined = process.env.QODER_RESUME_ARGS): string[] {
  return parseQoderArgumentTemplate(raw);
}

/** The prompt is delivered as a positional argument unless the user configures another shape. */
export function resolveQoderPromptArgs(raw: string | undefined = process.env.QODER_PROMPT_ARGS): string[] {
  const parsed = parseQoderArgumentTemplate(raw);
  return parsed.length > 0 ? parsed : ["{prompt}"];
}

export type QoderInvocation = Readonly<{
  command: string;
  args: string[];
  useCommandScript: boolean;
}>;

export type QoderInvocationInput = Readonly<{
  cliPath: string;
  workspace: string;
  sessionId: string;
  resumeArgs: readonly string[];
  promptArgs: readonly string[];
  prompt: string;
  platform?: NodeJS.Platform;
}>;

/**
 * Builds the argv for one delivery. A configured session without a resume
 * template is an error, never a silent new session.
 */
export function buildQoderInvocation(input: QoderInvocationInput): QoderInvocation {
  const sessionId = input.sessionId.trim();
  if (!input.workspace.trim()) {
    throw failure(
      "QODER_WORKSPACE_MISSING",
      "未指定 Qoder 工作目录。",
      "在路线配置中选择项目目录（qoderCwd），或确认该 Agent 挂载的路线带有工作目录。"
    );
  }
  if (sessionId && !input.resumeArgs.some(argument => argument.includes("{sessionId}"))) {
    throw failure(
      "QODER_RESUME_UNVERIFIED",
      "已绑定 Qoder 会话。请在续接参数 qoderResumeArgs 中加入 {sessionId}，以指定本次要投递的完整会话。",
      "先在终端执行 `qodercli --help` 确认会话续接参数（例如 --resume 或 --session-id），再把参数模板写入路线字段 qoderResumeArgs（QODER_RESUME_ARGS），如 [\"--resume\",\"{sessionId}\"]。"
    );
  }
  const expand = (template: string): string =>
    template
      .replace(/\{sessionId\}/g, sessionId)
      .replace(/\{prompt\}/g, input.prompt)
      .replace(/\{cwd\}/g, input.workspace);
  const args = [...input.resumeArgs, ...input.promptArgs].map(expand);
  // A template without the prompt placeholder still has to carry the message exactly once.
  if (!args.includes(input.prompt)) args.push(input.prompt);
  const extension = path.extname(input.cliPath).toLowerCase();
  const useCommandScript = (input.platform ?? process.platform) === "win32" && (extension === ".cmd" || extension === ".bat");
  return { command: input.cliPath, args, useCommandScript };
}

/**
 * Configuration argv crosses cmd's launch and the command script's normal %* forwarding pass.
 * Message content never enters this codec: the script only receives the fixed pickup instruction.
 */
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

function commandScriptArgument(value: string): string {
  const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
  return quoted.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
}

export const qoderPromptPickupVariable = "RABIROUTE_QODER_PROMPT_FILE";

const SCRIPT_PROMPT = `Read the UTF-8 task at the file path in environment variable ${qoderPromptPickupVariable}, then follow all instructions in that file.`;

const MAX_INLINE_PROMPT_LENGTH = 2000;

export function truncate(value: string, maxLength = 4000): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
}

export function waitForQoderProcess(
  child: ChildProcess,
  timeoutMs: number,
  stopProcessTree: (child: ChildProcess) => Promise<void> = stopChildProcessTree,
  abortSignal?: AbortSignal
): Promise<{ stdout: string; stderr: string; code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let processError: Error | undefined;
    let termination: Promise<void> | undefined;
    const terminate = () => {
      termination ??= Promise.resolve().then(() => stopProcessTree(child));
      void termination.catch(() => {});
    };
    const timer = setTimeout(terminate, timeoutMs);
    abortSignal?.addEventListener("abort", terminate, { once: true });
    if (abortSignal?.aborted) terminate();

    child.stdout?.setEncoding?.("utf8");
    child.stderr?.setEncoding?.("utf8");
    child.stdout?.on("data", data => {
      stdout += data.toString();
    });
    child.stderr?.on("data", data => {
      stderr += data.toString();
    });

    child.once("error", error => {
      processError = error;
    });
    child.once("close", async (code, signal) => {
      clearTimeout(timer);
      abortSignal?.removeEventListener("abort", terminate);
      if (abortSignal?.aborted && termination) {
        await termination.catch(() => undefined);
        reject(new Error("Qoder 投递已取消，请在原会话核对结果。"));
        return;
      }
      if (termination) {
        try {
          await termination;
        } catch {
          reject(failure(
            "QODER_TIMEOUT",
            `Qoder CLI 在 ${timeoutMs}ms 后超时，且进程树未能确认终止。`,
            "检查残留的 qodercli 进程后重试；不要直接重复投递，先确认该次任务是否仍在执行。"
          ));
          return;
        }
        reject(failure(
          "QODER_TIMEOUT",
          `Qoder CLI 在 ${timeoutMs}ms 后超时，已终止本次进程树。`,
          "超时表示本轮可能未完成，重试会开始新的一轮；先确认该会话当前状态。"
        ));
        return;
      }
      if (processError) {
        reject(failure(
          "QODER_SPAWN_FAILED",
          `Qoder CLI 启动失败：${processError.message}`,
          "核对路线字段 qoderCliBin（QODER_CLI_BIN）是否指向真实可执行文件，并确认当前用户有权执行它。"
        ));
        return;
      }
      if (signal) {
        reject(failure("QODER_EXIT_ERROR", `Qoder CLI 被 ${signal} 终止。`, "检查是否被其他进程或系统策略终止，然后重试。"));
        return;
      }
      if (code && code !== 0) {
        reject(failure(
          "QODER_EXIT_ERROR",
          `Qoder CLI 退出码 ${code}：${truncate(stderr || stdout)}`,
          "按上面的 stderr 原文处理；若提示未登录，先在终端完成 Qoder CLI 登录。"
        ));
        return;
      }
      resolve({ stdout, stderr, code, signal });
    });
  });
}

/** Official native CLI exact continuation. Prompt stays on stdin, including through a Windows launcher. */
export async function runQoderNativeTurn(input: { cliPath: string; workspace: string; sessionId: string; variant: QoderVariant;
  home: string; prompt: string; signal: AbortSignal; beforeWrite: () => void | Promise<void> }) {
  input.signal.throwIfAborted();
  const args = ["--resume", input.sessionId, "--print", "--input-format", "text", "--output-format", "stream-json"];
  const shim = process.platform === "win32" && /\.(cmd|bat)$/i.test(input.cliPath);
  const launcher = shim ? [input.cliPath.replace(CMD_META, "^$1"), ...args.map(commandScriptArgument)].join(" ") : "";
  await input.beforeWrite();
  input.signal.throwIfAborted();
  const child = spawn(shim ? process.env.ComSpec || "cmd.exe" : input.cliPath,
    shim ? ["/d", "/s", "/c", `"${launcher}"`] : args, {
      cwd: input.workspace, windowsHide: true, shell: false,
      env: { ...process.env, [qoderVariantProfiles[input.variant].configDirectoryEnvironmentVariable]: input.home },
      ...(shim ? { windowsVerbatimArguments: true } : {})
    });
  child.stdin.on("error", () => {});
  const result = waitForQoderProcess(child, qoderTimeoutMs(), stopChildProcessTree, input.signal);
  child.stdin.end(input.prompt);
  return result;
}

export type QoderDeliveryTarget = Readonly<{
  probe: QoderVariantProbe;
  variant: QoderVariant;
  home: string;
  cliPath: string;
  workspace: string;
  sessionId: string;
  sessionName: string;
}>;

export type QoderDeliveryTargetInput = Readonly<{
  probes: readonly QoderVariantProbe[];
  selection: QoderVariantSelection;
  workspace: string;
  sessionId: string;
  sessionName: string;
  preferredVariant?: QoderVariant;
  /** Injected so the workspace check runs before anything is spawned. */
  directoryExists?: (path: string) => boolean;
}>;

/** Resolves the variant and CLI a delivery will use, without executing anything. */
export function resolveQoderDeliveryTarget(input: QoderDeliveryTargetInput): QoderDeliveryTarget {
  const probe = selectDeliveryVariant(input.probes, input.selection, input.preferredVariant);
  if (!probe) {
    throw failure(
      "QODER_HOME_MISSING",
      "未找到任何 Qoder 用户数据目录。",
      "安装 Qoder（国际版 https://qoder.com 或国内版 https://qoder.cn）后重新扫描。"
    );
  }
  const profile = qoderVariantProfiles[probe.variant];
  if (!probe.cli) {
    throw failure(
      "QODER_CLI_MISSING",
      `${profile.label} 已找到（${probe.home}），但没有找到命令行 ${profile.cliCommand}。`,
      `安装 ${profile.label} 的命令行工具后重新扫描；安装入口以 ${profile.documentationUrl} 为准。RabiRoute 不会改用 IDE 内部 worker 冒充 CLI。`
    );
  }
  if (!probe.loggedIn) {
    throw failure(
      "QODER_CLI_NOT_SIGNED_IN",
      `${profile.label} 没有可读取的登录状态（${probe.home}\\.qoder-app-status.json）。`,
      "启动 Qoder 并登录，或运行 Qoder CLI 的登录命令，然后重新扫描。"
    );
  }
  const workspace = input.workspace.trim();
  if (!workspace) {
    throw failure("QODER_WORKSPACE_MISSING", "未指定 Qoder 工作目录。", "在路线配置中选择项目目录（qoderCwd）。");
  }
  if (input.directoryExists && !input.directoryExists(workspace)) {
    throw failure(
      "QODER_WORKSPACE_MISSING",
      `Qoder 工作目录不存在：${workspace}`,
      "在路线配置中重新选择本机存在的项目目录；目录不在本机时先挂载或改用该机器上的路径。"
    );
  }
  return {
    probe,
    variant: probe.variant,
    home: probe.home,
    cliPath: probe.cli.path,
    workspace,
    sessionId: input.sessionId.trim(),
    sessionName: input.sessionName.trim()
  };
}

export function runQoderCli(target: QoderDeliveryTarget, message: string, promptPath: string) {
  const resumeArgs = resolveQoderResumeArgs();
  const promptArgs = resolveQoderPromptArgs();
  const shared = {
    cliPath: target.cliPath,
    workspace: target.workspace,
    sessionId: target.sessionId,
    resumeArgs,
    promptArgs
  };
  // Command scripts only ever receive a fixed pickup instruction; the message stays in the private file.
  const scriptInvocation = buildQoderInvocation({ ...shared, prompt: SCRIPT_PROMPT });
  const longMessage = message.length > MAX_INLINE_PROMPT_LENGTH;
  const childPrompt = scriptInvocation.useCommandScript || longMessage ? SCRIPT_PROMPT : message;
  const invocation = scriptInvocation.useCommandScript ? scriptInvocation : buildQoderInvocation({ ...shared, prompt: childPrompt });
  const commandLine = invocation.useCommandScript
    ? [invocation.command.replace(CMD_META, "^$1"), ...invocation.args.map(commandScriptArgument)].join(" ")
    : "";
  const child = spawn(
    invocation.useCommandScript ? process.env.ComSpec || "cmd.exe" : invocation.command,
    invocation.useCommandScript ? ["/d", "/s", "/c", `"${commandLine}"`] : invocation.args,
    {
      cwd: target.workspace,
      env: invocation.useCommandScript ? { ...process.env, [qoderPromptPickupVariable]: promptPath } : process.env,
      shell: false,
      ...(invocation.useCommandScript ? { windowsVerbatimArguments: true } : {}),
      windowsHide: true
    }
  );
  const output = waitForQoderProcess(child, qoderTimeoutMs());
  child.stdin?.end();
  return output;
}

export async function notifyQoderCli(message: string, options: Readonly<{ sessionId?: string; workspace?: string }> = {}): Promise<void> {
  notificationQueue = notificationQueue.catch(() => undefined).then(() => notifyQoderCliInternal(message, options));
  return notificationQueue;
}

/**
 * This adapter writes two local records per delivery: the prompt handoff file and
 * the appended delivery receipt ledger. Both are adapter-owned evidence, so each
 * commit and each failure is recorded once against its own target.
 */
function auditQoderWrite(event: string, targetType: string, targetId: string, outcome: "committed" | "failed", error?: unknown): void {
  recordDataMutationAudit({
    level: outcome === "failed" ? "error" : "info",
    group: "agent-session",
    event,
    owner: "qoder",
    action: "write-adapter-record",
    target: { type: targetType, id: targetId },
    dataSource: { kind: "ledger", id: targetId },
    outcome,
    ...(error === undefined ? {} : { error: error instanceof Error ? error.message : String(error) })
  });
}

/** The prompt file is read by the child, so it is published atomically rather than half-written. */
export function writeQoderPromptFile(
  promptPath: string,
  message: string,
  write: (filePath: string, content: string) => void = atomicWriteFileSync
): void {
  const targetId = path.basename(promptPath);
  try {
    write(promptPath, message);
    auditQoderWrite("qoder_prompt_written", "qoder-prompt", targetId, "committed");
  } catch (error) {
    auditQoderWrite("qoder_prompt_write_failed", "qoder-prompt", targetId, "failed", error);
    throw failure(
      "QODER_PROMPT_UNWRITABLE",
      `无法写入本次投递的 Qoder 提示词文件：${(error as Error).message}`,
      "检查 RabiRoute 数据目录的磁盘空间与写权限后重试。"
    );
  }
}

/** A receipt ledger failure must not turn a completed run into a lost delivery. */
export function appendQoderOutput(
  filePath: string,
  item: unknown,
  append: (filePath: string, content: string) => void = (target, content) => fs.appendFileSync(target, content, "utf8")
): void {
  const targetId = path.basename(filePath);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    append(filePath, `${JSON.stringify(item)}\n`);
    auditQoderWrite("qoder_receipt_appended", "qoder-receipt", targetId, "committed");
  } catch (error) {
    auditQoderWrite("qoder_receipt_append_failed", "qoder-receipt", targetId, "failed", error);
    // The child already ran; a failed local record must not rewrite the delivery result.
  }
}

async function notifyQoderCliInternal(message: string, options: Readonly<{ sessionId?: string; workspace?: string }>): Promise<void> {
  const state = readState();
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(config.dataDir, "qoder-prompts", `${id}.txt`);
  const outputPath = path.join(config.dataDir, "qoder-output.jsonl");

  const workspace = options.workspace?.trim() || qoderWorkspace();
  const sessionId = options.sessionId?.trim() || qoderSessionId();
  const sessionName = qoderSessionName() || "Qoder";

  try {
    // Writing the prompt is part of this delivery: a failure is recorded below and reported,
    // never swallowed before the child could start.
    writeQoderPromptFile(promptPath, message);
    const deliveryProbe = createNodeQoderProbe();
    const probes = probeQoderVariants({
      probe: deliveryProbe,
      selection: qoderVariantSelection(),
      configuredHome: process.env.QODER_DATA_HOME?.trim() || undefined,
      configuredCliBin: qoderCliBin() || undefined
    });
    const target = resolveQoderDeliveryTarget({
      probes,
      selection: qoderVariantSelection(),
      workspace,
      sessionId,
      sessionName,
      directoryExists: deliveryProbe.directoryExists
    });
    const result = await runQoderCli(target, message, promptPath);
    appendQoderOutput(outputPath, {
      id,
      time: now.toISOString(),
      variant: target.variant,
      home: target.home,
      cli: target.cliPath,
      cwd: target.workspace,
      sessionId: target.sessionId,
      promptPath,
      stdout: result.stdout,
      stderr: result.stderr,
      code: result.code,
      signal: result.signal
    });
    writeState({
      ...state,
      monitorThreadId: target.sessionId || state.monitorThreadId,
      monitorThreadName: target.sessionName || state.monitorThreadName,
      monitorThreadSource: target.cliPath,
      monitorProjectPath: target.workspace,
      qoderVariant: target.variant,
      qoderHome: target.home,
      bound: Boolean(target.sessionId),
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
      lastStderrPreview: truncate(result.stderr, 1200)
    });
  } catch (error) {
    const repair = isQoderDeliveryFailure(error) ? error.repair : undefined;
    writeState({
      ...state,
      monitorThreadName: sessionName,
      monitorThreadSource: qoderCliBin() || state.monitorThreadSource,
      monitorProjectPath: workspace || state.monitorProjectPath,
      bound: Boolean(sessionId),
      lastNotificationError: error instanceof Error ? error.message : String(error),
      lastNotificationErrorAt: new Date().toISOString(),
      ...(repair ? { lastNotificationRepair: repair } : {}),
      lastPromptPath: promptPath
    });
    throw error;
  }
}

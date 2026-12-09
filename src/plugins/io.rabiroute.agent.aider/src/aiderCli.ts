import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { config } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import {
  AIDER_CONFIG_FILENAME,
  AIDER_INSTALL_COMMANDS,
  aiderOutputSummary,
  buildAiderArgs,
  classifyAiderFailure,
  detectAiderCredentials,
  parseAiderExtraArgs,
  parseAiderGitMode,
  redactAiderArgs,
  resolveAiderModel,
  stripAnsi,
  type AiderGitMode
} from "./aiderContract.js";
import { findExecutableOnPath, findGitRoot, resolveAiderCandidateBins, type AiderLaunch } from "./aiderDiscovery.js";

/**
 * Delivery state is delivery-only: aider has no resumable session, so this
 * adapter never claims a bound session or a reusable thread identity.
 */
export type AiderDeliveryState = {
  agentAdapterType: "aider";
  monitorThreadName: string;
  monitorThreadSource: string;
  monitorProjectPath: string;
  bound: false;
  sessionSurface: "none";
  deliveryMode: "one-shot-message-file";
  notificationCount?: number;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorAt?: string;
  lastPromptPath?: string;
  lastReceiptPath?: string;
  lastExitCode?: number | null;
  lastSignal?: NodeJS.Signals | null;
  lastTimedOut?: boolean;
  lastGitMode?: AiderGitMode;
  lastWorkspaceIsGitRepo?: boolean;
  lastStdoutPreview?: string;
  lastStderrPreview?: string;
};

export type AiderExecPlan = {
  launch: AiderLaunch;
  args: string[];
  cwd: string;
  usesCommandShim: boolean;
  gitMode: AiderGitMode;
  insideGitRepository: boolean;
  model: string;
};

const AIDER_RECEIPT_LIMIT = 200_000;
const AIDER_PREVIEW_LIMIT = 1200;
let notificationQueue: Promise<void> = Promise.resolve();
let memoryState: AiderDeliveryState | undefined;

function runtimeConfig(): {
  aiderCwd?: string;
  aiderBin?: string;
  aiderModel?: string;
  aiderGitMode?: string;
  aiderExtraArgs?: string;
} {
  return config as unknown as {
    aiderCwd?: string;
    aiderBin?: string;
    aiderModel?: string;
    aiderGitMode?: string;
    aiderExtraArgs?: string;
  };
}

/** Route field wins; then `AIDER_CWD`; then the shared Codex working directory fallback. */
export function aiderCwd(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.AIDER_CWD?.trim() || runtimeConfig().aiderCwd?.trim() || config.codexCwd;
}

export function aiderGitMode(env: Readonly<Record<string, string | undefined>> = process.env): AiderGitMode {
  return parseAiderGitMode(env.AIDER_GIT_MODE?.trim() || runtimeConfig().aiderGitMode);
}

export function aiderModel(env: Readonly<Record<string, string | undefined>> = process.env): string {
  return env.AIDER_MODEL?.trim() || runtimeConfig().aiderModel?.trim() || "";
}

export function aiderExtraArgs(env: Readonly<Record<string, string | undefined>> = process.env): string[] {
  return parseAiderExtraArgs(env.AIDER_EXTRA_ARGS ?? runtimeConfig().aiderExtraArgs);
}

export function aiderTimeoutMs(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const value = Number(env.AIDER_CLI_TIMEOUT_MS);
  return getTimeoutMs("agent.aider.command", Number.isFinite(value) && value > 0 ? value : 15 * 60 * 1000);
}

/**
 * Route field wins, then `AIDER_CLI_BIN`, then the installer-owned launcher
 * directories (uv tool / pipx tool bin, Python `Scripts`), then PATH. When no
 * launcher exists the owner is still reachable as `python -m aider`;
 * `AIDER_PYTHON` selects that interpreter explicitly.
 *
 * The order is identical to the scan's, so the card never reports a launcher
 * that delivery would not actually use.
 */
export function resolveAiderLaunch(env: Readonly<Record<string, string | undefined>> = process.env, platform: NodeJS.Platform = process.platform): AiderLaunch {
  const configured = env.AIDER_CLI_BIN?.trim() || runtimeConfig().aiderBin?.trim() || "";
  if (configured) return { kind: "executable", command: configured };
  const pythonPath = env.AIDER_PYTHON?.trim() || findExecutableOnPath(["python", "python3"], { env, platform });
  const installed = resolveAiderCandidateBins({ env, platform, pythonPath }).find(item => {
    try {
      return fs.statSync(item.path).isFile();
    } catch {
      return false;
    }
  });
  if (installed) return { kind: "executable", command: installed.path };
  const onPath = findExecutableOnPath(["aider"], { env, platform });
  if (onPath) return { kind: "executable", command: onPath };
  if (pythonPath) return { kind: "python-module", executable: pythonPath };
  return { kind: "none" };
}

export function describeAiderLaunch(launch: AiderLaunch): string {
  if (launch.kind === "executable") return launch.command;
  if (launch.kind === "python-module") return `${launch.executable} -m aider`;
  return "";
}

function readText(filePath: string): string {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

/** Aider reads its YAML config from the working directory, the git root and home. */
export function collectAiderConfigText(cwd: string, homedir = process.env.USERPROFILE || process.env.HOME || ""): string {
  const gitRoot = findGitRoot(cwd);
  const paths = [...new Set([
    path.join(cwd, AIDER_CONFIG_FILENAME),
    ...(gitRoot ? [path.join(gitRoot, AIDER_CONFIG_FILENAME)] : []),
    ...(homedir ? [path.join(homedir, AIDER_CONFIG_FILENAME)] : [])
  ])];
  return paths.map(readText).filter(Boolean).join("\n");
}

export function collectAiderEnvFileText(cwd: string): string[] {
  const gitRoot = findGitRoot(cwd);
  const paths = [...new Set([...(gitRoot ? [path.join(gitRoot, ".env")] : []), path.join(cwd, ".env")])];
  return paths.map(readText).filter(Boolean);
}

/**
 * Builds the single delivery plan. Aider has no session, so nothing here is
 * resumable: the plan is exactly one child process per message.
 */
export function planAiderDelivery(input: Readonly<{
  message: string;
  promptPath: string;
  env?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
}>): AiderExecPlan {
  if (!input.message.trim()) throw new Error("消息为空，未启动 aider：空提示词不会产生有效执行，也不该占用一次投递回执。");
  const env = input.env ?? process.env;
  const platform = input.platform ?? process.platform;
  const launch = resolveAiderLaunch(env, platform);
  if (launch.kind === "none") {
    throw new Error(`未发现 aider 可执行入口：先执行 ${AIDER_INSTALL_COMMANDS.recommended} 与 ${AIDER_INSTALL_COMMANDS.recommendedStep2}，或在 Route 里指定 aider 路径（AIDER_CLI_BIN）。`);
  }
  const cwd = aiderCwd(env);
  const gitMode = aiderGitMode(env);
  const gitRoot = cwd ? findGitRoot(cwd) : "";
  const insideGitRepository = Boolean(gitRoot);
  const confText = collectAiderConfigText(cwd);
  const resolved = resolveAiderModel({ routeModel: aiderModel(env), env, confText });
  const extraArgs = aiderExtraArgs(env);
  const credentials = detectAiderCredentials({
    env,
    model: resolved.model,
    modelSource: resolved.source,
    confText,
    envFileTexts: collectAiderEnvFileText(cwd),
    extraArgs
  });
  // Fail before spawn. With no model/key aider offers the OpenRouter OAuth flow and
  // `--yes-always` auto-accepts it, so an unattended run would hang on a browser flow.
  if (!credentials.configured) {
    throw new Error(`${credentials.message} 为避免 aider 进入交互式 OAuth，本次没有启动它。请设置对应的 API key 环境变量或 .aider.conf.yml 后重试。`);
  }
  const args = buildAiderArgs({
    promptPath: input.promptPath,
    model: resolved.model,
    gitMode,
    insideGitRepository,
    extraArgs
  });
  const usesCommandShim = launch.kind === "executable" && platform === "win32" && /\.(cmd|bat)$/i.test(launch.command);
  return { launch, args, cwd, usesCommandShim, gitMode, insideGitRepository, model: resolved.model };
}

// Configuration argv can cross cmd's launch and the command script's forwarding pass.
// Message content never enters this codec: the prompt only travels through --message-file.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
function commandScriptArgument(value: string): string {
  const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
}

function truncate(value: string, maxLength = AIDER_PREVIEW_LIMIT): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
}

function auditWrite(event: string, kind: string, id: string, outcome: "committed" | "failed", error?: unknown): void {
  recordDataMutationAudit({
    level: outcome === "failed" ? "error" : "info",
    group: "agent-session",
    event,
    owner: "aider",
    action: "write-delivery-record",
    target: { type: `aider-${kind}`, id },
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
    auditWrite(`aider_${kind}_written`, kind, id, "committed");
  } catch (error) {
    auditWrite(`aider_${kind}_write_failed`, kind, id, "failed", error);
    throw error;
  }
}

function appendReceiptAudited(filePath: string, item: unknown): void {
  const id = path.basename(filePath);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${JSON.stringify(item)}\n`, "utf8");
    auditWrite("aider_receipt_appended", "receipt", id, "committed");
  } catch (error) {
    auditWrite("aider_receipt_append_failed", "receipt", id, "failed", error);
    throw error;
  }
}

/** The admitted request owns the child until its process and stdio both close. */
export function waitForAiderProcess(child: ChildProcess, timeoutMs: number, stopProcessTree = stopChildProcessTree): Promise<{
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
        catch (cause) { reject(new Error(`Aider 超过 ${timeoutMs}ms 未完成，且进程树终止失败。`, { cause })); return; }
        resolve({ stdout, stderr, code, signal, timedOut: true });
        return;
      }
      if (processError) {
        reject(new Error(processError.message));
        return;
      }
      resolve({ stdout, stderr, code, signal, timedOut: false });
    });
  });
}

function runAider(plan: AiderExecPlan, timeoutMs: number) {
  const baseArgs = plan.launch.kind === "python-module" ? ["-m", "aider", ...plan.args] : plan.args;
  const command = plan.launch.kind === "executable" ? plan.launch.command : plan.launch.kind === "python-module" ? plan.launch.executable : "";
  const commandLine = plan.usesCommandShim
    ? [command.replace(CMD_META, '^$1'), ...baseArgs.map(commandScriptArgument)].join(" ")
    : "";
  const child = spawn(
    plan.usesCommandShim ? process.env.ComSpec || "cmd.exe" : command,
    plan.usesCommandShim ? ["/d", "/s", "/c", `"${commandLine}"`] : baseArgs,
    {
      cwd: plan.cwd,
      env: process.env,
      shell: false,
      windowsHide: true,
      ...(plan.usesCommandShim ? { windowsVerbatimArguments: true } : {})
    }
  );
  const outcome = waitForAiderProcess(child, timeoutMs);
  // `--message-file` carries the prompt; stdin is closed so aider can never block for input.
  child.stdin?.on("error", () => undefined);
  child.stdin?.end();
  return outcome;
}

export async function notifyAider(message: string): Promise<void> {
  notificationQueue = notificationQueue.catch(() => undefined).then(() => notifyAiderInternal(message));
  return notificationQueue;
}

function baseState(source = "", cwd = ""): AiderDeliveryState {
  return {
    agentAdapterType: "aider",
    monitorThreadName: "Aider CLI",
    monitorThreadSource: source,
    monitorProjectPath: cwd,
    bound: false,
    sessionSurface: "none",
    deliveryMode: "one-shot-message-file"
  };
}

function writeState(state: AiderDeliveryState): void {
  memoryState = state;
  reportAgentState("aider", state);
}

async function notifyAiderInternal(message: string): Promise<void> {
  const state = memoryState ?? baseState(describeAiderLaunch(resolveAiderLaunch()), aiderCwd());
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(config.dataDir, "aider-prompts", `${id}.md`);
  const receiptPath = path.join(config.dataDir, "aider-receipts.jsonl");
  writeFileAudited(promptPath, message, "prompt");

  let plan: AiderExecPlan;
  try {
    plan = planAiderDelivery({ message, promptPath });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    writeState({
      ...state,
      monitorThreadSource: describeAiderLaunch(resolveAiderLaunch()) || state.monitorThreadSource,
      monitorProjectPath: aiderCwd(),
      lastPromptPath: promptPath,
      lastNotificationError: detail,
      lastNotificationErrorAt: new Date().toISOString()
    });
    throw error;
  }

  const source = describeAiderLaunch(plan.launch);
  const cwdState = {
    ...state,
    monitorThreadSource: source,
    monitorProjectPath: plan.cwd,
    lastPromptPath: promptPath,
    lastGitMode: plan.gitMode,
    lastWorkspaceIsGitRepo: plan.insideGitRepository
  };
  try {
    if (!plan.cwd || !fs.existsSync(plan.cwd)) {
      throw new Error(`Aider 工作目录不存在：${plan.cwd || "(空)"}。请在 Route 里重新选择工作目录。`);
    }
    const result = await runAider(plan, aiderTimeoutMs());
    const receipt = {
      id,
      time: now.toISOString(),
      source,
      // Received args are a log: provider names stay, secret values are masked.
      args: redactAiderArgs(plan.args),
      cwd: plan.cwd,
      model: plan.model,
      gitMode: plan.gitMode,
      workspaceIsGitRepository: plan.insideGitRepository,
      promptPath,
      exitCode: result.code,
      signal: result.signal,
      timedOut: result.timedOut,
      stdout: truncate(stripAnsi(result.stdout), AIDER_RECEIPT_LIMIT),
      stderr: truncate(stripAnsi(result.stderr), AIDER_RECEIPT_LIMIT)
    };
    appendReceiptAudited(receiptPath, receipt);

    const failure = classifyAiderFailure({
      timedOut: result.timedOut,
      exitCode: result.code,
      signal: result.signal,
      stdout: result.stdout,
      stderr: result.stderr,
      workspaceExists: true,
      credentialsConfigured: true
    });
    if (failure) {
      const detail = `${failure.message} ${failure.repair}`;
      writeState({
        ...cwdState,
        lastReceiptPath: receiptPath,
        lastExitCode: result.code,
        lastSignal: result.signal,
        lastTimedOut: result.timedOut,
        lastStdoutPreview: truncate(stripAnsi(result.stdout)),
        lastStderrPreview: truncate(stripAnsi(result.stderr)),
        lastNotificationError: detail,
        lastNotificationErrorAt: new Date().toISOString()
      });
      throw new Error(detail);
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
      lastStdoutPreview: truncate(aiderOutputSummary(result.stdout)),
      lastStderrPreview: truncate(stripAnsi(result.stderr))
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (memoryState?.lastNotificationError !== detail) {
      writeState({
        ...cwdState,
        lastReceiptPath: receiptPath,
        lastNotificationError: detail,
        lastNotificationErrorAt: new Date().toISOString()
      });
    }
    throw error;
  }
}

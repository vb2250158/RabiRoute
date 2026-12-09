import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { config } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import {
  buildCursorDeliveryArgs,
  classifyCursorCliFailure,
  cursorFailureError,
  cursorCliCandidatePaths,
  emptyCursorLedger,
  isCursorChatId,
  normalizeCursorWorkspace,
  parseCreatedChatId,
  readCursorLedger,
  writeCursorLedger,
  type CursorFailure,
  type CursorLedger
} from "./cursorCliDiscovery.js";

/**
 * Delivery owner: one `cursor-agent` process per admitted RabiRoute delivery.
 * The bound chat identity is the CLI's own chat id, resumed with `--resume=<chatId>`;
 * the route workspace is passed as both the child cwd and `--workspace`.
 */

export type CursorCliState = {
  agentAdapterType: "cursorCli";
  monitorThreadId?: string;
  monitorThreadName: string;
  monitorThreadSource: string;
  monitorProjectPath?: string;
  monitorSessionSource?: string;
  notificationCount?: number;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorKind?: string;
  lastNotificationErrorAt?: string;
  lastPromptPath?: string;
  lastOutputPath?: string;
  lastExitCode?: number | null;
  lastSignal?: NodeJS.Signals | null;
  lastStdoutPreview?: string;
  lastStderrPreview?: string;
};

export type CursorProcessOutcome = {
  stdout: string;
  stderr: string;
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
};

let notificationQueue: Promise<void> = Promise.resolve();
let memoryState: CursorCliState = baseState();

function readState(): CursorCliState {
  return memoryState;
}

function writeState(state: CursorCliState): void {
  memoryState = state;
  reportAgentState("cursorCli", state);
}

export function cursorThreadName(): string {
  return process.env.CURSOR_THREAD_NAME?.trim() || "";
}

export function cursorWorkspace(): string {
  return process.env.CURSOR_CWD?.trim() || config.codexCwd || "";
}

export function cursorCommand(): string {
  const configured = process.env.CURSOR_CLI_BIN?.trim();
  if (configured) return configured;
  return cursorCliCandidatePaths()[0] ?? "cursor-agent";
}

function baseState(): CursorCliState {
  return {
    agentAdapterType: "cursorCli",
    monitorThreadName: cursorThreadName() || "Cursor CLI",
    monitorThreadSource: cursorCommand(),
    monitorProjectPath: cursorWorkspace()
  };
}

function truncate(value: string, maxLength = 4000): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
}

function isWindowsScriptLauncher(command: string): boolean {
  if (process.platform !== "win32") return false;
  const extension = path.extname(command).toLowerCase();
  // A bare command name resolves through PATHEXT to the .cmd/.ps1 shim on Windows.
  return extension === ".cmd" || extension === ".bat" || extension === ".ps1" || extension === "";
}

// Configuration argv crosses cmd's launch line; message content never enters this codec.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
function commandScriptArgument(value: string): string {
  const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
}

export function waitForCursorProcess(
  child: ChildProcess,
  timeoutMs: number,
  stopProcessTree: (child: ChildProcess) => Promise<void> = stopChildProcessTree
): Promise<CursorProcessOutcome> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let processError: Error | undefined;
    let timedOut = false;
    let termination: Promise<void> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      termination = Promise.resolve().then(() => stopProcessTree(child));
      void termination.catch(() => undefined);
    }, timeoutMs);
    child.stdout?.on("data", data => { stdout += data.toString(); });
    child.stderr?.on("data", data => { stderr += data.toString(); });
    child.once("error", error => { processError = error; });
    child.once("close", async (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      if (termination) {
        try { await termination; }
        catch (cause) { reject(new Error("Cursor CLI timed out and its process tree could not be stopped.", { cause })); return; }
      }
      if (processError) {
        const failure = classifyCursorCliFailure({ message: processError.message });
        reject(Object.assign(cursorFailureError(failure), {
          message: `Cursor CLI 启动失败。请检查 CURSOR_CLI_BIN 是否指向 cursor-agent 可执行文件。${processError.message}`
        }));
        return;
      }
      resolve({ stdout, stderr, code, signal, timedOut });
    });
  });
}

export function cursorDeliveryTimeoutMs(): number {
  const value = Number(process.env.CURSOR_CLI_TIMEOUT_MS);
  return getTimeoutMs("agent.cursor.command", Number.isFinite(value) && value > 0 ? value : 10 * 60 * 1000);
}

export function cursorChatCreateTimeoutMs(): number {
  const value = Number(process.env.CURSOR_CLI_CHAT_TIMEOUT_MS);
  return getTimeoutMs("agent.cursor.createChat", Number.isFinite(value) && value > 0 ? value : 20 * 1000);
}

function spawnCursorCli(command: string, args: string[], workspace: string, extraEnvironment: NodeJS.ProcessEnv): ChildProcess {
  const extension = process.platform === "win32" ? path.extname(command).toLowerCase() : "";
  if (extension === ".cmd" || extension === ".bat") {
    const commandLine = [command.replace(CMD_META, "^$1"), ...args.map(commandScriptArgument)].join(" ");
    return spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${commandLine}"`], {
      cwd: workspace,
      env: { ...process.env, ...extraEnvironment },
      shell: false,
      windowsVerbatimArguments: true,
      windowsHide: true
    });
  }
  if (extension === ".ps1") {
    return spawn(
      path.join(process.env.SystemRoot || process.env.windir || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", command, ...args],
      {
        cwd: workspace,
        env: { ...process.env, ...extraEnvironment },
        shell: false,
        windowsHide: true
      }
    );
  }
  return spawn(command, args, {
    cwd: workspace,
    env: { ...process.env, ...extraEnvironment },
    shell: false,
    windowsHide: true
  });
}

/** `create-chat` prints the id and then keeps its runtime alive; the id is the whole answer. */
export async function createCursorChat(command: string, workspace: string, timeoutMs = cursorChatCreateTimeoutMs()): Promise<string> {
  const child = spawnCursorCli(command, ["create-chat"], workspace, { NO_OPEN_BROWSER: "1" });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", data => { stdout += data.toString(); });
  child.stderr?.on("data", data => { stderr += data.toString(); });
  const outcome = await new Promise<{ chatId?: string; error?: Error }>(resolve => {
    let settled = false;
    const finish = (value: { chatId?: string; error?: Error }): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const scan = (): void => {
      const chatId = parseCreatedChatId(stdout);
      if (chatId) finish({ chatId });
    };
    child.stdout?.on("data", scan);
    const timer = setTimeout(() => finish({ error: cursorFailureError({
      kind: "timeout",
      message: `Cursor CLI 未在 ${timeoutMs}ms 内返回新的会话 ID。`
    }) }), timeoutMs);
    timer.unref?.();
    child.once("error", error => {
      clearTimeout(timer);
      finish({ error: Object.assign(cursorFailureError(classifyCursorCliFailure({ message: error.message })), {
        message: `无法启动 cursor-agent create-chat：${error.message}`
      }) });
    });
    child.once("close", code => {
      clearTimeout(timer);
      finish({ error: cursorFailureError({
        kind: "cli-error",
        message: `cursor-agent create-chat 在返回会话 ID 前退出（exit ${String(code)}）。`,
        detail: truncate(stderr || stdout) || undefined
      }) });
    });
  });
  try { await stopChildProcessTree(child); } catch { /* the owner may already be gone */ }
  await new Promise<void>(resolve => {
    if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
    child.once("close", () => resolve());
  }).catch(() => undefined);
  if (outcome.chatId) return outcome.chatId;
  throw outcome.error ?? cursorFailureError({ kind: "cli-error", message: "cursor-agent create-chat 未返回会话 ID。" });
}

function appendJsonl(filePath: string, item: unknown): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${JSON.stringify(item)}\n`, "utf8");
  } catch (error) {
    recordDataMutationAudit({
      level: "error",
      group: "agent-session",
      event: "cursor_cli_record_append_failed",
      owner: "cursor-cli",
      action: "append-record",
      target: { type: "cursor-cli-record", id: path.basename(filePath) },
      dataSource: { kind: "ledger", id: path.basename(filePath) },
      outcome: "failed",
      error
    });
    throw error;
  }
  recordDataMutationAudit({
    group: "agent-session",
    event: "cursor_cli_record_appended",
    owner: "cursor-cli",
    action: "append-record",
    target: { type: "cursor-cli-record", id: path.basename(filePath) },
    dataSource: { kind: "ledger", id: path.basename(filePath) },
    outcome: "committed"
  });
}

export async function runCursorCli(input: {
  command: string;
  message: string;
  chatId?: string;
  workspace: string;
  promptPath: string;
  timeoutMs?: number;
}): Promise<CursorProcessOutcome> {
  const { args } = buildCursorDeliveryArgs({
    message: input.message,
    chatId: input.chatId,
    workspace: input.workspace,
    scriptLauncher: isWindowsScriptLauncher(input.command)
  });
  const child = spawnCursorCli(input.command, args, input.workspace, { RABIROUTE_CURSOR_PROMPT_FILE: input.promptPath });
  return waitForCursorProcess(child, input.timeoutMs ?? cursorDeliveryTimeoutMs());
}

function failureOf(error: unknown): CursorFailure {
  const stored = (error as { cursorFailure?: CursorFailure } | undefined)?.cursorFailure;
  if (stored) return stored;
  return classifyCursorCliFailure({ message: error instanceof Error ? error.message : String(error) });
}

async function readLedger(dataDir: string): Promise<CursorLedger> {
  try { return await readCursorLedger(dataDir); }
  catch { return emptyCursorLedger(); }
}

async function bindChatId(ledger: CursorLedger, input: {
  dataDir: string;
  chatId: string;
  workspace: string;
  name?: string;
  countDelivery: boolean;
}): Promise<void> {
  const key = normalizeCursorWorkspace(input.workspace);
  const previous = ledger.workspaces[key];
  const next: CursorLedger = {
    version: 1,
    workspaces: {
      ...ledger.workspaces,
      [key]: {
        chatId: input.chatId,
        name: input.name ?? (cursorThreadName() || previous?.name),
        workspace: input.workspace,
        updatedAt: new Date().toISOString(),
        deliveries: (previous?.deliveries ?? 0) + (input.countDelivery ? 1 : 0)
      }
    }
  };
  await writeCursorLedger(input.dataDir, next);
}

async function resolveChatId(input: {
  command: string;
  workspace: string;
  dataDir: string;
  explicitChatId?: string;
}): Promise<{ chatId: string; created: boolean; source: "route-config" | "ledger" | "created" }> {
  const configured = process.env.CURSOR_CHAT_ID?.trim();
  if (isCursorChatId(configured)) return { chatId: configured, created: false, source: "route-config" };
  if (isCursorChatId(input.explicitChatId)) return { chatId: input.explicitChatId!.trim(), created: false, source: "route-config" };
  const ledger = await readLedger(input.dataDir);
  const existing = ledger.workspaces[normalizeCursorWorkspace(input.workspace)];
  if (existing && isCursorChatId(existing.chatId)) return { chatId: existing.chatId, created: false, source: "ledger" };
  const chatId = await createCursorChat(input.command, input.workspace);
  await bindChatId(ledger, {
    dataDir: input.dataDir, chatId, workspace: input.workspace, name: cursorThreadName() || undefined, countDelivery: false
  });
  return { chatId, created: true, source: "created" };
}

export async function notifyCursorCli(message: string, options: { chatId?: string; workspace?: string } = {}): Promise<void> {
  notificationQueue = notificationQueue.catch(() => undefined).then(() => notifyCursorCliInternal(message, options));
  return notificationQueue;
}

async function notifyCursorCliInternal(message: string, options: { chatId?: string; workspace?: string }): Promise<void> {
  const state = readState();
  const command = cursorCommand();
  const workspace = options.workspace?.trim() || cursorWorkspace() || process.cwd();
  const dataDir = config.dataDir;
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(dataDir, "cursor-prompts", `${id}.txt`);
  const outputPath = path.join(dataDir, "cursor-output.jsonl");
  fs.mkdirSync(path.dirname(promptPath), { recursive: true });
  fs.writeFileSync(promptPath, message, "utf8");

  const base: CursorCliState = {
    ...state,
    monitorThreadName: cursorThreadName() || state.monitorThreadName,
    monitorThreadSource: command,
    monitorProjectPath: workspace,
    lastPromptPath: promptPath,
    lastOutputPath: outputPath
  };

  try {
    if (!fs.existsSync(workspace) || !fs.statSync(workspace).isDirectory()) {
      throw cursorFailureError({
        kind: "workspace-missing",
        message: `Cursor 工作目录不存在：${workspace}。请在路由里改成已存在的项目目录。`
      });
    }
    const resolved = await resolveChatId({ command, workspace, dataDir, explicitChatId: options.chatId });
    let chatId = resolved.chatId;
    let outcome = await runCursorCli({ command, message, chatId, workspace, promptPath });
    let warning: string | undefined;
    if (outcome.timedOut || (typeof outcome.code === "number" && outcome.code !== 0)) {
      const failure = classifyCursorCliFailure({
        stdout: outcome.stdout, stderr: outcome.stderr, timedOut: outcome.timedOut
      });
      if (failure.kind !== "session-not-found") throw cursorFailureError(failure);
      // An expired or deleted chat is recoverable once; the dead binding is replaced, not reused.
      chatId = await createCursorChat(command, workspace);
      warning = "原 Cursor 会话已失效，已创建新会话并重新投递一次。";
      outcome = await runCursorCli({ command, message, chatId, workspace, promptPath });
      if (outcome.timedOut || (typeof outcome.code === "number" && outcome.code !== 0)) {
        throw cursorFailureError(classifyCursorCliFailure({
          stdout: outcome.stdout, stderr: outcome.stderr, timedOut: outcome.timedOut
        }));
      }
    }
    await bindChatId(await readLedger(dataDir), {
      dataDir, chatId, workspace, name: cursorThreadName() || undefined, countDelivery: true
    }).catch(() => undefined);
    appendJsonl(outputPath, {
      id,
      time: now.toISOString(),
      cwd: workspace,
      chatId,
      chatIdSource: resolved.source,
      promptPath,
      stdout: outcome.stdout,
      stderr: outcome.stderr,
      code: outcome.code,
      signal: outcome.signal
    });
    writeState({
      ...base,
      monitorThreadId: chatId,
      monitorSessionSource: resolved.source,
      notificationCount: (state.notificationCount ?? 0) + 1,
      lastNotificationAt: new Date().toISOString(),
      lastNotificationError: warning,
      lastNotificationErrorKind: warning ? "recovered-session" : undefined,
      lastNotificationErrorAt: warning ? new Date().toISOString() : undefined,
      lastExitCode: outcome.code,
      lastSignal: outcome.signal,
      lastStdoutPreview: truncate(outcome.stdout, 1200),
      lastStderrPreview: truncate(outcome.stderr, 1200)
    });
  } catch (error) {
    const failure = failureOf(error);
    writeState({
      ...base,
      lastNotificationError: failure.message,
      lastNotificationErrorKind: failure.kind,
      lastNotificationErrorAt: new Date().toISOString()
    });
    throw error;
  }
}

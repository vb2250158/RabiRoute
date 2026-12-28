import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { config } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import { resolveCopilotSessionId, type CopilotSessionCheck } from "./copilotSessions.js";

type CopilotCliState = {
  agentAdapterType: "copilotCli";
  monitorThreadId?: string;
  monitorThreadName: string;
  monitorThreadSource: string;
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
};

let notificationQueue: Promise<void> = Promise.resolve();

// Native executables receive independent argv. A --prompt flag alone is not a shell boundary.
// Windows command scripts receive only a fixed pickup instruction; the original UTF-8 message
// stays in the existing private prompt file, whose path is passed only in that child's environment.
// Default Copilot stdin piping can trigger UV_HANDLE_CLOSING on Windows; use --prompt by default.
const defaultArgs = ["--silent", "--allow-all-tools", "--no-ask-user", "--prompt", "{prompt}"];
const SCRIPT_PROMPT = "Read the UTF-8 task at the file path in environment variable RABIROUTE_COPILOT_PROMPT_FILE, then follow all instructions in that file.";

// Messages longer than this threshold are saved to a file; copilot is instructed to read the file.
// This avoids Windows command-line length limits while still using the safe --prompt flag path.
const MAX_INLINE_PROMPT_LENGTH = 2000;

let memoryState: CopilotCliState = baseState();

function readState(): CopilotCliState {
  return memoryState;
}

function writeState(state: CopilotCliState): void {
  memoryState = state;
  reportAgentState("copilotCli", state);
}

function baseState(): CopilotCliState {
  return {
    agentAdapterType: "copilotCli",
    monitorThreadName: copilotSessionName() || "Copilot CLI",
    monitorThreadSource: copilotCommand(),
    monitorProjectPath: copilotCwd()
  };
}

function copilotCommand(): string {
  if (process.env.COPILOT_CLI_BIN?.trim()) return process.env.COPILOT_CLI_BIN.trim();
  // winget install GitHub.Copilot -> native .exe (preferred, no execution policy issues)
  if (process.env.LOCALAPPDATA) {
    const wingetBase = path.join(process.env.LOCALAPPDATA, "Microsoft", "WinGet", "Packages");
    try {
      for (const entry of fs.readdirSync(wingetBase)) {
        if (entry.startsWith("GitHub.Copilot")) {
          const exe = path.join(wingetBase, entry, "copilot.exe");
          if (fs.existsSync(exe)) return exe;
        }
      }
    } catch { /* skip */ }
  }
  // npm command scripts use the fixed private-file pickup transport below.
  const npmGlobal = process.env.APPDATA
    ? path.join(process.env.APPDATA, "npm", "copilot.cmd")
    : null;
  if (npmGlobal && fs.existsSync(npmGlobal)) return npmGlobal;
  return "copilot";
}

function copilotCwd(): string {
  return process.env.COPILOT_CWD?.trim() || config.codexCwd;
}

function copilotTimeoutMs(): number {
  const value = Number(process.env.COPILOT_CLI_TIMEOUT_MS);
  return getTimeoutMs("agent.copilot.command", Number.isFinite(value) && value > 0 ? value : 10 * 60 * 1000);
}

function parseCopilotArgs(): string[] {
  const raw = process.env.COPILOT_CLI_ARGS?.trim();
  if (!raw) {
    return defaultArgs;
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) {
      return parsed;
    }
  } catch {
    // Fall through to shell-like splitting.
  }

  return splitArgs(raw);
}

function splitArgs(value: string): string[] {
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

  if (current) {
    args.push(current);
  }
  return args;
}

export function resolveCopilotSessionName(
  envValue: string | undefined,
  configuredValue: string | undefined
): string {
  return envValue?.trim() || configuredValue?.trim() || "";
}

function copilotSessionName(): string {
  return process.env.COPILOT_THREAD_NAME?.trim() ?? "";
}

function argsForPrompt(message: string, sessionId: string, cwd: string): { args: string[]; writePromptToStdin: boolean } {
  const baseArgs = parseCopilotArgs();

  const prefix: string[] = [];
  if (cwd) prefix.push("-C", cwd);
  if (sessionId) {
    if (baseArgs.some(arg => /^(?:-r|--resume|--continue|--connect|--session-id|--name)(?:=|$)/.test(arg))) {
      throw new Error("Copilot CLI 已有会话绑定。请从 COPILOT_CLI_ARGS 移除额外的会话选择参数。");
    }
    prefix.push(`--resume=${sessionId}`);
  }

  const args = [...prefix, ...baseArgs];
  let replaced = false;
  const next = args.map((arg) => {
    if (!arg.includes("{prompt}")) return arg;
    replaced = true;
    return arg.replace(/\{prompt\}/g, () => message);
  });

  return { args: next, writePromptToStdin: !replaced };
}

function isWindowsCommandScript(command: string): boolean {
  if (process.platform !== "win32") {
    return false;
  }
  const extension = path.extname(command).toLowerCase();
  return extension === ".cmd" || extension === ".bat";
}

// Configuration argv crosses cmd's launch and the command script's normal %* forwarding pass.
// This preserves trusted CWD/session/custom arguments. Message content never enters this codec.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
function commandScriptArgument(value: string): string {
  const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(CMD_META, '^$1').replace(CMD_META, '^$1');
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
      event: "copilot_cli_record_append_failed",
      owner: "copilot-cli",
      action: "append-record",
      target: { type: "copilot-cli-record", id: path.basename(filePath) },
      dataSource: { kind: "ledger", id: path.basename(filePath) },
      outcome: "failed",
      error
    });
    throw error;
  }
  recordDataMutationAudit({
    group: "agent-session",
    event: "copilot_cli_record_appended",
    owner: "copilot-cli",
    action: "append-record",
    target: { type: "copilot-cli-record", id: path.basename(filePath) },
    dataSource: { kind: "ledger", id: path.basename(filePath) },
    outcome: "committed"
  });
}

/** The admitted request owns the child until its process and stdio both close. */
export function waitForCopilotProcess(child: ChildProcess, timeoutMs: number, stopProcessTree = stopChildProcessTree): Promise<{
  stdout: string; stderr: string; code: number | null; signal: NodeJS.Signals | null;
}> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let processError: Error | undefined;
    let termination: Promise<void> | undefined;
    const timer = setTimeout(() => {
      termination = Promise.resolve().then(() => stopProcessTree(child));
      void termination.catch(() => {});
    }, timeoutMs);

    child.stdout?.on("data", (data) => {
      stdout += data.toString();
    });

    child.stderr?.on("data", (data) => {
      stderr += data.toString();
    });

    child.once("error", error => { processError = error; });
    child.once("close", async (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      if (termination) {
        try { await termination; }
        catch (cause) { reject(Object.assign(new Error(`Copilot CLI timed out after ${timeoutMs}ms. Process tree termination failed.`, { cause }), { code: "AGENT_DELIVERY_UNCONFIRMED" })); return; }
        reject(Object.assign(new Error(`Copilot CLI timed out after ${timeoutMs}ms.`), { code: "AGENT_DELIVERY_UNCONFIRMED" }));
        return;
      }
      if (processError) {
        reject(new Error(`Copilot CLI failed to start. Set COPILOT_CLI_BIN to the CLI executable path. ${processError.message}`));
        return;
      }
      if (signal) { reject(Object.assign(new Error(`Copilot CLI terminated by ${signal}.`), { code: "AGENT_DELIVERY_UNCONFIRMED" })); return; }
      if (code && code !== 0) {
        reject(new Error(`Copilot CLI exited with code ${code}: ${truncate(stderr || stdout)}`));
        return;
      }
      if (code !== 0) { reject(Object.assign(new Error("Copilot CLI exited without a final status."), { code: "AGENT_DELIVERY_UNCONFIRMED" })); return; }
      resolve({ stdout, stderr, code, signal });
    });

  });
}

function runCopilotCli(message: string, promptPath: string, sessionId: string, cwd: string) {
  const command = copilotCommand();
  const script = isWindowsCommandScript(command);
  const childPrompt = script ? SCRIPT_PROMPT : message;
  const { args, writePromptToStdin } = argsForPrompt(childPrompt, sessionId, cwd);
  const commandLine = script ? [command.replace(CMD_META, '^$1'), ...args.map(commandScriptArgument)].join(" ") : "";
  const child = spawn(script ? process.env.ComSpec || "cmd.exe" : command,
    script ? ["/d", "/s", "/c", `"${commandLine}"`] : args, {
    cwd,
    env: script ? { ...process.env, RABIROUTE_COPILOT_PROMPT_FILE: promptPath } : process.env,
    shell: false,
    ...(script ? { windowsVerbatimArguments: true } : {}),
    windowsHide: true
  });
  const output = waitForCopilotProcess(child, copilotTimeoutMs());
  child.stdin.end(writePromptToStdin ? childPrompt : undefined);
  return output;
}

type CopilotDeliveryGuard = {
  signal: AbortSignal;
  assertCurrent(): void;
  assertTarget(): Promise<void>;
  assertResolved: CopilotSessionCheck;
};

export async function notifyCopilotCli(message: string, options: { sessionId?: string; workspace?: string } = {}, guard?: CopilotDeliveryGuard): Promise<void> {
  notificationQueue = notificationQueue
    .catch(() => undefined)
    .then(async () => {
      if (guard) await guard.assertTarget();
      return notifyCopilotCliInternal(message, options, guard);
    });

  return notificationQueue;
}

async function notifyCopilotCliInternal(message: string, options: { sessionId?: string; workspace?: string }, guard?: CopilotDeliveryGuard): Promise<void> {
  const state = readState();
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(config.dataDir, "copilot-prompts", `${id}.txt`);
  const outputPath = path.join(config.dataDir, "copilot-output.jsonl");

  fs.mkdirSync(path.dirname(promptPath), { recursive: true });
  fs.writeFileSync(promptPath, message, "utf8");

  // For long messages, tell copilot to read the file directly instead of inlining the content.
  // This avoids Windows command-line length limits and stdin-pipe crash (UV_HANDLE_CLOSING).
  let copilotPrompt: string;
  if (message.length > MAX_INLINE_PROMPT_LENGTH) {
    copilotPrompt = `消息内容已写入文件，请使用文件读取工具读取以下路径的完整内容，然后完全按照文件内的指令执行（不要跳过读取步骤，文件中有完整的任务说明）：\n${promptPath}`;
  } else {
    copilotPrompt = message;
  }

  const cwd = options.workspace?.trim() || copilotCwd();
  const sessionName = copilotSessionName();
  try {
    const sessionId = await resolveCopilotSessionId({
      id: options.sessionId?.trim() || process.env.COPILOT_SESSION_ID?.trim(),
      name: sessionName,
      // The default execution directory does not prove the legacy binding has a configured directory.
      cwd: options.workspace?.trim() || process.env.COPILOT_CWD?.trim()
    }, guard?.signal, guard?.assertResolved);
    guard?.assertCurrent();
    const result = await runCopilotCli(copilotPrompt, promptPath, sessionId, cwd);
    appendJsonl(outputPath, {
      id,
      time: now.toISOString(),
      cwd,
      ...(sessionId ? { sessionId } : {}),
      promptPath,
      stdout: result.stdout,
      stderr: result.stderr,
      code: result.code,
      signal: result.signal
    });
    writeState({
      ...state,
      monitorThreadId: sessionId || undefined,
      monitorThreadName: copilotSessionName() || state.monitorThreadName,
      monitorThreadSource: copilotCommand(),
      monitorProjectPath: cwd,
      notificationCount: (state.notificationCount ?? 0) + 1,
      lastNotificationAt: new Date().toISOString(),
      lastNotificationError: undefined,
      lastNotificationErrorAt: undefined,
      lastPromptPath: promptPath,
      lastOutputPath: outputPath,
      lastExitCode: result.code,
      lastSignal: result.signal,
      lastStdoutPreview: truncate(result.stdout, 1200),
      lastStderrPreview: truncate(result.stderr, 1200)
    });
  } catch (error) {
    writeState({
      ...state,
      monitorThreadName: copilotSessionName() || state.monitorThreadName,
      monitorThreadSource: copilotCommand(),
      monitorProjectPath: cwd,
      lastNotificationError: error instanceof Error ? error.message : String(error),
      lastNotificationErrorAt: new Date().toISOString(),
      lastPromptPath: promptPath
    });
    throw error;
  }
}

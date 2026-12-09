import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { config } from "@rabiroute/host-api/config";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import {
  classifyKiroFailure,
  emptyKiroLedger,
  isKiroSessionId,
  kiroCliCandidatePaths,
  kiroFailureError,
  normalizeKiroWorkspace,
  parseKiroSessionList,
  readKiroLedger,
  writeKiroLedger,
  type KiroFailure,
  type KiroLedger
} from "./kiroCliDiscovery.js";
import {
  buildKiroDeliveryPlan,
  extractKiroSessionId,
  ledgerSessions,
  parseKiroStreamJson,
  resolveKiroDeliveryTarget,
  type KiroDeliveryPlan
} from "./kiroDelivery.js";

/**
 * Delivery owner: one `kiro-cli chat --no-interactive` process per admitted RabiRoute delivery.
 *
 * The instruction travels on stdin (Kiro documents that a piped stdin becomes the whole
 * instruction), the bound session identity is the CLI's own session id resumed with
 * `--resume-id <ID>`, and the route workspace is the child cwd because Kiro stores sessions
 * per working directory.
 */

export type KiroCliState = {
  agentAdapterType: "kiro";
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
  lastDeliveryWarning?: string;
};

export type KiroProcessOutcome = {
  stdout: string;
  stderr: string;
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
};

let notificationQueue: Promise<void> = Promise.resolve();
let memoryState: KiroCliState = baseState();

function readState(): KiroCliState {
  return memoryState;
}

function writeState(state: KiroCliState): void {
  memoryState = state;
  reportAgentState("kiro", state);
}

export function kiroThreadName(): string {
  return process.env.KIRO_SESSION_NAME?.trim() || "";
}

export function kiroWorkspace(): string {
  return process.env.KIRO_CWD?.trim() || config.codexCwd || "";
}

export function kiroCommand(): string {
  const configured = process.env.KIRO_CLI_BIN?.trim();
  if (configured) return configured;
  // Prefer a candidate that actually exists; otherwise let PATH resolve the official name,
  // so a vendor install outside the guessed roots is still reachable without extra config.
  const existing = kiroCliCandidatePaths().find(candidate => {
    try {
      return fs.existsSync(candidate);
    } catch {
      return false;
    }
  });
  return existing ?? "kiro-cli";
}

export function kiroTrustAllTools(): boolean {
  return /^(?:1|true|yes|on)$/i.test(process.env.KIRO_TRUST_ALL_TOOLS?.trim() ?? "");
}

function baseState(): KiroCliState {
  return {
    agentAdapterType: "kiro",
    monitorThreadName: kiroThreadName() || "Kiro CLI",
    monitorThreadSource: kiroCommand(),
    monitorProjectPath: kiroWorkspace()
  };
}

function truncate(value: string, maxLength = 4000): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
}

function isWindowsScriptLauncher(command: string): boolean {
  if (process.platform !== "win32") return false;
  const extension = path.extname(command).toLowerCase();
  // A bare command name resolves through PATHEXT to the .cmd/.ps1 shim on Windows.
  return extension === ".cmd" || extension === ".bat" || extension === ".ps1";
}

function looksLikeCommandShim(command: string): boolean {
  if (process.platform !== "win32") return false;
  const extension = path.extname(command).toLowerCase();
  return extension === ".cmd" || extension === ".bat";
}

// Configuration argv crosses cmd's launch line; message content never enters this codec.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
function commandScriptArgument(value: string): string {
  const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
}

export function waitForKiroProcess(
  child: ChildProcess,
  timeoutMs: number,
  stopProcessTree: (child: ChildProcess) => Promise<void> = stopChildProcessTree
): Promise<KiroProcessOutcome> {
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
        catch (cause) { reject(new Error("Kiro CLI timed out and its process tree could not be stopped.", { cause })); return; }
      }
      if (processError) {
        const failure = classifyKiroFailure({ message: processError.message });
        reject(Object.assign(kiroFailureError(failure), {
          message: `Kiro CLI 启动失败。请检查「Kiro 可执行路径」是否指向 kiro-cli。${processError.message}`
        }));
        return;
      }
      resolve({ stdout, stderr, code, signal, timedOut });
    });
  });
}

export function kiroDeliveryTimeoutMs(): number {
  const value = Number(process.env.KIRO_TIMEOUT_MS);
  return getTimeoutMs("agent.kiro.command", Number.isFinite(value) && value > 0 ? value : 30 * 60 * 1000);
}

export function kiroListSessionsTimeoutMs(): number {
  const value = Number(process.env.KIRO_LIST_SESSIONS_TIMEOUT_MS);
  return getTimeoutMs("agent.kiro.listSessions", Number.isFinite(value) && value > 0 ? value : 15 * 1000);
}

function spawnKiroCli(command: string, args: string[], workspace: string, extraEnvironment: NodeJS.ProcessEnv): ChildProcess {
  const extension = process.platform === "win32" ? path.extname(command).toLowerCase() : "";
  if (looksLikeCommandShim(command) || (!extension && process.platform === "win32" && !path.isAbsolute(command))) {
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

/**
 * Read-only `--list-sessions` probe used only to avoid creating a duplicate session when the
 * saved id is gone but a saved name still exists. Bounded, per workspace, and never a turn.
 */
export async function listKiroSessions(command: string, workspace: string, timeoutMs = kiroListSessionsTimeoutMs()): Promise<{
  sessions: ReturnType<typeof parseKiroSessionList>;
  error?: Error;
}> {
  try {
    const child = spawnKiroCli(command, ["chat", "--list-sessions"], workspace, {});
    const outcome = await waitForKiroProcess(child, timeoutMs);
    if (outcome.timedOut) {
      return { sessions: [], error: kiroFailureError({ kind: "timeout", message: "kiro-cli chat --list-sessions 超时。" }) };
    }
    return { sessions: parseKiroSessionList(outcome.stdout) };
  } catch (error) {
    return { sessions: [], error: error instanceof Error ? error : new Error(String(error)) };
  }
}

export function runKiroCli(input: {
  command: string;
  message: string;
  plan: KiroDeliveryPlan;
  workspace: string;
  promptPath: string;
  timeoutMs?: number;
}): Promise<KiroProcessOutcome> {
  const child = spawnKiroCli(input.command, input.plan.args, input.workspace, {
    RABIROUTE_KIRO_PROMPT_FILE: input.promptPath
  });
  const settled = waitForKiroProcess(child, input.timeoutMs ?? kiroDeliveryTimeoutMs());
  if (child.stdin) {
    child.stdin.on("error", () => undefined);
    const payload = input.message.endsWith("\n") ? input.message : `${input.message}\n`;
    try { child.stdin.end(payload, "utf8"); }
    catch { /* the child exited before accepting the instruction */ }
  }
  return settled;
}

function failureOf(error: unknown): KiroFailure {
  const stored = (error as { kiroFailure?: KiroFailure } | undefined)?.kiroFailure;
  if (stored) return stored;
  return classifyKiroFailure({ message: error instanceof Error ? error.message : String(error) });
}

async function readLedger(dataDir: string): Promise<KiroLedger> {
  try { return await readKiroLedger(dataDir); }
  catch { return emptyKiroLedger(); }
}

async function bindSessionId(ledger: KiroLedger, input: {
  dataDir: string;
  sessionId: string;
  workspace: string;
  name?: string;
  countDelivery: boolean;
}): Promise<void> {
  const key = normalizeKiroWorkspace(input.workspace);
  const previous = ledger.workspaces[key];
  const next: KiroLedger = {
    version: 1,
    workspaces: {
      ...ledger.workspaces,
      [key]: {
        sessionId: input.sessionId,
        name: input.name ?? (kiroThreadName() || previous?.name),
        workspace: input.workspace,
        updatedAt: new Date().toISOString(),
        deliveries: (previous?.deliveries ?? 0) + (input.countDelivery ? 1 : 0)
      }
    }
  };
  await writeKiroLedger(input.dataDir, next);
}

type ResolvedTarget = {
  sessionId?: string;
  created: boolean;
  source: "route-config" | "ledger" | "list-sessions" | "created";
  warnings: string[];
};

async function resolveSessionTarget(input: {
  command: string;
  workspace: string;
  dataDir: string;
  explicitSessionId?: string;
}): Promise<ResolvedTarget> {
  const warnings: string[] = [];
  const configured = process.env.KIRO_SESSION_ID?.trim();
  if (isKiroSessionId(configured)) return { sessionId: configured, created: false, source: "route-config", warnings };
  if (isKiroSessionId(input.explicitSessionId)) {
    return { sessionId: input.explicitSessionId!.trim(), created: false, source: "route-config", warnings };
  }
  const ledger = await readLedger(input.dataDir);
  const key = normalizeKiroWorkspace(input.workspace);
  const known = ledger.workspaces[key];
  if (known && isKiroSessionId(known.sessionId)) {
    return { sessionId: known.sessionId, created: false, source: "ledger", warnings };
  }

  const savedName = kiroThreadName();
  if (savedName) {
    // The saved id is gone (or never existed) but a name is configured: look it up before
    // creating anything, because Kiro's own session store may still hold the conversation.
    const listed = await listKiroSessions(input.command, input.workspace);
    if (listed.error) warnings.push(`按会话名称查找时无法读取 kiro-cli --list-sessions：${listed.error.message}`);
    for (const session of listed.sessions) {
      if (session.name !== savedName) continue;
      if (session.workspace && normalizeKiroWorkspace(session.workspace) !== key) continue;
      await bindSessionId(ledger, {
        dataDir: input.dataDir, sessionId: session.sessionId, workspace: input.workspace, name: savedName, countDelivery: false
      }).catch(() => undefined);
      return { sessionId: session.sessionId, created: false, source: "list-sessions", warnings };
    }
  }
  return { created: true, source: "created", warnings };
}

function appendJsonl(filePath: string, item: unknown): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${JSON.stringify(item)}\n`, "utf8");
  } catch (error) {
    recordDataMutationAudit({
      level: "error",
      group: "agent-session",
      event: "kiro_cli_record_append_failed",
      owner: "kiro-cli",
      action: "append-record",
      target: { type: "kiro-cli-record", id: path.basename(filePath) },
      dataSource: { kind: "ledger", id: path.basename(filePath) },
      outcome: "failed",
      error
    });
    throw error;
  }
  recordDataMutationAudit({
    group: "agent-session",
    event: "kiro_cli_record_appended",
    owner: "kiro-cli",
    action: "append-record",
    target: { type: "kiro-cli-record", id: path.basename(filePath) },
    dataSource: { kind: "ledger", id: path.basename(filePath) },
    outcome: "committed"
  });
}

export async function notifyKiroCli(message: string, options: { sessionId?: string; workspace?: string } = {}): Promise<void> {
  notificationQueue = notificationQueue.catch(() => undefined).then(() => notifyKiroCliInternal(message, options));
  return notificationQueue;
}

async function notifyKiroCliInternal(message: string, options: { sessionId?: string; workspace?: string }): Promise<void> {
  const state = readState();
  const command = kiroCommand();
  const workspace = options.workspace?.trim() || kiroWorkspace() || process.cwd();
  const dataDir = config.dataDir;
  const now = new Date();
  const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
  const promptPath = path.join(dataDir, "kiro-prompts", `${id}.txt`);
  const outputPath = path.join(dataDir, "kiro-output.jsonl");
  fs.mkdirSync(path.dirname(promptPath), { recursive: true });
  fs.writeFileSync(promptPath, message, "utf8");

  const base: KiroCliState = {
    ...state,
    monitorThreadName: kiroThreadName() || state.monitorThreadName,
    monitorThreadSource: command,
    monitorProjectPath: workspace,
    lastPromptPath: promptPath,
    lastOutputPath: outputPath
  };

  try {
    if (!fs.existsSync(workspace) || !fs.statSync(workspace).isDirectory()) {
      throw kiroFailureError({
        kind: "workspace-missing",
        message: `Kiro 工作目录不存在：${workspace}。请在路由里改成已存在的项目目录。`
      });
    }
    const resolved = await resolveSessionTarget({
      command, workspace, dataDir, explicitSessionId: options.sessionId
    });
    let sessionId = resolved.sessionId;
    let created = resolved.created;
    const warnings = [...resolved.warnings];

    const plan = (session?: string) => buildKiroDeliveryPlan({
      sessionId: session,
      agentEngine: process.env.KIRO_AGENT_ENGINE,
      sessionMode: process.env.KIRO_SESSION_MODE,
      agent: process.env.KIRO_AGENT,
      model: process.env.KIRO_MODEL,
      trustAllTools: kiroTrustAllTools(),
      trustTools: process.env.KIRO_TRUST_TOOLS
    });

    let currentPlan = plan(sessionId);
    let outcome = await runKiroCli({ command, message, plan: currentPlan, workspace, promptPath });
    if (outcome.timedOut || (typeof outcome.code === "number" && outcome.code !== 0)) {
      const failure = classifyKiroFailure({
        stdout: outcome.stdout, stderr: outcome.stderr, exitCode: outcome.code, timedOut: outcome.timedOut
      });
      if (failure.kind !== "session-not-found") throw kiroFailureError(failure);
      // A deleted or replaced session is recoverable once; the dead binding is replaced, not reused.
      sessionId = undefined;
      created = true;
      warnings.push("原 Kiro 会话已失效，已创建新会话并重新投递一次。");
      currentPlan = plan(undefined);
      outcome = await runKiroCli({ command, message, plan: currentPlan, workspace, promptPath });
      if (outcome.timedOut || (typeof outcome.code === "number" && outcome.code !== 0)) {
        throw kiroFailureError(classifyKiroFailure({
          stdout: outcome.stdout, stderr: outcome.stderr, exitCode: outcome.code, timedOut: outcome.timedOut
        }));
      }
    }

    const stream = parseKiroStreamJson(outcome.stdout);
    const reported = stream.sessionId
      ?? extractKiroSessionId(outcome.stdout, outcome.stderr)
      ?? sessionId;
    if (stream.error) {
      throw kiroFailureError(classifyKiroFailure({
        stderr: stream.error.message,
        exitCode: typeof outcome.code === "number" ? outcome.code : null
      }));
    }
    if (isKiroSessionId(reported)) {
      await bindSessionId(await readLedger(dataDir), {
        dataDir, sessionId: reported, workspace, name: kiroThreadName() || undefined, countDelivery: true
      }).catch(() => undefined);
    } else {
      warnings.push("本轮没有读到 Kiro 会话 ID：同一工作目录的下一次投递可能新建会话。");
    }
    appendJsonl(outputPath, {
      id,
      time: now.toISOString(),
      cwd: workspace,
      sessionId: reported ?? null,
      sessionCreated: created || !sessionId,
      sessionSource: resolved.source,
      agentEngine: process.env.KIRO_AGENT_ENGINE ?? "",
      sessionMode: process.env.KIRO_SESSION_MODE ?? "",
      promptPath,
      stdout: outcome.stdout,
      stderr: outcome.stderr,
      code: outcome.code,
      signal: outcome.signal,
      warnings: [...warnings, ...currentPlan.warnings]
    });
    const deliveryWarning = [...warnings, ...currentPlan.warnings].join("；");
    writeState({
      ...base,
      ...(reported ? { monitorThreadId: reported } : {}),
      monitorSessionSource: resolved.source,
      notificationCount: (state.notificationCount ?? 0) + 1,
      lastNotificationAt: new Date().toISOString(),
      lastNotificationError: deliveryWarning || undefined,
      lastNotificationErrorKind: deliveryWarning ? "delivery-warning" : undefined,
      lastNotificationErrorAt: deliveryWarning ? new Date().toISOString() : undefined,
      lastDeliveryWarning: deliveryWarning || undefined,
      lastExitCode: outcome.code,
      lastSignal: outcome.signal,
      lastStdoutPreview: truncate(stream.text || outcome.stdout, 1200),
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

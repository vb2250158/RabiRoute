import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { config } from "@rabiroute/host-api/config";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { reportAgentState } from "@rabiroute/host-api/agentAdapters/stateReporter";
import { stopChildProcessTree } from "@rabiroute/host-api/runtime/windowsProcessTree";
import {
  crushProjectDataDir, normalizeCrushPath, readCrushProjects, resolveCrushPaths, sameCrushPath
} from "./crushPaths.js";
import { locateCrushSession, type CrushProjectCandidate } from "./crushSessions.js";

/**
 * Owner-visible facts of the last real delivery. The JSON file is the durable copy.
 *
 * Crush itself owns the session, the model, the tools and the permissions; this
 * adapter only records which session received which prompt and what came back.
 */
export type CrushCliState = {
  agentAdapterType: "crush";
  owner: "crush-local-session";
  bound: boolean;
  monitorThreadId?: string;
  monitorThreadName: string;
  monitorThreadSource: string;
  monitorProjectPath?: string;
  model?: string;
  sessionLookup?: "ok" | "degraded";
  notificationCount?: number;
  lastNotificationAt?: string;
  lastNotificationError?: string;
  lastNotificationErrorCode?: string;
  lastNotificationErrorAt?: string;
  lastReplyPreview?: string;
  lastExitCode?: number | null;
  lastPromptPath?: string;
  lastSessionId?: string;
  statePath?: string;
};

/** Delivery failures stay machine-readable so the WebGUI can explain the next action. */
export type CrushFailureCode =
  | "CRUSH_CLI_MISSING"
  | "CRUSH_SESSION_REQUIRED"
  | "CRUSH_SESSION_NOT_FOUND"
  | "CRUSH_SESSION_AMBIGUOUS"
  | "CRUSH_SESSION_IS_CHILD"
  | "CRUSH_WORKDIR_MISSING"
  | "CRUSH_PROVIDER_REQUIRED"
  | "CRUSH_AUTH_REQUIRED"
  | "CRUSH_TIMEOUT"
  | "CRUSH_CLI_ERROR"
  | "CRUSH_OUTPUT_UNREADABLE"
  | "CRUSH_STATE_UNAVAILABLE";

export class CrushCliError extends Error {
  readonly code: CrushFailureCode;
  readonly details?: Readonly<Record<string, unknown>>;
  constructor(code: CrushFailureCode, message?: string, details?: Record<string, unknown>) {
    super(message ?? code);
    this.name = "CrushCliError";
    this.code = code;
    if (details) this.details = details;
  }
}

export type CrushRunEvent = {
  stdout: string;
  stderr: string;
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
};

export type CrushRunner = (input: {
  command: string;
  args: string[];
  cwd?: string;
  stdin?: string;
  timeoutMs: number;
}) => Promise<CrushRunEvent>;

/** Native executables receive independent argv; a Windows .cmd shim needs the command host. */
export function isWindowsCommandScript(command: string): boolean {
  if (process.platform !== "win32") return false;
  const extension = path.extname(command).toLowerCase();
  return extension === ".cmd" || extension === ".bat";
}

function firstExisting(candidates: readonly string[]): string | undefined {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

/** WinGet installs into a versioned package folder, so the leaf is discovered, not assumed. */
function wingetCrushExecutable(): string | undefined {
  const localAppData = process.env.LOCALAPPDATA?.trim();
  if (!localAppData) return undefined;
  const packages = path.join(localAppData, "Microsoft", "WinGet", "Packages");
  let entries: string[];
  try {
    entries = fs.readdirSync(packages);
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    if (!entry.toLowerCase().startsWith("charmbracelet.crush_")) continue;
    const root = path.join(packages, entry);
    let children: string[];
    try {
      children = fs.readdirSync(root);
    } catch {
      continue;
    }
    for (const child of children) {
      const found = firstExisting([path.join(root, child, "crush.exe"), path.join(root, child, "crush")]);
      if (found) return found;
    }
    const direct = firstExisting([path.join(root, "crush.exe"), path.join(root, "crush")]);
    if (direct) return direct;
  }
  return undefined;
}

/**
 * Resolution order is explicit configuration, the pinning environment variable,
 * then the documented install locations, then PATH.
 */
export function resolveCrushBin(explicit?: string): string {
  const configured = explicit?.trim() || process.env.CRUSH_CLI_BIN?.trim();
  if (configured) return configured;
  const appData = process.env.APPDATA?.trim();
  const userProfile = process.env.USERPROFILE?.trim();
  const discovered = firstExisting([
    ...(process.platform === "win32"
      ? [
        appData ? path.join(appData, "npm", "crush.cmd") : "",
        appData ? path.join(appData, "npm", "crush.exe") : "",
        wingetCrushExecutable() ?? "",
        userProfile ? path.join(userProfile, "scoop", "shims", "crush.exe") : "",
        userProfile ? path.join(userProfile, "go", "bin", "crush.exe") : ""
      ]
      : [
        path.join(os.homedir(), "go", "bin", "crush"),
        "/usr/local/bin/crush",
        "/opt/homebrew/bin/crush"
      ])
  ]);
  return discovered ?? "crush";
}

export function crushTimeoutMs(): number {
  const value = Number(process.env.CRUSH_CLI_TIMEOUT_MS);
  return getTimeoutMs("agent.crush.command", Number.isFinite(value) && value > 0 ? value : 15 * 60 * 1000);
}

export function crushProbeTimeoutMs(): number {
  const value = Number(process.env.CRUSH_CLI_PROBE_TIMEOUT_MS);
  return getTimeoutMs("agent.crush.probe", Number.isFinite(value) && value > 0 ? value : 10_000);
}

/**
 * `crush run` reads the prompt from stdin too, so the message text never enters
 * argv: Windows command-line length and quoting cannot truncate it.
 */
export function buildRunArguments(input: {
  sessionId: string;
  cwd: string;
  model?: string;
  reasoningEffort?: string;
}): string[] {
  const args = ["run", "--cwd", input.cwd, "--session", input.sessionId, "--quiet"];
  if (input.model?.trim()) args.push("--model", input.model.trim());
  if (input.reasoningEffort?.trim()) args.push("--reasoning-effort", input.reasoningEffort.trim());
  return args;
}

export function buildVersionArguments(): string[] {
  return ["--version"];
}

export function buildSessionListArguments(cwd: string): string[] {
  return ["session", "list", "--json", "--cwd", cwd];
}

export function buildProjectsArguments(): string[] {
  return ["projects", "--json"];
}

/** A session id is a UUID or the hash prefix `crush session list` prints; nothing else. */
export function assertSafeSessionId(sessionId: string): string {
  const value = sessionId.trim();
  if (!value) throw new CrushCliError("CRUSH_SESSION_REQUIRED", "请先选择要投递的 Crush 会话。");
  if (!/^[0-9A-Za-z][0-9A-Za-z-]{3,63}$/.test(value)) {
    throw new CrushCliError("CRUSH_SESSION_REQUIRED", "Crush 会话 ID 只能包含字母、数字和连字符。");
  }
  return value;
}

/** `crush --version` prints e.g. `Crush version 0.42.0`; only a real semver is accepted. */
export function parseCrushVersion(stdout: string): string | undefined {
  const match = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(stdout);
  return match ? match[1] : undefined;
}

export type CrushListedSession = {
  id: string;
  uuid: string;
  title: string;
  created?: string;
  modified?: string;
};

/**
 * `crush session list --json` returns `[{id, uuid, title, created, modified}]`
 * where `id` is the short hash and `uuid` is the durable session identity.
 */
export function parseSessionListJson(stdout: string): { rows: CrushListedSession[]; dropped: number } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim() || "[]");
  } catch {
    throw new CrushCliError("CRUSH_OUTPUT_UNREADABLE", "Crush 会话列表不是可解析的 JSON。");
  }
  if (!Array.isArray(parsed)) throw new CrushCliError("CRUSH_OUTPUT_UNREADABLE", "Crush 会话列表格式不是数组。");
  const rows: CrushListedSession[] = [];
  let dropped = 0;
  for (const item of parsed) {
    if (!item || typeof item !== "object") { dropped += 1; continue; }
    const record = item as Record<string, unknown>;
    const uuid = typeof record.uuid === "string" ? record.uuid.trim() : "";
    const id = typeof record.id === "string" ? record.id.trim() : "";
    if (!uuid && !id) { dropped += 1; continue; }
    rows.push({
      id: id || uuid,
      uuid: uuid || id,
      title: typeof record.title === "string" && record.title.trim() ? record.title.trim() : (uuid || id),
      ...(typeof record.created === "string" && record.created.trim() ? { created: record.created.trim() } : {}),
      ...(typeof record.modified === "string" && record.modified.trim() ? { modified: record.modified.trim() } : {})
    });
  }
  return { rows, dropped };
}

const ANSI_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "g");

/** Non-interactive runs print the assistant reply; control codes are stripped, not interpreted. */
export function parseRunReply(stdout: string): string {
  return stdout.replace(ANSI_PATTERN, "").replace(/\r\n/g, "\n").trim();
}

function firstLines(value: string, count = 6): string {
  return value.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, count).join(" ");
}

/**
 * Diagnostic text is matched against Crush's own words (from `internal/cmd/run.go`
 * and `internal/cmd/session.go`); nothing is invented when the text is unknown.
 */
export function classifyCrushFailure(input: {
  stderr: string;
  stdout: string;
  exitCode: number | null;
  timedOut?: boolean;
}): CrushCliError {
  if (input.timedOut) return new CrushCliError("CRUSH_TIMEOUT", "Crush 投递超时，已终止本次进程。");
  const text = `${input.stderr}\n${input.stdout}`;
  const detail = (firstLines(input.stderr) || firstLines(input.stdout) || `Crush 退出码 ${input.exitCode}`).trim();
  if (/cannot continue a child session/i.test(text)) {
    return new CrushCliError("CRUSH_SESSION_IS_CHILD", `该 Crush 会话是子会话，无法续接：${detail}`, { detail });
  }
  if (/is ambiguous/i.test(text)) {
    return new CrushCliError("CRUSH_SESSION_AMBIGUOUS", `该 Crush 会话 ID 前缀匹配到多个会话：${detail}`, { detail });
  }
  if (/session (?:not found|ID .* not found)|session %q not found/i.test(text)) {
    return new CrushCliError("CRUSH_SESSION_NOT_FOUND", `Crush 找不到该会话：${detail}`, { detail });
  }
  if (/no providers configured/i.test(text)) {
    return new CrushCliError("CRUSH_PROVIDER_REQUIRED", `Crush 还没有配置任何 provider：${detail}`, { detail });
  }
  if (/failed to change directory|chdir|no such file or directory/i.test(text)) {
    return new CrushCliError("CRUSH_WORKDIR_MISSING", `Crush 无法进入项目目录：${detail}`, { detail });
  }
  if (/unauthorized|authentication|invalid api key|api[_ -]?key|401|403/i.test(text)) {
    return new CrushCliError("CRUSH_AUTH_REQUIRED", `Crush 凭据无效或已过期：${detail}`, { detail });
  }
  if (/no prompt provided/i.test(text)) {
    return new CrushCliError("CRUSH_CLI_ERROR", "投递内容为空，未执行 Crush。", { detail });
  }
  if (/ENOENT|not recognized as an internal or external command|command not found/i.test(text)) {
    return new CrushCliError("CRUSH_CLI_MISSING", "找不到 Crush 可执行文件，请填写 CLI 路径或安装 Crush。", { detail });
  }
  return new CrushCliError("CRUSH_CLI_ERROR", `Crush 投递失败：${detail}`, { detail, exitCode: input.exitCode });
}

/** The admitted delivery owns the child until both the process and its stdio close. */
export function waitForCrushProcess(
  child: ChildProcess,
  timeoutMs: number,
  stopProcessTree = stopChildProcessTree
): Promise<CrushRunEvent> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let spawnError: Error | undefined;
    let timedOut = false;
    let termination: Promise<void> | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      termination = Promise.resolve().then(() => stopProcessTree(child));
      void termination.catch(() => {});
    }, timeoutMs);
    child.stdout?.on("data", data => { stdout += data.toString(); });
    child.stderr?.on("data", data => { stderr += data.toString(); });
    child.once("error", error => { spawnError = error; });
    child.once("close", async (code, signal) => {
      clearTimeout(timer);
      if (termination) {
        try { await termination; }
        catch (cause) {
          reject(new CrushCliError("CRUSH_TIMEOUT", `Crush 超时后进程树未能结束：${(cause as Error).message}`));
          return;
        }
      }
      if (spawnError) {
        reject(new CrushCliError("CRUSH_CLI_MISSING", `无法启动 Crush：${spawnError.message}`));
        return;
      }
      resolve({ stdout, stderr, code, signal, timedOut });
    });
  });
}

export const spawnCrush: CrushRunner = ({ command, args, cwd, stdin, timeoutMs }) => {
  const script = isWindowsCommandScript(command);
  const child = spawn(script ? process.env.ComSpec || "cmd.exe" : command,
    script ? ["/d", "/s", "/c", quoteCommandLine(command, args)] : args, {
      cwd,
      shell: false,
      windowsHide: true,
      ...(script ? { windowsVerbatimArguments: true } : {}),
      stdio: ["pipe", "pipe", "pipe"]
    });
  const outcome = waitForCrushProcess(child, timeoutMs);
  child.stdin?.on("error", () => { /* A closed pipe surfaces through the exit code. */ });
  child.stdin?.end(stdin ?? undefined);
  return outcome;
};

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
/** Only configuration argv crosses cmd.exe; message text always travels on stdin. */
function quoteCommandLine(command: string, args: readonly string[]): string {
  const quote = (value: string) => `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
  return `"${[command.replace(CMD_META, "^$1"), ...args.map(quote)].join(" ")}"`;
}

function stateFile(override?: string): string {
  const explicit = override?.trim();
  return explicit ? explicit : path.join(config.dataDir, "crush-agent-state.json");
}

async function persistState(state: CrushCliState, file: string): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(temporary, JSON.stringify({ ...state, statePath: file }, null, 2), { encoding: "utf8", mode: 0o600 });
    await fsp.rename(temporary, file);
  } catch (error) {
    await fsp.rm(temporary, { force: true }).catch(() => {});
    throw new CrushCliError("CRUSH_STATE_UNAVAILABLE", `无法写入投递状态文件：${(error as Error).message}`);
  }
}

export type CrushDeliveryRequest = {
  message: string;
  sessionId?: string;
  sessionName?: string;
  /** Route workspace: a filter and fallback only, the session's own project wins. */
  projectPath?: string;
  model?: string;
  imagePaths?: readonly string[];
  bin?: string;
  stateFile?: string;
};

export type CrushDeliveryReceipt = {
  sessionId: string;
  sessionName: string;
  projectPath: string;
  replyPreview?: string;
  statePath: string;
};

/**
 * Projects that can own the session: the owner's registry plus the Route
 * workspace. Only directories that already hold Crush data are candidates, so a
 * lookup can never create a database.
 */
export function crushProjectCandidates(input: { projectPath?: string; projectsFile?: string } = {}): CrushProjectCandidate[] {
  const projectsFile = input.projectsFile ?? resolveCrushPaths().projectsFile;
  const registry = readCrushProjects(projectsFile);
  const candidates: CrushProjectCandidate[] = [];
  const seen = new Set<string>();
  const push = (projectPath: string, dataDir?: string) => {
    const project = projectPath.trim();
    if (!project) return;
    const data = (dataDir?.trim() || crushProjectDataDir(project));
    const key = normalizeCrushPath(data);
    if (!key || seen.has(key)) return;
    seen.add(key);
    candidates.push({ projectPath: project, dataDir: data });
  };
  if (registry.ok) for (const row of registry.rows) push(row.path, row.dataDir);
  if (input.projectPath?.trim()) push(input.projectPath.trim());
  return candidates;
}

/** Attachments have no CLI flag in a non-interactive run; the paths are stated in the prompt. */
export function withAttachmentPaths(message: string, imagePaths?: readonly string[]): string {
  const files = (imagePaths ?? []).map(item => item.trim()).filter(Boolean);
  if (files.length === 0) return message;
  return `${message}\n\n【附件在本机磁盘上，请用工具按需读取】\n${files.map(file => `- ${file}`).join("\n")}`;
}

let deliveryQueue: Promise<unknown> = Promise.resolve();

/** Concurrent messages are serialised: one owner session must never run two turns at once. */
export function deliverCrush(
  request: CrushDeliveryRequest,
  options: CrushDeliveryOptions = {}
): Promise<CrushDeliveryReceipt> {
  const run = deliveryQueue.catch(() => undefined).then(() => deliverInternal(request, options));
  deliveryQueue = run.catch(() => undefined);
  return run;
}

type CrushDeliveryOptions = {
  runner?: CrushRunner;
  report?: (state: CrushCliState) => void;
  projectsFile?: string;
  exactWorkspace?: boolean;
  beforeDispatch?: () => void | Promise<void>;
};

async function deliverInternal(
  request: CrushDeliveryRequest,
  options: CrushDeliveryOptions
): Promise<CrushDeliveryReceipt> {
  const sessionId = assertSafeSessionId(request.sessionId ?? "");
  const message = withAttachmentPaths(request.message, request.imagePaths);
  if (!message.trim()) throw new CrushCliError("CRUSH_CLI_ERROR", "投递内容为空，未执行 Crush。");
  const bin = resolveCrushBin(request.bin);
  const statePath = stateFile(request.stateFile);
  const report = options.report ?? ((state: CrushCliState) => {
    try { reportAgentState("crush", state as unknown as Record<string, unknown>); } catch { /* reporting never owns delivery */ }
  });
  const base: CrushCliState = {
    agentAdapterType: "crush", owner: "crush-local-session", bound: true,
    monitorThreadId: sessionId, monitorThreadName: request.sessionName?.trim() || "Crush",
    monitorThreadSource: bin, monitorProjectPath: request.projectPath?.trim() || undefined,
    model: request.model?.trim() || undefined, statePath
  };

  const candidates = crushProjectCandidates({
    ...(request.projectPath?.trim() ? { projectPath: request.projectPath.trim() } : {}),
    ...(options.projectsFile ? { projectsFile: options.projectsFile } : {})
  });
  const lookup = await locateCrushSession(sessionId, candidates);
  if (lookup.state === "missing") {
    const failed: CrushCliState = {
      ...base, bound: false, sessionLookup: "ok",
      lastNotificationError: "Crush 找不到该会话。", lastNotificationErrorCode: "CRUSH_SESSION_NOT_FOUND",
      lastNotificationErrorAt: new Date().toISOString()
    };
    await persistState(failed, statePath).catch(() => {});
    report(failed);
    throw new CrushCliError("CRUSH_SESSION_NOT_FOUND", `Crush 找不到会话 ${sessionId}；请在 Rabi 设置里刷新扫描并重新选择会话。`);
  }
  if (lookup.state === "unavailable") {
    const failed: CrushCliState = {
      ...base, bound: false, sessionLookup: "degraded",
      lastNotificationError: `无法读取会话库：${lookup.error}`, lastNotificationErrorCode: "CRUSH_SESSION_NOT_FOUND",
      lastNotificationErrorAt: new Date().toISOString()
    };
    await persistState(failed, statePath).catch(() => {});
    report(failed);
    throw new CrushCliError("CRUSH_SESSION_NOT_FOUND", `无法只读读取 Crush 会话库，已停止投递：${lookup.error}`);
  }
  const session = lookup.row;
  if (options.exactWorkspace && request.projectPath && !sameCrushPath(request.projectPath, session.projectPath)) {
    throw new CrushCliError("CRUSH_WORKDIR_MISSING", "指定目录与 Crush 原会话的项目目录不一致。");
  }
  if (!fs.existsSync(session.projectPath) || !fs.statSync(session.projectPath).isDirectory()) {
    const failed: CrushCliState = {
      ...base, bound: false, monitorProjectPath: session.projectPath,
      lastNotificationError: `会话所在目录不存在：${session.projectPath}`, lastNotificationErrorCode: "CRUSH_WORKDIR_MISSING",
      lastNotificationErrorAt: new Date().toISOString()
    };
    await persistState(failed, statePath).catch(() => {});
    report(failed);
    throw new CrushCliError("CRUSH_WORKDIR_MISSING", `Crush 会话所在目录不存在：${session.projectPath}`);
  }
  const sessionLookup = request.projectPath?.trim() && !sameCrushPath(request.projectPath, session.projectPath) ? "degraded" : "ok";

  const promptPath = path.join(config.dataDir, "crush-prompts", `${Date.now()}-${randomUUID().slice(0, 8)}.txt`);
  await fsp.mkdir(path.dirname(promptPath), { recursive: true });
  await fsp.writeFile(promptPath, message, "utf8");

  const delivering: CrushCliState = {
    ...base, monitorThreadId: session.id, monitorThreadName: session.title,
    monitorProjectPath: session.projectPath, sessionLookup, lastPromptPath: promptPath,
    notificationCount: await readPersistedCount(statePath)
  };
  report(delivering);

  await options.beforeDispatch?.();
  const outcome = await (options.runner ?? spawnCrush)({
    command: bin,
    args: buildRunArguments({ sessionId: session.id, cwd: session.projectPath, model: request.model }),
    cwd: session.projectPath,
    stdin: message,
    timeoutMs: crushTimeoutMs()
  });
  if (outcome.timedOut || outcome.signal || outcome.code !== 0) {
    const failure = classifyCrushFailure({ stderr: outcome.stderr, stdout: outcome.stdout, exitCode: outcome.code, timedOut: outcome.timedOut });
    const failed: CrushCliState = {
      ...delivering, bound: false, lastNotificationError: failure.message, lastNotificationErrorCode: failure.code,
      lastNotificationErrorAt: new Date().toISOString(), lastExitCode: outcome.code
    };
    await persistState(failed, statePath).catch(() => {});
    report(failed);
    throw failure;
  }
  const reply = parseRunReply(outcome.stdout);
  const replyPreview = reply.slice(0, 1200) || undefined;
  const delivered: CrushCliState = {
    ...delivering,
    notificationCount: (delivering.notificationCount ?? 0) + 1,
    lastNotificationAt: new Date().toISOString(),
    lastNotificationError: undefined, lastNotificationErrorCode: undefined, lastNotificationErrorAt: undefined,
    lastReplyPreview: replyPreview, lastExitCode: outcome.code, lastSessionId: session.id
  };
  await persistState(delivered, statePath);
  report(delivered);
  return {
    sessionId: session.id,
    sessionName: session.title,
    projectPath: session.projectPath,
    ...(replyPreview ? { replyPreview } : {}),
    statePath
  };
}

async function readPersistedCount(file: string): Promise<number> {
  try {
    const value: unknown = JSON.parse(await fsp.readFile(file, "utf8"));
    const count = (value as { notificationCount?: unknown })?.notificationCount;
    return typeof count === "number" && Number.isFinite(count) && count >= 0 ? count : 0;
  } catch {
    return 0;
  }
}

export function crushConfigurationFromEnvironment(): CrushDeliveryRequest {
  return {
    message: "",
    sessionId: process.env.CRUSH_SESSION_ID?.trim(),
    sessionName: process.env.CRUSH_SESSION_NAME?.trim(),
    projectPath: process.env.CRUSH_CWD?.trim(),
    model: process.env.CRUSH_MODEL?.trim(),
    bin: process.env.CRUSH_CLI_BIN?.trim()
  };
}

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { atomicWriteFileSync } from "@rabiroute/host-api/shared/filePersistence";

/**
 * Read-only Kiro CLI discovery plus pure, side-effect-free planning helpers.
 *
 * Facts taken from the official Kiro documentation (checked 2026-12-09):
 * https://kiro.dev/docs/getting-started/installation/ , https://kiro.dev/docs/cli/headless/ ,
 * https://kiro.dev/docs/cli/chat/session-management/ , https://kiro.dev/docs/reference/exit-codes/
 *
 * - Install (Windows, PowerShell): irm 'https://cli.kiro.dev/install.ps1' | iex
 *   Windows requires Windows 11 plus Windows Terminal or PowerShell (Command Prompt is unsupported).
 * - Install (macOS): brew install kiro-cli ; macOS/Linux script: curl -fsSL https://cli.kiro.dev/install | bash
 * - Executable name: kiro-cli. Update with `kiro-cli update`; `kiro-cli uninstall` keeps ~/.kiro.
 * - Headless: `kiro-cli chat --no-interactive "<prompt>"`; with no positional argument Kiro reads the
 *   whole instruction from piped stdin. `--output-format stream-json` emits JSON Lines.
 * - Session identity: `--resume-id <ID>`; a session ID is a UUID (or `sess_<id>` for cloud sessions).
 *   Sessions auto-save per working directory in a SQLite database under `~/.kiro/`.
 * - Auth: `kiro-cli login` (Builder ID / IAM Identity Center / Google / GitHub / external IdP),
 *   `kiro-cli logout`, `kiro-cli whoami --format json`, or the `KIRO_API_KEY` env var for headless runs.
 * - Exit codes: 0 success, 1 general failure, 3 MCP startup failure, 4 requested agent/mode unavailable.
 *
 * Nothing in this module starts a chat turn, mints a session, or writes user-level configuration.
 */

const execFileAsync = promisify(execFile);

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLOUD_SESSION_ID = /^sess_[0-9a-z]{6,}$/i;
const EMBEDDED_SESSION_ID = /(?<![0-9a-z])((?:sess_[0-9a-z]{6,})|(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))(?![0-9a-z])/i;

export type KiroFailureKind =
  | "not-installed"
  | "not-logged-in"
  | "session-not-found"
  | "session-busy"
  | "agent-not-found"
  | "mode-unavailable"
  | "mcp-startup-failed"
  | "workspace-missing"
  | "prompt-too-large"
  | "timeout"
  | "cli-error";

export type KiroFailure = { kind: KiroFailureKind; message: string; detail?: string };

export type KiroCliProbe = {
  installed: boolean;
  loggedIn: boolean;
  binPath?: string;
  cliVersion?: string;
  authKind?: string;
  apiKeyPresent?: boolean;
  message?: string;
};

/** The Kiro IDE is a separate install with its own window; the CLI never drives it. */
export type KiroIdeProbe = {
  installed: boolean;
  path?: string;
};

export type KiroSessionRecord = {
  sessionId: string;
  name: string;
  workspace?: string;
  updatedAt?: string;
  updatedAtMs: number;
  userNamed: boolean;
};

export type KiroLedgerEntry = {
  sessionId: string;
  name?: string;
  workspace?: string;
  updatedAt: string;
  deliveries: number;
};

export type KiroLedger = {
  version: 1;
  workspaces: Record<string, KiroLedgerEntry>;
};

export const KIRO_INSTALL_COMMAND_WINDOWS = "irm 'https://cli.kiro.dev/install.ps1' | iex";
export const KIRO_INSTALL_COMMAND_POSIX = "curl -fsSL https://cli.kiro.dev/install | bash";
export const KIRO_INSTALL_COMMAND_BREW = "brew install kiro-cli";
export const KIRO_LOGIN_COMMAND = "kiro-cli login";
export const KIRO_UPDATE_COMMAND = "kiro-cli update";
export const KIRO_DIAGNOSTIC_COMMAND = "kiro-cli diagnostic";
export const KIRO_DOCS_URL = "https://kiro.dev/docs/cli/";
export const KIRO_HEADLESS_DOCS_URL = "https://kiro.dev/docs/cli/headless/";
export const KIRO_SESSION_DOCS_URL = "https://kiro.dev/docs/cli/chat/session-management/";
export const KIRO_AUTH_DOCS_URL = "https://kiro.dev/docs/getting-started/authentication/";
export const KIRO_DOWNLOAD_URL = "https://kiro.dev/downloads";

/** Documented exit codes. 0 success, 1 failure, 3 MCP startup, 4 agent/mode unavailable. */
export const KIRO_EXIT_FAILURE = 1;
export const KIRO_EXIT_MCP_STARTUP = 3;
export const KIRO_EXIT_AGENT_UNAVAILABLE = 4;

export function isKiroSessionId(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return SESSION_ID.test(trimmed) || CLOUD_SESSION_ID.test(trimmed);
}

/** First session id embedded in free-form CLI text, when one is present. */
export function findKiroSessionId(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const match = EMBEDDED_SESSION_ID.exec(text);
  return match?.[1];
}

export function normalizeKiroWorkspace(value: string | undefined): string {
  if (!value?.trim()) return "";
  try {
    const resolved = path.resolve(value.trim()).replace(/\\/g, "/").replace(/\/+$/, "");
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  } catch {
    return "";
  }
}

/** Kiro keeps user configuration and the per-directory session database under `~/.kiro`. */
export function kiroConfigHome(environment: NodeJS.ProcessEnv = process.env): string {
  return path.join(environment.USERPROFILE?.trim() || environment.HOME?.trim() || os.homedir(), ".kiro");
}

export function kiroConfigHomeExists(environment: NodeJS.ProcessEnv = process.env): boolean {
  try {
    return fs.statSync(kiroConfigHome(environment)).isDirectory();
  } catch {
    return false;
  }
}

/** Session ledger owned by this adapter; the CLI's own store is per-directory SQLite. */
export function kiroLedgerPath(dataDir: string): string {
  return path.join(dataDir, "kiro-cli", "sessions.json");
}

export function emptyKiroLedger(): KiroLedger {
  return { version: 1, workspaces: {} };
}

export function parseKiroLedger(value: unknown): KiroLedger {
  const parsed = value as Partial<KiroLedger> | undefined;
  if (!parsed || parsed.version !== 1 || !parsed.workspaces || typeof parsed.workspaces !== "object") {
    return emptyKiroLedger();
  }
  const workspaces: Record<string, KiroLedgerEntry> = {};
  for (const [key, raw] of Object.entries(parsed.workspaces)) {
    const entry = raw as Partial<KiroLedgerEntry> | undefined;
    if (!entry || !isKiroSessionId(entry.sessionId)) continue;
    workspaces[key] = {
      sessionId: entry.sessionId,
      name: typeof entry.name === "string" ? entry.name : undefined,
      workspace: typeof entry.workspace === "string" ? entry.workspace : undefined,
      updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : new Date(0).toISOString(),
      deliveries: Number.isSafeInteger(entry.deliveries) ? Number(entry.deliveries) : 0
    };
  }
  return { version: 1, workspaces };
}

export function readKiroLedgerSync(dataDir: string): KiroLedger {
  try {
    return parseKiroLedger(JSON.parse(fs.readFileSync(kiroLedgerPath(dataDir), "utf8")));
  } catch {
    return emptyKiroLedger();
  }
}

export async function readKiroLedger(dataDir: string): Promise<KiroLedger> {
  try {
    return parseKiroLedger(JSON.parse(await fs.promises.readFile(kiroLedgerPath(dataDir), "utf8")));
  } catch {
    return emptyKiroLedger();
  }
}

/**
 * Persists the adapter ledger through the host atomic writer.
 *
 * `atomicWriteFileSync` owns the temporary file, the Windows-tolerant rename retry and the
 * data-mutation audit for this write, so the adapter never performs a direct
 * write/rename pair itself. The async signature is kept because every caller awaits it and
 * the surrounding session-binding flow must not block the event loop on a helper that can
 * retry for a bounded window.
 */
export async function writeKiroLedger(dataDir: string, ledger: KiroLedger): Promise<void> {
  atomicWriteFileSync(kiroLedgerPath(dataDir), `${JSON.stringify(ledger, null, 2)}\n`);
}

/**
 * Installation candidates, most specific first. Reading this never starts the CLI.
 *
 * The vendor install script owns the final location, so this list is a best-effort hint set:
 * PATH resolution through `where.exe kiro-cli` / `which kiro-cli` stays authoritative.
 */
export function kiroCliCandidatePaths(environment: NodeJS.ProcessEnv = process.env): string[] {
  const candidates: string[] = [];
  const push = (value: string | undefined): void => {
    if (!value) return;
    const normalized = path.normalize(value);
    if (!candidates.some(item => item.toLowerCase() === normalized.toLowerCase())) candidates.push(normalized);
  };
  if (process.platform === "win32") {
    const localAppData = environment.LOCALAPPDATA?.trim();
    const appData = environment.APPDATA?.trim();
    const programFiles = environment.ProgramFiles?.trim();
    const programFilesX86 = environment["ProgramFiles(x86)"]?.trim();
    for (const root of [localAppData && path.join(localAppData, "Kiro"), localAppData && path.join(localAppData, "kiro"),
      appData && path.join(appData, "Kiro"), programFiles && path.join(programFiles, "Kiro"),
      programFilesX86 && path.join(programFilesX86, "Kiro")]) {
      if (!root) continue;
      push(path.join(root, "kiro-cli.exe"));
      push(path.join(root, "bin", "kiro-cli.exe"));
      push(path.join(root, "cli", "kiro-cli.exe"));
    }
    if (localAppData) push(path.join(localAppData, "Programs", "Kiro", "kiro-cli.exe"));
    return candidates;
  }
  const home = environment.HOME?.trim() || os.homedir();
  push(path.join(home, ".local", "bin", "kiro-cli"));
  push("/opt/homebrew/bin/kiro-cli");
  push("/usr/local/bin/kiro-cli");
  push("/usr/bin/kiro-cli");
  return candidates;
}

/**
 * The Kiro IDE and the Kiro CLI are independent products: separate installers, separate windows.
 * The IDE is reported for the "Kiro ecosystem present" signal only; this adapter never drives it.
 */
export function kiroIdeInstallation(environment: NodeJS.ProcessEnv = process.env): KiroIdeProbe {
  const candidates: string[] = [];
  const home = environment.USERPROFILE?.trim() || environment.HOME?.trim() || os.homedir();
  if (process.platform === "win32") {
    const localAppData = environment.LOCALAPPDATA?.trim();
    const programFiles = environment.ProgramFiles?.trim();
    if (localAppData) candidates.push(path.join(localAppData, "Programs", "Kiro"));
    if (programFiles) candidates.push(path.join(programFiles, "Kiro"));
  } else if (process.platform === "darwin") {
    candidates.push("/Applications/Kiro.app");
  } else {
    candidates.push("/usr/share/kiro", path.join(home, ".local", "share", "kiro"));
  }
  const found = candidates.find(candidate => fs.existsSync(candidate));
  return found ? { installed: true, path: found } : { installed: false };
}

/**
 * Parses `kiro-cli chat --list-sessions` output.
 *
 * The command is documented to list saved sessions for the current directory, but the official
 * docs do not publish a machine-readable JSON shape for it (only `--list-models` documents
 * `--format json`). So this parser only trusts what it can prove: a line that contains a full
 * session id. Any other text on that line is kept as a display name; when there is none the row
 * is named from the id prefix. Lines without an id are dropped instead of being guessed into
 * sessions, and non-session banner text can therefore never become a fake会话.
 */
export function parseKiroSessionList(stdout: string): KiroSessionRecord[] {
  const records: KiroSessionRecord[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const sessionId = findKiroSessionId(line);
    if (!sessionId || seen.has(sessionId)) continue;
    seen.add(sessionId);
    const remainder = line.replace(sessionId, " ").replace(/[|·•\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
    const name = trimSessionName(remainder) || `Kiro ${sessionId.slice(0, 8)}`;
    const updatedAt = findIsoTimestamp(remainder);
    const updatedAtMs = updatedAt ? Date.parse(updatedAt) : 0;
    records.push({
      sessionId,
      name,
      updatedAt: Number.isFinite(updatedAtMs) && updatedAtMs > 0 ? updatedAt : undefined,
      updatedAtMs: Number.isFinite(updatedAtMs) ? updatedAtMs : 0,
      userNamed: false
    });
  }
  return records;
}

const SESSION_NAME_LIMIT = 60;

function trimSessionName(value: string): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (!collapsed) return "";
  return collapsed.length <= SESSION_NAME_LIMIT ? collapsed : `${collapsed.slice(0, SESSION_NAME_LIMIT)}...`;
}

function findIsoTimestamp(value: string): string | undefined {
  const match = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/.exec(value);
  if (!match) return undefined;
  const parsed = Date.parse(match[0].replace(" ", "T"));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

async function whichKiro(platform: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync(platform === "win32" ? "where.exe" : "which", ["kiro-cli"], {
      timeout: getTimeoutMs("backend.agentAdapters.kiroManagerApi.which.timeout", 2000),
      windowsHide: true
    });
    return stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

export type KiroProbeOptions = {
  /** Injectable process runner for tests; defaults to the real CLI. */
  run?: (command: string, args: string[], timeoutMs: number) => Promise<{ stdout: string; stderr: string }>;
  platform?: string;
  environment?: NodeJS.ProcessEnv;
  bins?: string[];
};

type KiroWhoAmI = {
  loggedIn: boolean;
  authKind?: string;
  message?: string;
};

/**
 * Extracts the sign-in state from `kiro-cli whoami --format json`.
 *
 * The documented contract is "display information about the current user and authentication
 * status"; the exact key names are not published, so both a JSON key probe and the documented
 * plain-text shapes ("Logged in with Builder ID", "Not logged in") are accepted. An unknown
 * payload is reported as "cannot tell", never as signed in.
 */
export function parseKiroWhoAmI(stdout: string, stderr = ""): KiroWhoAmI {
  const text = `${stdout}\n${stderr}`.trim();
  const json = tryParseJson(stdout);
  if (json && typeof json === "object") {
    const row = json as Record<string, unknown>;
    const authKind = firstString(row.authenticationMethod, row.authMethod, row.authType, row.loginType,
      row.provider, row.identityProvider, row.signInType);
    const account = firstString(row.email, row.username, row.account, row.profile);
    const explicit = row.isLoggedIn ?? row.loggedIn ?? row.authenticated ?? row.isAuthenticated ?? row.signedIn;
    if (typeof explicit === "boolean") {
      return {
        loggedIn: explicit,
        ...(authKind ? { authKind } : {}),
        message: explicit
          ? `Kiro CLI 已登录${authKind ? `（${authKind}）` : ""}${account ? `：${account}` : ""}。`
          : "Kiro CLI 尚未登录。"
      };
    }
    if (account || authKind) {
      return {
        loggedIn: true,
        ...(authKind ? { authKind } : {}),
        message: `Kiro CLI 已登录${authKind ? `（${authKind}）` : ""}${account ? `：${account}` : ""}。`
      };
    }
  }
  if (/not logged in|not signed in|no credentials|log ?in required|please (?:log ?in|authenticate)/i.test(text)) {
    return { loggedIn: false, message: "Kiro CLI 尚未登录。" };
  }
  if (/logged in with\s+([^\n]+)/i.test(text)) {
    const authKind = /logged in with\s+([^\n]+)/i.exec(text)?.[1]?.trim();
    return { loggedIn: true, ...(authKind ? { authKind } : {}), message: `Kiro CLI 已登录${authKind ? `（${authKind}）` : ""}。` };
  }
  if (json === undefined && !text) {
    return { loggedIn: false, message: "无法读取 Kiro CLI 登录状态（whoami 无输出）。" };
  }
  return { loggedIn: false, message: "无法确认 Kiro CLI 登录状态；请运行 `kiro-cli whoami` 核对。" };
}

function tryParseJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const start = trimmed.search(/[[{]/);
  if (start < 0) return undefined;
  try {
    return JSON.parse(trimmed.slice(start));
  } catch {
    return undefined;
  }
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

/** Read-only probe. Starts `--version` and `whoami --format json`; never starts a chat turn. */
export async function probeKiroCli(options: KiroProbeOptions = {}): Promise<KiroCliProbe> {
  const platform = options.platform ?? process.platform;
  const environment = options.environment ?? process.env;
  const discovered = options.bins ?? [
    ...(environment.KIRO_CLI_BIN?.trim() ? [environment.KIRO_CLI_BIN.trim()] : []),
    ...kiroCliCandidatePaths(environment),
    ...await whichKiro(platform)
  ];
  const binPath = discovered.find(candidate => {
    try {
      return fs.existsSync(candidate);
    } catch {
      return false;
    }
  });
  const apiKeyPresent = Boolean(environment.KIRO_API_KEY?.trim());
  if (!binPath) {
    return {
      installed: false,
      loggedIn: false,
      apiKeyPresent,
      message: `未检测到 kiro-cli。请先安装 Kiro CLI（Windows）：${KIRO_INSTALL_COMMAND_WINDOWS}，然后重启 Manager。`
    };
  }
  const runner = options.run ?? (async (command, args, timeoutMs) => {
    const { stdout, stderr } = await execFileAsync(command, args, { timeout: timeoutMs, windowsHide: true });
    return { stdout, stderr };
  });
  const timeoutMs = getTimeoutMs("agent.kiro.probe", 8000);
  let cliVersion: string | undefined;
  try {
    const { stdout } = await runner(binPath, ["--version"], timeoutMs);
    cliVersion = stdout.trim().split(/\r?\n/)[0]?.trim() || undefined;
  } catch {
    // A version read failure must not turn a detected install into "not installed".
  }
  let whoAmI: KiroWhoAmI = { loggedIn: false };
  let rawWhoAmI = "";
  try {
    const { stdout, stderr } = await runner(binPath, ["whoami", "--format", "json"], timeoutMs);
    rawWhoAmI = `${stdout}${stderr}`;
    whoAmI = parseKiroWhoAmI(stdout, stderr);
  } catch (error) {
    const detail = error as { stdout?: unknown; stderr?: unknown; message?: unknown };
    rawWhoAmI = [detail.stdout, detail.stderr, detail.message].filter(item => typeof item === "string").join("\n");
    whoAmI = parseKiroWhoAmI(rawWhoAmI);
  }
  const loggedIn = whoAmI.loggedIn || (apiKeyPresent && !/not logged in/i.test(rawWhoAmI));
  return {
    installed: true,
    loggedIn,
    binPath,
    cliVersion,
    ...(whoAmI.authKind ? { authKind: whoAmI.authKind } : apiKeyPresent ? { authKind: "api-key" } : {}),
    apiKeyPresent,
    message: loggedIn
      ? whoAmI.message ?? (apiKeyPresent && !whoAmI.loggedIn ? "Kiro CLI 使用 KIRO_API_KEY（无本机登录态）。" : "Kiro CLI 已登录。")
      : whoAmI.message ?? "Kiro CLI 尚未登录。"
  };
}

/**
 * Classifies one finished/unfinished delivery.
 *
 * Exit codes come first because Kiro documents them (3 = MCP startup, 4 = agent/mode unavailable);
 * everything else is matched against the documented operator-facing messages.
 */
export function classifyKiroFailure(input: {
  message?: string;
  stderr?: string;
  stdout?: string;
  exitCode?: number | null;
  timedOut?: boolean;
}): KiroFailure {
  const detail = [input.stderr, input.stdout, input.message].filter(Boolean).join("\n");
  const trimmed = detail.trim();
  if (input.timedOut) {
    return {
      kind: "timeout",
      message: "Kiro CLI 在超时时间内没有结束本轮，本次投递结果未知。请检查 kiro-cli 是否仍在运行，再决定是否重投。",
      detail: trimmed || undefined
    };
  }
  if (input.exitCode === KIRO_EXIT_MCP_STARTUP) {
    return {
      kind: "mcp-startup-failed",
      message: "Kiro CLI 以退出码 3 结束：--require-mcp-startup 指定的 MCP 服务器没有启动成功。请先修正 MCP 配置，或去掉该要求。",
      detail: trimmed || undefined
    };
  }
  if (input.exitCode === KIRO_EXIT_AGENT_UNAVAILABLE
    || /stopping \(exit 4\)|is not offered by this session|is not available in this cloud session|agent .{0,60}(?:not found|unavailable)/i.test(trimmed)) {
    return {
      kind: input.exitCode === KIRO_EXIT_AGENT_UNAVAILABLE ? "agent-not-found" : "mode-unavailable",
      message: "Kiro CLI 以退出码 4 结束：指定的 agent 或会话模式在当前引擎上不可用。请检查 agent 配置或把会话模式改回 default。",
      detail: trimmed || undefined
    };
  }
  if (/session is active in another process|Failed to start session/i.test(trimmed)) {
    return {
      kind: "session-busy",
      message: "该 Kiro 会话正被另一个进程占用。Kiro 同一会话只允许一个进程活动，请先在原终端结束该会话，或换一个会话。",
      detail: trimmed || undefined
    };
  }
  if (/no saved chat sessions|session .{0,60}(?:not found|could not be resolved|couldn't be resolved|does not exist)|cannot (?:find|resolve) (?:the )?session/i.test(trimmed)) {
    return {
      kind: "session-not-found",
      message: "指定的 Kiro 会话不存在或已无法解析；需要重新绑定会话 ID。",
      detail: trimmed || undefined
    };
  }
  if (/does not fit in the model'?s context window|context window/i.test(trimmed)) {
    return {
      kind: "prompt-too-large",
      message: "本轮输入超出模型上下文窗口，Kiro 已停止。请缩短输入或拆分后重投。",
      detail: trimmed || undefined
    };
  }
  if (/not logged in|please (?:log ?in|run ['`"]?kiro-cli login)|authentication (?:required|failed|expired)|credentials? (?:expired|missing|invalid)|unauthorized|access token (?:expired|invalid)|no valid (?:login|credential)/i.test(trimmed)) {
    return {
      kind: "not-logged-in",
      message: "Kiro CLI 未登录或登录已过期。请运行 `kiro-cli login`（无图形环境加 --use-device-flow），或设置 KIRO_API_KEY。",
      detail: trimmed || undefined
    };
  }
  if (/ENOENT|command not found|is not recognized as an internal or external command|cannot find the (?:path|file)/i.test(trimmed)) {
    return { kind: "not-installed", message: "未找到 kiro-cli 可执行文件；请先安装 Kiro CLI 并重启 Manager。", detail: trimmed || undefined };
  }
  return {
    kind: "cli-error",
    message: "Kiro CLI 返回了错误。",
    detail: trimmed || "Kiro CLI exited with a non-zero status."
  };
}

export function kiroFailureError(failure: KiroFailure): Error {
  const error = new Error(failure.detail ? `${failure.message}\n${failure.detail}` : failure.message);
  return Object.assign(error, { code: failure.kind, kiroFailure: failure });
}

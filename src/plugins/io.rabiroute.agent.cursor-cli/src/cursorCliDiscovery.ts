import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { atomicWriteFileSync } from "@rabiroute/host-api/shared/filePersistence";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";

/**
 * Read-only Cursor CLI discovery and pure delivery planning.
 *
 * Verified against Cursor CLI 2026.12.04-3564be9 (win32-x64):
 * - Windows installer: `irm 'https://cursor.com/install?win32=true' | iex`; it installs
 *   `cursor-agent.exe|.cmd|.ps1` (and `agent.*` aliases) under `%LOCALAPPDATA%\cursor-agent`.
 * - macOS/Linux installer: `curl https://cursor.com/install -fsS | bash`; it links
 *   `~/.local/bin/cursor-agent` and `~/.local/bin/agent` to
 *   `~/.local/share/cursor-agent/versions/<build>/cursor-agent`.
 * - `status --format json` reports `isAuthenticated`; `create-chat` prints a chat UUID.
 * - Headless delivery uses `-p|--print` with `--output-format text|json|stream-json`,
 *   `--resume=<chatId>` and `--workspace <path>`.
 *
 * This module never starts a delivery turn and never writes user-level configuration.
 */

const execFileAsync = promisify(execFile);
const CHAT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CursorFailureKind =
  | "not-installed"
  | "not-logged-in"
  | "session-not-found"
  | "workspace-missing"
  | "timeout"
  | "cli-error";

export type CursorFailure = { kind: CursorFailureKind; message: string; detail?: string };

export type CursorCliProbe = {
  installed: boolean;
  loggedIn: boolean;
  binPath?: string;
  cliVersion?: string;
  message?: string;
};

export type CursorDesktopProbe = {
  installed: boolean;
  path?: string;
  cliConfigPath?: string;
};

export type CursorLedgerEntry = {
  chatId: string;
  name?: string;
  workspace?: string;
  updatedAt: string;
  deliveries: number;
};

export type CursorLedger = {
  version: 1;
  workspaces: Record<string, CursorLedgerEntry>;
};

export const CURSOR_INSTALL_COMMAND_WINDOWS = "irm 'https://cursor.com/install?win32=true' | iex";
export const CURSOR_INSTALL_COMMAND_POSIX = "curl https://cursor.com/install -fsS | bash";
export const CURSOR_LOGIN_COMMAND = "cursor-agent login";
export const CURSOR_DOCS_URL = "https://cursor.com/docs/cli";
export const CURSOR_DOWNLOAD_URL = "https://cursor.com/downloads";

// Native executables receive independent argv. A Windows command/PS shim can re-quote argv,
// so the original UTF-8 message stays in a private prompt file for that child only.
export const SCRIPT_PROMPT =
  "Read the UTF-8 task at the file path in environment variable RABIROUTE_CURSOR_PROMPT_FILE, then follow every instruction in that file.";

export const DEFAULT_CURSOR_BASE_ARGS = ["-p", "--output-format", "json", "--force", "--trust"];

export function isCursorChatId(value: unknown): value is string {
  return typeof value === "string" && CHAT_ID.test(value.trim());
}

export function normalizeCursorWorkspace(value: string | undefined): string {
  if (!value?.trim()) return "";
  try {
    const resolved = path.resolve(value.trim()).replace(/\\/g, "/").replace(/\/+$/, "");
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  } catch {
    return "";
  }
}

/** Session store owned by this adapter: the CLI itself has no non-interactive session listing. */
export function cursorLedgerPath(dataDir: string): string {
  return path.join(dataDir, "cursor-cli", "chats.json");
}

export function emptyCursorLedger(): CursorLedger {
  return { version: 1, workspaces: {} };
}

export function parseCursorLedger(value: unknown): CursorLedger {
  const parsed = value as Partial<CursorLedger> | undefined;
  if (!parsed || parsed.version !== 1 || !parsed.workspaces || typeof parsed.workspaces !== "object") return emptyCursorLedger();
  const workspaces: Record<string, CursorLedgerEntry> = {};
  for (const [key, raw] of Object.entries(parsed.workspaces)) {
    const entry = raw as Partial<CursorLedgerEntry> | undefined;
    if (!entry || !isCursorChatId(entry.chatId)) continue;
    workspaces[key] = {
      chatId: entry.chatId,
      name: typeof entry.name === "string" ? entry.name : undefined,
      workspace: typeof entry.workspace === "string" ? entry.workspace : undefined,
      updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : new Date(0).toISOString(),
      deliveries: Number.isSafeInteger(entry.deliveries) ? Number(entry.deliveries) : 0
    };
  }
  return { version: 1, workspaces };
}

export function readCursorLedgerSync(dataDir: string): CursorLedger {
  try {
    return parseCursorLedger(JSON.parse(fs.readFileSync(cursorLedgerPath(dataDir), "utf8")));
  } catch {
    return emptyCursorLedger();
  }
}

export async function readCursorLedger(dataDir: string): Promise<CursorLedger> {
  try {
    return parseCursorLedger(JSON.parse(await fs.promises.readFile(cursorLedgerPath(dataDir), "utf8")));
  } catch {
    return emptyCursorLedger();
  }
}

/**
 * Ledger publication uses the host atomic writer: it owns the temporary file, the bounded
 * rename retry and the storage mutation audit for this write.
 */
export async function writeCursorLedger(dataDir: string, ledger: CursorLedger): Promise<void> {
  atomicWriteFileSync(cursorLedgerPath(dataDir), `${JSON.stringify(ledger, null, 2)}\n`);
}

/** Installation candidates, most specific first. Reading this never starts the CLI. */
export function cursorCliCandidatePaths(environment: NodeJS.ProcessEnv = process.env): string[] {
  const platform = process.platform;
  const candidates: string[] = [];
  const push = (value: string | undefined): void => {
    if (!value) return;
    const normalized = path.normalize(value);
    if (!candidates.some(item => item.toLowerCase() === normalized.toLowerCase())) candidates.push(normalized);
  };
  if (platform === "win32") {
    const localAppData = environment.LOCALAPPDATA?.trim();
    if (localAppData) {
      const root = path.join(localAppData, "cursor-agent");
      // The vendor installer copies the version's launchers into the root and aliases them as agent.*.
      push(path.join(root, "cursor-agent.exe"));
      push(path.join(root, "cursor-agent.cmd"));
      push(path.join(root, "cursor-agent.ps1"));
      push(path.join(root, "agent.exe"));
      push(path.join(root, "agent.cmd"));
      push(path.join(root, "agent.ps1"));
      const versions = path.join(root, "versions");
      try {
        for (const entry of fs.readdirSync(versions, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          push(path.join(versions, entry.name, "cursor-agent.exe"));
          push(path.join(versions, entry.name, "cursor-agent.cmd"));
        }
      } catch {
        // No version tree yet.
      }
    }
    return candidates;
  }
  const home = environment.HOME?.trim() || os.homedir();
  push(path.join(home, ".local", "bin", "cursor-agent"));
  push(path.join(home, ".local", "bin", "agent"));
  const versions = path.join(home, ".local", "share", "cursor-agent", "versions");
  try {
    const newest = fs.readdirSync(versions, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
      .sort()
      .at(-1);
    if (newest) push(path.join(versions, newest, "cursor-agent"));
  } catch {
    // No version tree yet.
  }
  push("/usr/local/bin/cursor-agent");
  push("/usr/bin/cursor-agent");
  return candidates;
}

/** The desktop editor and the CLI have independent installs, logins and stores. */
export function cursorDesktopInstallation(environment: NodeJS.ProcessEnv = process.env): CursorDesktopProbe {
  const platform = process.platform;
  const candidates: string[] = [];
  const home = environment.HOME?.trim() || os.homedir();
  if (platform === "win32") {
    const localAppData = environment.LOCALAPPDATA?.trim();
    const appData = environment.APPDATA?.trim();
    if (localAppData) {
      candidates.push(path.join(localAppData, "Programs", "cursor"));
      candidates.push(path.join(localAppData, "Programs", "Cursor"));
    }
    if (appData) candidates.push(path.join(appData, "Cursor"));
  } else if (platform === "darwin") {
    candidates.push("/Applications/Cursor.app");
    candidates.push(path.join(home, "Library", "Application Support", "Cursor"));
  } else {
    candidates.push(path.join(home, ".config", "Cursor"));
    candidates.push("/usr/share/cursor");
  }
  const found = candidates.find(candidate => fs.existsSync(candidate));
  if (!found) return { installed: false };
  return {
    installed: true,
    path: found,
    cliConfigPath: path.join(environment.CURSOR_CONFIG_DIR?.trim() || home, ".cursor", "cli-config.json")
  };
}

/** Chat ids minted by `create-chat` are client-side UUIDs; minting needs no login. */
export function parseCreatedChatId(output: string): string | undefined {
  return output
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(line => CHAT_ID.test(line));
}

export function parseCursorCliArgs(raw: string | undefined): string[] {
  if (!raw?.trim()) return [...DEFAULT_CURSOR_BASE_ARGS];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed) && parsed.every(item => typeof item === "string")) return parsed;
  } catch {
    // Fall through to shell-like splitting.
  }
  const args: string[] = [];
  let current = "";
  let quote: "'" | "\"" | null = null;
  let escaping = false;
  for (const char of raw) {
    if (escaping) { current += char; escaping = false; continue; }
    if (char === "\\") { escaping = true; continue; }
    if ((char === "'" || char === "\"") && quote === null) { quote = char; continue; }
    if (quote === char) { quote = null; continue; }
    if (!quote && /\s/.test(char)) {
      if (current) { args.push(current); current = ""; }
      continue;
    }
    current += char;
  }
  if (current) args.push(current);
  return args.length ? args : [...DEFAULT_CURSOR_BASE_ARGS];
}

export type CursorArgInput = {
  message: string;
  chatId?: string;
  workspace?: string;
  baseArgs?: string[];
  /** Windows .cmd/.ps1 shims cannot carry a long UTF-8 argv prompt safely. */
  scriptLauncher?: boolean;
};

export function buildCursorDeliveryArgs(input: CursorArgInput): { args: string[]; prompt: string } {
  const baseArgs = input.baseArgs ?? parseCursorCliArgs(process.env.CURSOR_CLI_ARGS);
  const prefix: string[] = [];
  if (input.workspace?.trim()) prefix.push("--workspace", input.workspace.trim());
  if (isCursorChatId(input.chatId)) prefix.push(`--resume=${input.chatId.trim()}`);
  const prompt = input.scriptLauncher || input.message.length > 2000 ? SCRIPT_PROMPT : input.message;
  const args = [...prefix, ...baseArgs];
  if (args.some(arg => arg.includes("{prompt}"))) {
    return { args: args.map(arg => arg.replace(/\{prompt\}/g, () => prompt)), prompt };
  }
  return { args: [...args, prompt], prompt };
}

export function classifyCursorCliFailure(input: {
  message?: string;
  stderr?: string;
  stdout?: string;
  timedOut?: boolean;
}): CursorFailure {
  const detail = [input.stderr, input.stdout, input.message].filter(Boolean).join("\n");
  const trimmed = detail.trim();
  if (input.timedOut) {
    return { kind: "timeout", message: "Cursor CLI 在超时时间内没有返回结果，本次投递结果未知。", detail: trimmed || undefined };
  }
  if (/Authentication required|Please run ['`"]?(?:cursor-)?agent'? login|CURSOR_API_KEY environment variable|Not logged in/i.test(trimmed)) {
    return {
      kind: "not-logged-in",
      message: "Cursor CLI 未登录。先运行 `cursor-agent login`（无桌面环境可先设 NO_OPEN_BROWSER=1），或设置 CURSOR_API_KEY。",
      detail: trimmed || undefined
    };
  }
  if (/(?:chat|conversation|session)[^.\n]{0,40}(?:not found|does not exist|unknown|invalid|expired)|(?:not found|unknown)[^.\n]{0,20}(?:chat|conversation|session)/i.test(trimmed)) {
    return { kind: "session-not-found", message: "指定的 Cursor 会话不存在或已失效；需要重新绑定会话 ID。", detail: trimmed || undefined };
  }
  if (/ENOENT|command not found|is not recognized as an internal or external command|cannot find the (?:path|file)/i.test(trimmed)) {
    return { kind: "not-installed", message: "未找到 cursor-agent 可执行文件；请先安装 Cursor CLI 并重启 Manager。", detail: trimmed || undefined };
  }
  return { kind: "cli-error", message: "Cursor CLI 返回了错误。", detail: trimmed || "Cursor CLI exited with a non-zero status." };
}

export function cursorFailureError(failure: CursorFailure): Error {
  const error = new Error(failure.detail ? `${failure.message}\n${failure.detail}` : failure.message);
  return Object.assign(error, { code: failure.kind, cursorFailure: failure });
}

async function whichCursor(platform: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync(platform === "win32" ? "where.exe" : "which", ["cursor-agent"], {
      timeout: getTimeoutMs("backend.agentAdapters.cursorManagerApi.which.timeout", 2000),
      windowsHide: true
    });
    return stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

export type CursorProbeOptions = {
  /** Injectable process runner for tests; defaults to the real CLI. */
  run?: (command: string, args: string[], timeoutMs: number) => Promise<{ stdout: string; stderr: string }>;
  platform?: string;
  environment?: NodeJS.ProcessEnv;
  bins?: string[];
};

/** Read-only probe. Starts `status --format json` and `--version`; never starts a turn. */
export async function probeCursorCli(options: CursorProbeOptions = {}): Promise<CursorCliProbe> {
  const platform = options.platform ?? process.platform;
  const environment = options.environment ?? process.env;
  const discovered = options.bins ?? [
    ...(environment.CURSOR_CLI_BIN?.trim() ? [environment.CURSOR_CLI_BIN.trim()] : []),
    ...cursorCliCandidatePaths(environment),
    ...await whichCursor(platform)
  ];
  const binPath = discovered.find(candidate => fs.existsSync(candidate));
  if (!binPath) {
    return {
      installed: false,
      loggedIn: false,
      message: "未检测到 cursor-agent。请先用官方安装命令安装，然后重启 Manager。"
    };
  }
  const runner = options.run ?? (async (command, args, timeoutMs) => {
    const { stdout, stderr } = await execFileAsync(command, args, { timeout: timeoutMs, windowsHide: true });
    return { stdout, stderr };
  });
  const timeoutMs = getTimeoutMs("agent.cursor.probe", 8000);
  let loggedIn = false;
  let cliVersion: string | undefined;
  let message: string | undefined;
  try {
    const { stdout } = await runner(binPath, ["status", "--format", "json"], timeoutMs);
    const parsed = JSON.parse(stdout.trim()) as { isAuthenticated?: unknown; status?: unknown; message?: unknown };
    loggedIn = parsed.isAuthenticated === true;
    if (!loggedIn) message = typeof parsed.message === "string" ? parsed.message : "Cursor CLI 尚未登录。";
  } catch (error) {
    const failure = classifyCursorCliFailure({ message: error instanceof Error ? error.message : String(error) });
    message = failure.message;
  }
  try {
    const { stdout } = await runner(binPath, ["--version"], timeoutMs);
    cliVersion = stdout.trim().split(/\r?\n/)[0]?.trim() || undefined;
  } catch {
    // A version read failure must not turn a detected install into "not installed".
  }
  return { installed: true, loggedIn, binPath, cliVersion, message };
}

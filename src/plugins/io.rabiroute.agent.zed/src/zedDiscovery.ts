import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";

/**
 * Read-only Zed discovery.
 *
 * Zed (https://zed.dev) is a Rust editor with a native agent surface. The facts below
 * were re-verified against the vendor documentation, the ACP specification and the
 * upstream Zed source on 2026-12-09, and are limited to what those sources state:
 *
 * - **Zed is an ACP *client*, not an ACP server.** The Agent Client Protocol
 *   specification says the editor boots the agent as a sub-process on demand and talks
 *   to it over stdin/stdout: https://agentclientprotocol.com/get-started/architecture
 *   Zed's own External Agents page repeats it: "External Agents run through their own
 *   process" and "Zed hosts the thread": https://zed.dev/docs/ai/external-agents
 *   Consequences: Zed *starts* agents and passes prompts *to* them. Nothing documented
 *   lets an outside process hand a prompt to the Agent Panel.
 * - The three documented agent paths are Zed Agent (Zed-configured models), External
 *   Agents (ACP child processes) and Terminal Threads (a CLI/TUI in a Zed terminal):
 *   https://zed.dev/docs/ai/agents
 * - The only "custom agent" configuration is `agent_servers` inside the user settings
 *   file, i.e. `{"type":"custom","command":...,"args":[...],"env":{}}`. That is a
 *   command Zed runs, so the direction stays Zed → agent.
 *   https://zed.dev/docs/ai/external-agents#custom-agents
 * - Extension-provided agents were deprecated in Zed v1.5.0 in favour of the ACP
 *   Registry, so no extension seam exists either:
 *   https://zed.dev/docs/extensions/agent-servers
 * - The CLI opens paths and reads stdin; it has no agent, acp or headless sub-command.
 *   The complete documented option list is `-w/--wait`, `-n/--new`, `-a/--add`,
 *   `-r/--reuse`, `-e/--existing`, `--diff`, `--foreground`, `--user-data-dir`,
 *   `-v/--version`, `--completions`, `--uninstall`, `--zed`, plus `-` for stdin:
 *   https://zed.dev/docs/reference/cli
 * - Windows is a supported native platform (Windows 11 22H2+, Windows 10 1903+), the
 *   CLI is shipped with the installer as `zed.exe`, and winget id is
 *   `ZedIndustries.Zed`: https://zed.dev/docs/installation
 * - Directory layout comes from upstream `crates/paths/src/paths.rs`: the config
 *   directory is `%APPDATA%\Zed` on Windows (`~/.config/zed` elsewhere), the data
 *   directory is `%LOCALAPPDATA%\Zed` on Windows (`~/Library/Application Support/Zed`
 *   on macOS, `$XDG_DATA_HOME/zed` on Linux), SQLite databases live in `<data>/db`
 *   named `0-<channel>`, ACP agents downloaded from the registry live in
 *   `<data>/external_agents`, and logs are at `<data>/logs/Zed.log`.
 *   https://zed.dev/docs/troubleshooting
 *
 * This module never starts a turn, never writes user-level configuration and never
 * claims a session: Agent Panel threads cannot be listed or addressed from outside Zed,
 * so the adapter is a manual-handoff (`stub`) entry.
 */

const execFileAsync = promisify(execFile);

export const ZED_DOWNLOAD_URL = "https://zed.dev/download";
export const ZED_WINDOWS_URL = "https://zed.dev/windows";
export const ZED_INSTALL_DOCS_URL = "https://zed.dev/docs/installation";
export const ZED_CLI_DOCS_URL = "https://zed.dev/docs/reference/cli";
export const ZED_AGENTS_DOCS_URL = "https://zed.dev/docs/ai/agents";
export const ZED_EXTERNAL_AGENTS_DOCS_URL = "https://zed.dev/docs/ai/external-agents";
export const ZED_TERMINAL_THREADS_DOCS_URL = "https://zed.dev/docs/ai/terminal-threads";
export const ZED_ACP_URL = "https://agentclientprotocol.com";

/** Shipped by the Windows installer as `<install>\bin\zed.exe` (built from `cli.exe`). */
export const ZED_WINDOWS_CLI_NAMES = ["zed.exe"] as const;
/** Linux packages ship `zed` or `zeditor`; macOS installs `/usr/local/bin/zed`. */
export const ZED_UNIX_CLI_NAMES = ["zed", "zeditor"] as const;
/** The GUI binary. It can open files but its argument contract is not the CLI's. */
export const ZED_WINDOWS_APP_NAMES = ["Zed.exe"] as const;
export const ZED_UNIX_APP_NAMES = ["zed"] as const;

export type ZedMaturity = "stub";

export type ZedFailureKind =
  | "not-installed"
  | "cli-missing"
  | "no-injection-entry"
  | "workspace-missing"
  | "clipboard-unavailable"
  | "open-failed";

export type ZedFailure = { kind: ZedFailureKind; message: string; detail?: string };

export type ZedCliFacts = Readonly<{
  /** A `zed` CLI binary was found. Only the CLI has documented path/argv semantics. */
  detected: boolean;
  executables: readonly string[];
  /** `zed` on PATH. It is the documented CLI entry, never a prompt channel. */
  pathLauncher: string;
  /** Output of `zed --version`, empty when the probe did not run or failed. */
  version: string;
}>;

export type ZedEditorFacts = Readonly<{
  /** A Zed install or user-data directory was found, so the editor can be launched. */
  detected: boolean;
  installDirs: readonly string[];
  appExecutables: readonly string[];
  userDataDirs: readonly string[];
}>;

export type ZedLayoutFacts = Readonly<{
  configDir: string;
  settingsFile: string;
  settingsFileExists: boolean;
  dataDir: string;
  databaseDir: string;
  /** Number of `0-<channel>` SQLite files. Counted only; never opened or parsed. */
  databaseFiles: number;
  databaseUpdatedAt: string;
  externalAgentsDir: string;
  /** Registry-downloaded ACP agents. Counted only; Zed owns their lifecycle. */
  externalAgentEntries: number;
  logsDir: string;
  logFile: string;
}>;

export type ZedAgentServerEntry = Readonly<{ id: string; custom: boolean }>;

export type ZedAgentServersFacts = Readonly<{
  settingsFileExists: boolean;
  /** The settings file parsed as JSON after comment stripping. */
  readable: boolean;
  /** An `agent_servers` object with at least one entry is configured. */
  configured: boolean;
  ids: readonly string[];
  customIds: readonly string[];
}>;

export type ZedCapabilities = Readonly<{
  /** A prompt can reach the Agent Panel without the user acting inside the editor. */
  canDeliverPrompt: false;
  /** Agent Panel threads cannot be enumerated from outside the editor. */
  canListSessions: false;
  canReadSessions: false;
  canCreateSession: false;
  canResumeSession: false;
  /** The only real message path is a manual handoff: prompt file + clipboard + editor. */
  handoffOnly: true;
  canOpenEditor: boolean;
  canCopyPrompt: boolean;
  /** Zed hosts agent threads and spawns ACP agents, so it is the ACP client side. */
  acpRole: "client";
  /** No documented local port, socket or CLI accepts a prompt from another process. */
  acceptsExternalInjection: false;
  maturity: ZedMaturity;
}>;

export type ZedEnvironment = Readonly<{
  platform: NodeJS.Platform;
  cli: ZedCliFacts;
  editor: ZedEditorFacts;
  layout: ZedLayoutFacts;
  agentServers: ZedAgentServersFacts;
  capabilities: ZedCapabilities;
  projectPaths: readonly string[];
  warnings: readonly string[];
  /** Actionable failure for the current environment, empty when a handoff can run. */
  blocker: ZedFailure | null;
}>;

export type ZedDiscoveryFacts = Readonly<{
  platform?: NodeJS.Platform;
  homedir?: string;
  env?: Readonly<Record<string, string | undefined>>;
  cwd?: string;
  stateRoot?: string;
  routeCwdOptions?: readonly string[];
  routeExe?: string;
  pathLauncher?: string;
  cliExecutables?: readonly string[];
  cliVersion?: string;
  appExecutables?: readonly string[];
  installDirs?: readonly string[];
  userDataDirs?: readonly string[];
  /** Raw settings.json text; parsed here so the pure builder stays testable. */
  settingsText?: string;
  databaseFiles?: number;
  databaseUpdatedAt?: string;
  externalAgentEntries?: number;
}>;

const ALWAYS_ON_WARNINGS: readonly string[] = [
  "本端是占位级（stub）人工接力：Zed 是 ACP 客户端（ACP client），由它启动并托管 Agent 子进程，没有任何机制让外部进程把提示词送进 Agent Panel。",
  "Agent Panel 的线程只能在 Zed 内部发起。本适配器不宣称线程注入、会话绑定、自动投递或结果回传。",
  "External Agents 的方向是 Zed → Agent：Zed 按 settings.json 的 `agent_servers` 启动 ACP 子进程。Registry 安装、`zed -` 的 stdin 打开和 Terminal Threads 都是编辑器内动作，不是外部投递通道。",
  "本机未安装 Zed，探测路径只按官方文档与上游 `crates/paths` 实现，未在真实安装上完成端到端烟测。"
];

function exists(file: string): boolean {
  if (!file) return false;
  try {
    fs.accessSync(file);
    return true;
  } catch {
    return false;
  }
}

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function readDirectorySummary(directory: string, filter?: (name: string) => boolean): { entries: number; updatedAt: string } {
  try {
    const items = fs.readdirSync(directory, { withFileTypes: true }).filter(item => (filter ? filter(item.name) : true));
    let newest = 0;
    for (const item of items) {
      try {
        const stat = fs.statSync(path.join(directory, item.name));
        if (stat.mtimeMs > newest) newest = stat.mtimeMs;
      } catch {
        // A single unreadable entry must not hide the rest of the folder.
      }
    }
    return { entries: items.length, updatedAt: newest ? new Date(newest).toISOString() : "" };
  } catch {
    return { entries: 0, updatedAt: "" };
  }
}

function uniqCaseAware(values: readonly string[], platform: NodeJS.Platform): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const normalized = trimmed.replace(/\\/g, "/");
    const key = platform === "win32" ? normalized.toLowerCase() : normalized;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

/**
 * Zed writes JSON with comments, so a plain `JSON.parse` would report a perfectly valid
 * settings file as unreadable. This strips `//` and `/* *\/` comments while respecting
 * string literals; it never tries to repair anything else.
 */
export function stripJsonComments(text: string): string {
  let result = "";
  let index = 0;
  let inString = false;
  let escaped = false;
  while (index < text.length) {
    const char = text[index]!;
    if (inString) {
      result += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      index += 1;
      continue;
    }
    if (char === '"') {
      inString = true;
      result += char;
      index += 1;
      continue;
    }
    if (char === "/" && text[index + 1] === "/") {
      while (index < text.length && text[index] !== "\n") index += 1;
      continue;
    }
    if (char === "/" && text[index + 1] === "*") {
      index += 2;
      while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) index += 1;
      index += 2;
      continue;
    }
    result += char;
    index += 1;
  }
  return result;
}

/**
 * Reads the `agent_servers` ids from settings.json.
 *
 * Only the entry names and whether an entry is `type: "custom"` are reported. Commands,
 * arguments and environment blocks are deliberately not read out: an `env` block is a
 * documented place for provider credentials.
 */
export function parseZedAgentServers(settingsText: string | undefined): ZedAgentServersFacts {
  if (settingsText === undefined) {
    return { settingsFileExists: false, readable: false, configured: false, ids: [], customIds: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonComments(settingsText));
  } catch {
    return { settingsFileExists: true, readable: false, configured: false, ids: [], customIds: [] };
  }
  const servers = (parsed as { agent_servers?: unknown } | null)?.agent_servers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
    return { settingsFileExists: true, readable: true, configured: false, ids: [], customIds: [] };
  }
  const entries: ZedAgentServerEntry[] = Object.entries(servers as Record<string, unknown>).map(([id, value]) => ({
    id,
    custom: Boolean(value && typeof value === "object" && (value as { type?: unknown }).type === "custom")
  }));
  return {
    settingsFileExists: true,
    readable: true,
    configured: entries.length > 0,
    ids: entries.map(entry => entry.id),
    customIds: entries.filter(entry => entry.custom).map(entry => entry.id)
  };
}

/** Zed config directory: `%APPDATA%\Zed` on Windows, `~/.config/zed` elsewhere. */
export function resolveZedConfigDir(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  homedir = os.homedir()
): string {
  const override = env.ZED_CONFIG_DIR?.trim();
  if (override) return path.resolve(override);
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    if (appData) return path.join(appData, "Zed");
    return path.join(homedir, "AppData", "Roaming", "Zed");
  }
  const xdg = env.XDG_CONFIG_HOME?.trim();
  return path.join(xdg ? path.resolve(xdg) : path.join(homedir, ".config"), "zed");
}

/** Zed data directory: `%LOCALAPPDATA%\Zed`, `~/Library/Application Support/Zed` or XDG data. */
export function resolveZedDataDir(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  homedir = os.homedir()
): string {
  const override = env.ZED_USER_DATA_DIR?.trim();
  if (override) return path.resolve(override);
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) return path.join(localAppData, "Zed");
    return path.join(homedir, "AppData", "Local", "Zed");
  }
  if (platform === "darwin") return path.join(homedir, "Library", "Application Support", "Zed");
  const xdg = env.XDG_DATA_HOME?.trim();
  return path.join(xdg ? path.resolve(xdg) : path.join(homedir, ".local", "share"), "zed");
}

/**
 * Windows: the Inno Setup installer runs with `PrivilegesRequired=lowest` and
 * `DefaultDirName={autopf}\Zed`, which resolves to `%LOCALAPPDATA%\Programs\Zed` for the
 * per-user install and to `%ProgramFiles%\Zed` for a machine-wide one. macOS and Linux
 * add the documented package and download locations.
 */
export function zedInstallDirectories(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  homedir = os.homedir()
): string[] {
  const directories: string[] = [];
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    const programFiles = env.ProgramFiles?.trim() || env.PROGRAMFILES?.trim();
    const programFilesX86 = env["ProgramFiles(x86)"]?.trim() || env["PROGRAMFILES(X86)"]?.trim();
    if (localAppData) directories.push(path.join(localAppData, "Programs", "Zed"));
    if (programFiles) directories.push(path.join(programFiles, "Zed"));
    if (programFilesX86) directories.push(path.join(programFilesX86, "Zed"));
    return directories;
  }
  if (platform === "darwin") {
    directories.push("/Applications/Zed.app", path.join(homedir, "Applications", "Zed.app"));
    return directories;
  }
  directories.push("/usr/share/zed", "/usr/lib/zed", "/opt/zed", path.join(homedir, ".local", "share", "zed"));
  return directories;
}

/** The data directory doubles as the "the editor is installed" signal. */
export function zedUserDataDirectories(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  homedir = os.homedir()
): string[] {
  return [resolveZedDataDir(env, platform, homedir)];
}

export function zedCliExecutableCandidates(installDirs: readonly string[], platform: NodeJS.Platform): string[] {
  const names = platform === "win32" ? ZED_WINDOWS_CLI_NAMES : ZED_UNIX_CLI_NAMES;
  const candidates: string[] = [];
  const push = (value: string): void => {
    const normalized = path.normalize(value);
    if (!candidates.some(item => (platform === "win32" ? item.toLowerCase() === normalized.toLowerCase() : item === normalized))) {
      candidates.push(normalized);
    }
  };
  for (const directory of installDirs) {
    if (platform === "darwin") {
      push(path.join(directory, "Contents", "MacOS", "cli"));
      continue;
    }
    // The Windows installer moves `cli.exe` to `<install>\bin\zed.exe`.
    for (const name of names) push(path.join(directory, "bin", name));
    for (const name of names) push(path.join(directory, name));
  }
  return candidates;
}

export function zedAppExecutableCandidates(installDirs: readonly string[], platform: NodeJS.Platform): string[] {
  const names = platform === "win32" ? ZED_WINDOWS_APP_NAMES : ZED_UNIX_APP_NAMES;
  const candidates: string[] = [];
  const push = (value: string): void => {
    const normalized = path.normalize(value);
    if (!candidates.some(item => (platform === "win32" ? item.toLowerCase() === normalized.toLowerCase() : item === normalized))) {
      candidates.push(normalized);
    }
  };
  for (const directory of installDirs) {
    if (platform === "darwin") {
      push(path.join(directory, "Contents", "MacOS", "zed"));
      continue;
    }
    for (const name of names) push(path.join(directory, name));
  }
  return candidates;
}

/**
 * Pure composition of already-collected facts. Every capability flag, warning and
 * blocker is derived here so the honest degradation can be asserted without touching a
 * real Zed installation.
 */
export function buildZedEnvironment(facts: ZedDiscoveryFacts): ZedEnvironment {
  const platform = facts.platform ?? process.platform;
  const homedir = facts.homedir ?? os.homedir();
  const env = facts.env ?? {};
  const stateRoot = path.resolve(facts.stateRoot?.trim() || facts.cwd?.trim() || process.cwd());
  const configDir = resolveZedConfigDir(env, platform, homedir);
  const dataDir = resolveZedDataDir(env, platform, homedir);
  const settingsFile = path.join(configDir, "settings.json");

  const cliExecutables = uniqCaseAware(
    [...(facts.routeExe?.trim() ? [facts.routeExe.trim()] : []), ...(facts.cliExecutables ?? [])],
    platform
  );
  const installDirs = uniqCaseAware(facts.installDirs ?? [], platform);
  const appExecutables = uniqCaseAware(facts.appExecutables ?? [], platform);
  const userDataDirs = uniqCaseAware(facts.userDataDirs ?? [], platform);

  const cli: ZedCliFacts = {
    detected: cliExecutables.length > 0,
    executables: cliExecutables,
    pathLauncher: facts.pathLauncher?.trim() ?? "",
    version: facts.cliVersion?.trim() ?? ""
  };

  const editor: ZedEditorFacts = {
    detected: cli.detected || appExecutables.length > 0 || userDataDirs.length > 0,
    installDirs,
    appExecutables,
    userDataDirs
  };

  // macOS keeps logs under ~/Library/Logs; every other platform uses `<data>/logs`.
  const logsDir = platform === "darwin" ? path.join(homedir, "Library", "Logs", "Zed") : path.join(dataDir, "logs");
  const layout: ZedLayoutFacts = {
    configDir,
    settingsFile,
    settingsFileExists: exists(settingsFile),
    dataDir,
    databaseDir: path.join(dataDir, "db"),
    databaseFiles: Math.max(0, facts.databaseFiles ?? 0),
    databaseUpdatedAt: facts.databaseUpdatedAt ?? "",
    externalAgentsDir: path.join(dataDir, "external_agents"),
    externalAgentEntries: Math.max(0, facts.externalAgentEntries ?? 0),
    logsDir,
    logFile: path.join(logsDir, "Zed.log")
  };

  const agentServers = parseZedAgentServers(facts.settingsText);

  // A workspace is optional: without it the editor still opens on its own last state.
  const projectPaths = uniqCaseAware(
    [...(facts.routeCwdOptions ?? []), ...(editor.detected ? [stateRoot] : [])],
    platform
  );

  const capabilities: ZedCapabilities = {
    canDeliverPrompt: false,
    canListSessions: false,
    canReadSessions: false,
    canCreateSession: false,
    canResumeSession: false,
    handoffOnly: true,
    canOpenEditor: editor.detected,
    canCopyPrompt: platform === "win32" || platform === "darwin",
    acpRole: "client",
    acceptsExternalInjection: false,
    maturity: "stub"
  };

  const warnings = [...ALWAYS_ON_WARNINGS];
  if (!editor.detected) {
    warnings.unshift(
      "未检测到 Zed：本端没有可打开的编辑器，也没有可编程投递入口。请先安装 Zed，或改用其它 Agent 端。"
    );
  } else if (!cli.detected && cli.pathLauncher) {
    warnings.push(
      `只找到 PATH 上的 ${cli.pathLauncher}，没有在安装目录里找到 CLI 二进制：优先使用 PATH 启动器打开 Zed；它不是 Agent，不会接收 prompt。`
    );
  }
  if (editor.detected && !cli.detected) {
    warnings.push(
      "找到 Zed 主程序或用户数据目录，但没有找到文档中的 `zed` CLI：`打开 Zed` 只能直接启动主程序，无法传入工作目录参数。"
    );
  }
  if (cli.detected && !cli.version) {
    warnings.push("未能读取 `zed --version`：版本未知，请手动运行该命令确认。");
  }
  if (agentServers.configured) {
    warnings.push(
      `settings.json 里配置了 ${agentServers.ids.length} 个 agent_servers 条目（${agentServers.ids.join("、")}）。这是 Zed 启动 ACP 子进程的配置，方向是 Zed → Agent；它不是 RabiRoute 向 Zed 投递消息的通道，本端也不会写这个文件。`
    );
  }
  if (agentServers.settingsFileExists && !agentServers.readable) {
    warnings.push(
      `settings.json 存在但无法按 JSON 解析：本端不会改写它，也不会据此判断 Agent 配置状态。`
    );
  }
  if (layout.databaseFiles > 0) {
    warnings.push(
      `在 ${layout.databaseDir} 发现 ${layout.databaseFiles} 个本地 SQLite 数据库（命名形如 0-<channel>）。Zed 的历史与 Agent 线程都在编辑器内部，本端只统计文件数量，不打开、不解析、不列出会话。`
    );
  }
  if (layout.externalAgentEntries > 0) {
    warnings.push(
      `在 ${layout.externalAgentsDir} 发现 ${layout.externalAgentEntries} 个从 ACP Registry 下载的 Agent 条目；它们由 Zed 启动和管理，生命周期与 RabiRoute 无关。`
    );
  }
  if (!capabilities.canCopyPrompt) {
    warnings.push("当前平台的剪贴板写入未实现：只会写出 prompt 文件并尝试打开编辑器，需要你手动打开该文件复制内容。");
  }

  const blocker: ZedFailure | null = editor.detected
    ? null
    : {
        kind: "not-installed",
        message: "未检测到 Zed。安装后重新扫描，或改用其它 Agent 端。"
      };

  return { platform, cli, editor, layout, agentServers, capabilities, projectPaths, warnings, blocker };
}

async function probePathLauncher(platform: NodeJS.Platform): Promise<string> {
  const which = platform === "win32" ? "where.exe" : "which";
  try {
    const { stdout } = await execFileAsync(which, ["zed"], {
      timeout: getTimeoutMs("agent.zed.detectPathLauncher", 2500),
      windowsHide: true
    });
    return String(stdout)
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)[0] ?? "";
  } catch {
    return "";
  }
}

/**
 * Reads the documented `zed --version` output. Only the CLI candidate is probed: the
 * GUI binary has no documented version flag, and launching it would open a window.
 */
async function probeCliVersion(executable: string): Promise<string> {
  if (!executable) return "";
  try {
    const { stdout } = await execFileAsync(executable, ["--version"], {
      timeout: getTimeoutMs("agent.zed.probeVersion", 4000),
      windowsHide: true
    });
    return String(stdout).split(/\r?\n/).map(line => line.trim()).filter(Boolean)[0] ?? "";
  } catch {
    return "";
  }
}

function readSettingsText(settingsFile: string): string | undefined {
  try {
    return fs.readFileSync(settingsFile, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * Reads real environment facts from this machine. It only stats documented paths, may
 * run `where.exe zed` and `zed --version`, and may read settings.json. It never
 * installs, signs in, opens the editor or writes any Zed file.
 */
export async function discoverZedEnvironment(
  options: Readonly<{ routeCwdOptions?: readonly string[]; routeExe?: string; stateRoot?: string }> = {}
): Promise<ZedEnvironment> {
  const platform = process.platform;
  const env = process.env;
  const homedir = os.homedir();
  const installDirs = zedInstallDirectories(env, platform, homedir);
  const configDir = resolveZedConfigDir(env, platform, homedir);
  const dataDir = resolveZedDataDir(env, platform, homedir);
  const settingsFile = path.join(configDir, "settings.json");

  const cliExecutables = zedCliExecutableCandidates(installDirs, platform).filter(candidate => exists(candidate));
  const appExecutables = zedAppExecutableCandidates(installDirs, platform).filter(candidate => exists(candidate));
  const userDataDirs = zedUserDataDirectories(env, platform, homedir).filter(candidate => isDirectory(candidate));
  const pathLauncher = await probePathLauncher(platform);
  const routeExe = options.routeExe?.trim() ?? "";
  // Only a CLI binary discovered in a documented install location is probed. A
  // route-supplied path is launched exactly as configured but never executed here for
  // information: it may point at the GUI binary, which has no documented version flag.
  const cliVersion = cliExecutables.length > 0 ? await probeCliVersion(cliExecutables[0]!) : "";

  const database = readDirectorySummary(path.join(dataDir, "db"), name => name.startsWith("0-"));
  const externalAgents = readDirectorySummary(path.join(dataDir, "external_agents"));

  return buildZedEnvironment({
    platform,
    homedir,
    env,
    stateRoot: options.stateRoot ?? process.cwd(),
    routeCwdOptions: options.routeCwdOptions ?? [],
    ...(routeExe ? { routeExe } : {}),
    pathLauncher,
    cliExecutables,
    appExecutables,
    installDirs: installDirs.filter(candidate => isDirectory(candidate) || exists(candidate)),
    userDataDirs,
    ...(cliVersion ? { cliVersion } : {}),
    ...(exists(settingsFile) ? { settingsText: readSettingsText(settingsFile) ?? "" } : {}),
    databaseFiles: database.entries,
    databaseUpdatedAt: database.updatedAt,
    externalAgentEntries: externalAgents.entries
  });
}

/**
 * Classifies a launch target.
 *
 * On Windows the shipped `cli.exe` is installed as `<install>\bin\zed.exe` while the GUI
 * is `<install>\Zed.exe`: the two names differ only by letter case, so the directory (or
 * the exact shipped spelling) decides. Elsewhere a single `zed` binary serves both roles,
 * and `zeditor`/`cli` are the documented alternative names.
 */
export function isZedCliExecutable(executable: string, platform: NodeJS.Platform = process.platform): boolean {
  const trimmed = executable.trim();
  if (!trimmed) return false;
  const base = path.basename(trimmed).toLowerCase();
  if (base === "zeditor" || base === "cli" || base === "cli.exe") return true;
  if (platform === "win32") {
    if (path.basename(trimmed) === "zed.exe") return true;
    return base === "zed.exe" && path.basename(path.dirname(trimmed)).toLowerCase() === "bin";
  }
  return base === "zed";
}

/** Actionable classification for a failed manual handoff. */
export function classifyZedFailure(input: {
  message?: string;
  code?: string;
  timedOut?: boolean;
}): ZedFailure {
  const trimmed = (input.message ?? "").trim();
  const code = input.code ?? "";
  if (input.timedOut) {
    return {
      kind: "open-failed",
      message: "打开 Zed 的动作在超时时间内没有完成；请手动启动编辑器后再粘贴 prompt。",
      detail: trimmed || undefined
    };
  }
  if (code === "workspace-missing" || /workspace|工作目录/.test(trimmed)) {
    return {
      kind: "workspace-missing",
      message: trimmed || "工作目录不存在。请在路由里改成已存在的项目目录，或留空让编辑器使用上次打开的工作区。",
      detail: undefined
    };
  }
  if (code === "clipboard-unavailable") {
    return { kind: "clipboard-unavailable", message: trimmed || "无法写入剪贴板；请手动打开 prompt 文件复制内容。", detail: undefined };
  }
  if (code === "not-installed") {
    return { kind: "not-installed", message: trimmed || "未检测到 Zed。", detail: undefined };
  }
  if (code === "cli-missing") {
    return {
      kind: "cli-missing",
      message: trimmed || "只找到 Zed 主程序，没有找到文档中的 `zed` CLI；无法传入工作目录参数。",
      detail: undefined
    };
  }
  if (code === "no-injection-entry") {
    return {
      kind: "no-injection-entry",
      message: trimmed || "Zed 是 ACP 客户端，没有可编程的 prompt 入口。",
      detail: undefined
    };
  }
  return { kind: "open-failed", message: trimmed || "打开 Zed 失败。", detail: trimmed || undefined };
}

export function zedFailureError(failure: ZedFailure): Error {
  return Object.assign(new Error(failure.message), { code: failure.kind, zedFailure: failure });
}

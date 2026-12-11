import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";

/**
 * Read-only Windsurf discovery.
 *
 * Windsurf is a VS Code-derived editor shipped by Codeium (now Cognition) with the
 * built-in Cascade agent. The facts below come from the vendor documentation checked
 * on 2026-12-09 and are deliberately limited to what those pages actually state:
 *
 * - No Windsurf agent CLI exists. `docs.windsurf.com` documents "Windsurf Command" as
 *   an in-editor Cmd/Ctrl+I inline edit prompt, and "Terminal Command" as the same
 *   keybinding inside the integrated terminal. Neither is a shell entry point:
 *   https://docs.windsurf.com/command/windsurf-overview
 * - Cascade is driven from the editor panel; every documented surface (Cascade panel,
 *   Agent Command Center Kanban, Spaces) is in-IDE UI:
 *   https://docs.windsurf.com/windsurf/cascade/cascade
 *   https://docs.windsurf.com/windsurf/agent-command-center
 * - Cascade consumes MCP servers from a local config file; it does not expose a local
 *   HTTP/WS endpoint that accepts a prompt:
 *   https://docs.windsurf.com/windsurf/cascade/mcp
 * - Cascade Hooks run shell commands on Cascade events and can only observe or block
 *   them (pre-hooks exit 2). They are not an injection channel:
 *   https://docs.windsurf.com/windsurf/cascade/hooks
 * - Windows install locations and the `~/.codeium/windsurf` configuration folder:
 *   https://docs.windsurf.com/windsurf/advanced
 * - Cascade chat history and hook transcripts:
 *   `~/.codeium/windsurf/cascade` and `~/.windsurf/transcripts/{trajectory_id}.jsonl`
 *   https://docs.windsurf.com/troubleshooting/windsurf-common-issues
 *   https://docs.windsurf.com/windsurf/cascade/hooks
 *
 * This module never starts a turn, never writes user-level configuration and never
 * claims a session: Cascade sessions cannot be listed or addressed programmatically,
 * so the adapter is a manual-handoff (`stub`) entry.
 */

const execFileAsync = promisify(execFile);

export const WINDSURF_DOWNLOAD_URL = "https://windsurf.com/editor/download";
export const WINDSURF_NEXT_DOWNLOAD_URL = "https://windsurf.com/editor/download-next";
export const WINDSURF_DOCS_URL = "https://docs.windsurf.com/windsurf/getting-started";
export const WINDSURF_CASCADE_DOCS_URL = "https://docs.windsurf.com/windsurf/cascade/cascade";
export const WINDSURF_HOOKS_DOCS_URL = "https://docs.windsurf.com/windsurf/cascade/hooks";
export const WINDSURF_MCP_DOCS_URL = "https://docs.windsurf.com/windsurf/cascade/mcp";

/** Stable-editor executable names. Windsurf Next installs a separate product folder. */
export const WINDSURF_IDE_EXECUTABLES = ["Windsurf.exe", "Windsurf"] as const;
export const WINDSURF_NEXT_EXECUTABLES = ["Windsurf - Next.exe", "Windsurf Next.exe"] as const;
/** Product folders used by the Windows installer and by the VS Code-style user data root. */
export const WINDSURF_PRODUCT_DIRS = ["Windsurf", "Windsurf - Next"] as const;

export type WindsurfMaturity = "stub";

export type WindsurfFailureKind =
  | "not-installed"
  | "no-injection-entry"
  | "workspace-missing"
  | "clipboard-unavailable"
  | "open-failed";

export type WindsurfFailure = { kind: WindsurfFailureKind; message: string; detail?: string };

export type WindsurfIdeFacts = Readonly<{
  /** A Windsurf executable was found, so the editor can be launched. */
  detected: boolean;
  executables: readonly string[];
  installDirs: readonly string[];
  userDataDirs: readonly string[];
  /** `windsurf` on PATH is only accepted as an editor launcher, never as a prompt channel. */
  pathLauncher: string;
}>;

export type WindsurfCodeiumFacts = Readonly<{
  codeiumHome: string;
  windsurfHome: string;
  /** Documented Cascade chat-history folder; the directory name inside is not documented. */
  cascadeHistoryDir: string;
  cascadeHistoryEntries: number;
  cascadeHistoryUpdatedAt: string;
  /** Written only when the `post_cascade_response_with_transcript` hook is installed. */
  transcriptsDir: string;
  transcriptCount: number;
  transcriptUpdatedAt: string;
  hooksConfigPath: string;
  hooksConfigured: boolean;
  mcpConfigPath: string;
  mcpConfigured: boolean;
  memoriesDir: string;
  skillsDir: string;
  plansDir: string;
}>;

export type WindsurfCapabilities = Readonly<{
  /** A prompt can reach Cascade without the user acting inside the editor. */
  canDeliverPrompt: false;
  /** Cascade sessions cannot be enumerated from outside the editor. */
  canListSessions: false;
  canReadSessions: false;
  canCreateSession: false;
  canResumeSession: false;
  /** The only real message path is a manual handoff: prompt file + clipboard + editor. */
  handoffOnly: true;
  canOpenIde: boolean;
  canCopyPrompt: boolean;
  maturity: WindsurfMaturity;
}>;

export type WindsurfEnvironment = Readonly<{
  platform: NodeJS.Platform;
  ide: WindsurfIdeFacts;
  codeium: WindsurfCodeiumFacts;
  capabilities: WindsurfCapabilities;
  projectPaths: readonly string[];
  warnings: readonly string[];
  /** Actionable failure for the current environment, empty when a handoff can run. */
  blocker: WindsurfFailure | null;
}>;

export type WindsurfDiscoveryFacts = Readonly<{
  platform?: NodeJS.Platform;
  homedir?: string;
  env?: Readonly<Record<string, string | undefined>>;
  cwd?: string;
  stateRoot?: string;
  routeCwdOptions?: readonly string[];
  routeExe?: string;
  pathLauncher?: string;
  executables?: readonly string[];
  installDirs?: readonly string[];
  userDataDirs?: readonly string[];
  cascadeHistoryEntries?: number;
  cascadeHistoryUpdatedAt?: string;
  transcriptCount?: number;
  transcriptUpdatedAt?: string;
  hooksConfigured?: boolean;
  mcpConfigured?: boolean;
}>;

const ALWAYS_ON_WARNINGS: readonly string[] = [
  "本端是占位级（stub）人工接力：Windsurf 没有官方 Agent CLI，也没有可编程的本地 prompt 入口，RabiRoute 只能写出 prompt、放进剪贴板并打开 IDE。",
  "Cascade 回合只能在 IDE 里由你发起。本适配器不宣称线程注入、会话绑定、自动投递或结果回传。",
  "Cascade Hooks 只能观察或拦截 Cascade 事件（pre-hook 退出码 2 可阻断），不能反向注入 prompt；MCP 是 Cascade 调用外部工具的方向，也不是消息入口。",
  "本机未安装 Windsurf，探测路径只按官方文档的安装/配置位置实现，未在真实安装上完成端到端烟测。"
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

function readDirectorySummary(directory: string): { entries: number; updatedAt: string } {
  try {
    const items = fs.readdirSync(directory, { withFileTypes: true });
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

export function resolveWindsurfHome(env: Readonly<Record<string, string | undefined>>, homedir = os.homedir()): string {
  const configured = env.WINDSURF_HOME?.trim() || env.CODEIUM_HOME?.trim();
  if (configured) return path.resolve(configured);
  return path.join(homedir, ".codeium", "windsurf");
}

export function windsurfTranscriptDirectory(home = os.homedir()): string {
  return path.join(home, ".windsurf", "transcripts");
}

/** Documented Windows install folders plus the platform default for the other systems. */
export function windsurfInstallDirectories(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  homedir = os.homedir()
): string[] {
  const directories: string[] = [];
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    const programFiles = env.ProgramFiles?.trim() || env.PROGRAMFILES?.trim();
    const programFilesX86 = env["ProgramFiles(x86)"]?.trim() || env["PROGRAMFILES(X86)"]?.trim();
    if (localAppData) for (const product of WINDSURF_PRODUCT_DIRS) directories.push(path.join(localAppData, "Programs", product));
    if (programFiles) for (const product of WINDSURF_PRODUCT_DIRS) directories.push(path.join(programFiles, product));
    if (programFilesX86) for (const product of WINDSURF_PRODUCT_DIRS) directories.push(path.join(programFilesX86, product));
    return directories;
  }
  if (platform === "darwin") {
    directories.push("/Applications/Windsurf.app", path.join(homedir, "Applications", "Windsurf.app"));
    return directories;
  }
  directories.push("/usr/share/windsurf", "/opt/Windsurf", path.join(homedir, ".local", "share", "windsurf"));
  return directories;
}

/** VS Code-style user data roots used for the editor profile, not for Cascade content. */
export function windsurfUserDataDirectories(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  homedir = os.homedir()
): string[] {
  const directories: string[] = [];
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    if (appData) for (const product of WINDSURF_PRODUCT_DIRS) directories.push(path.join(appData, product));
    return directories;
  }
  if (platform === "darwin") {
    for (const product of WINDSURF_PRODUCT_DIRS) directories.push(path.join(homedir, "Library", "Application Support", product));
    return directories;
  }
  for (const product of WINDSURF_PRODUCT_DIRS) directories.push(path.join(homedir, ".config", product));
  return directories;
}

export function windsurfExecutableCandidates(
  installDirs: readonly string[],
  platform: NodeJS.Platform
): string[] {
  const candidates: string[] = [];
  const push = (value: string): void => {
    const normalized = path.normalize(value);
    if (!candidates.some(item => item.toLowerCase() === normalized.toLowerCase())) candidates.push(normalized);
  };
  for (const directory of installDirs) {
    if (platform === "darwin") {
      push(path.join(directory, "Contents", "MacOS", "Windsurf"));
      continue;
    }
    for (const name of [...WINDSURF_IDE_EXECUTABLES, ...WINDSURF_NEXT_EXECUTABLES]) push(path.join(directory, name));
  }
  return candidates;
}

function uniqueComparablePaths(values: readonly string[], platform: NodeJS.Platform): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = platform === "win32" ? trimmed.replace(/\\/g, "/").toLowerCase() : trimmed.replace(/\\/g, "/");
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

/**
 * Pure composition of already-collected facts. Every capability flag, warning and
 * blocker is derived here so the honest degradation can be asserted without touching
 * a real Windsurf install.
 */
export function buildWindsurfEnvironment(facts: WindsurfDiscoveryFacts): WindsurfEnvironment {
  const platform = facts.platform ?? process.platform;
  const homedir = facts.homedir ?? os.homedir();
  const env = facts.env ?? {};
  const stateRoot = path.resolve(facts.stateRoot?.trim() || facts.cwd?.trim() || process.cwd());
  const windsurfHome = resolveWindsurfHome(env, homedir);
  const codeiumHome = path.dirname(windsurfHome);

  const installDirs = uniqueComparablePaths(facts.installDirs ?? [], platform);
  const executables = uniqueComparablePaths(
    [...(facts.routeExe?.trim() ? [facts.routeExe.trim()] : []), ...(facts.executables ?? [])],
    platform
  );
  const userDataDirs = uniqueComparablePaths(facts.userDataDirs ?? [], platform);
  const ide: WindsurfIdeFacts = {
    detected: executables.length > 0 || userDataDirs.length > 0,
    executables,
    installDirs,
    userDataDirs,
    pathLauncher: facts.pathLauncher?.trim() ?? ""
  };

  const codeium: WindsurfCodeiumFacts = {
    codeiumHome,
    windsurfHome,
    cascadeHistoryDir: path.join(windsurfHome, "cascade"),
    cascadeHistoryEntries: Math.max(0, facts.cascadeHistoryEntries ?? 0),
    cascadeHistoryUpdatedAt: facts.cascadeHistoryUpdatedAt ?? "",
    transcriptsDir: windsurfTranscriptDirectory(homedir),
    transcriptCount: Math.max(0, facts.transcriptCount ?? 0),
    transcriptUpdatedAt: facts.transcriptUpdatedAt ?? "",
    hooksConfigPath: path.join(windsurfHome, "hooks.json"),
    hooksConfigured: facts.hooksConfigured === true,
    mcpConfigPath: path.join(windsurfHome, "mcp_config.json"),
    mcpConfigured: facts.mcpConfigured === true,
    memoriesDir: path.join(windsurfHome, "memories"),
    skillsDir: path.join(windsurfHome, "skills"),
    plansDir: path.join(homedir, ".windsurf", "plans")
  };

  // A workspace is optional: without it the editor still opens on its own last state.
  const projectPaths = uniqueComparablePaths(
    [...(facts.routeCwdOptions ?? []), ...(ide.detected ? [stateRoot] : [])],
    platform
  ).filter(candidate => candidate !== "");

  const capabilities: WindsurfCapabilities = {
    canDeliverPrompt: false,
    canListSessions: false,
    canReadSessions: false,
    canCreateSession: false,
    canResumeSession: false,
    handoffOnly: true,
    canOpenIde: ide.detected,
    canCopyPrompt: platform === "win32" || platform === "darwin",
    maturity: "stub"
  };

  const warnings = [...ALWAYS_ON_WARNINGS];
  if (!ide.detected) {
    warnings.unshift(
      "未检测到 Windsurf 编辑器：本端没有可打开的 IDE，也没有可编程投递入口。请先安装 Windsurf，或改用其它 Agent 端。"
    );
  } else if (!ide.executables.length && ide.pathLauncher) {
    warnings.push(
      `只找到 PATH 上的 ${ide.pathLauncher}：它只用于启动编辑器，不是 Agent CLI，不会接收 prompt。`
    );
  }
  if (ide.detected && !ide.executables.length) {
    warnings.push("找到 Windsurf 用户数据目录但没有找到主程序：`打开 Windsurf` 只能依赖 PATH 启动器或手动启动。");
  }
  if (codeium.cascadeHistoryEntries > 0) {
    warnings.push(
      `在 ${codeium.cascadeHistoryDir} 发现 ${codeium.cascadeHistoryEntries} 个本地 Cascade 记录项；Windsurf 没有公开其结构与命名，本端只统计数量，不解析、不列出会话。`
    );
  }
  if (codeium.transcriptCount > 0) {
    warnings.push(
      `在 ${codeium.transcriptsDir} 发现 ${codeium.transcriptCount} 个 hook transcript；它们只有在你自行安装 post_cascade_response_with_transcript 钩子后才产生，可用于事后核对，不是投递入口。`
    );
  }
  if (codeium.hooksConfigured) {
    warnings.push(
      `已存在 ${codeium.hooksConfigPath}。Cascade Hooks 只能观察或阻断 Cascade 事件，不能把 prompt 注入 Cascade；本端不修改该文件。`
    );
  }
  if (codeium.mcpConfigured) {
    warnings.push(
      `已存在 ${codeium.mcpConfigPath}：Cascade 可以调用你配置的 MCP 服务（方向是 Cascade → 外部），这不是 RabiRoute 向 Cascade 投递消息的通道。`
    );
  }
  if (!capabilities.canCopyPrompt) {
    warnings.push("当前平台的剪贴板写入未实现：只会写出 prompt 文件并尝试打开 IDE，需要你手动打开该文件复制内容。");
  }

  const blocker: WindsurfFailure | null = ide.detected
    ? null
    : {
        kind: "not-installed",
        message: "未检测到 Windsurf 编辑器。安装后重新扫描，或改用其它 Agent 端。"
      };

  return { platform, ide, codeium, capabilities, projectPaths, warnings, blocker };
}

async function probePathLauncher(platform: NodeJS.Platform): Promise<string> {
  const command = "windsurf";
  const which = platform === "win32" ? "where.exe" : "which";
  try {
    const { stdout } = await execFileAsync(which, [command], {
      timeout: getTimeoutMs("agent.windsurf.detectPathLauncher", 2500),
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
 * Reads real environment facts from this machine. It only stats documented paths and
 * may run `where.exe windsurf`; it never installs, signs in or launches the editor.
 */
export async function discoverWindsurfEnvironment(
  options: Readonly<{ routeCwdOptions?: readonly string[]; routeExe?: string; stateRoot?: string }> = {}
): Promise<WindsurfEnvironment> {
  const platform = process.platform;
  const env = process.env;
  const homedir = os.homedir();
  const installDirs = windsurfInstallDirectories(env, platform, homedir);
  const userDataDirsAll = windsurfUserDataDirectories(env, platform, homedir);
  const windsurfHome = resolveWindsurfHome(env, homedir);
  const transcriptsDir = windsurfTranscriptDirectory(homedir);

  const executables = windsurfExecutableCandidates(installDirs, platform).filter(candidate => exists(candidate));
  const userDataDirs = userDataDirsAll.filter(candidate => exists(candidate));
  const pathLauncher = await probePathLauncher(platform);
  const cascadeHistory = readDirectorySummary(path.join(windsurfHome, "cascade"));
  const transcripts = readDirectorySummary(transcriptsDir);

  return buildWindsurfEnvironment({
    platform,
    homedir,
    env,
    stateRoot: options.stateRoot ?? process.cwd(),
    routeCwdOptions: options.routeCwdOptions ?? [],
    routeExe: options.routeExe ?? "",
    pathLauncher,
    executables,
    installDirs: installDirs.filter(candidate => isDirectory(candidate) || exists(candidate)),
    userDataDirs,
    cascadeHistoryEntries: cascadeHistory.entries,
    cascadeHistoryUpdatedAt: cascadeHistory.updatedAt,
    transcriptCount: transcripts.entries,
    transcriptUpdatedAt: transcripts.updatedAt,
    hooksConfigured: exists(path.join(windsurfHome, "hooks.json")),
    mcpConfigured: exists(path.join(windsurfHome, "mcp_config.json"))
  });
}

/** Actionable classification for a failed manual handoff. */
export function classifyWindsurfFailure(input: {
  message?: string;
  code?: string;
  timedOut?: boolean;
}): WindsurfFailure {
  const trimmed = (input.message ?? "").trim();
  const code = input.code ?? "";
  if (input.timedOut) {
    return {
      kind: "open-failed",
      message: "打开 Windsurf 的动作在超时时间内没有完成；请手动启动编辑器后再粘贴 prompt。",
      detail: trimmed || undefined
    };
  }
  if (code === "workspace-missing" || /workspace|工作目录/.test(trimmed)) {
    return {
      kind: "workspace-missing",
      message: trimmed || "工作目录不存在。请在路由里改成已存在的项目目录，或留空让 IDE 使用上次打开的工作区。",
      detail: undefined
    };
  }
  if (code === "clipboard-unavailable") {
    return { kind: "clipboard-unavailable", message: trimmed || "无法写入剪贴板；请手动打开 prompt 文件复制内容。", detail: undefined };
  }
  if (code === "not-installed") {
    return { kind: "not-installed", message: trimmed || "未检测到 Windsurf 编辑器。", detail: undefined };
  }
  if (code === "no-injection-entry") {
    return { kind: "no-injection-entry", message: trimmed || "Windsurf 没有可编程的 prompt 入口。", detail: undefined };
  }
  return { kind: "open-failed", message: trimmed || "打开 Windsurf 失败。", detail: trimmed || undefined };
}

export function windsurfFailureError(failure: WindsurfFailure): Error {
  return Object.assign(new Error(failure.message), { code: failure.kind, windsurfFailure: failure });
}

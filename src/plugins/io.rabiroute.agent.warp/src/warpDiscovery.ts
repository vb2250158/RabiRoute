import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";

/**
 * Read-only Warp discovery.
 *
 * Warp is an agentic terminal written in Rust. The facts below come from the vendor
 * documentation and the public issue tracker, checked on 2026-12-09, and are limited to
 * what those pages actually state:
 *
 * - The desktop app supports Windows x64/ARM64, macOS and Linux; Windows installs with
 *   `winget install Warp.Warp` and appears in the Start menu:
 *   https://docs.warp.dev/getting-started/quickstart/installation-and-setup
 * - The Warp Agent CLI (`warp`) is a separate install target that runs the same agent
 *   as an interactive TUI. Its flags are `--api-key`, `--auto-approve`,
 *   `--clear-provider-api-key`, `--help`, `--resume <CONVERSATION_TOKEN>`,
 *   `--set-provider-api-key` and `--version`. The one-off actions it can perform are
 *   version/help/provider-key management; there is no flag that runs a prompt and exits:
 *   https://docs.warp.dev/agents/cli/reference/
 * - The `warp://` URI scheme opens windows, tabs, Tab Configs, Settings and Drive
 *   objects, and the vendor states it does **not** "run a shell command, script, or
 *   agent prompt in the new tab or window" and cannot target an already-open tab:
 *   https://docs.warp.dev/terminal/more-features/uri-scheme/
 * - Warp consumes MCP servers from `~/.warp/.mcp.json`; the direction is Warp Agent ->
 *   external tools, not an inbound prompt channel:
 *   https://docs.warp.dev/agents/capabilities/mcp
 * - There is no user-defined lifecycle hook API for the Warp agent; the request is
 *   recorded as a closed feature gap by a Warp contributor:
 *   https://github.com/warpdotdev/warp/issues/15673
 * - Sending input to an existing pane and listing/targeting sessions by stable ID are
 *   still open requests, which is why no programmatic pane surface is documented:
 *   https://github.com/warpdotdev/warp/issues/8741
 * - Warp does not expose an external chat-completions style surface; a Warp triager
 *   confirms API keys cover cloud agent runs "in the opposite direction":
 *   https://github.com/warpdotdev/warp/issues/13375
 * - Documented file locations (Stable and Preview, per platform):
 *   https://docs.warp.dev/terminal/settings/file-locations/
 *
 * The agent turn itself belongs to the Warp app pane or to the interactive `warp` TUI.
 * This module therefore never starts a turn, never writes user-level configuration and
 * never claims a session; the adapter it serves is a manual-handoff (`stub`) entry.
 */

const execFileAsync = promisify(execFile);

export const WARP_DOWNLOAD_URL = "https://www.warp.dev/download";
export const WARP_DOCS_URL = "https://docs.warp.dev/";
export const WARP_INSTALL_DOCS_URL =
  "https://docs.warp.dev/getting-started/quickstart/installation-and-setup";
export const WARP_FILE_LOCATIONS_URL = "https://docs.warp.dev/terminal/settings/file-locations/";
export const WARP_URI_SCHEME_DOCS_URL = "https://docs.warp.dev/terminal/more-features/uri-scheme/";
export const WARP_AGENT_CLI_DOCS_URL = "https://docs.warp.dev/agents/cli/";
export const WARP_AGENT_CLI_QUICKSTART_URL = "https://docs.warp.dev/agents/cli/quickstart/";
export const WARP_AGENT_CLI_REFERENCE_URL = "https://docs.warp.dev/agents/cli/reference/";
export const WARP_MCP_DOCS_URL = "https://docs.warp.dev/agents/capabilities/mcp/";
export const WARP_OZ_CLI_DOCS_URL = "https://docs.warp.dev/agents/cli/oz-cli/";
export const WARP_NO_HOOKS_ISSUE_URL = "https://github.com/warpdotdev/warp/issues/15673";
export const WARP_NO_PANE_INPUT_ISSUE_URL = "https://github.com/warpdotdev/warp/issues/8741";
export const WARP_NO_EXTERNAL_API_ISSUE_URL = "https://github.com/warpdotdev/warp/issues/13375";

/** Application identity used by the Windows `shell:AppsFolder` launcher. */
export const WARP_APP_ID = "Warp";

/** Documented preview-channel marker: the product folder becomes `WarpPreview`. */
export const WARP_PREVIEW_PRODUCT = "WarpPreview";
export const WARP_STABLE_PRODUCT = "Warp";

export type WarpMaturity = "stub";

export type WarpFailureKind =
  | "not-installed"
  | "no-injection-entry"
  | "workspace-missing"
  | "clipboard-unavailable"
  | "open-failed";

export type WarpFailure = { kind: WarpFailureKind; message: string; detail?: string };

/**
 * Every programmatic surface an integrator might hope to use, pinned to the observed
 * state. Recorded as data so the honest degradation is assertable and reviewable.
 */
export type WarpSurfaceInventory = Readonly<{
  /** `warp` opens an interactive TUI; only version/help/provider-key flags exit by themselves. */
  agentCli: "interactive-tui-only";
  /** Deep links open Warp surfaces and, by the vendor's own words, run no prompt. */
  uriScheme: "launcher-only";
  /** No documented user-defined lifecycle hook API for the Warp agent. */
  hooks: "unavailable";
  /** MCP is consumed by the agent (agent -> external tools). */
  mcp: "consumed-by-agent";
  /** No local HTTP/WebSocket endpoint accepts a prompt. */
  localApi: "unavailable";
  /**
   * `oz agent run --prompt` exists on the legacy Oz CLI, but it starts a fresh run
   * instead of entering the conversation the user sees, and Warp labels the Oz CLI a
   * supported legacy interface. This adapter deliberately does not adopt it.
   */
  legacyOzCli: "documented-but-not-adopted";
}>;

export type WarpAppFacts = Readonly<{
  /** Any documented Warp file root or executable proves the app is installed. */
  detected: boolean;
  executables: readonly string[];
  /** Documented portable user-data roots that exist (themes, tab configs, workflows). */
  dataDirs: readonly string[];
  /** Documented non-portable config roots that exist (`settings.toml`, `keybindings.yaml`). */
  configDirs: readonly string[];
  /** Documented non-portable state roots that exist (logs, local database). */
  stateDirs: readonly string[];
  settingsPath: string;
  keybindingsPath: string;
  tabConfigsDir: string;
  workflowsDir: string;
  launchConfigurationsDir: string;
  /** Shared cross-platform carve-out: `~/.warp` on every platform. */
  dotWarpDir: string;
  mcpConfigPath: string;
  mcpConfigured: boolean;
  skillsDir: string;
  /** Documented agent config root, `~/.agents`. */
  agentConfigDir: string;
  /** A `WarpPreview` root exists next to the Stable one. */
  previewDetected: boolean;
}>;

export type WarpCliFacts = Readonly<{
  /** Documented install-script root for the Warp Agent CLI. */
  installRoot: string;
  /** Documented Windows launcher: `%LOCALAPPDATA%\Warp\bin\warp.cmd`. */
  launcherPath: string;
  /** The `warp` command answered `where`/`which`; it is a TUI launcher, never a prompt channel. */
  pathLauncher: string;
  /** A documented launcher file exists on this machine. */
  detected: boolean;
  /** Always true: the CLI has no non-interactive prompt flag. */
  interactiveOnly: true;
  /** A legacy Oz CLI answered `where`/`which`; informational only, never adopted. */
  legacyOzLauncher: string;
}>;

export type WarpCapabilities = Readonly<{
  /** A prompt can reach a Warp agent turn without the user acting inside Warp. */
  canDeliverPrompt: false;
  /** Warp conversations are not enumerable from outside the app or the TUI. */
  canListSessions: false;
  canReadSessions: false;
  canCreateSession: false;
  canResumeSession: false;
  /** `warp --resume <token>` reopens an interactive TUI; it is not delivery either. */
  resumeReopensInteractiveTui: true;
  /** The only real message path is a manual handoff: prompt file + clipboard + Warp. */
  handoffOnly: true;
  canOpenApp: boolean;
  canCopyPrompt: boolean;
  maturity: WarpMaturity;
}>;

export type WarpEnvironment = Readonly<{
  platform: NodeJS.Platform;
  app: WarpAppFacts;
  cli: WarpCliFacts;
  surfaces: WarpSurfaceInventory;
  capabilities: WarpCapabilities;
  projectPaths: readonly string[];
  warnings: readonly string[];
  /** Actionable failure for the current environment, empty when a handoff can run. */
  blocker: WarpFailure | null;
}>;

export type WarpDiscoveryFacts = Readonly<{
  platform?: NodeJS.Platform;
  homedir?: string;
  env?: Readonly<Record<string, string | undefined>>;
  cwd?: string;
  stateRoot?: string;
  routeCwdOptions?: readonly string[];
  routeExe?: string;
  pathLauncher?: string;
  legacyOzLauncher?: string;
  executables?: readonly string[];
  dataDirs?: readonly string[];
  configDirs?: readonly string[];
  stateDirs?: readonly string[];
  cliDetected?: boolean;
  previewDetected?: boolean;
  mcpConfigured?: boolean;
}>;

export const WARP_SURFACES: WarpSurfaceInventory = Object.freeze({
  agentCli: "interactive-tui-only",
  uriScheme: "launcher-only",
  hooks: "unavailable",
  mcp: "consumed-by-agent",
  localApi: "unavailable",
  legacyOzCli: "documented-but-not-adopted"
});

const ALWAYS_ON_WARNINGS: readonly string[] = [
  "本端是占位级（stub）人工接力：Warp Agent 的回合只能在 Warp 应用窗格或交互式 `warp` TUI 里发起，RabiRoute 只能写出 prompt、放进剪贴板并打开 Warp。",
  "`warp://` 深链官方明确「不在新标签里执行命令、脚本或 prompt，也不能操作已打开的标签或窗格」，因此它只是启动器，不是投递通道。",
  "`warp` 命令行是交互式 TUI：能自行退出的只有 `--version` / `--help` / `--set-provider-api-key` / `--clear-provider-api-key`，没有「执行一条 prompt 后退出」的参数；`--resume <token>` 也只是重新打开 TUI 会话。",
  "Warp 没有用户自定义生命周期 Hook 的公开接口；MCP 的方向是 Warp Agent 调用外部工具（配置在 `~/.warp/.mcp.json`），不是向 Agent 注入消息。",
  "本机未安装 Warp，探测路径只按官方文档的安装与配置位置实现，未在真实安装上完成端到端烟测。"
];

const OZ_CLI_WARNING =
  "PATH 上还有 `oz`：它是 Warp 的旧云平台 CLI（官方标注为 supported legacy interface）。`oz agent run --prompt` 每次都会新开一次运行，不能进入你在 Warp 里看到的那条会话，因此本端不采用它，也不把它当作投递通道。";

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

/** `%USERPROFILE%` is authoritative on Windows; `os.homedir()` already resolves it. */
function homeDirectory(env: Readonly<Record<string, string | undefined>>, homedir: string): string {
  const configured = env.USERPROFILE?.trim();
  return configured ? path.resolve(configured) : homedir;
}

export type WarpRootSet = Readonly<{
  product: string;
  portableData: string;
  config: string;
  state: string;
  cache: string;
}>;

/**
 * Documented Stable/Preview roots per platform. Windows splits the portable data
 * (`%APPDATA%`) from config/state (`%LOCALAPPDATA%`), so the two `data\` directories are
 * genuinely different and are reported separately.
 */
export function warpRootSets(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  homedir = os.homedir()
): WarpRootSet[] {
  const home = homeDirectory(env, homedir);
  const products = [WARP_STABLE_PRODUCT, WARP_PREVIEW_PRODUCT];
  if (platform === "win32") {
    const roaming = env.APPDATA?.trim();
    const local = env.LOCALAPPDATA?.trim();
    const sets: WarpRootSet[] = [];
    for (const product of products) {
      // Documented: `%APPDATA%\warp\<Product>\data\` and `%LOCALAPPDATA%\warp\<Product>\`.
      const roamingRoot = roaming ? path.join(roaming, "warp", product) : "";
      const localRoot = local ? path.join(local, "warp", product) : "";
      sets.push({
        product,
        portableData: roamingRoot ? path.join(roamingRoot, "data") : "",
        config: localRoot ? path.join(localRoot, "config") : "",
        state: localRoot ? path.join(localRoot, "data") : "",
        cache: localRoot ? path.join(localRoot, "cache") : ""
      });
    }
    return sets;
  }
  if (platform === "darwin") {
    return [
      {
        product: WARP_STABLE_PRODUCT,
        portableData: path.join(home, ".warp"),
        config: path.join(home, ".warp"),
        state: path.join(
          home,
          "Library",
          "Group Containers",
          "2BBY89MBSN.dev.warp",
          "Library",
          "Application Support",
          "dev.warp.Warp-Stable"
        ),
        cache: ""
      },
      {
        product: WARP_PREVIEW_PRODUCT,
        portableData: path.join(home, ".warp-preview"),
        config: path.join(home, ".warp-preview"),
        state: "",
        cache: ""
      }
    ];
  }
  const xdg = (variable: string, fallback: readonly string[]): string =>
    env[variable]?.trim() || path.join(home, ...fallback);
  const dataHome = xdg("XDG_DATA_HOME", [".local", "share"]);
  const configHome = xdg("XDG_CONFIG_HOME", [".config"]);
  const stateHome = xdg("XDG_STATE_HOME", [".local", "state"]);
  const cacheHome = xdg("XDG_CACHE_HOME", [".cache"]);
  return [
    {
      product: WARP_STABLE_PRODUCT,
      portableData: path.join(dataHome, "warp-terminal"),
      config: path.join(configHome, "warp-terminal"),
      state: path.join(stateHome, "warp-terminal"),
      cache: path.join(cacheHome, "warp-terminal")
    },
    {
      product: WARP_PREVIEW_PRODUCT,
      portableData: path.join(dataHome, "warp-terminal-preview"),
      config: path.join(configHome, "warp-terminal-preview"),
      state: path.join(stateHome, "warp-terminal-preview"),
      cache: path.join(cacheHome, "warp-terminal-preview")
    }
  ];
}

/**
 * Documented executable candidates.
 *
 * The vendor documents Start-menu discovery for Windows and never publishes a
 * `Warp.exe` path, so no Windows executable path is invented here; the launcher falls
 * back to `shell:AppsFolder\Warp` and the documented `warp://` deep link instead.
 */
export function warpExecutableCandidates(
  platform: NodeJS.Platform,
  homedir = os.homedir()
): string[] {
  if (platform === "darwin") {
    return [
      "/Applications/Warp.app/Contents/MacOS/Warp",
      path.join(homedir, "Applications", "Warp.app", "Contents", "MacOS", "Warp")
    ];
  }
  if (platform === "linux") {
    return ["/usr/bin/warp-terminal", "/usr/local/bin/warp-terminal", "/opt/warp-terminal/warp-terminal"];
  }
  return [];
}

/** Documented Warp Agent CLI install root and launcher. */
export function warpAgentCliPaths(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  homedir = os.homedir()
): { installRoot: string; launcherPath: string } {
  const home = homeDirectory(env, homedir);
  if (platform === "win32") {
    // Documented: `%LOCALAPPDATA%\Warp\tui\` with launcher `%LOCALAPPDATA%\Warp\bin\warp.cmd`.
    const local = env.LOCALAPPDATA?.trim();
    const root = local ? path.join(local, "Warp") : "";
    return {
      installRoot: root ? path.join(root, "tui") : "",
      launcherPath: root ? path.join(root, "bin", "warp.cmd") : ""
    };
  }
  // Documented: `~/.warp/tui/` with a `warp` symlink in `~/.local/bin/`.
  return {
    installRoot: path.join(home, ".warp", "tui"),
    launcherPath: path.join(home, ".local", "bin", "warp")
  };
}

/** The documented deep link that opens a Warp window, optionally on a folder. */
export function warpHandoffUri(workspace?: string): string {
  const base = "warp://action/new_window";
  const trimmed = (workspace ?? "").trim();
  return trimmed ? `${base}?path=${encodeURIComponent(trimmed)}` : base;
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
 * blocker is derived here so the honest degradation can be asserted without touching a
 * real Warp installation.
 */
export function buildWarpEnvironment(facts: WarpDiscoveryFacts): WarpEnvironment {
  const platform = facts.platform ?? process.platform;
  const homedir = facts.homedir ?? os.homedir();
  const env = facts.env ?? {};
  const home = homeDirectory(env, homedir);
  const stateRoot = path.resolve(facts.stateRoot?.trim() || facts.cwd?.trim() || process.cwd());

  const roots = warpRootSets(env, platform, homedir);
  const stable = roots[0];
  const cliPaths = warpAgentCliPaths(env, platform, homedir);

  const executables = uniqueComparablePaths(
    [...(facts.routeExe?.trim() ? [facts.routeExe.trim()] : []), ...(facts.executables ?? [])],
    platform
  );
  const dataDirs = uniqueComparablePaths(facts.dataDirs ?? [], platform);
  const configDirs = uniqueComparablePaths(facts.configDirs ?? [], platform);
  const stateDirs = uniqueComparablePaths(facts.stateDirs ?? [], platform);
  const dotWarpDir = path.join(home, ".warp");
  const detected =
    executables.length > 0
    || dataDirs.length > 0
    || configDirs.length > 0
    || stateDirs.length > 0
    || facts.cliDetected === true;

  const app: WarpAppFacts = {
    detected,
    executables,
    dataDirs,
    configDirs,
    stateDirs,
    settingsPath: path.join(stable.config, "settings.toml"),
    keybindingsPath: path.join(stable.config, "keybindings.yaml"),
    tabConfigsDir: path.join(stable.portableData, "tab_configs"),
    workflowsDir: path.join(stable.portableData, "workflows"),
    launchConfigurationsDir: path.join(stable.portableData, "launch_configurations"),
    dotWarpDir,
    mcpConfigPath: path.join(dotWarpDir, ".mcp.json"),
    mcpConfigured: facts.mcpConfigured === true,
    skillsDir: path.join(dotWarpDir, "skills"),
    agentConfigDir: path.join(home, ".agents"),
    previewDetected: facts.previewDetected === true
  };

  const cli: WarpCliFacts = {
    installRoot: cliPaths.installRoot,
    launcherPath: cliPaths.launcherPath,
    pathLauncher: facts.pathLauncher?.trim() ?? "",
    detected: facts.cliDetected === true,
    interactiveOnly: true,
    legacyOzLauncher: facts.legacyOzLauncher?.trim() ?? ""
  };

  // A workspace is optional: without it Warp still opens on its own last state.
  const projectPaths = uniqueComparablePaths(
    [...(facts.routeCwdOptions ?? []), ...(app.detected ? [stateRoot] : [])],
    platform
  ).filter(candidate => candidate !== "");

  const capabilities: WarpCapabilities = {
    canDeliverPrompt: false,
    canListSessions: false,
    canReadSessions: false,
    canCreateSession: false,
    canResumeSession: false,
    resumeReopensInteractiveTui: true,
    handoffOnly: true,
    canOpenApp: app.detected,
    canCopyPrompt: platform === "win32" || platform === "darwin",
    maturity: "stub"
  };

  const warnings = [...ALWAYS_ON_WARNINGS];
  const appEvidence = dataDirs.length + configDirs.length + stateDirs.length > 0;
  if (!app.detected) {
    warnings.unshift(
      "未检测到 Warp：本端没有可打开的 Warp，也没有可编程投递入口。请先安装 Warp，或改用其它 Agent 端。"
    );
  } else if (!appEvidence) {
    warnings.unshift(
      "只发现 Warp Agent CLI，没有发现 Warp 应用的数据/配置目录：`打开 Warp` 只能依赖文档中的 `warp://` 深链，无法确认 GUI 已安装，也无法确认账号状态。"
    );
  }
  if (app.detected && executables.length === 0) {
    warnings.push(
      platform === "win32"
        ? "官方文档没有给出 Windows 主程序路径：`打开 Warp` 使用文档中的 `warp://` 深链与 `shell:AppsFolder\\Warp`，不猜测安装目录。"
        : "已发现 Warp 的目录但没有找到主程序：`打开 Warp` 会退回平台启动方式或文档中的 `warp://` 深链。"
    );
  }
  if (cli.detected) {
    warnings.push(
      `已发现 Warp Agent CLI（安装根 ${cli.installRoot}，启动器 ${cli.launcherPath || "未找到"}）：它只提供交互式 TUI，本端不通过它投递消息。`
    );
  }
  if (app.mcpConfigured) {
    warnings.push(
      `已存在 ${app.mcpConfigPath}：Warp Agent 会消费你配置的 MCP server，方向是 Agent → 外部工具，不是 RabiRoute 向 Warp 投递消息的通道；本端不修改该文件。`
    );
  }
  if (exists(app.settingsPath)) {
    warnings.push(
      `已存在 ${app.settingsPath}：本端只读判断存在性，不写你的 Warp 配置。`
    );
  }
  if (app.previewDetected) {
    warnings.push(
      "同时发现 Warp Preview 的目录：Preview 与 Stable 共用 `~/.warp` 的 MCP 配置与 skills，本端不区分通道。"
    );
  }
  if (cli.legacyOzLauncher) warnings.push(OZ_CLI_WARNING);
  if (!capabilities.canCopyPrompt) {
    warnings.push("当前平台的剪贴板写入未实现：只会写出 prompt 文件并尝试打开 Warp，需要你手动打开该文件复制内容。");
  }

  const blocker: WarpFailure | null = app.detected
    ? null
    : {
        kind: "not-installed",
        message: "未检测到 Warp。安装后重新扫描，或改用其它 Agent 端。"
      };

  return { platform, app, cli, surfaces: WARP_SURFACES, capabilities, projectPaths, warnings, blocker };
}

async function probePathLauncher(command: string, platform: NodeJS.Platform, setting: string): Promise<string> {
  const which = platform === "win32" ? "where.exe" : "which";
  try {
    const { stdout } = await execFileAsync(which, [command], {
      timeout: getTimeoutMs(setting, 2500),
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
 * Reads real environment facts from this machine. It only stats documented paths and may
 * run `where`/`which` for `warp` and `oz`; it never installs, signs in or launches Warp.
 */
export async function discoverWarpEnvironment(
  options: Readonly<{ routeCwdOptions?: readonly string[]; routeExe?: string; stateRoot?: string }> = {}
): Promise<WarpEnvironment> {
  const platform = process.platform;
  const env = process.env;
  const homedir = os.homedir();
  const roots = warpRootSets(env, platform, homedir);
  const cliPaths = warpAgentCliPaths(env, platform, homedir);

  const executables = warpExecutableCandidates(platform, homedir).filter(candidate => exists(candidate));
  const dataDirs = roots.map(root => root.portableData).filter(candidate => candidate && isDirectory(candidate));
  const configDirs = roots.map(root => root.config).filter(candidate => candidate && isDirectory(candidate));
  const stateDirs = roots.map(root => root.state).filter(candidate => candidate && isDirectory(candidate));
  const cliDetected = (cliPaths.launcherPath !== "" && exists(cliPaths.launcherPath))
    || (cliPaths.installRoot !== "" && isDirectory(cliPaths.installRoot));

  const [pathLauncher, legacyOzLauncher] = await Promise.all([
    probePathLauncher("warp", platform, "agent.warp.detectPathLauncher"),
    probePathLauncher("oz", platform, "agent.warp.detectLegacyOzLauncher")
  ]);

  return buildWarpEnvironment({
    platform,
    homedir,
    env,
    stateRoot: options.stateRoot ?? process.cwd(),
    routeCwdOptions: options.routeCwdOptions ?? [],
    routeExe: options.routeExe ?? "",
    pathLauncher,
    legacyOzLauncher,
    executables,
    dataDirs,
    configDirs,
    stateDirs,
    cliDetected,
    previewDetected: roots.slice(1).some(root =>
      [root.portableData, root.config, root.state].some(candidate => candidate !== "" && isDirectory(candidate))
    ),
    mcpConfigured: exists(path.join(homeDirectory(env, homedir), ".warp", ".mcp.json"))
  });
}

/** Actionable classification for a failed manual handoff. */
export function classifyWarpFailure(input: {
  message?: string;
  code?: string;
  timedOut?: boolean;
}): WarpFailure {
  const trimmed = (input.message ?? "").trim();
  const code = input.code ?? "";
  if (input.timedOut) {
    return {
      kind: "open-failed",
      message: "打开 Warp 的动作在超时时间内没有完成；请手动启动 Warp 后再粘贴 prompt。",
      detail: trimmed || undefined
    };
  }
  if (code === "workspace-missing" || /workspace|工作目录/.test(trimmed)) {
    return {
      kind: "workspace-missing",
      message: trimmed || "工作目录不存在。请在路由里改成已存在的项目目录，或留空让 Warp 使用上次打开的工作区。",
      detail: undefined
    };
  }
  if (code === "clipboard-unavailable") {
    return { kind: "clipboard-unavailable", message: trimmed || "无法写入剪贴板；请手动打开 prompt 文件复制内容。", detail: undefined };
  }
  if (code === "not-installed") {
    return { kind: "not-installed", message: trimmed || "未检测到 Warp。", detail: undefined };
  }
  if (code === "no-injection-entry") {
    return { kind: "no-injection-entry", message: trimmed || "Warp 没有可编程的 prompt 入口。", detail: undefined };
  }
  return { kind: "open-failed", message: trimmed || "打开 Warp 失败。", detail: trimmed || undefined };
}

export function warpFailureError(failure: WarpFailure): Error {
  return Object.assign(new Error(failure.message), { code: failure.kind, warpFailure: failure });
}

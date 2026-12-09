import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";

/**
 * Roo Code facts this adapter treats as the single programmable owner.
 *
 * Sources of record (checked 2026-12-09):
 * - https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/README.md
 *   (official CLI: install script, `--print`, `--output-format`, `--stdin-prompt-stream`,
 *   `-w/--workspace`, `--session-id`, provider environment variables)
 * - https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/package.json
 *   (package `@roo-code/cli` 0.1.17, `bin: {roo: dist/index.js}`, `"private": true`)
 * - https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/install.sh
 *   (installs `~/.roo/cli` + `~/.local/bin/roo`, Node 20+, macOS arm64 / Linux only,
 *   refuses Windows explicitly, reads `ROO_INSTALL_DIR` / `ROO_BIN_DIR` / `ROO_VERSION`)
 * - https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/index.ts
 *   (complete flag and subcommand surface: `list sessions|modes|models|commands`, `upgrade`)
 * - https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/lib/task-history/index.ts
 *   (CLI task store `~/.vscode-mock/global-storage/tasks`, workspace-scoped listing)
 * - https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/lib/storage/config-dir.ts
 *   (`~/.roo`; `cli-settings.json` / `cli-history.json`)
 * - https://github.com/RooCodeInc/Roo-Code/blob/main/packages/core/src/task-history/index.ts
 *   (`tasks/_index.json` + `tasks/<id>/history_item.json`, fields id/task/ts/workspace/mode/status)
 * - https://github.com/RooCodeInc/Roo-Code/blob/main/src/utils/storage.ts
 *   (extension tasks live under `<globalStorage>/tasks` or the custom storage path)
 * - https://github.com/RooCodeInc/Roo-Code/blob/main/src/package.json
 *   (extension id `RooVeterinaryInc.roo-cline`)
 *
 * Name collision trap: npm's unrelated `roo-cli` package (roo.land database tooling)
 * also installs a `roo` bin. Detection therefore confirms identity through `roo --help`
 * before this adapter accepts a binary.
 *
 * The VS Code / Cursor / Windsurf extension has no documented headless or
 * prompt-injection entry point, its task tree is a different store from the CLI's
 * `~/.vscode-mock/global-storage/tasks`, and `@roo-code/ipc` is an internal node-ipc
 * socket used by the extension host, not a public entry. `--print` + `--session-id` +
 * `--stdin-prompt-stream` is the only documented programmable path, so the extension
 * stays a view entry and is never used as a fallback delivery path.
 */
export const ROO_CODE_CLI_COMMAND = "roo";
export const ROO_CODE_INSTALL_COMMAND = "curl -fsSL https://raw.githubusercontent.com/RooCodeInc/Roo-Code/main/apps/cli/install.sh | sh";
export const ROO_CODE_INSTALL_WITH_DIRS_COMMAND = "ROO_INSTALL_DIR=/opt/roo-code ROO_BIN_DIR=/usr/local/bin curl -fsSL https://raw.githubusercontent.com/RooCodeInc/Roo-Code/main/apps/cli/install.sh | sh";
export const ROO_CODE_REPO_URL = "https://github.com/RooCodeInc/Roo-Code";
export const ROO_CODE_CLI_README_URL = "https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/README.md";
export const ROO_CODE_INSTALL_SCRIPT_URL = "https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/install.sh";
export const ROO_CODE_RELEASES_URL = "https://github.com/RooCodeInc/Roo-Code/releases?q=cli-v";
export const ROO_CODE_DOCS_URL = "https://docs.roocode.com";
export const ROO_CODE_MARKETPLACE_URL = "https://marketplace.visualstudio.com/items?itemName=RooVeterinaryInc.roo-cline";
export const ROO_CODE_EXTENSION_ID = "RooVeterinaryInc.roo-cline";
export const ROO_CODE_CUSTOM_STORAGE_SETTING = "roo-cline.customStoragePath";
export const ROO_CODE_CLI_MIN_NODE_MAJOR = 20;

/** Platform tarballs actually published under every `cli-v*` release. */
export const ROO_CODE_CLI_RELEASE_PLATFORMS = ["darwin-arm64", "linux-arm64", "linux-x64"] as const;
export type RooCodePlatformId = (typeof ROO_CODE_CLI_RELEASE_PLATFORMS)[number];

/** Providers the CLI documents together with the environment variable it reads. */
export const ROO_CODE_PROVIDERS = ["anthropic", "openai-native", "gemini", "openrouter", "vercel-ai-gateway"] as const;
export type RooCodeProvider = (typeof ROO_CODE_PROVIDERS)[number];
export const ROO_CODE_PROVIDER_ENV: Readonly<Record<RooCodeProvider, string>> = {
  anthropic: "ANTHROPIC_API_KEY",
  "openai-native": "OPENAI_API_KEY",
  gemini: "GOOGLE_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  "vercel-ai-gateway": "VERCEL_AI_GATEWAY_API_KEY"
};
export const ROO_CODE_DEFAULT_PROVIDER: RooCodeProvider = "openrouter";

/** Editors whose extension directory may carry the Roo Code extension. */
export const ROO_CODE_EDITOR_HOME_DIRS = [
  ".vscode",
  ".vscode-insiders",
  ".vscode-oss",
  ".cursor",
  ".windsurf",
  ".positron"
] as const;

/** Editor application-data names whose `User/globalStorage` may carry Roo Code tasks. */
export const ROO_CODE_EDITOR_DATA_DIRS = ["Code", "Code - Insiders", "VSCodium", "Cursor", "Windsurf", "Positron"] as const;

export type RooCodeRuntimeMaturity = "experimental" | "stub";

export type RooCodeFailureKind =
  | "not-installed"
  | "platform-unsupported"
  | "no-api-key"
  | "workspace-missing"
  | "session-not-found"
  | "extension-bundle-missing"
  | "timeout"
  | "exec-failed";

export type RooCodeFailure = Readonly<{ kind: RooCodeFailureKind; message: string; detail?: string }>;

export function isRooCodeProvider(value: unknown): value is RooCodeProvider {
  return typeof value === "string" && (ROO_CODE_PROVIDERS as readonly string[]).includes(value);
}

/** Effective provider: Route value, then `ROO_PROVIDER`, then the CLI default. */
export function rooCodeProvider(env: Readonly<Record<string, string | undefined>> = process.env): RooCodeProvider {
  const configured = env.ROO_PROVIDER?.trim() ?? "";
  return isRooCodeProvider(configured) ? configured : ROO_CODE_DEFAULT_PROVIDER;
}

export function rooCodeProviderEnvVar(provider: RooCodeProvider = ROO_CODE_DEFAULT_PROVIDER): string {
  return ROO_CODE_PROVIDER_ENV[provider];
}

/** `darwin-arm64` / `linux-x64` style identifier, empty when no tarball exists. */
export function rooCodePlatformId(platform: NodeJS.Platform, arch: string): RooCodePlatformId | "" {
  if (platform === "darwin" && arch === "arm64") return "darwin-arm64";
  if (platform === "linux" && arch === "x64") return "linux-x64";
  if (platform === "linux" && arch === "arm64") return "linux-arm64";
  return "";
}

export type RooCodeCliFacts = Readonly<{
  detected: boolean;
  bin: string;
  binSource: "route" | "env" | "installer" | "path" | "none";
  /** `roo --help` matched the Roo Code CLI banner, so a same-named foreign `roo` is rejected. */
  identityConfirmed: boolean;
  version: string;
  versionSource: "command" | "none";
}>;

export type RooCodeExtensionFacts = Readonly<{
  detected: boolean;
  extensionDirs: readonly string[];
  editors: readonly string[];
  /** `<editor data root>/User/globalStorage/rooveterinaryinc.roo-cline/tasks` directories that exist. */
  taskDirs: readonly string[];
  /** `roo-cline.customStoragePath` values read from the editors' `settings.json`. */
  customStoragePaths: readonly string[];
  taskCount: number;
}>;

export type RooCodeAuthFacts = Readonly<{
  required: true;
  /** Inferred from the provider environment variable; the CLI has no `auth status` subcommand. */
  loggedIn: boolean;
  provider: RooCodeProvider;
  envVar: string;
  source: "env" | "none";
  detail: string;
}>;

export type RooCodeCapabilities = Readonly<{
  /** The only real message path is one `roo` child process per delivery. */
  canDeliver: boolean;
  /** Delivery may start; a missing provider credential is reported by the CLI itself. */
  ready: boolean;
  /** `roo list sessions --format json` lists real saved sessions, per workspace only. */
  canListSessions: boolean;
  /** Listing is workspace-scoped: the CLI filters tasks by the `-w` workspace. */
  canListSessionsByWorkspace: true;
  /** There is no documented global session listing. */
  canListAllSessions: false;
  /** A delivery without `--session-id` creates a new task. */
  canCreateSession: boolean;
  /** `--session-id <uuid>` continues an existing task, but only inside the same workspace. */
  canResumeSession: boolean;
  /** The editor can only be opened, never injected into. */
  canOpenIde: boolean;
  extensionIsViewEntryOnly: true;
  /** An official CLI tarball exists for this platform. */
  cliPlatformSupported: boolean;
  runtimeMaturity: RooCodeRuntimeMaturity;
}>;

export type RooCodeEnvironment = Readonly<{
  platform: NodeJS.Platform;
  platformId: RooCodePlatformId | "";
  cliPlatformSupported: boolean;
  nodeVersion: string;
  nodeSupported: boolean;
  rooHome: string;
  cliInstallDir: string;
  cliBinDir: string;
  /** CLI-owned task store the CLI's own `list sessions` reads. */
  cliTasksDir: string;
  cliSettingsPath: string;
  cli: RooCodeCliFacts;
  extension: RooCodeExtensionFacts;
  auth: RooCodeAuthFacts;
  capabilities: RooCodeCapabilities;
  warnings: readonly string[];
  /** Actionable failure for the current environment, empty when a delivery can start. */
  blocker: RooCodeFailure | null;
}>;

export type RooCodeDiscoveryFacts = Readonly<{
  platform?: NodeJS.Platform;
  arch?: string;
  homedir?: string;
  env?: Readonly<Record<string, string | undefined>>;
  nodeVersion?: string;
  routeBin?: string;
  pathBin?: string;
  installerBin?: string;
  cliVersion?: string;
  cliIdentityConfirmed?: boolean;
  cliHelpText?: string;
  extensionDirs?: readonly string[];
  editors?: readonly string[];
  taskDirs?: readonly string[];
  customStoragePaths?: readonly string[];
  taskCount?: number;
  /** Contents of `~/.roo/cli-settings.json`, if readable. Never credentials. */
  cliSettingsText?: string;
}>;

const ALWAYS_ON_WARNINGS: readonly string[] = [
  "Roo Code 端只有一条真实消息路径：Manager/Gateway 启动一次 `roo` 子进程执行。VS Code/Cursor/Windsurf 扩展、`@roo-code/ipc` 内部 socket 与 MCP 配置都不作为投递路径，也不会被自动回退使用。",
  "`roo list sessions` 按工作区读取，`--session-id` 续接也要求该任务属于同一工作区；因此本端把工作目录当作会话绑定的必要部分。",
  "Roo Code 是 MCP 客户端（连接你配置的 MCP 服务），不是 MCP 服务端；它也没有文档化的本地 HTTP/WS prompt 接口。",
  "本适配器尚未完成真实端到端烟测（本机无 Roo Code CLI、无扩展、无凭据）：扫描、会话续接与投递路径均按官方 CLI 合同实现，能力等级保持 experimental。"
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

function readText(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function uniquePaths(values: readonly string[], platform: NodeJS.Platform): string[] {
  const seen = new Map<string, string>();
  for (const raw of values) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = platform === "win32" ? trimmed.replace(/\\/g, "/").toLowerCase() : trimmed.replace(/\\/g, "/");
    if (seen.has(key)) continue;
    seen.set(key, trimmed);
  }
  return [...seen.values()];
}

/** `ROO_DIR` is this adapter's override for the CLI config directory; default `~/.roo`. */
export function resolveRooCodeHome(env: Readonly<Record<string, string | undefined>>, homedir = os.homedir()): string {
  const configured = env.ROO_DIR?.trim();
  if (configured) return path.resolve(configured);
  return path.join(homedir, ".roo");
}

/** The CLI's own task store lives inside the vscode-shim data root, not in `~/.roo`. */
export function resolveRooCodeCliTasksDir(env: Readonly<Record<string, string | undefined>>, homedir = os.homedir()): string {
  const configured = env.ROO_CLI_TASKS_DIR?.trim();
  if (configured) return path.resolve(configured);
  return path.join(homedir, ".vscode-mock", "global-storage", "tasks");
}

/** POSIX-style join for the non-Windows roots, so a POSIX home keeps forward slashes. */
function joinPosix(...parts: readonly string[]): string {
  return parts
    .filter(part => part !== "")
    .join("/")
    .replace(/\/+/g, "/");
}

/** Default editor global-storage root for the Roo Code extension on this platform. */
export function rooCodeEditorDataRoots(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  homedir = os.homedir()
): string[] {
  const roots: string[] = [];
  const storageDirName = ROO_CODE_EXTENSION_ID.toLowerCase();
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    if (appData) for (const name of ROO_CODE_EDITOR_DATA_DIRS) roots.push(path.join(appData, name, "User", "globalStorage", storageDirName));
    return roots;
  }
  if (platform === "darwin") {
    for (const name of ROO_CODE_EDITOR_DATA_DIRS) {
      roots.push(joinPosix(homedir, "Library/Application Support", name, "User", "globalStorage", storageDirName));
    }
    return roots;
  }
  for (const name of ROO_CODE_EDITOR_DATA_DIRS) {
    roots.push(joinPosix(homedir, ".config", name, "User", "globalStorage", storageDirName));
  }
  return roots;
}

/** Editor `User/settings.json` files that may hold `roo-cline.customStoragePath`. */
export function rooCodeEditorSettingsFiles(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  homedir = os.homedir()
): string[] {
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    return appData ? ROO_CODE_EDITOR_DATA_DIRS.map(name => path.join(appData, name, "User", "settings.json")) : [];
  }
  if (platform === "darwin") {
    return ROO_CODE_EDITOR_DATA_DIRS.map(name => joinPosix(homedir, "Library/Application Support", name, "User", "settings.json"));
  }
  return ROO_CODE_EDITOR_DATA_DIRS.map(name => joinPosix(homedir, ".config", name, "User", "settings.json"));
}

/**
 * Reads `roo-cline.customStoragePath` out of a settings document.
 *
 * VS Code user settings are JSONC, so a strict `JSON.parse` would fail on the comments
 * most users keep. This is a targeted key extraction: it only ever returns the string
 * value of one known key and never evaluates the document.
 */
export function readCustomStoragePath(settingsText: string): string {
  const match = /"roo-cline\.customStoragePath"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(settingsText);
  if (!match) return "";
  const raw = match[1].replace(/\\(["\\/])/g, "$1");
  return raw.trim();
}

function buildCliFacts(facts: RooCodeDiscoveryFacts): RooCodeCliFacts {
  const routeBin = facts.routeBin?.trim() ?? "";
  const envBin = (facts.env ?? {}).ROO_BIN?.trim() ?? "";
  const installerBin = facts.installerBin?.trim() ?? "";
  const pathBin = facts.pathBin?.trim() ?? "";
  const helpText = facts.cliHelpText ?? "";
  const identityConfirmed = facts.cliIdentityConfirmed === true || /roo\s+code\s+cli/i.test(helpText);
  const version = facts.cliVersion?.trim() ?? "";

  let bin = "";
  let binSource: RooCodeCliFacts["binSource"] = "none";
  if (routeBin) {
    bin = routeBin;
    binSource = "route";
  } else if (envBin) {
    bin = envBin;
    binSource = "env";
  } else if (installerBin) {
    bin = installerBin;
    binSource = "installer";
  } else if (pathBin) {
    bin = pathBin;
    binSource = "path";
  }

  return {
    // A `roo` that answers --version but does not identify itself is a different tool.
    detected: bin !== "" && identityConfirmed,
    bin,
    binSource,
    identityConfirmed,
    version,
    versionSource: version ? "command" : "none"
  };
}

function buildExtensionFacts(facts: RooCodeDiscoveryFacts, platform: NodeJS.Platform): RooCodeExtensionFacts {
  const extensionDirs = uniquePaths(facts.extensionDirs ?? [], platform);
  const editors = uniquePaths(facts.editors ?? [], platform);
  const taskDirs = uniquePaths(facts.taskDirs ?? [], platform);
  const customStoragePaths = uniquePaths(facts.customStoragePaths ?? [], platform);
  return {
    detected: extensionDirs.length > 0 || editors.length > 0 || customStoragePaths.length > 0,
    extensionDirs,
    editors,
    taskDirs,
    customStoragePaths,
    taskCount: Math.max(0, facts.taskCount ?? 0)
  };
}

/** Reads `provider`/`model`/`mode` defaults from `~/.roo/cli-settings.json`; never credentials. */
export function readRooCodeCliSettings(settingsText: string): { provider: string; model: string; mode: string } {
  const empty = { provider: "", model: "", mode: "" };
  const trimmed = settingsText.trim();
  if (!trimmed) return empty;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return empty;
  }
  if (!parsed || typeof parsed !== "object") return empty;
  const record = parsed as Record<string, unknown>;
  const pick = (key: string): string => (typeof record[key] === "string" ? (record[key] as string).trim() : "");
  return { provider: pick("provider"), model: pick("model"), mode: pick("mode") };
}

function buildAuthFacts(
  facts: RooCodeDiscoveryFacts,
  cli: RooCodeCliFacts,
  settings: { provider: string }
): RooCodeAuthFacts {
  const env = facts.env ?? {};
  const configuredProvider = env.ROO_PROVIDER?.trim() || settings.provider || "";
  const provider = isRooCodeProvider(configuredProvider) ? configuredProvider : ROO_CODE_DEFAULT_PROVIDER;
  const envVar = ROO_CODE_PROVIDER_ENV[provider];
  const keyPresent = Boolean(env[envVar]?.trim());
  const detail = keyPresent
    ? `已读到 ${envVar}，按已配置凭据处理。Roo Code CLI 没有 \`auth status\` 子命令，真正可用性以一次真实执行的结果为准。`
    : cli.detected
      ? `未读到 ${envVar}（provider=${provider}）：Roo Code CLI 只从环境变量或 \`--api-key\` 取密钥，没有交互登录；请在 Manager 进程环境里设置 ${envVar} 后重新扫描。`
      : `未检测到 Roo Code CLI，无法判断凭据状态。装好后按 provider 设置 ${envVar}。`;
  return {
    required: true,
    loggedIn: keyPresent,
    provider,
    envVar,
    source: keyPresent ? "env" : "none",
    detail
  };
}

function buildWarnings(input: Readonly<{
  cli: RooCodeCliFacts;
  extension: RooCodeExtensionFacts;
  auth: RooCodeAuthFacts;
  platform: NodeJS.Platform;
  platformId: RooCodePlatformId | "";
  nodeSupported: boolean;
  nodeVersion: string;
  cliInstallDir: string;
  env: Readonly<Record<string, string | undefined>>;
}>): string[] {
  const warnings = [...ALWAYS_ON_WARNINGS];
  const { cli, extension, auth, platform, platformId, nodeSupported, nodeVersion, cliInstallDir, env } = input;

  if (!cli.detected) {
    if (platformId === "") {
      warnings.unshift(
        "未检测到 Roo Code CLI，且官方没有为当前平台发布 CLI 构建（install.sh 明确拒绝 Windows，`cli-v*` 发布只带 darwin-arm64 / linux-arm64 / linux-x64）：本机没有可编程投递入口，只能打开编辑器人工接力，或改在 macOS/Linux 上运行本端。"
      );
    } else {
      warnings.unshift(
        "未检测到 Roo Code CLI（`roo`）：请执行官方安装脚本后在 macOS/Linux 上使用本端，或改用其它 Agent 端。"
      );
    }
    if (cli.bin && !cli.identityConfirmed) {
      warnings.push(
        `PATH 上的 ${cli.bin} 没有通过身份确认（\`roo --help\` 未出现 Roo Code CLI）：它可能是 npm 上无关的 roo-cli（roo.land 数据库工具），本端不会把它当作 Roo Code 执行。`
      );
    }
  }
  if (cli.detected && !auth.loggedIn) {
    warnings.push(`已检测到 Roo Code CLI，但未读到 ${auth.envVar}：投递会在 CLI 的 API key 校验处失败。`);
  }
  if (!nodeSupported) {
    warnings.push(`Roo Code CLI 要求 Node.js ${ROO_CODE_CLI_MIN_NODE_MAJOR}+，当前 ${nodeVersion || "未知"}：冷启动可能失败。`);
  }
  const extensionPath = env.ROO_EXTENSION_PATH?.trim() ?? "";
  const bundledExtension = path.join(cliInstallDir, "extension", "extension.js");
  if (cli.detected && !extensionPath && !exists(bundledExtension)) {
    warnings.push(
      `未在 ${path.join(cliInstallDir, "extension")} 找到扩展 bundle，也没有设置 ROO_EXTENSION_PATH：CLI 会以「Extension bundle not found」失败。请用官方安装脚本重装，或把 ROO_EXTENSION_PATH 指向含 extension.js 的目录。`
    );
  }
  if (platform === "win32") {
    warnings.push(
      "Windows 上 CLI 的 `bin/roo` 是带 node shebang 的脚本、安装脚本用 `sh`，官方不支持 Windows：即使手动解压 tarball 也不能保证可运行；本端不会代你安装。"
    );
  }
  if (extension.detected) {
    warnings.push(
      `Roo Code 扩展只作为查看入口：它的任务在 <globalStorage>/${ROO_CODE_EXTENSION_ID.toLowerCase()}/tasks（或 ${ROO_CODE_CUSTOM_STORAGE_SETTING} 指定的目录），与 CLI 的 tasks 存储不是同一份，任何「已注入扩展任务」的说法都不成立。`
    );
    if (extension.taskCount > 0) {
      warnings.push(`扩展任务目录里找到 ${extension.taskCount} 个任务；本端只统计数量，不把这些任务当成 CLI 会话。`);
    }
  }
  return warnings;
}

/**
 * Pure composition of already-collected facts. Every scan decision (install, auth,
 * capability flags, warnings) is derived here so the environment paths can be tested
 * without touching the machine that runs the tests.
 */
export function buildRooCodeEnvironment(facts: RooCodeDiscoveryFacts): RooCodeEnvironment {
  const platform = facts.platform ?? process.platform;
  const arch = facts.arch ?? os.arch();
  const homedir = facts.homedir ?? os.homedir();
  const env = facts.env ?? {};
  const platformId = rooCodePlatformId(platform, arch);
  const cliPlatformSupported = platformId !== "";
  const nodeVersion = facts.nodeVersion ?? process.versions.node;
  const nodeMajor = Number.parseInt(nodeVersion.split(".")[0] ?? "", 10);
  const nodeSupported = Number.isFinite(nodeMajor) ? nodeMajor >= ROO_CODE_CLI_MIN_NODE_MAJOR : false;

  const rooHome = resolveRooCodeHome(env, homedir);
  const installDirOverride = env.ROO_INSTALL_DIR?.trim();
  const cliInstallDir = installDirOverride ? path.resolve(installDirOverride) : path.join(rooHome, "cli");
  const binDirOverride = env.ROO_BIN_DIR?.trim();
  const cliBinDir = binDirOverride ? path.resolve(binDirOverride) : path.join(homedir, ".local", "bin");
  const cliTasksDir = resolveRooCodeCliTasksDir(env, homedir);
  const cliSettingsPath = path.join(rooHome, "cli-settings.json");

  const cli = buildCliFacts(facts);
  const extension = buildExtensionFacts(facts, platform);
  const settings = readRooCodeCliSettings(facts.cliSettingsText ?? "");
  const auth = buildAuthFacts(facts, cli, settings);
  const canOpenIde = extension.detected;

  const capabilities: RooCodeCapabilities = {
    canDeliver: cli.detected,
    // A missing credential is reported by the CLI itself, so an inferred credential
    // state never blocks a delivery that could still succeed through another provider.
    ready: cli.detected,
    canListSessions: cli.detected,
    canListSessionsByWorkspace: true,
    canListAllSessions: false,
    canCreateSession: cli.detected,
    canResumeSession: cli.detected,
    canOpenIde,
    extensionIsViewEntryOnly: true,
    cliPlatformSupported,
    runtimeMaturity: cli.detected ? "experimental" : "stub"
  };

  const warnings = buildWarnings({
    cli,
    extension,
    auth,
    platform,
    platformId,
    nodeSupported,
    nodeVersion,
    cliInstallDir,
    env
  });

  const blocker: RooCodeFailure | null = cli.detected
    ? null
    : {
        kind: platformId === "" ? "platform-unsupported" : "not-installed",
        message: platformId === ""
          ? "当前平台没有官方 Roo Code CLI 构建（只有 darwin-arm64 / linux-arm64 / linux-x64）：无法投递，只能打开编辑器人工接力，或改在 macOS/Linux 上运行。"
          : "未检测到 Roo Code CLI：请执行官方安装脚本后重新扫描；本端不代你安装。"
      };

  return {
    platform,
    platformId,
    cliPlatformSupported,
    nodeVersion,
    nodeSupported,
    rooHome,
    cliInstallDir,
    cliBinDir,
    cliTasksDir,
    cliSettingsPath,
    cli,
    extension,
    auth,
    capabilities,
    warnings,
    blocker
  };
}

async function probePathBin(command: string): Promise<string> {
  const execFileAsync = promisify(execFile);
  const which = process.platform === "win32" ? "where.exe" : "which";
  try {
    const { stdout } = await execFileAsync(which, [command], {
      timeout: getTimeoutMs("agent.rooCode.detectPathBin", 2500),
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

function commandShim(bin: string): boolean {
  return process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
}

async function runCliProbe(bin: string, args: readonly string[], timeoutMs: number): Promise<string> {
  if (!bin) return "";
  const execFileAsync = promisify(execFile);
  const usesShim = commandShim(bin);
  const executable = usesShim ? process.env.ComSpec || "cmd.exe" : bin;
  const argv = usesShim
    ? ["/d", "/s", "/c", `"${[bin, ...args].join(" ")}"`]
    : [...args];
  try {
    const { stdout, stderr } = await execFileAsync(executable, argv, {
      timeout: timeoutMs,
      windowsHide: true,
      ...(usesShim ? { windowsVerbatimArguments: true } : {})
    });
    return `${String(stdout)}\n${String(stderr)}`.trim();
  } catch {
    return "";
  }
}

async function probeCliIdentity(bin: string): Promise<{ version: string; helpText: string }> {
  if (!bin) return { version: "", helpText: "" };
  const [versionText, helpText] = await Promise.all([
    runCliProbe(bin, ["--version"], getTimeoutMs("agent.rooCode.version", 5000)),
    runCliProbe(bin, ["--help"], getTimeoutMs("agent.rooCode.help", 5000))
  ]);
  const match = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(versionText);
  return { version: match ? match[1] : "", helpText };
}

function extensionDirectories(homedir: string): string[] {
  const found: string[] = [];
  for (const editorHome of ROO_CODE_EDITOR_HOME_DIRS) {
    const extensionsRoot = path.join(homedir, editorHome, "extensions");
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(extensionsRoot, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!entry.name.toLowerCase().startsWith(`${ROO_CODE_EXTENSION_ID}-`)) continue;
      found.push(path.join(extensionsRoot, entry.name));
    }
  }
  return found;
}

function countTaskDirectories(directories: readonly string[]): number {
  let total = 0;
  for (const directory of directories) {
    try {
      const entries = fs.readdirSync(directory, { withFileTypes: true });
      total += entries.filter(entry => entry.isDirectory() && !entry.name.startsWith("_") && !entry.name.startsWith(".")).length;
    } catch {
      // An unreadable task directory must not hide the rest.
    }
  }
  return total;
}

/** Reads real facts from this machine; never installs, logs in, or executes a prompt. */
export async function discoverRooCodeEnvironment(
  options: Readonly<{ routeBin?: string; routeCwdOptions?: readonly string[] }> = {}
): Promise<RooCodeEnvironment> {
  void options.routeCwdOptions;
  const platform = process.platform;
  const env = process.env;
  const homedir = os.homedir();
  const rooHome = resolveRooCodeHome(env, homedir);
  const installDirOverride = env.ROO_INSTALL_DIR?.trim();
  const cliInstallDir = installDirOverride ? path.resolve(installDirOverride) : path.join(rooHome, "cli");
  const binDirOverride = env.ROO_BIN_DIR?.trim();
  const cliBinDir = binDirOverride ? path.resolve(binDirOverride) : path.join(homedir, ".local", "bin");

  const pathBin = await probePathBin(ROO_CODE_CLI_COMMAND);
  const installerBinCandidates = [path.join(cliBinDir, "roo"), path.join(cliInstallDir, "bin", "roo")];
  const installerBin = installerBinCandidates.find(candidate => exists(candidate)) ?? "";
  const routeBin = options.routeBin?.trim() ?? "";
  const envBin = env.ROO_BIN?.trim() ?? "";
  const preferredBin = routeBin || envBin || installerBin || pathBin;
  const identity = await probeCliIdentity(preferredBin);

  const extensionDirs = extensionDirectories(homedir);
  const editorRoots = rooCodeEditorDataRoots(env, platform, homedir);
  const editors: string[] = [];
  const taskDirs: string[] = [];
  const customStoragePaths: string[] = [];
  for (const root of editorRoots) {
    if (!exists(root)) continue;
    editors.push(root);
    const tasks = path.join(root, "tasks");
    if (exists(tasks)) taskDirs.push(tasks);
  }
  for (const settingsFile of rooCodeEditorSettingsFiles(env, platform, homedir)) {
    const custom = readCustomStoragePath(readText(settingsFile));
    if (!custom) continue;
    customStoragePaths.push(custom);
    const tasks = path.join(path.resolve(custom), "tasks");
    if (exists(tasks)) taskDirs.push(tasks);
  }

  return buildRooCodeEnvironment({
    platform,
    arch: process.arch,
    homedir,
    env,
    nodeVersion: process.versions.node,
    routeBin,
    pathBin,
    installerBin,
    cliVersion: identity.version,
    cliHelpText: identity.helpText,
    cliIdentityConfirmed: /roo\s+code\s+cli/i.test(identity.helpText),
    extensionDirs,
    editors,
    taskDirs,
    customStoragePaths,
    taskCount: countTaskDirectories(taskDirs),
    cliSettingsText: readText(path.join(rooHome, "cli-settings.json"))
  });
}

/** Actionable classification for a failed Roo Code delivery. */
export function classifyRooCodeFailure(input: {
  message?: string;
  code?: string;
  timedOut?: boolean;
}): RooCodeFailure {
  const trimmed = (input.message ?? "").trim();
  const code = input.code ?? "";
  if (input.timedOut) {
    return {
      kind: "timeout",
      message: "Roo Code CLI 在超时时间内没有完成，已终止该次执行；可以用原提示词文件重试。",
      detail: trimmed || undefined
    };
  }
  if (/Extension bundle not found/i.test(trimmed)) {
    return {
      kind: "extension-bundle-missing",
      message: "Roo Code CLI 找不到扩展 bundle：请用官方安装脚本重装，或把 ROO_EXTENSION_PATH 指向含 extension.js 的目录。",
      detail: trimmed || undefined
    };
  }
  if (/No API key provided/i.test(trimmed)) {
    return {
      kind: "no-api-key",
      message: "Roo Code CLI 没有拿到 API key：请在 Manager 进程环境里设置对应 provider 的环境变量（例如 OPENROUTER_API_KEY），然后重试。",
      detail: trimmed || undefined
    };
  }
  if (/Session not found in current workspace/i.test(trimmed)) {
    return {
      kind: "session-not-found",
      message: "保存的会话不属于当前工作区：Roo Code CLI 只能续接同一 workspace 的任务，请改回原工作目录或重新选择会话。",
      detail: trimmed || undefined
    };
  }
  if (/Workspace path does not exist/i.test(trimmed) || code === "workspace-missing") {
    return {
      kind: "workspace-missing",
      message: trimmed || "工作目录不存在：请在 Route 里重新选择已存在的项目目录。",
      detail: undefined
    };
  }
  if (code === "platform-unsupported") {
    return {
      kind: "platform-unsupported",
      message: trimmed || "当前平台没有官方 Roo Code CLI 构建，无法投递。",
      detail: undefined
    };
  }
  if (code === "not-installed") {
    return {
      kind: "not-installed",
      message: trimmed || "未检测到 Roo Code CLI，无法投递。",
      detail: undefined
    };
  }
  return { kind: "exec-failed", message: trimmed || "Roo Code CLI 执行失败。", detail: trimmed || undefined };
}

export function rooCodeFailureError(failure: RooCodeFailure): Error {
  return Object.assign(new Error(failure.message), { code: failure.kind, rooCodeFailure: failure });
}

/** The documented commands, offered as copyable text rather than executed. */
export function rooCodeManualCommands(): Record<string, string> {
  return {
    install: ROO_CODE_INSTALL_COMMAND,
    installWithDirs: ROO_CODE_INSTALL_WITH_DIRS_COMMAND,
    upgrade: "roo upgrade",
    version: "roo --version",
    help: "roo --help",
    listSessions: 'roo list sessions --format json -w "<workspace>"',
    listModes: "roo list modes --format json",
    oneShot: 'roo --print --output-format json -w "<workspace>" "<prompt>"',
    promptFile: 'roo --print --output-format json -w "<workspace>" --prompt-file <path>',
    resumeStream: 'roo --print --output-format stream-json --stdin-prompt-stream --session-id <uuid> -w "<workspace>"'
  };
}

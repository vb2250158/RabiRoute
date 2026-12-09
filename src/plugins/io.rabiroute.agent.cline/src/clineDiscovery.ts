import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";

/**
 * Cline facts this adapter treats as the single programmable owner.
 *
 * Sources of record (checked 2026-12-09):
 * - https://www.npmjs.com/package/cline (official CLI, Apache-2.0, repo cline/cline,
 *   maintainers on the @cline.bot domain; `bin: cline`)
 * - https://github.com/cline/cline/blob/main/apps/cli/README.md (install, one-shot,
 *   `--json` NDJSON, `--cwd`, `--id`, `cline history`, hub dashboard)
 * - https://github.com/cline/cline/blob/main/apps/cli/src/commands/program.ts
 *   (`--id <session-id>` = "Resume an existing session by ID")
 * - https://github.com/cline/cline/blob/main/apps/cli/src/commands/history-command.ts
 *   (`cline history [--json] [--limit N] [--config dir]`)
 * - https://github.com/cline/cline/blob/main/apps/cli/src/commands/history.ts
 *   (`listSessions(limit)` -> SessionHistoryRecord[])
 * - https://github.com/cline/cline/blob/main/sdk/packages/shared/src/storage/paths.ts
 *   (`~/.cline`, `~/.cline/data`, `CLINE_DATA_DIR`, `db/sessions.db`,
 *   `settings/providers.json`)
 * - https://github.com/cline/cline/blob/main/apps/vscode/src/core/storage/disk.ts
 *   (VS Code extension tasks live under `globalStorageFsPath/tasks/<taskId>`)
 *
 * The VS Code extension (`saoudrizwan.claude-dev`) has no documented headless or
 * session-injection entry point, and its `globalStorage/tasks` tree is a different
 * store from the CLI's `~/.cline/data` session database. It therefore stays a view
 * entry: this adapter never hands a prompt to the IDE and never claims to continue
 * an extension task. `cline hub dashboard` (HTTP + WebSocket on 8787) is a browser
 * dashboard, and Cline is an MCP *client*, so neither is used as a delivery path.
 * Roo Code and Kilo Code are separate forks and are never used as a fallback here.
 */
export const CLINE_CLI_COMMAND = "cline";
export const CLINE_INSTALL_COMMAND = "npm install -g cline";
export const CLINE_DOC_URL = "https://docs.cline.bot";
export const CLINE_NPM_URL = "https://www.npmjs.com/package/cline";
export const CLINE_REPO_URL = "https://github.com/cline/cline";
export const CLINE_MARKETPLACE_URL = "https://marketplace.visualstudio.com/items?itemName=saoudrizwan.claude-dev";
export const CLINE_EXTENSION_ID = "saoudrizwan.claude-dev";
export const CLINE_HUB_DASHBOARD_DEFAULT_URL = "http://127.0.0.1:8787";
/** `cline history` accepts `--limit`; this is the page size this adapter asks for. */
export const CLINE_HISTORY_LIMIT = 100;

/** Editors whose extension directory may carry the Cline extension. */
export const CLINE_EDITOR_HOME_DIRS = [
  ".vscode",
  ".vscode-insiders",
  ".vscode-oss",
  ".cursor",
  ".windsurf",
  ".positron"
] as const;

/** Editor application-data names whose `User/globalStorage` may carry Cline tasks. */
export const CLINE_EDITOR_DATA_DIRS = ["Code", "Code - Insiders", "VSCodium", "Cursor", "Windsurf", "Positron"] as const;

export type ClineRuntimeMaturity = "experimental" | "stub";

export type ClineCliFacts = Readonly<{
  detected: boolean;
  bin: string;
  binSource: "route" | "env" | "npm-global" | "path" | "none";
  version: string;
  versionSource: "command" | "none";
}>;

export type ClineExtensionFacts = Readonly<{
  detected: boolean;
  extensionDirs: readonly string[];
  taskDirs: readonly string[];
  editors: readonly string[];
}>;

export type ClineAuthFacts = Readonly<{
  required: true;
  /** Inferred from `settings/providers.json`; Cline has no `auth status` subcommand. */
  loggedIn: boolean;
  source: "providers-file" | "none";
  detail: string;
}>;

export type ClineDeliveryCapabilities = Readonly<{
  /** The only real message path is one `cline` child process per delivery. */
  canDeliver: boolean;
  /** Delivery may start; a missing credential is reported by the CLI itself. */
  ready: boolean;
  /** `cline history --json` lists real saved sessions. */
  canListSessions: boolean;
  /** A delivery without `--id` starts a new session. */
  canCreateSession: boolean;
  /** `cline --id <session-id>` continues an existing session. */
  canResumeSession: boolean;
  /** The VS Code extension can only be opened, never injected into. */
  canOpenIde: boolean;
  extensionIsViewEntryOnly: true;
  runtimeMaturity: ClineRuntimeMaturity;
}>;

export type ClineEnvironment = Readonly<{
  platform: NodeJS.Platform;
  clineHome: string;
  dataDir: string;
  sessionsDbPath: string;
  providersPath: string;
  logPath: string;
  cli: ClineCliFacts;
  extension: ClineExtensionFacts;
  auth: ClineAuthFacts;
  capabilities: ClineDeliveryCapabilities;
  warnings: readonly string[];
}>;

export type ClineDiscoveryFacts = Readonly<{
  platform?: NodeJS.Platform;
  homedir?: string;
  env?: Readonly<Record<string, string | undefined>>;
  routeBin?: string;
  routeDataDir?: string;
  pathBin?: string;
  npmGlobalBin?: string;
  cliVersion?: string;
  extensionDirs?: readonly string[];
  taskDirs?: readonly string[];
  editors?: readonly string[];
  providersText?: string;
}>;

const CLINE_ALWAYS_ON_WARNINGS: readonly string[] = [
  "Cline 端只有一条真实消息路径：Manager/Gateway 启动一次 `cline` 子进程执行。VS Code 扩展、`cline hub dashboard`（HTTP/WebSocket 8787）与 ACP 模式都不作为投递路径，也不会被自动回退使用。",
  "一次执行（one-shot）默认是 yolo：工具调用自动批准。需要人工审批时请在 Route 的额外参数里显式传 `--auto-approve false`，但非 TTY 环境下需要审批的调用会被直接拒绝。",
  "Roo Code / Kilo Code 是 Cline 的独立分支，本包只支持 Cline 本体；需要它们请另开适配器，这里不做自动回退。"
];

/** `CLINE_DIR` owns `~/.cline`; `CLINE_DATA_DIR` owns `~/.cline/data`. */
export function resolveClineHome(env: Readonly<Record<string, string | undefined>>, homedir = os.homedir()): string {
  const configured = env.CLINE_DIR?.trim();
  if (configured) return path.resolve(configured);
  return path.join(homedir, ".cline");
}

export function resolveClineDataDir(
  env: Readonly<Record<string, string | undefined>>,
  homedir = os.homedir(),
  routeDataDir?: string
): string {
  const fromRoute = routeDataDir?.trim();
  if (fromRoute) return path.resolve(fromRoute);
  const configured = env.CLINE_DATA_DIR?.trim();
  if (configured) return path.resolve(configured);
  return path.join(resolveClineHome(env, homedir), "data");
}

/** `npm install -g cline` on Windows drops a `cline.cmd` shim next to node_modules. */
export function npmGlobalBinCandidates(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  homedir = os.homedir()
): string[] {
  const candidates: string[] = [];
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    if (appData) {
      candidates.push(path.join(appData, "npm", "cline.cmd"), path.join(appData, "npm", "cline"));
    }
    const prefix = env.NPM_CONFIG_PREFIX?.trim();
    if (prefix) candidates.push(path.join(prefix, "cline.cmd"), path.join(prefix, "cline.cmd"));
  } else {
    const prefix = env.NPM_CONFIG_PREFIX?.trim();
    for (const base of [prefix, path.join(homedir, ".npm-global", "bin"), "/usr/local/bin", "/opt/homebrew/bin"]) {
      if (!base) continue;
      candidates.push(path.join(base, "cline"));
    }
  }
  return [...new Set(candidates)];
}

function exists(file: string): boolean {
  if (!file) return false;
  try {
    fs.accessSync(file);
    return true;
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

function buildCliFacts(facts: ClineDiscoveryFacts): ClineCliFacts {
  const routeBin = facts.routeBin?.trim() ?? "";
  const envBin = (facts.env ?? {}).CLINE_BIN?.trim() ?? "";
  const npmGlobalBin = facts.npmGlobalBin?.trim() ?? "";
  const pathBin = facts.pathBin?.trim() ?? "";
  const version = facts.cliVersion?.trim() ?? "";

  let bin = "";
  let binSource: ClineCliFacts["binSource"] = "none";
  if (routeBin) {
    bin = routeBin;
    binSource = "route";
  } else if (envBin) {
    bin = envBin;
    binSource = "env";
  } else if (npmGlobalBin) {
    bin = npmGlobalBin;
    binSource = "npm-global";
  } else if (pathBin) {
    bin = pathBin;
    binSource = "path";
  }

  return {
    detected: bin !== "",
    bin,
    binSource,
    version,
    versionSource: version ? "command" : "none"
  };
}

function buildExtensionFacts(facts: ClineDiscoveryFacts, platform: NodeJS.Platform): ClineExtensionFacts {
  const extensionDirs = uniquePaths(facts.extensionDirs ?? [], platform);
  const taskDirs = uniquePaths(facts.taskDirs ?? [], platform);
  const editors = uniquePaths(facts.editors ?? [], platform);
  return {
    detected: extensionDirs.length > 0,
    extensionDirs,
    taskDirs,
    editors
  };
}

const CREDENTIAL_HINT = /"(?:apiKey|api_key|apiKeyEncrypted|oauthToken|oauth_token|accessToken|access_token|refreshToken|refresh_token|clientSecret)"\s*:\s*"[^"]+"/i;

function buildAuthFacts(facts: ClineDiscoveryFacts, cli: ClineCliFacts, providersPath: string): ClineAuthFacts {
  const providersText = facts.providersText ?? "";
  const hasCredentials = CREDENTIAL_HINT.test(providersText);
  if (hasCredentials) {
    return {
      required: true,
      loggedIn: true,
      source: "providers-file",
      detail: "`settings/providers.json` 里存在非空凭据字段，按已配置凭据处理。Cline 没有 `auth status` 子命令，真正可用性以一次真实执行的结果为准。"
    };
  }
  if (providersText.trim() !== "") {
    return {
      required: true,
      loggedIn: false,
      source: "providers-file",
      detail: `\`${providersPath}\` 存在但没有读到非空凭据字段：先运行 \`cline auth\`（或 \`cline auth --provider <id> --apikey <key>\`）完成配置。`
    };
  }
  return {
    required: true,
    loggedIn: false,
    source: "none",
    detail: cli.detected
      ? "未读到 provider 凭据：先运行 `cline auth` 交互登录，或 `cline auth --provider <id> --apikey <key>` 直接写入。"
      : "未检测到 Cline CLI，无法判断凭据状态。"
  };
}

function buildWarnings(input: Readonly<{
  cli: ClineCliFacts;
  extension: ClineExtensionFacts;
  auth: ClineAuthFacts;
  platform: NodeJS.Platform;
}>): string[] {
  const warnings = [...CLINE_ALWAYS_ON_WARNINGS];
  const { cli, extension, auth, platform } = input;
  if (!cli.detected) {
    warnings.unshift(
      extension.detected
        ? "只检测到 Cline VS Code 扩展，没有 Cline CLI：扩展没有文档化的 headless/注入入口，本端目前无法投递，只能打开 IDE 人工接力。"
        : "未检测到 Cline CLI（`cline`），也未检测到 Cline VS Code 扩展：目前没有可编程投递入口，请先执行 `npm install -g cline` 安装。"
    );
  }
  if (cli.detected && !auth.loggedIn) {
    warnings.push("已检测到 Cline CLI，但未确认凭据：投递会在 CLI 的认证步骤失败。先运行 `cline auth`。");
  }
  if (extension.detected) {
    warnings.push("Cline VS Code 扩展只作为查看入口：它的任务存在 `globalStorage/saoudrizwan.claude-dev/tasks`，与 CLI 的 `~/.cline/data/db/sessions.db` 不是同一个存储，任何“已注入扩展任务”的说法都不成立。");
  }
  if (platform === "win32") {
    warnings.push("Windows 上 `npm install -g cline` 装的是 `cline.cmd` 包装脚本；本端会优先使用原生二进制，其次才用 cmd 包装。");
  }
  warnings.push("本适配器尚未在本机完成真实端到端烟测（本机未安装 Cline CLI，也没有可用凭据）：扫描、会话续接与投递路径均按官方 CLI 合同实现，能力等级保持 experimental。");
  return warnings;
}

/**
 * Pure composition of already-collected facts. Every scan decision (install, auth,
 * capability flags, warnings) is derived here so the four environment paths can be
 * tested without touching the machine that runs the tests.
 */
export function buildClineEnvironment(facts: ClineDiscoveryFacts): ClineEnvironment {
  const platform = facts.platform ?? process.platform;
  const homedir = facts.homedir ?? os.homedir();
  const env = facts.env ?? {};
  const clineHome = resolveClineHome(env, homedir);
  const dataDir = resolveClineDataDir(env, homedir, facts.routeDataDir);
  const sessionsDbPath = path.join(dataDir, "db", "sessions.db");
  const providersPath = path.join(dataDir, "settings", "providers.json");
  const logPath = path.join(dataDir, "logs", "cline.log");
  const cli = buildCliFacts(facts);
  const extension = buildExtensionFacts(facts, platform);
  const auth = buildAuthFacts(facts, cli, providersPath);
  return {
    platform,
    clineHome,
    dataDir,
    sessionsDbPath,
    providersPath,
    logPath,
    cli,
    extension,
    auth,
    capabilities: {
      canDeliver: cli.detected,
      // A missing credential is reported by the CLI itself, so an inferred login state
      // never blocks a delivery that could still succeed through another provider.
      ready: cli.detected,
      canListSessions: cli.detected,
      canCreateSession: cli.detected,
      canResumeSession: cli.detected,
      canOpenIde: extension.detected,
      extensionIsViewEntryOnly: true,
      runtimeMaturity: cli.detected ? "experimental" : "stub"
    },
    warnings: buildWarnings({ cli, extension, auth, platform })
  };
}

async function probePathBin(command: string): Promise<string> {
  const execFileAsync = promisify(execFile);
  const which = process.platform === "win32" ? "where.exe" : "which";
  try {
    const { stdout } = await execFileAsync(which, [command], {
      timeout: getTimeoutMs("agent.cline.detectPathBin", 2500),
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

async function probeCliVersion(bin: string): Promise<string> {
  if (!bin) return "";
  const execFileAsync = promisify(execFile);
  const usesCommandShim = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
  const executable = usesCommandShim ? process.env.ComSpec || "cmd.exe" : bin;
  const argv = usesCommandShim ? ["/d", "/s", "/c", `"${bin}" -V`] : ["-V"];
  try {
    const { stdout, stderr } = await execFileAsync(executable, argv, {
      timeout: getTimeoutMs("agent.cline.version", 5000),
      windowsHide: true,
      ...(usesCommandShim ? { windowsVerbatimArguments: true } : {})
    });
    const text = `${String(stdout)}\n${String(stderr)}`.trim();
    // `cline -V` prints a bare semver line; keep only the first such token.
    const match = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(text);
    return match ? match[1] : "";
  } catch {
    return "";
  }
}

function extensionDirectories(homedir: string): string[] {
  const found: string[] = [];
  for (const editorHome of CLINE_EDITOR_HOME_DIRS) {
    const extensionsRoot = path.join(homedir, editorHome, "extensions");
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(extensionsRoot, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!entry.name.toLowerCase().startsWith(`${CLINE_EXTENSION_ID}-`)) continue;
      found.push(path.join(extensionsRoot, entry.name));
    }
  }
  return found;
}

function editorDataRoots(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform, homedir: string): string[] {
  const roots: string[] = [];
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    if (appData) for (const name of CLINE_EDITOR_DATA_DIRS) roots.push(path.join(appData, name, "User", "globalStorage", CLINE_EXTENSION_ID));
    return roots;
  }
  if (platform === "darwin") {
    for (const name of CLINE_EDITOR_DATA_DIRS) {
      roots.push(path.join(homedir, "Library", "Application Support", name, "User", "globalStorage", CLINE_EXTENSION_ID));
    }
    return roots;
  }
  for (const name of CLINE_EDITOR_DATA_DIRS) {
    roots.push(path.join(homedir, ".config", name, "User", "globalStorage", CLINE_EXTENSION_ID));
  }
  return roots;
}

/** Reads real facts from this machine; never installs, logs in, or executes a prompt. */
export async function discoverClineEnvironment(
  options: Readonly<{ routeBin?: string; routeDataDir?: string }> = {}
): Promise<ClineEnvironment> {
  const platform = process.platform;
  const env = process.env;
  const homedir = os.homedir();
  const pathBin = await probePathBin(CLINE_CLI_COMMAND);
  const npmGlobalBin = npmGlobalBinCandidates(env, platform, homedir).find(exists) ?? "";
  const routeBin = options.routeBin?.trim() ?? "";
  const envBin = env.CLINE_BIN?.trim() ?? "";
  const preferredBin = routeBin || envBin || npmGlobalBin || pathBin;
  const cliVersion = await probeCliVersion(preferredBin);

  const extensionDirs = extensionDirectories(homedir);
  const taskDirs: string[] = [];
  const editors: string[] = [];
  for (const root of editorDataRoots(env, platform, homedir)) {
    if (!exists(root)) continue;
    editors.push(root);
    const tasks = path.join(root, "tasks");
    if (exists(tasks)) taskDirs.push(tasks);
  }

  const dataDir = resolveClineDataDir(env, homedir, options.routeDataDir);
  const providersText = readText(path.join(dataDir, "settings", "providers.json"));

  return buildClineEnvironment({
    platform,
    homedir,
    env,
    routeBin,
    routeDataDir: options.routeDataDir,
    pathBin,
    npmGlobalBin,
    cliVersion,
    extensionDirs,
    taskDirs,
    editors,
    providersText
  });
}

/** The documented commands, offered as copyable text rather than executed. */
export function clineManualCommands(): Record<string, string> {
  return {
    install: CLINE_INSTALL_COMMAND,
    auth: "cline auth",
    authWithKey: "cline auth --provider <id> --apikey <key> --modelid <model>",
    history: "cline history --json",
    doctor: "cline doctor",
    version: "cline -V",
    oneShot: 'cline --cwd "<workspace>" "<prompt>"',
    resume: 'cline --id <session-id> --cwd "<workspace>" "<prompt>"'
  };
}

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";

/**
 * Kilo Code facts this adapter treats as the single programmable owner.
 *
 * Sources of record (checked 2026-12-09):
 * - https://www.npmjs.com/package/@kilocode/cli (official CLI, MIT, repository
 *   Kilo-Org/kilocode; `bin` = `kilo` and `kilocode` -> `bin/kilo`; the npm
 *   package is a launcher for the per-platform native binaries
 *   `@kilocode/cli-<platform>-<arch>`, and `KILO_BIN_PATH` overrides the target)
 * - https://github.com/Kilo-Org/kilocode/blob/main/packages/opencode/test/cli/help/__snapshots__/help-snapshots.test.ts.snap
 *   (`kilo run --help`: `-s/--session <id>`, `--format json`, `--dir`,
 *   `-m/--model provider/model`, `--agent`, `--title`, `--auto`, `--attach`,
 *   `--port`; `kilo session list --format json [-a] [-n N] [-s text]`;
 *   `kilo db path`; `kilo serve`; `kilo acp`; `kilo export [sessionID]`)
 * - https://github.com/Kilo-Org/kilocode/blob/main/packages/opencode/src/cli/cmd/run.ts
 *   (an unknown `--session` id prints "Session not found" and exits 1; stdin is
 *   consumed as prompt input; `--format json` writes one
 *   `{type,timestamp,sessionID,...}` line per event with types
 *   `tool_use`/`step_start`/`step_finish`/`text`/`reasoning`/`error`;
 *   a headless run without `--auto` auto-rejects permission asks and then fails
 *   with "pass --auto for autonomous use")
 * - https://github.com/Kilo-Org/kilocode/blob/main/packages/opencode/src/cli/cmd/session.ts
 *   (`list()` is project-scoped, `listGlobal()` backs `--all`; JSON rows are
 *   `{id,title,updated,created,projectId,directory,status,project?}`; nothing is
 *   printed when the list is empty)
 * - https://github.com/Kilo-Org/kilocode/blob/main/packages/core/src/global.ts
 *   (`xdg-basedir` with app name `kilo`: data `$XDG_DATA_HOME/kilo`,
 *   config `$XDG_CONFIG_HOME/kilo` or `KILO_CONFIG_DIR`, cache
 *   `$XDG_CACHE_HOME/kilo`, log `<data>/log`)
 * - https://github.com/Kilo-Org/kilocode/blob/main/packages/core/src/database/database.ts
 *   (`<data>/kilo.db` for the latest/beta/prod channel, `<data>/kilo-<channel>.db`
 *   for dev channels, `KILO_DB` override, `KILO_DISABLE_CHANNEL_DB=true` forces
 *   `kilo.db`)
 * - https://github.com/Kilo-Org/kilocode/blob/main/packages/opencode/src/auth/index.ts
 *   (provider credentials live in `<data>/auth.json`, mode 0600, one entry per
 *   provider with `type: "oauth" | "api" | "wellknown"`; the Kilo account
 *   credential is deliberately excluded from that file)
 * - https://github.com/Kilo-Org/kilocode/blob/main/packages/kilo-vscode/package.json
 *   (the VS Code extension is `kilocode.kilo-code`, "Kilo Code: AI Coding Agent
 *   and Copilot")
 * - https://github.com/Kilo-Org/kilocode/blob/main/packages/kilo-vscode/src/services/cli-backend/server-manager.ts
 *   (the extension bundles that same CLI and runs `serve --port 0` with
 *   `KILO_DISABLE_CHANNEL_DB=true`, so the IDE and the CLI share `kilo.db` and
 *   `auth.json`; the IDE keeps its own live server process and password)
 *
 * What is deliberately NOT a delivery path here:
 * - `kilo serve` (a local HTTP+SSE server with an SDK) and `kilo acp` (Agent
 *   Client Protocol for editors) are real interfaces, but driving them would
 *   mean RabiRoute owning a long-lived server and a second runtime. The single
 *   honest message path is one `kilo run` child process per delivery.
 * - The IDE webview is a client of that same backend. It shares storage, but it
 *   is not the live owner of a turn started by `kilo run`, so this adapter never
 *   claims the message appears in an open IDE chat panel.
 * - Kilo is an MCP *client* (`kilo mcp`), so MCP is an outbound tool channel and
 *   never an inbound message entry.
 * - Cline and Roo Code are separate products (Kilo's editor extension descends
 *   from that lineage, its CLI is an opencode fork). Nothing here falls back to
 *   them.
 */
export const KILO_CLI_COMMAND = "kilo";
export const KILO_CLI_ALIAS = "kilocode";
export const KILO_NPM_PACKAGE = "@kilocode/cli";
export const KILO_INSTALL_COMMAND = "npm install -g @kilocode/cli";
export const KILO_CLI_DOC_URL = "https://kilo.ai/cli";
export const KILO_NPM_URL = "https://www.npmjs.com/package/@kilocode/cli";
export const KILO_REPO_URL = "https://github.com/Kilo-Org/kilocode";
export const KILO_RELEASES_URL = "https://github.com/Kilo-Org/kilocode/releases";
export const KILO_MARKETPLACE_URL = "https://marketplace.visualstudio.com/items?itemName=kilocode.kilo-code";
export const KILO_JETBRAINS_URL = "https://plugins.jetbrains.com/plugin/27133-kilo-code";
export const KILO_EXTENSION_ID = "kilocode.kilo-code";

/**
 * `kilo session list --format json` accepts `-n/--max-count` and `-a/--all`.
 * Scanning asks for one bounded page across all projects so a session that
 * belongs to another workspace is still addressable.
 */
export const KILO_SESSION_LIMIT = 200;
export const KILO_DB_FILE = "kilo.db";

/** Editors whose extension directory may carry the Kilo Code extension. */
export const KILO_EDITOR_HOME_DIRS = [
  ".vscode",
  ".vscode-insiders",
  ".vscode-oss",
  ".cursor",
  ".windsurf",
  ".positron"
] as const;

/** Editor application-data names whose `User/globalStorage` may carry Kilo Code state. */
export const KILO_EDITOR_DATA_DIRS = ["Code", "Code - Insiders", "VSCodium", "Cursor", "Windsurf", "Positron"] as const;

export type KiloRuntimeMaturity = "experimental" | "stub";

export type KiloCliFacts = Readonly<{
  detected: boolean;
  bin: string;
  binSource: "route" | "env" | "npm-global" | "path" | "none";
  version: string;
  versionSource: "command" | "none";
  /** `kilocode` is the same binary; recorded so the card can explain the alias. */
  aliasDetected: boolean;
}>;

export type KiloExtensionFacts = Readonly<{
  detected: boolean;
  extensionDirs: readonly string[];
  storageDirs: readonly string[];
  editors: readonly string[];
}>;

export type KiloDataFacts = Readonly<{
  dataDir: string;
  configDir: string;
  cacheDir: string;
  logDir: string;
  dbPath: string;
  authPath: string;
  /** `env` when XDG_* or KILO_* selected the directory, `default` for the built-in layout. */
  dataDirSource: "route" | "env" | "default";
  /** `KILO_DB` wins, then the channel name decides `kilo.db` vs `kilo-<channel>.db`. */
  dbPathSource: "KILO_DB" | "channel";
  /** True only when the channel database name cannot be derived without running the CLI. */
  dbPathChannelSensitive: boolean;
}>;

export type KiloAuthFacts = Readonly<{
  required: true;
  /** Inferred from `auth.json`; Kilo has no machine-readable `auth status` output. */
  loggedIn: boolean;
  source: "auth-file" | "auth-env" | "none";
  providers: readonly string[];
  detail: string;
}>;

export type KiloDeliveryCapabilities = Readonly<{
  /** The only real message path is one `kilo run --format json` child process per delivery. */
  canDeliver: boolean;
  ready: boolean;
  /** `kilo session list --format json --all` lists real saved sessions. */
  canListSessions: boolean;
  /** A delivery without `--session` creates a session. */
  canCreateSession: boolean;
  /** `kilo run --session <id>` continues an existing session. */
  canResumeSession: boolean;
  /** The VS Code / JetBrains extension can only be opened for viewing. */
  canOpenIde: boolean;
  /** The IDE extension drives the same CLI backend and the same database. */
  extensionSharesStoreWithCli: true;
  /** A headless run auto-rejects permission asks unless `--auto` is passed. */
  requiresAutoApproveForHeadless: true;
  runtimeMaturity: KiloRuntimeMaturity;
}>;

export type KiloFailureKind =
  | "not-installed"
  | "no-delivery-entry"
  | "auth-required"
  | "workspace-missing"
  | "session-not-found"
  | "session-ambiguous"
  | "lookup-failed"
  | "permission-required"
  | "timeout"
  | "cli-error"
  | "no-output";

export type KiloFailure = Readonly<{ kind: KiloFailureKind; message: string; detail?: string }>;

export type KiloEnvironment = Readonly<{
  platform: NodeJS.Platform;
  cli: KiloCliFacts;
  extension: KiloExtensionFacts;
  data: KiloDataFacts;
  auth: KiloAuthFacts;
  capabilities: KiloDeliveryCapabilities;
  warnings: readonly string[];
  /** Actionable failure for the current environment; null when a delivery can start. */
  blocker: KiloFailure | null;
}>;

export type KiloDiscoveryFacts = Readonly<{
  platform?: NodeJS.Platform;
  homedir?: string;
  env?: Readonly<Record<string, string | undefined>>;
  routeBin?: string;
  routeDataDir?: string;
  pathBin?: string;
  aliasPathBin?: string;
  npmGlobalBin?: string;
  cliVersion?: string;
  extensionDirs?: readonly string[];
  storageDirs?: readonly string[];
  editors?: readonly string[];
  authText?: string;
  authEnvText?: string;
}>;

const KILO_ALWAYS_ON_WARNINGS: readonly string[] = [
  "Kilo Code 端只有一条真实消息路径：Manager/Gateway 每次投递启动一次 `kilo run --format json` 子进程。`kilo serve`（本地 HTTP+SSE 服务与 SDK）、`kilo acp`（编辑器 ACP）和 IDE 侧栏都不作为投递路径，也不会被自动回退使用。",
  "非交互（headless）运行时，`kilo run` 会把权限询问自动拒绝并以失败收尾（原文：pass --auto for autonomous use）。所以本端默认传 `--auto`；关掉后只有不需要工具调用的回合能跑通。",
  "Kilo Code 的 VS Code 扩展与 CLI 共用同一套存储（同一个 `kilo.db` 与 `auth.json`）：投递产生的会话会出现在 IDE 的历史里，但不会流进已经打开的 IDE 聊天面板，也不是同一个 live owner。",
  "MCP 方向是 Kilo 调用外部工具（`kilo mcp`），不是外部向 Kilo 投递消息的通道；Cline / Roo Code 是独立产品，本包不做自动回退。"
];

/** `$XDG_DATA_HOME/kilo`, else `~/.local/share/kilo` (xdg-basedir has no Windows special case). */
export function resolveKiloDataDir(
  env: Readonly<Record<string, string | undefined>>,
  homedir = os.homedir(),
  routeDataDir?: string
): string {
  const fromRoute = routeDataDir?.trim();
  if (fromRoute) return path.resolve(fromRoute);
  const configured = env.XDG_DATA_HOME?.trim();
  if (configured) return path.join(path.resolve(configured), "kilo");
  return path.join(homedir, ".local", "share", "kilo");
}

export function resolveKiloConfigDir(env: Readonly<Record<string, string | undefined>>, homedir = os.homedir()): string {
  const configured = env.KILO_CONFIG_DIR?.trim();
  if (configured) return path.resolve(configured);
  const xdg = env.XDG_CONFIG_HOME?.trim();
  if (xdg) return path.join(path.resolve(xdg), "kilo");
  return path.join(homedir, ".config", "kilo");
}

export function resolveKiloCacheDir(env: Readonly<Record<string, string | undefined>>, homedir = os.homedir()): string {
  const configured = env.XDG_CACHE_HOME?.trim();
  if (configured) return path.join(path.resolve(configured), "kilo");
  return path.join(homedir, ".cache", "kilo");
}

/**
 * Mirrors `Database.path()`: `KILO_DB` wins, otherwise `<data>/kilo.db` for the
 * public channels. Dev channels use `<data>/kilo-<channel>.db`, which cannot be
 * known without running the CLI, so that case is reported instead of guessed.
 */
export function resolveKiloDbPath(
  env: Readonly<Record<string, string | undefined>>,
  dataDir: string
): Readonly<{ dbPath: string; source: "KILO_DB" | "channel"; channelSensitive: boolean }> {
  const override = env.KILO_DB?.trim();
  if (override) {
    if (override === ":memory:" || path.isAbsolute(override)) return { dbPath: override, source: "KILO_DB", channelSensitive: false };
    return { dbPath: path.join(dataDir, override), source: "KILO_DB", channelSensitive: false };
  }
  return { dbPath: path.join(dataDir, KILO_DB_FILE), source: "channel", channelSensitive: true };
}

/** `npm install -g @kilocode/cli` on Windows drops `kilo.cmd` / `kilocode.cmd` shims. */
export function npmGlobalBinCandidates(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  homedir = os.homedir()
): string[] {
  const candidates: string[] = [];
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    if (appData) {
      candidates.push(
        path.join(appData, "npm", "kilo.cmd"),
        path.join(appData, "npm", "kilo"),
        path.join(appData, "npm", "kilocode.cmd"),
        path.join(appData, "npm", "node_modules", "@kilocode", "cli", "bin", "kilo")
      );
    }
  }
  const prefix = env.NPM_CONFIG_PREFIX?.trim();
  if (prefix) {
    if (platform === "win32") candidates.push(path.join(prefix, "kilo.cmd"), path.join(prefix, "kilocode.cmd"));
    else candidates.push(path.join(prefix, "kilo"));
  }
  if (platform !== "win32") {
    for (const base of [path.join(homedir, ".npm-global", "bin"), "/usr/local/bin", "/opt/homebrew/bin"]) {
      if (base) candidates.push(path.join(base, "kilo"));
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

function buildCliFacts(facts: KiloDiscoveryFacts): KiloCliFacts {
  const routeBin = facts.routeBin?.trim() ?? "";
  const envBin = (facts.env ?? {}).KILO_BIN?.trim() ?? "";
  const npmGlobalBin = facts.npmGlobalBin?.trim() ?? "";
  const pathBin = facts.pathBin?.trim() ?? "";
  const version = facts.cliVersion?.trim() ?? "";

  let bin = "";
  let binSource: KiloCliFacts["binSource"] = "none";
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
    versionSource: version ? "command" : "none",
    aliasDetected: (facts.aliasPathBin?.trim() ?? "") !== ""
  };
}

function buildExtensionFacts(facts: KiloDiscoveryFacts, platform: NodeJS.Platform): KiloExtensionFacts {
  const extensionDirs = uniquePaths(facts.extensionDirs ?? [], platform);
  const storageDirs = uniquePaths(facts.storageDirs ?? [], platform);
  const editors = uniquePaths(facts.editors ?? [], platform);
  return { detected: extensionDirs.length > 0 || storageDirs.length > 0, extensionDirs, storageDirs, editors };
}

const CREDENTIAL_HINT = /"(?:key|access|refresh|token)"\s*:\s*"[^"]+"/i;

/**
 * Which providers have a credential entry. Only provider identifiers leave this
 * function; no credential value is ever returned, logged or put in state.
 */
export function readKiloAuthProviders(text: string): { providers: string[]; readable: boolean } {
  const trimmed = text.trim();
  if (!trimmed) return { providers: [], readable: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { providers: [], readable: false };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { providers: [], readable: false };
  const providers: string[] = [];
  for (const [provider, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!provider.trim()) continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    if (!CREDENTIAL_HINT.test(JSON.stringify(value))) continue;
    providers.push(provider);
  }
  providers.sort();
  return { providers, readable: true };
}

function buildAuthFacts(facts: KiloDiscoveryFacts, cli: KiloCliFacts, authPath: string): KiloAuthFacts {
  const fromEnv = readKiloAuthProviders(facts.authEnvText ?? "");
  if (fromEnv.providers.length > 0) {
    return {
      required: true,
      loggedIn: true,
      source: "auth-env",
      providers: fromEnv.providers,
      detail: `KILO_AUTH_CONTENT 里读到 ${fromEnv.providers.length} 个 provider 凭据（${fromEnv.providers.join("、")}）。Kilo 没有机器可读的 auth status，真正可用性以一次真实执行的结果为准。`
    };
  }
  const fromFile = readKiloAuthProviders(facts.authText ?? "");
  if (fromFile.providers.length > 0) {
    return {
      required: true,
      loggedIn: true,
      source: "auth-file",
      providers: fromFile.providers,
      detail: `${authPath} 里有 ${fromFile.providers.length} 个 provider 凭据（${fromFile.providers.join("、")}）。Kilo 账号（余额 / Kilo Pass）不写在这个文件里，需要另用 \`kilo auth login\` 确认。`
    };
  }
  if ((facts.authText ?? "").trim() !== "") {
    return {
      required: true,
      loggedIn: false,
      source: "auth-file",
      providers: [],
      detail: `${authPath} 存在但没有读到非空的 provider 凭据：先运行 \`kilo auth login\` 选择 provider 登录（OAuth 或 API key），或配置 Kilo 账号使用 Kilo credits。`
    };
  }
  return {
    required: true,
    loggedIn: false,
    source: "none",
    providers: [],
    detail: cli.detected
      ? "未读到 provider 凭据：先运行 `kilo auth login` 交互登录，或让 Kilo 账号使用 Kilo credits。"
      : "未检测到 Kilo Code CLI，无法判断凭据状态。"
  };
}

function buildWarnings(input: Readonly<{
  cli: KiloCliFacts;
  extension: KiloExtensionFacts;
  auth: KiloAuthFacts;
  platform: NodeJS.Platform;
}>): string[] {
  const warnings = [...KILO_ALWAYS_ON_WARNINGS];
  const { cli, extension, auth, platform } = input;
  if (!cli.detected) {
    warnings.unshift(
      extension.detected
        ? "只检测到 Kilo Code 编辑器扩展，没有 `kilo` CLI：本端只有 CLI 这一条可编程投递路径，扩展本身只能打开查看。请执行 `npm install -g @kilocode/cli`。"
        : "未检测到 Kilo Code CLI（`kilo` / `kilocode`），也未检测到编辑器扩展：目前没有可编程投递入口，请先执行 `npm install -g @kilocode/cli`。"
    );
  }
  if (cli.detected && !auth.loggedIn) {
    warnings.push("已检测到 Kilo Code CLI，但未确认凭据：投递会在 provider 认证步骤失败。先运行 `kilo auth login`。");
  }
  if (extension.detected) {
    warnings.push(
      "Kilo Code 扩展与 CLI 共用同一套存储（扩展内部也运行 `kilo serve`，并显式统一到 `kilo.db`）。因此投递的会话能在 IDE 历史里看到，但消息不会实时出现在已打开的 IDE 聊天面板，也不会占用 IDE 那个 live server。"
    );
  }
  if (platform === "win32") {
    warnings.push("Windows 上 `npm install -g @kilocode/cli` 装的是 `kilo.cmd` 包装脚本，真正的原生二进制在 `@kilocode/cli-windows-<arch>` 里；本端优先使用原生二进制，其次才用 cmd 包装。");
  }
  warnings.push("本适配器尚未在本机完成真实端到端烟测（本机没有 `kilo` 可执行文件、没有凭据、也没有 Kilo Code 扩展）：扫描、会话续接与投递都按官方 CLI 合同实现并有单测，能力等级保持 experimental。");
  return warnings;
}

/**
 * Pure composition of already-collected facts, so every install/auth/capability
 * branch can be asserted without touching the machine that runs the tests.
 */
export function buildKiloEnvironment(facts: KiloDiscoveryFacts): KiloEnvironment {
  const platform = facts.platform ?? process.platform;
  const homedir = facts.homedir ?? os.homedir();
  const env = facts.env ?? {};
  const dataDir = resolveKiloDataDir(env, homedir, facts.routeDataDir);
  const db = resolveKiloDbPath(env, dataDir);
  const cli = buildCliFacts(facts);
  const extension = buildExtensionFacts(facts, platform);
  const authPath = path.join(dataDir, "auth.json");
  const auth = buildAuthFacts(facts, cli, authPath);
  const dataDirSource: KiloDataFacts["dataDirSource"] = facts.routeDataDir?.trim()
    ? "route"
    : env.XDG_DATA_HOME?.trim()
      ? "env"
      : "default";

  const data: KiloDataFacts = {
    dataDir,
    configDir: resolveKiloConfigDir(env, homedir),
    cacheDir: resolveKiloCacheDir(env, homedir),
    logDir: path.join(dataDir, "log"),
    dbPath: db.dbPath,
    authPath,
    dataDirSource,
    dbPathSource: db.source,
    dbPathChannelSensitive: db.channelSensitive && !env.KILO_DISABLE_CHANNEL_DB?.trim()
  };

  const capabilities: KiloDeliveryCapabilities = {
    canDeliver: cli.detected,
    // A missing credential is reported by the CLI itself, so an inferred login state
    // never blocks a delivery that could still succeed through another provider.
    ready: cli.detected,
    canListSessions: cli.detected,
    canCreateSession: cli.detected,
    canResumeSession: cli.detected,
    canOpenIde: extension.detected,
    extensionSharesStoreWithCli: true,
    requiresAutoApproveForHeadless: true,
    runtimeMaturity: cli.detected ? "experimental" : "stub"
  };

  const blocker: KiloFailure | null = cli.detected
    ? null
    : {
        kind: "not-installed",
        message: `未检测到 Kilo Code CLI（\`${KILO_CLI_COMMAND}\`）。先执行 \`${KILO_INSTALL_COMMAND}\`，再重新扫描。`
      };

  return {
    platform,
    cli,
    extension,
    data,
    auth,
    capabilities,
    warnings: buildWarnings({ cli, extension, auth, platform }),
    blocker
  };
}

async function probePathBin(command: string): Promise<string> {
  const execFileAsync = promisify(execFile);
  const which = process.platform === "win32" ? "where.exe" : "which";
  try {
    const { stdout } = await execFileAsync(which, [command], {
      timeout: getTimeoutMs("agent.kiloCode.detectPathBin", 2500),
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
  const argv = usesCommandShim ? ["/d", "/s", "/c", `"${bin}" --version`] : ["--version"];
  try {
    const { stdout, stderr } = await execFileAsync(executable, argv, {
      timeout: getTimeoutMs("agent.kiloCode.version", 5000),
      windowsHide: true,
      ...(usesCommandShim ? { windowsVerbatimArguments: true } : {})
    });
    const text = `${String(stdout)}\n${String(stderr)}`.trim();
    const match = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(text);
    return match ? match[1] : "";
  } catch {
    return "";
  }
}

function extensionDirectories(homedir: string): string[] {
  const found: string[] = [];
  for (const editorHome of KILO_EDITOR_HOME_DIRS) {
    const extensionsRoot = path.join(homedir, editorHome, "extensions");
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(extensionsRoot, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!entry.name.toLowerCase().startsWith(`${KILO_EXTENSION_ID}-`)) continue;
      found.push(path.join(extensionsRoot, entry.name));
    }
  }
  return found;
}

function editorStorageRoots(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
  homedir: string
): string[] {
  const roots: string[] = [];
  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    if (appData) for (const name of KILO_EDITOR_DATA_DIRS) roots.push(path.join(appData, name, "User", "globalStorage", KILO_EXTENSION_ID));
    return roots;
  }
  if (platform === "darwin") {
    for (const name of KILO_EDITOR_DATA_DIRS) {
      roots.push(path.join(homedir, "Library", "Application Support", name, "User", "globalStorage", KILO_EXTENSION_ID));
    }
    return roots;
  }
  for (const name of KILO_EDITOR_DATA_DIRS) {
    roots.push(path.join(homedir, ".config", name, "User", "globalStorage", KILO_EXTENSION_ID));
  }
  return roots;
}

/** Reads real facts from this machine; never installs, logs in, or executes a prompt. */
export async function discoverKiloEnvironment(
  options: Readonly<{ routeBin?: string; routeDataDir?: string }> = {}
): Promise<KiloEnvironment> {
  const platform = process.platform;
  const env = process.env;
  const homedir = os.homedir();
  const pathBin = await probePathBin(KILO_CLI_COMMAND);
  const aliasPathBin = await probePathBin(KILO_CLI_ALIAS);
  const npmGlobalBin = npmGlobalBinCandidates(env, platform, homedir).find(exists) ?? "";
  const routeBin = options.routeBin?.trim() ?? "";
  const envBin = env.KILO_BIN?.trim() ?? "";
  const preferredBin = routeBin || envBin || npmGlobalBin || pathBin || aliasPathBin || "";
  const cliVersion = await probeCliVersion(preferredBin);

  const extensionDirs = extensionDirectories(homedir);
  const storageDirs: string[] = [];
  const editors: string[] = [];
  for (const root of editorStorageRoots(env, platform, homedir)) {
    if (!exists(root)) continue;
    editors.push(root);
    storageDirs.push(root);
  }

  const routeDataDir = options.routeDataDir?.trim() ?? "";
  const dataDir = resolveKiloDataDir(env, homedir, routeDataDir);
  const authText = readText(path.join(dataDir, "auth.json"));
  const authEnvText = env.KILO_AUTH_CONTENT?.trim() ?? "";

  return buildKiloEnvironment({
    platform,
    homedir,
    env,
    ...(routeBin ? { routeBin } : {}),
    ...(routeDataDir ? { routeDataDir } : {}),
    pathBin,
    aliasPathBin,
    npmGlobalBin,
    cliVersion,
    extensionDirs,
    storageDirs,
    editors,
    authText,
    authEnvText
  });
}

/** The documented commands, offered as copyable text rather than executed. */
export function kiloManualCommands(): Record<string, string> {
  return {
    install: KILO_INSTALL_COMMAND,
    auth: "kilo auth login",
    authList: "kilo auth list",
    models: "kilo models",
    sessions: 'kilo session list --format json --all -n 20',
    dbPath: "kilo db path",
    version: "kilo --version",
    oneShot: 'kilo run --format json --auto "…" < prompt.txt',
    resume: "kilo run --format json --auto --session <session-id> < prompt.txt",
    serve: "kilo serve --port 0",
    export: "kilo export <session-id> --sanitize"
  };
}

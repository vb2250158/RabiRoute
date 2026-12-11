import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";

/**
 * TraeCode CLI facts this adapter treats as the single programmable owner.
 *
 * Sources of record (checked 2026-12-09):
 * - https://docs.trae.cn/cli_command-line-parameters (subcommands, exec options)
 * - https://docs.trae.cn/cli_agent-client-protocol (native session owner)
 * - https://docs.trae.cn/cli_get-started-with-trae-cli-2 (install, login)
 * - https://docs.trae.cn/cli_environment-variables (TRAE_HOME, PAT)
 * - https://docs.trae.cn/cli_config-file (~/.trae/traecli.toml)
 * - https://trae.cn/trae-cli/install_v2.ps1 (install dir, launcher, PATH, current_version)
 *
 * The Trae IDE has no documented headless or session-injection entry point, so it
 * stays a view entry. `traecli resume`/`fork` are interactive TUI commands and are
 * deliberately never used as a delivery path.
 */
export const TRAE_CLI_COMMAND = "traecli";
export const TRAE_CLI_NATIVE_EXE = "traex.exe";
export const TRAE_CLI_LAUNCHER = "traecli.cmd";
export const TRAE_INSTALL_DOC_URL = "https://docs.trae.cn/cli_get-started-with-trae-cli-2";
export const TRAE_DOWNLOAD_PAGE_URL = "https://www.trae.ai/download";
export const TRAE_CLI_INSTALL_COMMAND = 'irm https://trae.cn/trae-cli/install_v2.ps1 | iex';

/** Route field wins, then the installer-owned native executable, then PATH. */
export function traeBinary(env: Readonly<Record<string, string | undefined>> = process.env, platform: NodeJS.Platform = process.platform): string {
  const configured = env.TRAE_CLI_BIN?.trim();
  if (configured) return configured;
  const installDir = env.TRAECLI_INSTALL_DIR?.trim() || (platform === "win32" && env.LOCALAPPDATA?.trim()
    ? path.join(env.LOCALAPPDATA.trim(), "Programs", "TraeCLI", "bin")
    : "");
  if (installDir) {
    const nativeExe = path.join(installDir, TRAE_CLI_NATIVE_EXE);
    if (fs.existsSync(nativeExe)) return nativeExe;
    const launcher = path.join(installDir, TRAE_CLI_LAUNCHER);
    if (fs.existsSync(launcher)) return launcher;
  }
  return TRAE_CLI_COMMAND;
}
export const TRAE_IDE_EXECUTABLES = ["TRAE.exe", "Trae.exe", "TRAE CN.exe", "TRAE SOLO.exe", "TRAE Work.exe", "TraeWork.exe"] as const;
/** Installer/registry product folders observed for the TRAE desktop family. */
export const TRAE_IDE_PRODUCT_DIRS = ["Trae", "TRAE", "Trae CN", "TRAE CN", "TRAE SOLO", "TraeWork", "TRAE Work"] as const;
/**
 * Trae IDE is a view entry only: it has no documented headless or session-injection
 * interface, so no prompt is ever handed to the IDE from this adapter.
 */
export const TRAE_IDE_APP_FOLDER_IDS = ["Trae", "Trae CN", "TRAE SOLO", "TRAE SOLO CN", "TraeWork", "TraeWork CN"] as const;

export type TraeRuntimeMaturity = "experimental" | "stub";

export type TraeCliFacts = Readonly<{
  detected: boolean;
  bin: string;
  binSource: "route" | "env" | "install-dir" | "path" | "none";
  installDir: string;
  launcherPath: string;
  nativeExePath: string;
  version: string;
  versionSource: "state-file" | "command" | "none";
}>;

export type TraeAuthFacts = Readonly<{
  required: true;
  loggedIn: boolean;
  source: "login-status" | "pat-env" | "none";
  detail: string;
}>;

export type TraeIdeFacts = Readonly<{
  detected: boolean;
  executables: readonly string[];
  userDataDirs: readonly string[];
}>;

export type TraeDeliveryCapabilities = Readonly<{
  /** The Route delivery path is a `traecli exec` child process. */
  canDeliver: boolean;
  /** Delivery needs a usable login; false keeps the Route in an actionable auth state. */
  ready: boolean;
  /** Route `exec` has no documented `--resume`; Agent Sessions uses native ACP. */
  canListSessions: false;
  canCreateSession: false;
  canResumeSession: false;
  canOpenIde: boolean;
  ideIsViewEntryOnly: true;
  runtimeMaturity: TraeRuntimeMaturity;
}>;

export type TraeEnvironment = Readonly<{
  platform: NodeJS.Platform;
  traeHome: string;
  cliHome: string;
  stateDir: string;
  configPath: string;
  configExists: boolean;
  cli: TraeCliFacts;
  auth: TraeAuthFacts;
  ide: TraeIdeFacts;
  capabilities: TraeDeliveryCapabilities;
  projectPaths: readonly string[];
  warnings: readonly string[];
}>;

export type TraeDiscoveryFacts = Readonly<{
  platform?: NodeJS.Platform;
  homedir?: string;
  env?: Readonly<Record<string, string | undefined>>;
  cwd?: string;
  stateRoot?: string;
  routeCwdOptions?: readonly string[];
  routeBin?: string;
  pathBin?: string;
  launcherExists?: boolean;
  nativeExeExists?: boolean;
  stateVersion?: string;
  cliVersion?: string;
  loginStatusProbe?: Readonly<{ checked: boolean; loggedIn: boolean; output: string }>;
  configText?: string;
  ideExecutables?: readonly string[];
  ideUserDataDirs?: readonly string[];
}>;

const TRAE_CLI_ALWAYS_ON_WARNINGS: readonly string[] = [
  "Route 通过 `traecli exec` 执行独立任务。Agent 会话通过 `traecli acp serve` 访问原会话，能力由本机 ACP 握手确认。",
  "Trae IDE 和交互式 `traecli resume` / `fork` 用于手动操作。",
  "非交互执行无法回答审批请求；需要时先在 `~/.trae/traecli.toml` 设置 `approval_policy` / `default_permissions`，或用 Route 的额外参数显式传入。",
  "本适配器尚未在本机完成真实端到端烟测（本机未安装 TraeCode CLI，也没有可用账号），能力等级保持 experimental。",
  "按官方文档，TRAE CLI 2.0 仅 TRAE 企业版旗舰版套餐可用；未开通时 `traecli exec` 会在登录或权益校验处失败。",
  "开源项目 trae-agent（命令 `trae-cli`）是另一个独立产品，需要自备模型 API key；本适配器不把它当作回退路径。"
];

export function resolveTraeHome(env: Readonly<Record<string, string | undefined>>, homedir = os.homedir()): string {
  const configured = env.TRAE_HOME?.trim() || env.TRAEX_HOME?.trim();
  if (configured) return path.resolve(configured);
  return path.join(homedir, ".trae");
}

/** Installer-owned layout: `<LOCALAPPDATA>\Programs\TraeCLI\bin` plus a `TRAECLI_INSTALL_DIR` override. */
function resolveInstallDir(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform): string {
  const configured = env.TRAECLI_INSTALL_DIR?.trim();
  if (configured) return path.resolve(configured);
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) return path.join(localAppData, "Programs", "TraeCLI", "bin");
    return "";
  }
  return path.join(os.homedir(), ".local", "bin");
}

function resolveStateDir(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform, cliHome: string): string {
  const configured = env.TRAECLI_STATE_DIR?.trim();
  if (configured) return path.resolve(configured);
  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) return path.join(localAppData, "TraeCLI");
    return cliHome;
  }
  return path.join(cliHome, "state");
}

/** Project trusts and route workspaces are the only project surface this adapter can name. */
export function traeProjectPathsFromConfig(configText: string): string[] {
  const found: string[] = [];
  const pattern = /^\s*\[\s*projects\s*\.\s*"((?:[^"\\]|\\.)*)"\s*\]\s*$/gm;
  for (const match of configText.matchAll(pattern)) {
    const decoded = match[1].replace(/\\(["\\])/g, "$1").trim();
    if (decoded) found.push(decoded);
  }
  return found;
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

function buildCliFacts(facts: TraeDiscoveryFacts, platform: NodeJS.Platform, installDir: string): TraeCliFacts {
  const env = facts.env ?? {};
  const routeBin = facts.routeBin?.trim() ?? "";
  const envBin = env.TRAE_CLI_BIN?.trim() || env.TRAECLI_BIN?.trim() || "";
  const pathBin = facts.pathBin?.trim() ?? "";
  const nativeExePath = installDir ? path.join(installDir, TRAE_CLI_NATIVE_EXE) : "";
  const launcherPath = installDir ? path.join(installDir, TRAE_CLI_LAUNCHER) : "";

  let bin = "";
  let binSource: TraeCliFacts["binSource"] = "none";
  if (routeBin) {
    bin = routeBin;
    binSource = "route";
  } else if (envBin) {
    bin = envBin;
    binSource = "env";
  } else if (facts.nativeExeExists && nativeExePath) {
    // The native executable bypasses cmd.exe quoting; the wrapper only forwards argv.
    bin = nativeExePath;
    binSource = "install-dir";
  } else if (facts.launcherExists && launcherPath) {
    bin = launcherPath;
    binSource = "install-dir";
  } else if (pathBin) {
    bin = pathBin;
    binSource = "path";
  }

  const stateVersion = facts.stateVersion?.trim() ?? "";
  const cliVersion = facts.cliVersion?.trim() ?? "";
  return {
    detected: bin !== "",
    bin,
    binSource,
    installDir,
    launcherPath,
    nativeExePath,
    version: stateVersion || cliVersion,
    versionSource: stateVersion ? "state-file" : cliVersion ? "command" : "none"
  };
}

function buildAuthFacts(facts: TraeDiscoveryFacts, cli: TraeCliFacts): TraeAuthFacts {
  const env = facts.env ?? {};
  const tokenPresent = Boolean(env.TRAECLI_PERSONAL_ACCESS_TOKEN?.trim());
  const probe = facts.loginStatusProbe;
  if (probe?.checked && probe.loggedIn) {
    return {
      required: true,
      loggedIn: true,
      source: "login-status",
      detail: "已通过 `traecli login status` 读到登录状态。"
    };
  }
  if (probe?.checked) {
    return {
      required: true,
      loggedIn: false,
      source: "login-status",
      detail: `\`traecli login status\` 报告未登录：${probe.output.trim() || "无输出"}`
    };
  }
  if (tokenPresent) {
    return {
      required: true,
      loggedIn: false,
      source: "pat-env",
      detail: "检测到 TRAECLI_PERSONAL_ACCESS_TOKEN，但未读到登录状态；请用 `traecli login status` 或一次真实执行确认。"
    };
  }
  return {
    required: true,
    loggedIn: false,
    source: "none",
    detail: cli.detected
      ? "未读到登录状态：先运行 `traecli login`，或设置 TRAECLI_PERSONAL_ACCESS_TOKEN 后运行 `traecli login --with-trae-pat`。"
      : "未检测到 TraeCode CLI，无法判断登录状态。"
  };
}

function buildIdeFacts(facts: TraeDiscoveryFacts): TraeIdeFacts {
  const executables = uniqueComparablePaths(facts.ideExecutables ?? [], facts.platform ?? process.platform);
  const userDataDirs = uniqueComparablePaths(facts.ideUserDataDirs ?? [], facts.platform ?? process.platform);
  return { detected: executables.length > 0 || userDataDirs.length > 0, executables, userDataDirs };
}

function buildWarnings(input: Readonly<{
  cli: TraeCliFacts;
  auth: TraeAuthFacts;
  ide: TraeIdeFacts;
  configExists: boolean;
  platform: NodeJS.Platform;
}>): string[] {
  const warnings = [...TRAE_CLI_ALWAYS_ON_WARNINGS];
  const { cli, auth, ide, configExists, platform } = input;
  if (!cli.detected) {
    warnings.unshift(
      ide.detected
        ? "只检测到 Trae IDE，没有 TraeCode CLI：本端目前只能打开 IDE 人工接力，没有可编程投递入口。"
        : "未检测到 TraeCode CLI（traecli），也没有检测到 Trae IDE：目前没有可编程投递入口，请先安装，或改用其它 Agent 端。"
    );
  } else if (!auth.loggedIn) {
    warnings.unshift("已检测到 TraeCode CLI，但未确认登录；投递会在 CLI 的登录/权益校验处失败。");
  }
  if (cli.detected && cli.versionSource === "none") {
    warnings.push("未能读取 TraeCode CLI 版本（当前版本文件与 `-V` 都不可用）；升级或换安装目录后需要重新扫描。");
  }
  if (!configExists && cli.detected) {
    warnings.push("未发现 `~/.trae/traecli.toml`：语法、默认权限与模型都用 CLI 内置默认值。");
  }
  if (platform === "win32") {
    warnings.push("官方建议 Windows 用户优先使用 WSL2；原生版本的首次启动需要在界面上完成沙箱初始化。");
  }
  if (ide.detected) {
    warnings.push("Trae IDE 只作为查看入口：它没有文档化的 headless/会话注入接口，任何“已注入 IDE 会话”的说法都不成立。");
  }
  return warnings;
}

/**
 * Pure composition of already-collected facts. Every scan decision (install, auth,
 * capability flags, warnings) is derived here so the four environment paths can be
 * tested without touching this machine.
 */
export function buildTraeEnvironment(facts: TraeDiscoveryFacts): TraeEnvironment {
  const platform = facts.platform ?? process.platform;
  const homedir = facts.homedir ?? os.homedir();
  const env = facts.env ?? {};
  const stateRoot = path.resolve(facts.stateRoot?.trim() || facts.cwd?.trim() || process.cwd());
  const traeHome = resolveTraeHome(env, homedir);
  const cliHome = env.TRAECLI_HOME?.trim() ? path.resolve(env.TRAECLI_HOME.trim()) : path.join(traeHome, "cli");
  const installDir = resolveInstallDir(env, platform);
  const stateDir = resolveStateDir(env, platform, cliHome);
  const configPath = path.join(traeHome, "traecli.toml");
  const configText = facts.configText ?? "";
  const cli = buildCliFacts(facts, platform, installDir);
  const auth = buildAuthFacts(facts, cli);
  const ide = buildIdeFacts(facts);
  const configExists = configText.trim() !== "";
  const projectPaths = uniqueComparablePaths(
    [...traeProjectPathsFromConfig(configText), ...(facts.routeCwdOptions ?? []), ...(cli.detected ? [stateRoot] : [])],
    platform
  ).filter(candidate => candidate !== "");
  return {
    platform,
    traeHome,
    cliHome,
    stateDir,
    configPath,
    configExists,
    cli,
    auth,
    ide,
    capabilities: {
      canDeliver: cli.detected,
      ready: cli.detected && auth.loggedIn,
      canListSessions: false,
      canCreateSession: false,
      canResumeSession: false,
      canOpenIde: ide.detected,
      ideIsViewEntryOnly: true,
      runtimeMaturity: cli.detected ? "experimental" : "stub"
    },
    projectPaths,
    warnings: buildWarnings({ cli, auth, ide, configExists, platform })
  };
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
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

function readVersionFile(stateDir: string): string {
  const fromState = readText(path.join(stateDir, "current_version")).trim();
  if (fromState) return fromState;
  return readText(path.join(stateDir, "auto-update-version")).trim();
}

async function probePathBin(command: string): Promise<string> {
  const execFileAsync = promisify(execFile);
  const which = process.platform === "win32" ? "where.exe" : "which";
  try {
    const { stdout } = await execFileAsync(which, [command], {
      timeout: getTimeoutMs("agent.trae.detectPathBin", 2500),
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

async function runTraeCli(bin: string, args: readonly string[], timeoutKey: string, fallbackMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const execFileAsync = promisify(execFile);
  const executable = /\.(cmd|bat)$/i.test(bin) && process.platform === "win32" ? process.env.ComSpec || "cmd.exe" : bin;
  // cmd strips one outer quote pair under /s, so the whole command line is wrapped once
  // and each part is quoted; message content never takes this path.
  const commandLine = [bin, ...args].map(part => `"${part.replace(/"/g, '""')}"`).join(" ");
  const argv = executable === bin ? [...args] : ["/d", "/s", "/c", `"${commandLine}"`];
  try {
    const { stdout, stderr } = await execFileAsync(executable, argv, {
      timeout: getTimeoutMs(timeoutKey, fallbackMs),
      windowsHide: true,
      windowsVerbatimArguments: executable !== bin
    });
    return { code: 0, stdout: String(stdout), stderr: String(stderr) };
  } catch (error) {
    const detail = error as { code?: number | string; stdout?: string; stderr?: string; message?: string };
    return {
      code: typeof detail.code === "number" ? detail.code : null,
      stdout: String(detail.stdout ?? ""),
      stderr: String(detail.stderr ?? detail.message ?? "")
    };
  }
}

const LOGGED_OUT = /(not\s+logged\s+in|logged\s+out|未登录|未登陆|no\s+(?:active\s+)?(?:session|login)|not\s+signed\s+in|unauthenticated)/i;

/** Reads real facts from this machine; never installs, logs in, or executes a prompt. */
export async function discoverTraeEnvironment(options: Readonly<{ routeCwdOptions?: readonly string[]; routeBin?: string; stateRoot?: string }> = {}): Promise<TraeEnvironment> {
  const platform = process.platform;
  const env = process.env;
  const homedir = os.homedir();
  const traeHome = resolveTraeHome(env, homedir);
  const cliHome = env.TRAECLI_HOME?.trim() ? path.resolve(env.TRAECLI_HOME.trim()) : path.join(traeHome, "cli");
  const installDir = resolveInstallDir(env, platform);
  const stateDir = resolveStateDir(env, platform, cliHome);
  const launcherPath = installDir ? path.join(installDir, TRAE_CLI_LAUNCHER) : "";
  const nativeExePath = installDir ? path.join(installDir, TRAE_CLI_NATIVE_EXE) : "";
  const pathBin = await probePathBin(TRAE_CLI_COMMAND);
  const configText = readText(path.join(traeHome, "traecli.toml"));
  const stateVersion = readVersionFile(stateDir);

  const ideExecutables: string[] = [];
  const ideUserDataDirs: string[] = [];
  const localAppData = env.LOCALAPPDATA?.trim() ?? "";
  const appData = env.APPDATA?.trim() ?? "";
  // Candidate layout only: the IDE never receives a prompt, so a false negative here
  // costs the "open IDE" shortcut and nothing else.
  for (const product of TRAE_IDE_PRODUCT_DIRS) {
    if (localAppData) {
      const installRoot = path.join(localAppData, "Programs", product);
      for (const name of TRAE_IDE_EXECUTABLES) {
        const candidate = path.join(installRoot, name);
        if (exists(candidate)) ideExecutables.push(candidate);
      }
    }
    for (const base of [appData, localAppData]) {
      if (!base) continue;
      const userData = path.join(base, product);
      if (exists(userData)) ideUserDataDirs.push(userData);
    }
  }

  const preliminaryFacts: TraeDiscoveryFacts = {
    platform,
    homedir,
    env,
    stateRoot: options.stateRoot ?? process.cwd(),
    routeCwdOptions: options.routeCwdOptions ?? [],
    routeBin: options.routeBin ?? "",
    pathBin,
    launcherExists: exists(launcherPath),
    nativeExeExists: exists(nativeExePath),
    stateVersion,
    configText,
    ideExecutables,
    ideUserDataDirs
  };
  const preliminary = buildTraeEnvironment(preliminaryFacts);
  if (!preliminary.cli.detected) {
    return preliminary;
  }

  const versionRun = preliminary.cli.versionSource === "none"
    ? await runTraeCli(preliminary.cli.bin, ["-V"], "agent.trae.version", 5000)
    : undefined;
  const loginRun = await runTraeCli(preliminary.cli.bin, ["login", "status"], "agent.trae.loginStatus", 5000);
  const loginOutput = `${loginRun.stdout}\n${loginRun.stderr}`.trim();
  // Only a zero exit without an explicit signed-out wording counts as a read login state.
  const loggedIn = loginRun.code === 0 && loginOutput !== "" && !LOGGED_OUT.test(loginOutput);

  return buildTraeEnvironment({
    ...preliminaryFacts,
    cliVersion: versionRun ? `${versionRun.stdout}\n${versionRun.stderr}`.trim() : "",
    loginStatusProbe: loginOutput === ""
      ? undefined
      : { checked: true, loggedIn, output: loginOutput }
  });
}

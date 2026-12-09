import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import {
  AIDER_CLI_COMMAND,
  AIDER_CONFIG_FILENAME,
  AIDER_DISTRIBUTION,
  AIDER_HISTORY_FILENAMES,
  AIDER_INSTALL_COMMANDS,
  AIDER_INSTALL_DOC_URL,
  AIDER_KEYS_DOC_URL,
  AIDER_OPTIONS_DOC_URL,
  AIDER_SCRIPTING_DOC_URL,
  detectAiderCredentials,
  parseAiderExtraArgs,
  parseAiderGitMode,
  parseAiderVersion,
  resolveAiderModel,
  type AiderCredentialFacts,
  type AiderGitMode,
  type AiderModelSource
} from "./aiderContract.js";

export type AiderLaunch =
  | Readonly<{ kind: "executable"; command: string }>
  | Readonly<{ kind: "python-module"; executable: string }>
  | Readonly<{ kind: "none" }>;

export type AiderBinSource =
  | "route"
  | "env"
  | "uv-tool-bin"
  | "python-scripts"
  | "user-site"
  | "path"
  | "python-module"
  | "none";

export type AiderCliFacts = Readonly<{
  detected: boolean;
  bin: string;
  binSource: AiderBinSource;
  launch: AiderLaunch;
  version: string;
  versionSource: "command" | "python-metadata" | "none";
}>;

export type AiderDeliveryCapabilities = Readonly<{
  /** The only real message path is one `aider --message-file` child process per delivery. */
  canDeliver: boolean;
  /** A resolved model plus a detected provider credential; still not a live auth proof. */
  ready: boolean;
  /** Aider has no addressable session surface at all. */
  hasSession: false;
  canListSessions: false;
  canCreateSession: false;
  canResumeSession: false;
  canListProjects: true;
  runtimeMaturity: "experimental" | "stub";
}>;

/** Pure workspace fact: what the discovery layer found in one candidate directory. */
export type AiderWorkspaceFact = Readonly<{
  dir: string;
  exists: boolean;
  gitRoot?: string;
  chatHistoryPath?: string;
  inputHistoryPath?: string;
  /** ISO timestamp of the newest aider history file in that directory. */
  updatedAt?: string;
}>;

export type AiderProjectCandidate = Readonly<{
  label: string;
  path: string;
  exists: boolean;
  updatedAt?: string;
  chatHistoryPath?: string;
  inputHistoryPath?: string;
  insideGitRepository: boolean;
  gitRoot?: string;
}>;

export type AiderEnvironment = Readonly<{
  platform: NodeJS.Platform;
  cli: AiderCliFacts;
  credentials: AiderCredentialFacts;
  model: string;
  modelSource: AiderModelSource;
  gitMode: AiderGitMode;
  extraArgs: readonly string[];
  extraArgsError?: string;
  configFiles: readonly { path: string; exists: boolean }[];
  envFiles: readonly { path: string; exists: boolean }[];
  stateRoot: string;
  downloadableCacheDir: string;
  workspaces: readonly AiderWorkspaceFact[];
  projects: readonly AiderProjectCandidate[];
  capabilities: AiderDeliveryCapabilities;
  warnings: readonly string[];
}>;

export type AiderDiscoveryFacts = Readonly<{
  platform?: NodeJS.Platform;
  homedir?: string;
  env?: Readonly<Record<string, string | undefined>>;
  stateRoot?: string;
  routeCwdOptions?: readonly string[];
  routeBin?: string;
  routeModel?: string;
  routeGitMode?: string;
  routeExtraArgs?: string;
  candidateBins?: readonly { path: string; source: Exclude<AiderBinSource, "route" | "env" | "path" | "python-module" | "none"> }[];
  pathBin?: string;
  pythonPath?: string;
  cliVersion?: string;
  pythonVersion?: string;
  confFiles?: readonly { path: string; text: string }[];
  envFiles?: readonly { path: string; text: string }[];
  workspaces?: readonly AiderWorkspaceFact[];
}>;

const AIDER_ALWAYS_ON_WARNINGS: readonly string[] = [
  "Aider 没有会话概念：`--restore-chat-history` 只是把本地 chat history 文件重放进一段新对话，没有会话 ID、不能在多个会话间选择，也不是续投。因此本端不显示会话下拉、不保存会话 ID，扫描结果里保持 sessions 为空。",
  "本端只有一条真实消息路径：每次投递启动一次 `aider --message-file`，执行完成即退出。没有后台常驻进程，也没有第二条 Runtime 或 IDE 交接。",
  "投递固定追加 `--no-check-update`：`--check-update` 默认开启，在 `--yes-always` 下可能自动 pip 升级 aider。工作目录不在 git 仓库时还会追加 `--no-git`，否则 aider 会询问是否 `git init` 并在 `--yes-always` 下真的创建 `.git`、改写 `.gitignore`。",
  "aider 没有登录态：这里只能按「环境变量 / .aider.conf.yml 的 api-key / .env」判断某个提供商的 API key 是否存在，是否真能调用必须由一次真实投递确认。",
  "本适配器尚未在本机完成真实端到端烟测（本机未安装 aider，也没有配置模型 API key），能力等级保持 experimental；未安装时运行时能力降级为 stub。"
];

function isTruthyFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isTruthyDir(dirPath: string): boolean {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function readTextFile(filePath: string): string {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

function uniquePaths(values: readonly string[], platform: NodeJS.Platform): string[] {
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

/** Aider resolves its config from the working directory, the git root and the home directory. */
export function findGitRoot(startDir: string, maxDepth = 40): string {
  if (!startDir) return "";
  let current = path.resolve(startDir);
  for (let depth = 0; depth < maxDepth; depth += 1) {
    if (isTruthyDir(path.join(current, ".git")) || isTruthyFile(path.join(current, ".git"))) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return "";
}

/**
 * Scans PATH without spawning a process: no `where.exe` startup cost and no
 * chance of a shell in the discovery path.
 */
export function findExecutableOnPath(
  names: readonly string[],
  options: Readonly<{ env?: Readonly<Record<string, string | undefined>>; platform?: NodeJS.Platform }> = {}
): string {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const configuredPath = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
  const separator = platform === "win32" ? ";" : ":";
  const extensions = platform === "win32"
    ? (env.PATHEXT?.split(";").filter(Boolean) ?? [".EXE", ".CMD", ".BAT", ".COM"]).map(item => item.startsWith(".") ? item.toLowerCase() : `.${item.toLowerCase()}`)
    : [""];
  for (const entry of configuredPath.split(separator)) {
    const directory = entry.trim().replace(/^"(.*)"$/, "$1");
    if (!directory) continue;
    for (const name of names) {
      for (const extension of extensions) {
        const candidate = path.join(directory, `${name}${extension}`);
        if (isTruthyFile(candidate)) return candidate;
      }
    }
  }
  return "";
}

/** uv's tool bin directory is also pipx's default bin directory on both platforms. */
export function resolveAiderToolBinDir(env: Readonly<Record<string, string | undefined>> = process.env, platform: NodeJS.Platform = process.platform, homedir = os.homedir()): string {
  const configured = env.UV_TOOL_BIN_DIR?.trim();
  if (configured) return path.resolve(configured);
  if (platform === "win32") {
    return path.join(homedir, ".local", "bin");
  }
  return path.join(homedir, ".local", "bin");
}

/** `aider-install` / `uv tool` / `pipx` all place a launcher in the tool bin dir. */
export function resolveAiderCandidateBins(options: Readonly<{
  env?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
  homedir?: string;
  pythonPath?: string;
}> = {}): { path: string; source: "uv-tool-bin" | "python-scripts" | "user-site" }[] {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homedir = options.homedir ?? os.homedir();
  const names = platform === "win32" ? ["aider.exe", "aider.cmd", "aider.bat", "aider"] : [AIDER_CLI_COMMAND];
  const candidates: { path: string; source: "uv-tool-bin" | "python-scripts" | "user-site" }[] = [];

  const toolBin = resolveAiderToolBinDir(env, platform, homedir);
  const pythonScripts = options.pythonPath ? path.join(path.dirname(options.pythonPath), platform === "win32" ? "Scripts" : "bin") : "";
  for (const name of names) {
    candidates.push({ path: path.join(toolBin, name), source: "uv-tool-bin" });
    if (pythonScripts) candidates.push({ path: path.join(pythonScripts, name), source: "python-scripts" });
  }

  // Plain `pip install` and `pip install --user` layouts that do not need the interpreter location.
  const appData = env.APPDATA?.trim() ?? "";
  const localAppData = env.LOCALAPPDATA?.trim() ?? "";
  if (platform === "win32") {
    for (const version of ["313", "312", "311", "310"]) {
      for (const name of ["aider.exe", "aider.cmd"]) {
        if (appData) candidates.push({ path: path.join(appData, "Python", `Python${version}`, "Scripts", name), source: "user-site" });
        if (localAppData) candidates.push({ path: path.join(localAppData, "Programs", "Python", `Python${version}`, "Scripts", name), source: "python-scripts" });
      }
    }
  }

  const seen = new Set<string>();
  const result: { path: string; source: "uv-tool-bin" | "python-scripts" | "user-site" }[] = [];
  for (const candidate of candidates) {
    const key = platform === "win32" ? candidate.path.toLowerCase() : candidate.path;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(candidate);
  }
  return result;
}

async function runShortProbe(executable: string, args: readonly string[], timeoutKey: string, fallbackMs: number): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  const execFileAsync = promisify(execFile);
  try {
    const { stdout, stderr } = await execFileAsync(executable, [...args], {
      timeout: getTimeoutMs(timeoutKey, fallbackMs),
      windowsHide: true
    });
    return { ok: true, stdout: String(stdout), stderr: String(stderr) };
  } catch (error) {
    const detail = error as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, stdout: String(detail.stdout ?? ""), stderr: String(detail.stderr ?? detail.message ?? "") };
  }
}

function buildCliFacts(facts: AiderDiscoveryFacts, platform: NodeJS.Platform, toolBin: string): AiderCliFacts {
  const env = facts.env ?? {};
  const routeBin = facts.routeBin?.trim() ?? "";
  const envBin = env.AIDER_CLI_BIN?.trim() ?? "";
  const pathBin = facts.pathBin?.trim() ?? "";
  const candidateBins = facts.candidateBins ?? [];
  const pythonPath = facts.pythonPath?.trim() ?? "";
  const cliVersion = facts.cliVersion?.trim() ?? "";
  const pythonVersion = facts.pythonVersion?.trim() ?? "";

  const fromCandidates = (source: "uv-tool-bin" | "python-scripts" | "user-site"): string =>
    candidateBins.find(candidate => candidate.source === source && isTruthyFile(candidate.path))?.path ?? "";
  const toolBinName = platform === "win32" ? ["aider.exe", "aider.cmd", "aider.bat"] : [AIDER_CLI_COMMAND];
  const toolBinBin = fromCandidates("uv-tool-bin") || toolBinName.map(name => path.join(toolBin, name)).find(isTruthyFile) || "";

  const executable = routeBin
    ? { command: routeBin, source: "route" as const }
    : envBin
      ? { command: envBin, source: "env" as const }
      : toolBinBin
        ? { command: toolBinBin, source: "uv-tool-bin" as const }
        : fromCandidates("python-scripts")
          ? { command: fromCandidates("python-scripts"), source: "python-scripts" as const }
          : fromCandidates("user-site")
            ? { command: fromCandidates("user-site"), source: "user-site" as const }
            : pathBin
              ? { command: pathBin, source: "path" as const }
              : undefined;

  if (executable) {
    return {
      detected: true,
      bin: executable.command,
      binSource: executable.source,
      launch: { kind: "executable", command: executable.command },
      version: cliVersion,
      versionSource: cliVersion ? "command" : "none"
    };
  }

  if (pythonPath && pythonVersion) {
    return {
      detected: true,
      bin: `${pythonPath} -m aider`,
      binSource: "python-module",
      launch: { kind: "python-module", executable: pythonPath },
      version: pythonVersion,
      versionSource: "python-metadata"
    };
  }

  return { detected: false, bin: "", binSource: "none", launch: { kind: "none" }, version: "", versionSource: "none" };
}

function projectFromFact(fact: AiderWorkspaceFact): AiderProjectCandidate {
  const insideGitRepository = Boolean(fact.gitRoot);
  return {
    label: path.basename(fact.dir) || fact.dir,
    path: fact.dir,
    exists: fact.exists,
    ...(fact.updatedAt ? { updatedAt: fact.updatedAt } : {}),
    ...(fact.chatHistoryPath ? { chatHistoryPath: fact.chatHistoryPath } : {}),
    ...(fact.inputHistoryPath ? { inputHistoryPath: fact.inputHistoryPath } : {}),
    insideGitRepository,
    ...(fact.gitRoot ? { gitRoot: fact.gitRoot } : {})
  };
}

/**
 * Projects come from real evidence only: a directory that already contains
 * `.aider.chat.history.md` or `.aider.input.history` was used by aider before.
 * Directories without history stay selectable but are marked as unused.
 */
export function buildAiderProjects(workspaces: readonly AiderWorkspaceFact[]): AiderProjectCandidate[] {
  const projects = workspaces.map(projectFromFact);
  const used = projects
    .filter(project => project.chatHistoryPath || project.inputHistoryPath)
    .sort((a, b) => (Date.parse(b.updatedAt ?? "") || 0) - (Date.parse(a.updatedAt ?? "") || 0));
  const unused = projects.filter(project => !project.chatHistoryPath && !project.inputHistoryPath);
  return [...used, ...unused];
}

function buildWarnings(input: Readonly<{
  cli: AiderCliFacts;
  credentials: AiderCredentialFacts;
  projects: readonly AiderProjectCandidate[];
  configFiles: readonly { path: string; exists: boolean }[];
  pythonPath: string;
}>): string[] {
  const warnings = [...AIDER_ALWAYS_ON_WARNINGS];
  const { cli, credentials, projects, configFiles, pythonPath } = input;
  if (!cli.detected) {
    warnings.unshift(
      pythonPath
        ? `未发现 ${AIDER_CLI_COMMAND} 可执行入口，${path.basename(pythonPath)} 里也没有 aider-chat 模块。执行 ${AIDER_INSTALL_COMMANDS.recommended} 后再运行 ${AIDER_INSTALL_COMMANDS.recommendedStep2}，然后重启 RabiRoute 重新扫描。`
        : `未发现 ${AIDER_CLI_COMMAND} 可执行入口，也没有可用的 python。按 ${AIDER_INSTALL_DOC_URL} 安装（推荐 ${AIDER_INSTALL_COMMANDS.recommended} 后运行 ${AIDER_INSTALL_COMMANDS.recommendedStep2}），或在 Route 里填写 aider 的完整路径。`
    );
  } else if (!credentials.configured) {
    warnings.unshift(`${credentials.message} 参考 ${AIDER_KEYS_DOC_URL}；模型与 key 也可以写在 .aider.conf.yml 里。`);
  }
  if (cli.detected && cli.versionSource === "none") {
    warnings.push("已找到 aider 入口，但 `aider --version` 没有返回可用版本号；升级或换安装方式后需要重新扫描。");
  }
  if (cli.detected && !configFiles.some(file => file.exists)) {
    warnings.push(`未发现 ${AIDER_CONFIG_FILENAME}（已检查工作目录、git 根与用户目录）：模型、api-key 与历史文件位置都用 aider 的默认值。`);
  }
  if (cli.detected && projects.every(project => !project.chatHistoryPath)) {
    warnings.push("尚未在这些目录发现 .aider.chat.history.md：aider 执行过之后才会写出历史文件，本端据此聚合项目。目录在 git 仓库内时历史文件默认落在 git 根。");
  }
  return warnings;
}

/**
 * Pure composition of already-collected facts. Every scan decision (install,
 * credential presence, project aggregation, capability flags, warnings) is
 * derived here so the degraded paths can be asserted without this machine.
 */
export function buildAiderEnvironment(facts: AiderDiscoveryFacts): AiderEnvironment {
  const platform = facts.platform ?? process.platform;
  const homedir = facts.homedir ?? os.homedir();
  const env = facts.env ?? {};
  const stateRoot = path.resolve(facts.stateRoot?.trim() || process.cwd());
  const toolBin = resolveAiderToolBinDir(env, platform, homedir);
  const cli = buildCliFacts(facts, platform, toolBin);
  const confFiles = facts.confFiles ?? [];
  const envFiles = facts.envFiles ?? [];
  const confText = confFiles.map(file => file.text).join("\n");
  const envFileTexts = envFiles.map(file => file.text);

  const resolvedModel = resolveAiderModel({ routeModel: facts.routeModel, env, confText });
  let extraArgs: string[] = [];
  let extraArgsError: string | undefined;
  try {
    extraArgs = parseAiderExtraArgs(facts.routeExtraArgs);
  } catch (error) {
    extraArgsError = error instanceof Error ? error.message : String(error);
  }
  const credentials = detectAiderCredentials({
    env,
    model: resolvedModel.model,
    modelSource: resolvedModel.source,
    confText,
    envFileTexts,
    extraArgs
  });
  const workspaces = facts.workspaces ?? [];
  const projects = buildAiderProjects(workspaces);
  const feasible = cli.detected && Boolean(resolvedModel.model) && credentials.configured && !extraArgsError;

  return {
    platform,
    cli,
    credentials,
    model: resolvedModel.model,
    modelSource: resolvedModel.source,
    gitMode: parseAiderGitMode(facts.routeGitMode),
    extraArgs,
    ...(extraArgsError ? { extraArgsError } : {}),
    configFiles: confFiles.map(file => ({ path: file.path, exists: isTruthyFile(file.path) })),
    envFiles: envFiles.map(file => ({ path: file.path, exists: isTruthyFile(file.path) })),
    stateRoot,
    downloadableCacheDir: path.join(homedir, ".aider"),
    workspaces,
    projects,
    capabilities: {
      canDeliver: cli.detected,
      ready: feasible,
      hasSession: false,
      canListSessions: false,
      canCreateSession: false,
      canResumeSession: false,
      canListProjects: true,
      runtimeMaturity: cli.detected ? "experimental" : "stub"
    },
    warnings: buildWarnings({
      cli,
      credentials,
      projects,
      configFiles: confFiles.map(file => ({ path: file.path, exists: isTruthyFile(file.path) })),
      pythonPath: facts.pythonPath?.trim() ?? ""
    })
  };
}

/** Effective aider history location for a directory: git root first, then the directory itself. */
export function resolveHistoryFacts(dir: string, platform: NodeJS.Platform = process.platform): AiderWorkspaceFact {
  const exists = isTruthyDir(dir);
  const gitRoot = exists ? findGitRoot(dir) : "";
  const bases = uniquePaths([gitRoot, dir], platform);
  const pick = (filename: string): string => {
    for (const base of bases) {
      const candidate = path.join(base, filename);
      if (isTruthyFile(candidate)) return candidate;
    }
    return "";
  };
  const chatHistoryPath = pick(AIDER_HISTORY_FILENAMES.chat);
  const inputHistoryPath = pick(AIDER_HISTORY_FILENAMES.input);
  const stamps = [chatHistoryPath, inputHistoryPath]
    .filter(Boolean)
    .map(file => {
      try {
        return fs.statSync(file).mtimeMs;
      } catch {
        return 0;
      }
    })
    .filter(value => value > 0);
  const updatedAtMs = stamps.length ? Math.max(...stamps) : 0;
  return {
    dir,
    exists,
    ...(gitRoot ? { gitRoot } : {}),
    ...(chatHistoryPath ? { chatHistoryPath } : {}),
    ...(inputHistoryPath ? { inputHistoryPath } : {}),
    ...(updatedAtMs ? { updatedAt: new Date(updatedAtMs).toISOString() } : {})
  };
}

/** Bounded candidate workspace list; one directory level below the state root is enough. */
export function collectWorkspaceDirs(stateRoot: string, routeCwdOptions: readonly string[], platform: NodeJS.Platform = process.platform): string[] {
  const values: string[] = [...routeCwdOptions, stateRoot];
  try {
    for (const entry of fs.readdirSync(path.dirname(stateRoot), { withFileTypes: true })) {
      if (entry.isDirectory()) values.push(path.join(path.dirname(stateRoot), entry.name));
    }
  } catch {
    // A missing parent only removes the sibling candidates.
  }
  return uniquePaths(values, platform).filter(value => isTruthyDir(value)).slice(0, 60);
}

/** Reads real facts from this machine; never installs, logs in, or executes a prompt. */
export async function discoverAiderEnvironment(options: Readonly<{
  stateRoot?: string;
  routeCwdOptions?: readonly string[];
  routeBin?: string;
  routeModel?: string;
  routeGitMode?: string;
  routeExtraArgs?: string;
}> = {}): Promise<AiderEnvironment> {
  const platform = process.platform;
  const env = process.env;
  const homedir = os.homedir();
  const stateRoot = path.resolve(options.stateRoot?.trim() || process.cwd());
  const pathBin = findExecutableOnPath([AIDER_CLI_COMMAND], { env, platform });
  const pythonPath = findExecutableOnPath(["python", "python3"], { env, platform });
  const candidateBins = resolveAiderCandidateBins({ env, platform, homedir, pythonPath });
  const cliVersion = pathBin || candidateBins.some(candidate => isTruthyFile(candidate.path))
    ? parseAiderVersion((await runShortProbe(
      pathBin || candidateBins.find(candidate => isTruthyFile(candidate.path))?.path || AIDER_CLI_COMMAND,
      ["--version"],
      "agent.aider.version",
      5000
    )).stdout)
    : "";

  let pythonVersion = "";
  if (pythonPath && !pathBin) {
    // `aider-install` puts a launcher on PATH; without one, `python -m aider` only
    // works when this exact interpreter already has the distribution installed.
    const probe = await runShortProbe(
      pythonPath,
      ["-c", `import importlib.metadata as m; print(m.version("${AIDER_DISTRIBUTION}"))`],
      "agent.aider.pythonMetadata",
      5000
    );
    pythonVersion = probe.ok ? parseAiderVersion(probe.stdout) : "";
  }

  const workspaceDirs = collectWorkspaceDirs(stateRoot, options.routeCwdOptions ?? [], platform);
  const workspaces = workspaceDirs.map(dir => resolveHistoryFacts(dir, platform));
  const gitRoot = findGitRoot(stateRoot);
  const confPaths = uniquePaths(
    [path.join(stateRoot, AIDER_CONFIG_FILENAME), gitRoot ? path.join(gitRoot, AIDER_CONFIG_FILENAME) : "", path.join(homedir, AIDER_CONFIG_FILENAME)],
    platform
  );
  const envPaths = uniquePaths([gitRoot ? path.join(gitRoot, ".env") : "", path.join(stateRoot, ".env")], platform);

  return buildAiderEnvironment({
    platform,
    homedir,
    env,
    stateRoot,
    routeCwdOptions: options.routeCwdOptions ?? [],
    routeBin: options.routeBin ?? "",
    routeModel: options.routeModel ?? "",
    routeGitMode: options.routeGitMode ?? "",
    routeExtraArgs: options.routeExtraArgs ?? "",
    candidateBins,
    pathBin,
    pythonPath,
    cliVersion,
    pythonVersion,
    confFiles: confPaths.map(file => ({ path: file, text: readTextFile(file) })),
    envFiles: envPaths.map(file => ({ path: file, text: readTextFile(file) })),
    // The scan is read-only: reading history files never writes to the workspace.
    workspaces
  });
}

/** Install and login guidance shown by the card; nothing here is executed by RabiRoute. */
export function aiderManualCommands(): Record<string, string> {
  return { ...AIDER_INSTALL_COMMANDS };
}

export { AIDER_INSTALL_COMMANDS, AIDER_INSTALL_DOC_URL, AIDER_KEYS_DOC_URL, AIDER_OPTIONS_DOC_URL, AIDER_SCRIPTING_DOC_URL };

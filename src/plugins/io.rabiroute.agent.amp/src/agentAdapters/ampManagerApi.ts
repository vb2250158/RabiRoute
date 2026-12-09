import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import type {
  AgentManagerApiContext,
  AgentScanOptions,
  AgentScanProject,
  AgentScanResult,
  AgentScanSession
} from "@rabiroute/host-api/agentAdapters/managerTypes";
import {
  agentScanManifestFields,
  getRuntimeList,
  normalizeComparablePath,
  projectOptionsFromPaths
} from "@rabiroute/host-api/agentAdapters/managerScanShared";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import {
  AMP_ACCESS_TOKEN_PREFIX,
  AMP_DIRECT_INSTALL_COMMAND,
  AMP_DOC_URL,
  AMP_EXECUTE_DOC_URL,
  AMP_NPM_INSTALL_COMMAND,
  AMP_SETTINGS_DOC_URL,
  AMP_THREADS_DOC_URL,
  ampInstallCandidates,
  buildAmpInvocation,
  isAmpThreadId,
  parseAmpAccountList,
  parseAmpVersion,
  readAmpAuthEvidence,
  resolveAmpLaunch,
  type AmpLaunch,
  type Environment
} from "../ampContract.js";
import { readAmpLedgerEntries, sortAmpThreadEntries, type AmpThreadEntry } from "../ampThreads.js";

/**
 * Read-only scan owner for the Amp adapter.
 *
 * `installed` describes the Amp CLI only. Threads live in Amp's cloud, so this
 * adapter never claims to read a local thread store: the session list is the
 * union of this Route's own delivery ledger and thread IDs already bound on a
 * Route. Nothing here creates a thread or runs a turn.
 */
export type AmpAuthMethod = "amp-api-key" | "saved-account" | "none";

export type AmpCliProbe = Readonly<{
  installed: boolean;
  binPath: string;
  launchSource: AmpLaunch["source"];
  version: string;
  loggedIn: boolean;
  authMethod: AmpAuthMethod;
  authMessage: string;
  authDetails: string[];
  warnings: string[];
}>;

export type AmpProbeOptions = Readonly<{
  env?: Environment;
  platform?: NodeJS.Platform;
  home?: string;
  isFile?: (filePath: string) => boolean;
  run?: (command: string, args: string[], timeoutMs: number, verbatim: boolean) => Promise<{ stdout: string; stderr: string }>;
  /** Skip `amp account list` (tests and status calls that must not spawn). */
  skipAuthProbe?: boolean;
}>;

function runAmpProbeCommand(command: string, args: string[], timeoutMs: number, verbatim: boolean): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(command, args, {
      timeout: timeoutMs,
      windowsHide: true,
      ...(verbatim ? { windowsVerbatimArguments: true } : {})
    }, (error, stdout, stderr) => {
      if (error) {
        reject(Object.assign(error, { stdout: String(stdout ?? ""), stderr: String(stderr ?? "") }));
        return;
      }
      resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

function clip(value: string, maxLength = 400): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
}

/**
 * Read-only CLI probe: one `--version` and, when no access token is present,
 * one `amp account list`. Neither creates a thread, runs a turn or logs in.
 */
export async function probeAmpCli(options: AmpProbeOptions = {}): Promise<AmpCliProbe> {
  const env = options.env ?? process.env;
  const launch = resolveAmpLaunch({ env, platform: options.platform, home: options.home, isFile: options.isFile });
  const evidence = readAmpAuthEvidence({ env, platform: options.platform, home: options.home });
  const run = options.run ?? runAmpProbeCommand;
  const warnings: string[] = [];
  const authDetails: string[] = [];

  if (evidence.apiKeyPresent) {
    authDetails.push("已发现环境变量 AMP_API_KEY。");
    if (!evidence.apiKeyLooksLikeAccessToken) {
      warnings.push(`AMP_API_KEY 不是以 ${AMP_ACCESS_TOKEN_PREFIX} 开头：Amp 只接受 Settings 里创建的访问令牌，amp login 保存的短期会话令牌无法从环境变量使用。`);
    }
  }
  if (evidence.settingsFiles.length > 0) {
    authDetails.push(`已发现 Amp 用户设置：${evidence.settingsFiles.map(file => path.basename(file)).join("、")}（不包含登录凭据）。`);
  }
  if (evidence.installHomeExists) authDetails.push(`已发现直装目录：${evidence.installHome}。`);

  if (!launch.found) {
    return {
      installed: false,
      binPath: "",
      launchSource: launch.source,
      version: "",
      loggedIn: evidence.apiKeyPresent,
      authMethod: evidence.apiKeyPresent ? "amp-api-key" : "none",
      authMessage: evidence.apiKeyPresent
        ? "已设置 AMP_API_KEY，但没有找到 amp 可执行文件。"
        : "未检测到 amp 可执行文件。",
      authDetails,
      warnings
    };
  }

  const invocation = buildAmpInvocation(launch.command, ["--version"], { platform: options.platform });
  let version = "";
  try {
    const { stdout } = await run(invocation.command, invocation.args, getTimeoutMs("agent.amp.version", 8000), invocation.verbatim);
    version = parseAmpVersion(stdout);
  } catch {
    // A version read failure must not turn a detected install into "not installed".
  }

  if (evidence.apiKeyPresent) {
    return {
      installed: true,
      binPath: launch.command,
      launchSource: launch.source,
      version,
      loggedIn: true,
      authMethod: "amp-api-key",
      authMessage: "通过环境变量 AMP_API_KEY 认证。",
      authDetails,
      warnings
    };
  }

  if (options.skipAuthProbe) {
    return {
      installed: true,
      binPath: launch.command,
      launchSource: launch.source,
      version,
      loggedIn: false,
      authMethod: "none",
      authMessage: "未检查登录态（本次只读取安装信息）。",
      authDetails,
      warnings
    };
  }

  const accountInvocation = buildAmpInvocation(launch.command, ["account", "list"], { platform: options.platform });
  try {
    const { stdout, stderr } = await run(
      accountInvocation.command,
      accountInvocation.args,
      getTimeoutMs("agent.amp.accountList", 10_000),
      accountInvocation.verbatim
    );
    const reading = parseAmpAccountList(stdout);
    if (reading.hasAccounts) {
      authDetails.push(`amp account list 列出 ${reading.accountRows} 行账号记录（不读取账号本身）。`);
      warnings.push("登录态由 `amp account list` 的文本输出判定，Amp 未公布该输出的稳定机器可读格式；真实投递失败仍会按未登录单独归类。");
      return {
        installed: true,
        binPath: launch.command,
        launchSource: launch.source,
        version,
        loggedIn: true,
        authMethod: "saved-account",
        authMessage: "amp account list 报告已有保存的 CLI 账号。",
        authDetails,
        warnings
      };
    }
    authDetails.push(reading.emptyHint ?? reading.unparsedHint ?? "amp account list 没有列出账号。");
    return {
      installed: true,
      binPath: launch.command,
      launchSource: launch.source,
      version,
      loggedIn: false,
      authMethod: "none",
      authMessage: "未发现 CLI 账号：运行 `amp login`，或在运行 Rabi 的环境里设置 AMP_API_KEY。",
      authDetails,
      warnings
    };
  } catch (error) {
    const detail = error as { stdout?: string; stderr?: string; message?: string };
    authDetails.push(`amp account list 失败：${clip(detail.stderr?.trim() || detail.message || String(error))}`);
    return {
      installed: true,
      binPath: launch.command,
      launchSource: launch.source,
      version,
      loggedIn: false,
      authMethod: "none",
      authMessage: "无法确认登录态：`amp account list` 执行失败。",
      authDetails,
      warnings
    };
  }
}

function definitionField(definition: unknown, key: string): string {
  const value = (definition as Record<string, unknown> | undefined)?.[key];
  return typeof value === "string" ? value.trim() : "";
}

function routeRootOf(rootDir: string): string {
  return path.join(rootDir, "data", "route");
}

/**
 * Candidate working directories.
 *
 * Amp has no project concept in the CLI and no local thread directory, so the
 * candidates are only the locations this adapter can justify: the workspace each
 * bound Route already uses, the workspace recorded by real deliveries, and the
 * state root. Deliberately *not* the shared `collectAgentCwdOptions` helper,
 * which walks every sibling of the state root — on a busy temporary directory
 * that turns one scan into hundreds of thousands of stat calls.
 */
function ampCwdOptions(rootDir: string, runtimes: readonly { definition: unknown }[], sessions: readonly AgentScanSession[]): string[] {
  const byKey = new Map<string, string>();
  const push = (value: string | undefined): void => {
    const trimmed = value?.trim();
    if (!trimmed) return;
    const key = normalizeComparablePath(trimmed);
    if (!key || byKey.has(key)) return;
    byKey.set(key, trimmed);
  };
  for (const session of sessions) push(session.projectPath);
  for (const runtime of runtimes) push(definitionField(runtime.definition, "ampCwd"));
  push(rootDir);
  return [...byKey.values()].filter(candidate => {
    try {
      return fs.existsSync(candidate);
    } catch {
      return false;
    }
  });
}

function toScanSession(entry: AmpThreadEntry, fallbackName: string): AgentScanSession {
  return {
    id: entry.threadId,
    name: entry.name || fallbackName,
    ...(entry.workspace ? { projectPath: entry.workspace } : {}),
    updatedAt: entry.updatedAt,
    userNamed: Boolean(entry.name)
  };
}

export type AmpScanResult = AgentScanResult & {
  cliVersion?: string;
  authMethod?: AmpAuthMethod;
  authDetails?: string[];
  installCommands?: { direct: string; npm: string };
  threadUrlPrefix?: string;
  docsUrl?: string;
  threadCount?: number;
  restartManagerAfterInstall?: boolean;
};

export type AmpScanContext = AgentManagerApiContext & {
  /** Injectable probe result for tests and hosts that already probed. */
  ampProbe?: AmpCliProbe;
  ampBins?: string[];
};

export async function scanAmpAgentAdapter(
  ctx: AmpScanContext,
  _options: AgentScanOptions = {}
): Promise<{
  agents: { amp: AmpScanResult };
  cwdOptions: string[];
  ampBins: string[];
  ampSessions: AgentScanSession[];
}> {
  const runtimes = getRuntimeList(ctx);
  const probe = ctx.ampProbe ?? await probeAmpCli();
  const bins = ctx.ampBins ?? (probe.binPath ? [probe.binPath] : []);

  const boundEntries: AmpThreadEntry[] = [];
  for (const runtime of runtimes) {
    const threadId = definitionField(runtime.definition, "ampThreadId");
    if (!isAmpThreadId(threadId)) continue;
    const workspace = definitionField(runtime.definition, "ampCwd");
    boundEntries.push({
      threadId,
      ...(definitionField(runtime.definition, "ampThreadName")
        ? { name: definitionField(runtime.definition, "ampThreadName") }
        : {}),
      ...(workspace ? { workspace } : {}),
      updatedAt: "",
      deliveries: 0
    });
  }

  const ledgerEntries = readAmpLedgerEntries(routeRootOf(ctx.rootDir));
  const byId = new Map<string, AgentScanSession>();
  for (const entry of ledgerEntries) {
    const session = toScanSession(entry, `Amp ${entry.threadId.slice(0, 10)}`);
    if (!session.id) continue;
    byId.set(session.id, session);
  }
  for (const entry of boundEntries) {
    const previous = byId.get(entry.threadId);
    const session: AgentScanSession = {
      id: entry.threadId,
      name: entry.name || previous?.name || `Amp ${entry.threadId.slice(0, 10)}`,
      ...(previous?.projectPath || entry.workspace ? { projectPath: previous?.projectPath ?? entry.workspace } : {}),
      ...(previous?.updatedAt ? { updatedAt: previous.updatedAt } : {}),
      userNamed: Boolean(entry.name)
    };
    byId.set(entry.threadId, session);
  }
  const sessions = [...byId.values()].sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));

  const cwdOptions = ampCwdOptions(ctx.rootDir, runtimes, sessions);
  const projects: AgentScanProject[] = ctx.projects ?? projectOptionsFromPaths(cwdOptions);

  const warnings = [
    "本端为实验级（experimental）：本机未安装 Amp CLI，安装检测、登录判定、线程续投与失败分类尚未在真实 Amp 账号上完成端到端验证。",
    "Amp 线程是 Amp 云端的记录（https://ampcode.com/threads/T-…）；本端只把消息交给本机 amp CLI 执行，不保证在任何 Amp 桌面窗口或网页里实时可见，也不宣称本地桌面 owner 语义。"
  ];
  if (!probe.installed) {
    warnings.push(
      `未检测到 amp 可执行文件。官方直装：${AMP_DIRECT_INSTALL_COMMAND}（安装到 ~/.amp/bin）；npm 方式：${AMP_NPM_INSTALL_COMMAND}。官方文档把 Windows 指向 WSL，npm 包内的 win32-x64 二进制属未验证路径。安装后需要重启 Manager 才能重新探测。`
    );
  } else if (!probe.loggedIn) {
    warnings.push("已检测到 amp，但未确认登录态：运行 `amp login`，或在运行 Rabi 的环境里设置 AMP_API_KEY（sgamp_ 前缀的访问令牌）。");
  }
  if (probe.installed && sessions.length === 0) {
    warnings.push("尚未发现 Amp 线程：`amp threads list` 没有公布机器可读格式，本端只列出自己的投递账本和已绑定线程 ID；首次投递会用 `amp threads new` 新建线程并记录下来。");
  }
  warnings.push(...probe.warnings);

  const result: AmpScanResult = {
    ...agentScanManifestFields("amp", ctx.manifest),
    installed: probe.installed,
    installCandidates: [...ampInstallCandidates({ ...resolveAmpLaunch(), found: probe.installed, command: probe.binPath || resolveAmpLaunch().command }), ...bins.map(binPath => ({ label: path.basename(binPath), path: binPath }))],
    auth: {
      required: true,
      loggedIn: probe.loggedIn,
      loginUrl: AMP_DOC_URL,
      message: probe.authMessage
    },
    projects,
    sessions,
    warnings,
    cliVersion: probe.version,
    authMethod: probe.authMethod,
    authDetails: probe.authDetails,
    installCommands: { direct: AMP_DIRECT_INSTALL_COMMAND, npm: AMP_NPM_INSTALL_COMMAND },
    threadUrlPrefix: "https://ampcode.com/threads/",
    docsUrl: AMP_DOC_URL,
    threadCount: sessions.length,
    restartManagerAfterInstall: true,
    ...(probe.binPath ? { binPath: probe.binPath } : {})
  };

  return { agents: { amp: result }, cwdOptions, ampBins: bins, ampSessions: sessions };
}

export type AmpStatusPayload = Readonly<{
  installed: boolean;
  binPath: string;
  launchSource: string;
  version: string;
  loggedIn: boolean;
  authMethod: AmpAuthMethod;
  authMessage: string;
  authDetails: string[];
  configDir: string;
  settingsFiles: string[];
  installHome: string;
  installHomeExists: boolean;
  installCommands: { direct: string; npm: string };
  docsUrl: string;
  executeDocUrl: string;
  threadsDocUrl: string;
  settingsDocUrl: string;
  threadUrlPrefix: string;
  warnings: string[];
}>;

/** Read-only status for the settings card and the install receipt. */
export async function getAmpStatus(options: AmpProbeOptions = {}): Promise<AmpStatusPayload> {
  const env = options.env ?? process.env;
  const probe = await probeAmpCli(options);
  const evidence = readAmpAuthEvidence({ env, platform: options.platform, home: options.home });
  return {
    installed: probe.installed,
    binPath: probe.binPath,
    launchSource: probe.launchSource,
    version: probe.version,
    loggedIn: probe.loggedIn,
    authMethod: probe.authMethod,
    authMessage: probe.authMessage,
    authDetails: probe.authDetails,
    configDir: evidence.configDir,
    settingsFiles: evidence.settingsFiles,
    installHome: evidence.installHome,
    installHomeExists: evidence.installHomeExists,
    installCommands: { direct: AMP_DIRECT_INSTALL_COMMAND, npm: AMP_NPM_INSTALL_COMMAND },
    docsUrl: AMP_DOC_URL,
    executeDocUrl: AMP_EXECUTE_DOC_URL,
    threadsDocUrl: AMP_THREADS_DOC_URL,
    settingsDocUrl: AMP_SETTINGS_DOC_URL,
    threadUrlPrefix: "https://ampcode.com/threads/",
    warnings: probe.warnings
  };
}

/** Every Route's ledger threads, newest first — used by the card's session list. */
export function listAmpThreadSessions(rootDir: string): AgentScanSession[] {
  const entries = sortAmpThreadEntries(readAmpLedgerEntries(routeRootOf(rootDir)));
  return entries.map(entry => toScanSession(entry, `Amp ${entry.threadId.slice(0, 10)}`));
}

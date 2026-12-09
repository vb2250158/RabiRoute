import fs from "node:fs";
import path from "node:path";
import type {
  AgentManagerApiContext,
  AgentScanOptions,
  AgentScanProject,
  AgentScanResult,
  AgentScanSession
} from "@rabiroute/host-api/agentAdapters/managerTypes";
import {
  agentScanManifestFields,
  collectAgentCwdOptions,
  getRuntimeList,
  projectOptionsFromPaths
} from "@rabiroute/host-api/agentAdapters/managerScanShared";
import {
  KIRO_AUTH_DOCS_URL,
  KIRO_DOCS_URL,
  KIRO_DOWNLOAD_URL,
  KIRO_HEADLESS_DOCS_URL,
  KIRO_INSTALL_COMMAND_BREW,
  KIRO_INSTALL_COMMAND_POSIX,
  KIRO_INSTALL_COMMAND_WINDOWS,
  KIRO_LOGIN_COMMAND,
  KIRO_SESSION_DOCS_URL,
  KIRO_UPDATE_COMMAND,
  isKiroSessionId,
  kiroConfigHome,
  kiroConfigHomeExists,
  kiroIdeInstallation,
  parseKiroLedger,
  parseKiroSessionList,
  probeKiroCli,
  type KiroCliProbe,
  type KiroIdeProbe,
  type KiroLedgerEntry,
  type KiroSessionRecord
} from "../kiroCliDiscovery.js";
import { mergeKiroSessions, type KiroDeliveryTarget } from "../kiroDelivery.js";

/**
 * Read-only scan owner for the Kiro adapter.
 *
 * The Kiro IDE and the Kiro CLI are reported separately: they are different products with
 * different installers and windows, and this adapter only ever drives `kiro-cli`. The IDE (and
 * the shared `~/.kiro` configuration home) is surfaced so the UI can explain why "Kiro is
 * installed" does not imply "the CLI is installed".
 *
 * Session sources, in order of trust:
 * 1. session ids already bound on a route (`kiroSessionId`) — authoritative binding.
 * 2. this adapter's durable ledger (ids learned from real runs).
 * 3. `kiro-cli chat --list-sessions`, whose text layout is not published by Kiro; the parser
 *    only accepts lines that carry a full session id, and a parse with no ids is reported as
 *    "unavailable" instead of "no sessions".
 */

export type KiroScanResult = AgentScanResult & {
  installedIde?: boolean;
  idePath?: string;
  configHome?: string;
  configHomeExists?: boolean;
  cliVersion?: string;
  authKind?: string;
  apiKeyPresent?: boolean;
  installCommands?: { windows: string; posix: string; brew: string };
  loginCommand?: string;
  updateCommand?: string;
  docsUrl?: string;
  headlessDocsUrl?: string;
  sessionDocsUrl?: string;
  downloadUrl?: string;
  restartManagerAfterInstall?: boolean;
  sessionListingReliable?: boolean;
  supportsSpecMode?: boolean;
};

export type KiroScanContext = AgentManagerApiContext & {
  /** Injectable read-only probe result (tests and hosts that already probed). */
  kiroProbe?: KiroCliProbe;
  kiroBins?: string[];
  kiroIde?: KiroIdeProbe;
  kiroLedgerDirs?: string[];
  /** Injectable session listing so tests never spawn a CLI. */
  kiroListSessions?: (workspace: string) => Promise<KiroSessionRecord[]>;
  kiroListSessionsError?: string;
};

export type KiroStatusPayload = {
  installed: boolean;
  binPath: string;
  cliVersion: string;
  loggedIn: boolean;
  authMessage: string;
  authKind: string;
  apiKeyPresent: boolean;
  configHome: string;
  configHomeExists: boolean;
  ideInstalled: boolean;
  idePath: string;
  installCommands: { windows: string; posix: string; brew: string };
  loginCommand: string;
  updateCommand: string;
  docsUrl: string;
  headlessDocsUrl: string;
  sessionDocsUrl: string;
  downloadUrl: string;
  restartManagerAfterInstall: boolean;
  supportsSpecMode: boolean;
};

export type KiroScanSessionPayload = {
  target: KiroDeliveryTarget;
  candidates: KiroSessionRecord[];
};

/** Workspaces probed with `--list-sessions` during one scan: bounded so a scan stays cheap. */
const MAX_LIST_SESSION_WORKSPACES = 3;

function definitionField(definition: unknown, key: string): string {
  const value = (definition as Record<string, unknown> | undefined)?.[key];
  return typeof value === "string" ? value.trim() : "";
}

function readLedgerDirectories(rootDir: string): string[] {
  const routeRoot = path.join(rootDir, "data", "route");
  try {
    return fs.readdirSync(routeRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => path.join(routeRoot, entry.name));
  } catch {
    return [];
  }
}

function readLedgerEntries(routeDataDir: string): KiroLedgerEntry[] {
  try {
    const ledger = parseKiroLedger(JSON.parse(fs.readFileSync(path.join(routeDataDir, "kiro-cli", "sessions.json"), "utf8")));
    return Object.values(ledger.workspaces);
  } catch {
    return [];
  }
}

export async function getKiroStatus(options: {
  probe?: KiroCliProbe;
  ide?: KiroIdeProbe;
} = {}): Promise<KiroStatusPayload> {
  const probe = options.probe ?? await probeKiroCli();
  const ide = options.ide ?? kiroIdeInstallation();
  const configHome = kiroConfigHome();
  return {
    installed: probe.installed,
    binPath: probe.binPath ?? "",
    cliVersion: probe.cliVersion ?? "",
    loggedIn: probe.loggedIn,
    authMessage: probe.message ?? (probe.loggedIn ? "Kiro CLI 已登录。" : "Kiro CLI 尚未登录。"),
    authKind: probe.authKind ?? "",
    apiKeyPresent: probe.apiKeyPresent === true,
    configHome,
    configHomeExists: kiroConfigHomeExists(),
    ideInstalled: ide.installed,
    idePath: ide.path ?? "",
    installCommands: {
      windows: KIRO_INSTALL_COMMAND_WINDOWS,
      posix: KIRO_INSTALL_COMMAND_POSIX,
      brew: KIRO_INSTALL_COMMAND_BREW
    },
    loginCommand: KIRO_LOGIN_COMMAND,
    updateCommand: KIRO_UPDATE_COMMAND,
    docsUrl: KIRO_DOCS_URL,
    headlessDocsUrl: KIRO_HEADLESS_DOCS_URL,
    sessionDocsUrl: KIRO_SESSION_DOCS_URL,
    downloadUrl: KIRO_DOWNLOAD_URL,
    restartManagerAfterInstall: true,
    supportsSpecMode: true
  };
}

export async function scanKiroAgentAdapter(
  ctx: KiroScanContext,
  _options: AgentScanOptions = {}
): Promise<{
  agents: { kiro: KiroScanResult };
  cwdOptions: string[];
  kiroBins: string[];
  kiroSessions: AgentScanSession[];
}> {
  const runtimes = getRuntimeList(ctx);
  const probe = ctx.kiroProbe ?? await probeKiroCli({ bins: ctx.kiroBins });
  const ide = ctx.kiroIde ?? kiroIdeInstallation();
  const bins = ctx.kiroBins ?? (probe.binPath ? [probe.binPath] : []);

  const boundSessions: AgentScanSession[] = [];
  const boundWorkspaces: string[] = [];
  for (const runtime of runtimes) {
    const sessionId = definitionField(runtime.definition, "kiroSessionId");
    const workspace = definitionField(runtime.definition, "kiroCwd");
    if (workspace && !boundWorkspaces.includes(workspace)) boundWorkspaces.push(workspace);
    if (!isKiroSessionId(sessionId)) continue;
    boundSessions.push({
      id: sessionId,
      name: definitionField(runtime.definition, "kiroSessionName") || `Kiro ${sessionId.slice(0, 8)}`,
      ...(workspace ? { projectPath: workspace } : {}),
      userNamed: Boolean(definitionField(runtime.definition, "kiroSessionName"))
    });
  }

  const ledgerDirectories = ctx.kiroLedgerDirs ?? readLedgerDirectories(ctx.rootDir);
  const ledgerRecords: KiroSessionRecord[] = [];
  for (const routeDataDir of ledgerDirectories) {
    for (const entry of readLedgerEntries(routeDataDir)) {
      const updatedAtMs = Date.parse(entry.updatedAt);
      ledgerRecords.push({
        sessionId: entry.sessionId,
        name: entry.name || `Kiro ${entry.sessionId.slice(0, 8)}`,
        ...(entry.workspace ? { workspace: entry.workspace } : {}),
        ...(Number.isFinite(updatedAtMs) ? { updatedAt: entry.updatedAt } : {}),
        updatedAtMs: Number.isFinite(updatedAtMs) ? updatedAtMs : 0,
        userNamed: Boolean(entry.name)
      });
    }
  }

  const warnings: string[] = [
    "本端为实验级（experimental）：本机未安装 kiro-cli，安装检测、登录判定、会话复用与真实投递尚未在登录态 Kiro CLI 上完成端到端验证。"
  ];

  const listedRecords: KiroSessionRecord[] = [];
  let listSessionsReliable = false;
  let listSessionsError = ctx.kiroListSessionsError ?? "";
  if (probe.installed && ctx.kiroListSessions) {
    for (const workspace of boundWorkspaces.slice(0, MAX_LIST_SESSION_WORKSPACES)) {
      try {
        const records = await ctx.kiroListSessions(workspace);
        if (records.length) {
          listSessionsReliable = true;
          listedRecords.push(...records.map(record => ({ ...record, workspace: record.workspace ?? workspace })));
        }
      } catch (error) {
        listSessionsError = error instanceof Error ? error.message : String(error);
      }
    }
  }

  const merged = mergeKiroSessions(ledgerRecords, listedRecords);
  const sessions: AgentScanSession[] = mergeKiroSessions(
    merged,
    boundSessions.flatMap(session => session.id ? [{
      sessionId: session.id,
      name: session.name,
      ...(session.projectPath ? { workspace: session.projectPath } : {}),
      updatedAtMs: Date.parse(session.updatedAt ?? "") || 0,
      userNamed: session.userNamed === true
    }] : [])
  ).map(record => ({
    id: record.sessionId,
    name: record.name,
    ...(record.workspace ? { projectPath: record.workspace } : {}),
    ...(record.updatedAt ? { updatedAt: record.updatedAt } : {}),
    userNamed: record.userNamed
  }));

  const cwdOptions = collectAgentCwdOptions(
    ctx.rootDir,
    runtimes,
    ["kiroCwd"],
    sessions.flatMap(session => session.projectPath ? [{ cwd: session.projectPath }] : [])
  );
  const projects: AgentScanProject[] = ctx.projects ?? projectOptionsFromPaths(cwdOptions);

  if (!probe.installed) {
    warnings.push(
      `未检测到 kiro-cli。Windows（PowerShell，需 Windows 11）：${KIRO_INSTALL_COMMAND_WINDOWS}；macOS/Linux：${KIRO_INSTALL_COMMAND_POSIX}。安装后需要重启 Manager 才会重新扫描到。`
    );
  } else if (!probe.loggedIn) {
    warnings.push(
      `已安装 kiro-cli 但未检测到登录态。运行 \`${KIRO_LOGIN_COMMAND}\`（无图形环境加 --use-device-flow），或设置 KIRO_API_KEY（仅 Pro 及以上订阅）。`
    );
  }
  if (ide.installed) {
    warnings.push(
      `同时检测到 Kiro IDE（${ide.path}）。IDE 与 CLI 是两条独立的安装与登录线，本端只驱动 kiro-cli，不会复用 IDE 的会话窗口。`
    );
  }
  if (kiroConfigHomeExists() && !probe.installed) {
    warnings.push(`已存在 ${kiroConfigHome()}（Kiro 配置与会话库），但没有找到 kiro-cli 可执行文件；请补装 CLI。`);
  }
  if (listSessionsError) {
    warnings.push(`读取 kiro-cli chat --list-sessions 失败：${listSessionsError}。会话列表只显示路由绑定与 RabiRoute 账本记录。`);
  }
  if (sessions.length === 0) {
    warnings.push(
      "未发现已知 Kiro 会话：首次投递会自动创建一个新会话，并把会话 ID 记入 RabiRoute 账本。"
    );
  }
  if (probe.installed && !listSessionsReliable) {
    warnings.push(
      "本端不依赖 kiro-cli 的会话列表文本布局（Kiro 未公开该输出格式）：会话候选来自路由绑定与 RabiRoute 账本；--list-sessions 仅在能解析出完整会话 ID 时补充结果。"
    );
  }

  const result: KiroScanResult = {
    ...agentScanManifestFields("kiro", ctx.manifest),
    installed: probe.installed,
    installCandidates: [
      { label: `Windows：${KIRO_INSTALL_COMMAND_WINDOWS}`, url: "https://cli.kiro.dev/install.ps1" },
      { label: `macOS/Linux：${KIRO_INSTALL_COMMAND_POSIX}`, url: "https://cli.kiro.dev/install" },
      { label: `macOS Homebrew：${KIRO_INSTALL_COMMAND_BREW}`, url: KIRO_DOWNLOAD_URL },
      { label: "Kiro CLI 文档", url: KIRO_DOCS_URL },
      { label: "Kiro 下载页", url: KIRO_DOWNLOAD_URL },
      ...bins.map(binPath => ({ label: path.basename(binPath), path: binPath }))
    ],
    auth: {
      required: true,
      loggedIn: probe.loggedIn,
      loginUrl: KIRO_AUTH_DOCS_URL,
      message: probe.message ?? (probe.loggedIn ? "Kiro CLI 已登录。" : "Kiro CLI 尚未登录。")
    },
    projects,
    sessions,
    installedIde: ide.installed,
    idePath: ide.path ?? "",
    configHome: kiroConfigHome(),
    configHomeExists: kiroConfigHomeExists(),
    cliVersion: probe.cliVersion ?? "",
    authKind: probe.authKind ?? "",
    apiKeyPresent: probe.apiKeyPresent === true,
    installCommands: {
      windows: KIRO_INSTALL_COMMAND_WINDOWS,
      posix: KIRO_INSTALL_COMMAND_POSIX,
      brew: KIRO_INSTALL_COMMAND_BREW
    },
    loginCommand: KIRO_LOGIN_COMMAND,
    updateCommand: KIRO_UPDATE_COMMAND,
    docsUrl: KIRO_DOCS_URL,
    headlessDocsUrl: KIRO_HEADLESS_DOCS_URL,
    sessionDocsUrl: KIRO_SESSION_DOCS_URL,
    downloadUrl: KIRO_DOWNLOAD_URL,
    restartManagerAfterInstall: true,
    sessionListingReliable: listSessionsReliable,
    supportsSpecMode: true,
    warnings
  };

  return {
    agents: { kiro: result },
    cwdOptions,
    kiroBins: bins,
    kiroSessions: sessions
  };
}

/** Exported for tests: the parser the scan relies on when a real CLI is available. */
export { parseKiroSessionList };

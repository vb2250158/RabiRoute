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
  CURSOR_DOCS_URL,
  CURSOR_DOWNLOAD_URL,
  CURSOR_INSTALL_COMMAND_POSIX,
  CURSOR_INSTALL_COMMAND_WINDOWS,
  CURSOR_LOGIN_COMMAND,
  cursorDesktopInstallation,
  isCursorChatId,
  parseCursorLedger,
  probeCursorCli,
  type CursorCliProbe,
  type CursorDesktopProbe,
  type CursorLedgerEntry
} from "../cursorCliDiscovery.js";

/**
 * Read-only scan owner for the Cursor CLI adapter.
 *
 * The CLI and the Cursor desktop editor are reported separately: they have independent
 * installs, independent logins and independent session stores. `installed` therefore
 * describes the CLI only; the desktop editor is surfaced as its own field and warning.
 *
 * Session listing: `cursor-agent ls`/`resume` are interactive terminal pickers with no
 * machine-readable output, so the only honest session source is this adapter's own
 * durable chat ledger plus chat ids already bound on a route.
 */

export type CursorScanResult = AgentScanResult & {
  installedDesktop?: boolean;
  desktopPath?: string;
  cliVersion?: string;
  authKind?: string;
  installCommands?: { windows: string; posix: string };
  loginCommand?: string;
  docsUrl?: string;
  restartManagerAfterInstall?: boolean;
};

export type CursorScanContext = AgentManagerApiContext & {
  /** Injectable read-only probe result (tests and hosts that already probed). */
  cursorProbe?: CursorCliProbe;
  cursorBins?: string[];
  cursorDesktop?: CursorDesktopProbe;
  cursorLedgerDirs?: string[];
};

export type CursorStatusPayload = {
  installed: boolean;
  binPath: string;
  cliVersion: string;
  loggedIn: boolean;
  authMessage: string;
  cliConfigPath: string;
  desktopInstalled: boolean;
  desktopPath: string;
  installCommands: { windows: string; posix: string };
  loginCommand: string;
  docsUrl: string;
  downloadUrl: string;
  restartManagerAfterInstall: boolean;
};

export type CursorLedgerSnapshot = {
  routeDataDir: string;
  entries: CursorLedgerEntry[];
};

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

function readLedgerEntries(routeDataDir: string): CursorLedgerEntry[] {
  try {
    const ledger = parseCursorLedger(JSON.parse(fs.readFileSync(path.join(routeDataDir, "cursor-cli", "chats.json"), "utf8")));
    return Object.values(ledger.workspaces);
  } catch {
    return [];
  }
}

export async function getCursorStatus(options: {
  probe?: CursorCliProbe;
  desktop?: CursorDesktopProbe;
  cliConfigPath?: string;
} = {}): Promise<CursorStatusPayload> {
  const probe = options.probe ?? await probeCursorCli();
  const desktop = options.desktop ?? cursorDesktopInstallation();
  return {
    installed: probe.installed,
    binPath: probe.binPath ?? "",
    cliVersion: probe.cliVersion ?? "",
    loggedIn: probe.loggedIn,
    authMessage: probe.message ?? (probe.loggedIn ? "Cursor CLI 已登录。" : "Cursor CLI 尚未登录。"),
    cliConfigPath: options.cliConfigPath ?? desktop.cliConfigPath ?? "",
    desktopInstalled: desktop.installed,
    desktopPath: desktop.path ?? "",
    installCommands: { windows: CURSOR_INSTALL_COMMAND_WINDOWS, posix: CURSOR_INSTALL_COMMAND_POSIX },
    loginCommand: CURSOR_LOGIN_COMMAND,
    docsUrl: CURSOR_DOCS_URL,
    downloadUrl: CURSOR_DOWNLOAD_URL,
    restartManagerAfterInstall: true
  };
}

export async function scanCursorAgentAdapter(
  ctx: CursorScanContext,
  _options: AgentScanOptions = {}
): Promise<{
  agents: { cursorCli: CursorScanResult };
  cwdOptions: string[];
  cursorBins: string[];
  cursorSessions: AgentScanSession[];
}> {
  const runtimes = getRuntimeList(ctx);
  const probe = ctx.cursorProbe ?? await probeCursorCli({ bins: ctx.cursorBins });
  const desktop = ctx.cursorDesktop ?? cursorDesktopInstallation();
  const bins = ctx.cursorBins ?? (probe.binPath ? [probe.binPath] : []);

  const boundSessions: AgentScanSession[] = [];
  for (const runtime of runtimes) {
    const chatId = definitionField(runtime.definition, "cursorChatId");
    if (!isCursorChatId(chatId)) continue;
    const workspace = definitionField(runtime.definition, "cursorCwd");
    boundSessions.push({
      id: chatId,
      name: definitionField(runtime.definition, "cursorThreadName") || `Cursor ${chatId.slice(0, 8)}`,
      ...(workspace ? { projectPath: workspace } : {}),
      userNamed: Boolean(definitionField(runtime.definition, "cursorThreadName"))
    });
  }

  const ledgerDirectories = ctx.cursorLedgerDirs ?? readLedgerDirectories(ctx.rootDir);
  const ledgerSessions: AgentScanSession[] = [];
  for (const routeDataDir of ledgerDirectories) {
    for (const entry of readLedgerEntries(routeDataDir)) {
      ledgerSessions.push({
        id: entry.chatId,
        name: entry.name || `Cursor ${entry.chatId.slice(0, 8)}`,
        ...(entry.workspace ? { projectPath: entry.workspace } : {}),
        updatedAt: entry.updatedAt,
        userNamed: Boolean(entry.name)
      });
    }
  }

  const byId = new Map<string, AgentScanSession>();
  for (const session of [...ledgerSessions, ...boundSessions]) {
    if (!session.id) continue;
    const previous = byId.get(session.id);
    byId.set(session.id, previous ? {
      ...previous,
      name: previous.userNamed ? previous.name : session.name,
      projectPath: previous.projectPath ?? session.projectPath,
      updatedAt: session.updatedAt ?? previous.updatedAt
    } : session);
  }
  const sessions = [...byId.values()].sort((left, right) =>
    (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));

  const cwdOptions = collectAgentCwdOptions(
    ctx.rootDir,
    runtimes,
    ["cursorCwd"],
    sessions.flatMap(session => session.projectPath ? [{ cwd: session.projectPath }] : [])
  );
  const projects: AgentScanProject[] = ctx.projects ?? projectOptionsFromPaths(cwdOptions);

  const warnings = [
    "本端为实验级（experimental）：安装检测、登录判定、会话复用与投递尚未在真实登录态的 Cursor CLI 上完成端到端验证。"
  ];
  if (!probe.installed) {
    warnings.push(
      `未检测到 cursor-agent。安装命令（Windows）：${CURSOR_INSTALL_COMMAND_WINDOWS}；macOS/Linux：${CURSOR_INSTALL_COMMAND_POSIX}。安装后需要重启 Manager 才会重新扫描到。`
    );
  } else if (!probe.loggedIn) {
    warnings.push(`已安装 cursor-agent 但未登录。先运行 \`${CURSOR_LOGIN_COMMAND}\`（无桌面环境可先设 NO_OPEN_BROWSER=1），或设置 CURSOR_API_KEY。`);
  }
  if (desktop.installed) {
    warnings.push(
      `同时检测到 Cursor 桌面端（${desktop.path}）。桌面端的工作区、历史和登录态属于桌面应用，本端只驱动 cursor-agent CLI，不会复用桌面会话。`
    );
  }
  if (sessions.length === 0) {
    warnings.push(
      "未发现已知会话：cursor-agent 的 ls/resume 是交互式选择器，没有机器可读的会话列表命令。首次投递会自动创建会话并记录到 RabiRoute 会话账本。"
    );
  }
  if (!probe.loggedIn && sessions.length > 0) {
    warnings.push("会话账本中的记录仍指向原 chat id；登录前投递会失败并归类为未登录。");
  }

  const result: CursorScanResult = {
    ...agentScanManifestFields("cursorCli", ctx.manifest),
    installed: probe.installed,
    installCandidates: [
      { label: `Windows：${CURSOR_INSTALL_COMMAND_WINDOWS}`, url: "https://cursor.com/install?win32=true" },
      { label: `macOS/Linux：${CURSOR_INSTALL_COMMAND_POSIX}`, url: "https://cursor.com/install" },
      { label: "Cursor CLI 文档", url: CURSOR_DOCS_URL },
      { label: "Cursor 下载页", url: CURSOR_DOWNLOAD_URL },
      ...bins.map(binPath => ({ label: path.basename(binPath), path: binPath }))
    ],
    auth: {
      required: true,
      loggedIn: probe.loggedIn,
      loginUrl: CURSOR_DOCS_URL,
      message: probe.message ?? (probe.loggedIn ? "Cursor CLI 已登录。" : "Cursor CLI 尚未登录。")
    },
    projects,
    sessions,
    installedDesktop: desktop.installed,
    desktopPath: desktop.path ?? "",
    cliVersion: probe.cliVersion ?? "",
    authKind: "cursor-account-or-api-key",
    installCommands: { windows: CURSOR_INSTALL_COMMAND_WINDOWS, posix: CURSOR_INSTALL_COMMAND_POSIX },
    loginCommand: CURSOR_LOGIN_COMMAND,
    docsUrl: CURSOR_DOCS_URL,
    restartManagerAfterInstall: true,
    warnings
  };

  return {
    agents: { cursorCli: result },
    cwdOptions,
    cursorBins: bins,
    cursorSessions: sessions
  };
}

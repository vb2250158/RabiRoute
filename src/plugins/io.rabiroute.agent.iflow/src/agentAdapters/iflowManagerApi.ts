import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentManagerApiContext, AgentScanOptions, AgentScanProject, AgentScanResult, AgentScanSession } from "@rabiroute/host-api/agentAdapters/managerTypes";
import { agentScanManifestFields, normalizeComparablePath } from "@rabiroute/host-api/agentAdapters/managerScanShared";
import {
  IFLOW_CLI_INSTALL_COMMAND,
  IFLOW_DOC_URL,
  IFLOW_NPM_URL,
  IFLOW_SITE_URL,
  describeIflowUnverified,
  discoverIflow,
  isIflowCliInstalled,
  readIflowAuthState,
  resolveIflowHome,
  resolveIflowLaunchTarget,
  type IflowLaunch,
  type IflowProjectRecord,
  type IflowSessionCandidate
} from "../iflowCliContract.js";

/**
 * Manager-facing scan for iFlow CLI.
 *
 * Read-only: it never installs the CLI, never signs in, never launches a
 * process and never writes into `~/.iflow`.
 */

export type IflowScanOptions = Readonly<{
  /** Explicit CLI home; wins over `IFLOW_HOME` and the default `~/.iflow`. */
  home?: string;
  /** Explicit executable path; only used to report what delivery would run. */
  cliBin?: string;
  limit?: number;
}>;

export type IflowScanSession = AgentScanSession & Readonly<{
  /** CLI project directory key; the real cwd is not recoverable from it. */
  projectKey: string;
  projectPathSource?: string;
  transcriptPath: string;
}>;

export type IflowScanProject = AgentScanProject & Readonly<{
  projectKey: string;
  /** True when a real absolute directory was recorded for this project key. */
  pathKnown: boolean;
  sessionCount: number;
}>;

export type IflowDeliveryState = Readonly<{
  cliAvailable: boolean;
  cliPath?: string;
  launchKind?: IflowLaunch["kind"];
  home: string;
  homeSource: string;
  /** Route field `iflowResumeArgs` decides this; a scan cannot read route config. */
  reason?: string;
}>;

export type IflowScanResult = AgentScanResult & {
  home: string;
  homeSource: string;
  homeExists: boolean;
  entries: string[];
  delivery: IflowDeliveryState;
  projectKeys: Array<{ key: string; path?: string; sessionCount: number; lastActivity?: string }>;
  projects?: IflowScanProject[];
  sessions?: IflowScanSession[];
  unverified: string[];
};

/** Read-only executable discovery; nothing is spawned and no session is created. */
export function detectIflowLaunch(env: NodeJS.ProcessEnv = process.env): { launch: IflowLaunch; executablePath?: string } {
  const launch = resolveIflowLaunchTarget({ env });
  if (launch.kind === "node-entry") return { launch, executablePath: launch.entryPath };
  return { launch, executablePath: launch.command };
}

export function isIflowInstalled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isIflowCliInstalled({ env });
}

function toScanSession(session: IflowSessionCandidate): IflowScanSession {
  return {
    id: session.id,
    name: session.name,
    projectId: session.projectKey,
    ...(session.projectPath ? { projectPath: session.projectPath } : {}),
    ...(session.updatedAt ? { updatedAt: session.updatedAt } : {}),
    userNamed: session.userNamed,
    projectKey: session.projectKey,
    ...(session.projectPath ? { projectPathSource: "registry" } : {}),
    transcriptPath: session.transcriptPath
  };
}

function toScanProject(project: IflowProjectRecord, sessions: readonly IflowSessionCandidate[]): IflowScanProject {
  const sessionCount = sessions.filter(session => session.projectKey === project.key).length;
  const pathKnown = Boolean(project.path && fs.existsSync(project.path));
  return {
    // A key-only project cannot be offered as a working directory; the key stays visible for session grouping.
    label: pathKnown ? path.basename(project.path as string) : project.key,
    path: project.path ?? project.key,
    exists: pathKnown,
    projectKey: project.key,
    pathKnown,
    sessionCount
  };
}

function uniqueExistingDirectories(values: Array<string | undefined>): string[] {
  const seen = new Map<string, string>();
  for (const value of values) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    if (!fs.existsSync(trimmed)) continue;
    const key = normalizeComparablePath(trimmed);
    if (!key || seen.has(key)) continue;
    seen.set(key, trimmed);
  }
  return [...seen.values()];
}

export function scanIflowAgentAdapter(ctx: AgentManagerApiContext, options: AgentScanOptions & IflowScanOptions = {}) {
  void options;
  const env = process.env;
  const home = resolveIflowHome({ configured: options.home, env });
  const discovery = discoverIflow(home, { limit: Math.max(1, options.limit ?? 400) });
  const { launch, executablePath } = detectIflowLaunch(env);
  const executableExists = executablePath ? fs.existsSync(executablePath) : false;
  const installed = launch.kind === "node-entry" || executableExists;
  const launchDescription = launch.kind === "node-entry" ? "Node 入口" : launch.command;
  const auth = readIflowAuthState(home.home, env);

  const installCandidates: NonNullable<AgentScanResult["installCandidates"]> = [];
  // Only a file that actually exists is offered as a discovered entry; the fallback name is not a path.
  if (executableExists && executablePath) installCandidates.push({ label: path.basename(executablePath), path: executablePath });
  installCandidates.push({ label: IFLOW_CLI_INSTALL_COMMAND, url: IFLOW_DOC_URL });
  installCandidates.push({ label: "iFlow 平台（登录与 API Key）", url: IFLOW_SITE_URL });
  installCandidates.push({ label: "npm 包页面", url: IFLOW_NPM_URL });

  const sessions = discovery.sessions.map(toScanSession);
  const projects = discovery.projects.map(project => toScanProject(project, discovery.sessions));
  const projectKeys = discovery.projects.map(project => ({
    key: project.key,
    ...(project.path ? { path: project.path } : {}),
    sessionCount: discovery.sessions.filter(session => session.projectKey === project.key).length,
    ...(project.lastActivity ? { lastActivity: project.lastActivity } : {})
  }));

  const warnings = [...discovery.warnings];
  if (!installed) {
    warnings.unshift(`未发现 iFlow CLI 可执行入口。执行 ${IFLOW_CLI_INSTALL_COMMAND} 安装后重启 RabiRoute，再点击刷新。`);
  }
  if (installed && !auth.loggedIn) {
    warnings.push("尚未读到 iFlow CLI 的登录凭据：非交互投递需要一次交互式登录（或在运行 Rabi 的环境里设置 IFLOW_API_KEY）。");
  }
  if (installed && sessions.length === 0) {
    warnings.push("尚未发现 iFlow 会话。先在目标项目目录运行一次 iflow，本包才能列出可续投的会话。");
  }
  if (projects.some(project => !project.pathKnown)) {
    warnings.push("部分项目只记录了 iFlow 项目键（cwd 折叠后的目录名），没有真实绝对路径；请在路线配置里选择工作目录，本包按该目录计算项目键来定位会话。");
  }
  warnings.push("尚未完成真实端到端烟测：本机未安装 iFlow CLI，绑定、连续两次同会话投递和失败诊断未在本机跑通。");

  const delivery: IflowDeliveryState = {
    cliAvailable: installed,
    // A bare fallback name is not a real path, so it is reported only when the file was actually found.
    ...(executableExists && executablePath ? { cliPath: executablePath } : {}),
    launchKind: launch.kind,
    home: home.home,
    homeSource: home.source,
    ...(installed ? {} : { reason: `未找到 ${launchDescription}；当前只能扫描，不能投递。` })
  };

  const cwdOptions = uniqueExistingDirectories([
    ...projects.filter(project => project.pathKnown).map(project => project.path),
    ...discovery.sessions.map(session => session.projectPath),
    ctx.rootDir,
    os.homedir()
  ]);

  return {
    agents: {
      iflow: {
        ...agentScanManifestFields("iflow", ctx.manifest),
        installed,
        installCandidates,
        auth,
        projects,
        sessions,
        warnings: [...new Set(warnings)],
        home: home.home,
        homeSource: home.source,
        homeExists: discovery.homeExists,
        entries: discovery.entries,
        delivery,
        projectKeys,
        unverified: describeIflowUnverified(),
        ...(executableExists && executablePath ? { binPath: executablePath } : {}),
        statePath: path.join(home.home, "config", "projects.json")
      } satisfies IflowScanResult
    },
    cwdOptions
  };
}

/** Read-only status used by the settings card and the install receipt. Skips the session walk. */
export function getIflowStatus(): Record<string, unknown> {
  const env = process.env;
  const home = resolveIflowHome({ configured: process.env.RABIROUTE_IFLOW_HOME, env });
  const discovery = discoverIflow(home, { limit: 1 });
  const { launch, executablePath } = detectIflowLaunch(env);
  const auth = readIflowAuthState(home.home, env);
  const executableExists = executablePath ? fs.existsSync(executablePath) : false;
  return {
    installed: launch.kind === "node-entry" || executableExists,
    launchKind: launch.kind,
    ...(executableExists && executablePath ? { executablePath } : {}),
    home: home.home,
    homeSource: home.source,
    homeExists: discovery.homeExists,
    entries: discovery.entries,
    auth,
    projectCount: discovery.projects.length,
    warnings: discovery.warnings,
    unverified: describeIflowUnverified()
  };
}

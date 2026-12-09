/**
 * Manager-facing discovery for the Claude Code CLI owner.
 *
 * This module is compiled into the package's own scan worker (`workers/scan.mjs`) and is the only
 * code the Manager runs for this adapter. It reads installation, login, projects and sessions; it
 * never creates a session, writes a transcript or executes a prompt.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { agentScanManifestFields, projectOptionsFromPaths } from "@rabiroute/host-api/agentAdapters/managerScanShared";
import type {
  AgentManagerApiContext,
  AgentScanOptions,
  AgentScanResult,
  AgentScanSession
} from "@rabiroute/host-api/agentAdapters/managerTypes";
import {
  defaultClaudeCommandRunner,
  detectClaudeCliBins,
  isExistingFile,
  readClaudeAuthStatus,
  readClaudeDesktopPresence,
  readClaudeProjects,
  readClaudeSessions,
  resolveClaudeCli,
  resolveClaudeHome,
  resolveHomeClaudeJsonPath,
  type ClaudeAuthStatus,
  type ClaudeCommandRunner,
  type ClaudeDesktopPresence,
  type ClaudeHomeInfo,
  type ClaudeProjectRecord,
  type ClaudeSessionScan
} from "../claudeCodeSessions.js";

export const claudeCodeInstallCommand = "npm install -g @anthropic-ai/claude-code";
export const claudeCodeLoginCommand = "claude auth login";
export const claudeCodeDocsUrl = "https://code.claude.com/docs/en/overview";
export const claudeCodeNpmUrl = "https://www.npmjs.com/package/@anthropic-ai/claude-code";

/** Maturity is owned by the package descriptor; this note is copied wherever the card shows it. */
export const claudeCodeVerificationNote =
  "未完成端到端验证：本机未安装 Claude Code CLI，扫描→绑定→同一会话连续两条真实投递→失败诊断尚未跑通。";

export type ClaudeCodeScanOptions = AgentScanOptions & Readonly<{
  claudeLimit?: number;
  claudeOffset?: number;
  claudeQuery?: string;
  claudeBin?: string;
  /** Explicit discovery inputs for the owning process; tests and embedded hosts use this seam. */
  discovery?: ClaudeCodeDiscoveryOptions;
}>;

export type ClaudeCodeDiscoveryOptions = Readonly<{
  env?: Readonly<Record<string, string | undefined>>;
  homedir?: string;
  platform?: NodeJS.Platform;
  run?: ClaudeCommandRunner;
  isFile?: (candidate: string) => boolean;
  isDirectory?: (candidate: string) => boolean;
  preferredBin?: string;
  sessionLimit?: number;
  sessionOffset?: number;
  sessionQuery?: string;
  includeSessions?: boolean;
}>;

export type ClaudeCodeEnvironment = Readonly<{
  home: ClaudeHomeInfo;
  claudeJsonPath: string;
  /** Every executable path that existed or was found on PATH, confirmed or not. */
  bins: string[];
  /** Confirmed Claude Code CLI; empty when nothing answered like the CLI. */
  bin: string;
  version: string | null;
  confirmedBy: "version" | "help" | null;
  rejectedCandidates: string[];
  auth: ClaudeAuthStatus;
  desktop: ClaudeDesktopPresence;
  projects: ClaudeProjectRecord[];
  sessions: ClaudeSessionScan;
}>;

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function defaultIsDirectory(candidate: string): boolean {
  try { return fs.statSync(candidate).isDirectory(); } catch { return false; }
}

export async function readClaudeCodeEnvironment(options: ClaudeCodeDiscoveryOptions = {}): Promise<ClaudeCodeEnvironment> {
  const env = options.env ?? process.env;
  const homedir = options.homedir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const run = options.run ?? defaultClaudeCommandRunner;
  const isFile = options.isFile ?? isExistingFile;
  const isDirectory = options.isDirectory ?? defaultIsDirectory;
  const home = resolveClaudeHome(env, homedir);
  const claudeJsonPath = resolveHomeClaudeJsonPath(homedir);
  const detected = await detectClaudeCliBins({ env, platform, homedir, run, isFile });
  const preferred = text(options.preferredBin) || text(env.RABI_CLAUDE_BIN) || text(env.CLAUDE_CODE_BIN);
  const bins = preferred && !detected.includes(preferred) ? [preferred, ...detected] : detected;
  const { probe, rejected } = await resolveClaudeCli(bins, run);
  const bin = probe?.bin ?? "";
  const version = probe?.version ?? null;
  const auth = await readClaudeAuthStatus({ bin, home, run, isFile });
  const desktop = readClaudeDesktopPresence(env, platform, homedir, isDirectory);
  const sessions = options.includeSessions === false
    ? { sessions: [], total: 0, hasMore: false, unreadableProjects: [], transcriptRoot: home.projectsRoot }
    : await readClaudeSessions(home.projectsRoot, {
      limit: options.sessionLimit ?? 100,
      offset: options.sessionOffset ?? 0,
      ...(text(options.sessionQuery) ? { query: text(options.sessionQuery) } : {})
    });
  const projects = await readClaudeProjects({
    claudeJsonPath,
    sessionProjects: sessions.sessions.map(session => session.projectPath),
    isDirectory
  });
  return {
    home,
    claudeJsonPath,
    bins,
    bin,
    version,
    confirmedBy: probe?.confirmedBy ?? null,
    rejectedCandidates: rejected,
    auth,
    desktop,
    projects,
    sessions
  };
}

export type ClaudeCodeCliStatus = Readonly<{
  installed: boolean;
  binPath: string;
  binCandidates: string[];
  version: string | null;
  loggedIn: boolean;
  authSource: ClaudeAuthStatus["source"];
  authMethod?: string;
  configDirectory?: string;
  loginExpiresAt?: string | null;
  claudeHome: string;
  claudeHomeSource: ClaudeHomeInfo["source"];
  sessionRoot: string;
  projectCount: number;
  sessionCount: number;
  desktopInstalled: boolean;
  desktopDataRoot?: string;
  rejectedCandidates: string[];
  warnings: string[];
}>;

function discoveryWarnings(input: {
  installed: boolean;
  loggedIn: boolean;
  sessionCount: number;
  desktop: ClaudeDesktopPresence;
  unreadableProjects: readonly string[];
  rejectedCandidates?: readonly string[];
}): string[] {
  const warnings: string[] = [claudeCodeVerificationNote];
  if (!input.installed) {
    warnings.push(`未在 PATH 或常见安装位置找到可用的 claude 命令。安装：${claudeCodeInstallCommand}，或使用官方文档 ${claudeCodeDocsUrl}。安装后点击“扫描”。`);
    const rejected = input.rejectedCandidates ?? [];
    if (rejected.length) {
      warnings.push(`发现可执行文件但不是 Claude Code CLI：${rejected.slice(0, 3).join("、")}（可能是 Claude Desktop 的启动器，不能用于投递）。`);
    }
  } else if (!input.loggedIn) {
    warnings.push(`Claude Code 未登录：在终端运行 ${claudeCodeLoginCommand} 完成登录，然后点击“刷新状态”。`);
  }
  if (input.installed && input.sessionCount === 0) {
    warnings.push("尚未发现 CLI 会话（~/.claude/projects 下没有 .jsonl）。先在终端运行 claude 或由路由投递首条消息创建会话，再扫描。");
  }
  if (input.sessionCount === 0 && input.desktop.installed) {
    warnings.push("已安装 Claude Desktop，但它自己的 Cowork/本地 Agent 会话不是 CLI 会话，无法通过 claude --resume 投递；本适配器只使用 Claude Code CLI。");
  }
  if (input.unreadableProjects.length) {
    warnings.push(`有 ${input.unreadableProjects.length} 个会话目录无法读取（例如被其他进程锁定）：${input.unreadableProjects.slice(0, 3).join("、")}。`);
  }
  return warnings;
}

export async function getClaudeCodeStatus(options: ClaudeCodeDiscoveryOptions = {}): Promise<ClaudeCodeCliStatus> {
  const environment = await readClaudeCodeEnvironment({ ...options, includeSessions: true, sessionLimit: 1 });
  const warnings = discoveryWarnings({
    installed: Boolean(environment.bin),
    loggedIn: environment.auth.loggedIn,
    sessionCount: environment.sessions.total,
    desktop: environment.desktop,
    unreadableProjects: environment.sessions.unreadableProjects,
    rejectedCandidates: environment.rejectedCandidates
  });
  return {
    installed: Boolean(environment.bin),
    binPath: environment.bin,
    binCandidates: environment.bins,
    version: environment.version,
    loggedIn: environment.auth.loggedIn,
    authSource: environment.auth.source,
    ...(environment.auth.authMethod ? { authMethod: environment.auth.authMethod } : {}),
    ...(environment.auth.configDirectory ? { configDirectory: environment.auth.configDirectory } : {}),
    ...(environment.auth.loginExpiresAt !== undefined ? { loginExpiresAt: environment.auth.loginExpiresAt } : {}),
    claudeHome: environment.home.root,
    claudeHomeSource: environment.home.source,
    sessionRoot: environment.home.projectsRoot,
    projectCount: environment.projects.length,
    sessionCount: environment.sessions.total,
    desktopInstalled: environment.desktop.installed,
    ...(environment.desktop.dataRoot ? { desktopDataRoot: environment.desktop.dataRoot } : {}),
    rejectedCandidates: environment.rejectedCandidates,
    warnings
  };
}

export type ClaudeCodeScanRow = AgentScanResult & Readonly<{
  hasProject: true;
  hasSession: true;
  canListProjects: true;
  canListSessions: true;
  canFilterSessionsByProject: true;
  canDeployPlugin: false;
  canHealthCheck: true;
  cli: Readonly<{
    binPath: string;
    candidates: string[];
    version: string | null;
    confirmedBy: "version" | "help" | null;
    rejectedCandidates: string[];
    loggedIn: boolean;
    authSource: ClaudeAuthStatus["source"];
    authMethod?: string;
    configDirectory?: string;
    loginExpiresAt?: string | null;
  }>;
  sessionStore: Readonly<{
    root: string;
    format: "jsonl-best-effort";
    unreadableProjects: string[];
  }>;
  desktop: ClaudeDesktopPresence;
  sessionPage: NonNullable<AgentScanResult["sessionPage"]>;
}>;

function sessionRows(sessions: ClaudeSessionScan): AgentScanSession[] {
  return sessions.sessions.map(session => ({
    id: session.id,
    name: session.name,
    ...(session.projectPath ? { projectPath: session.projectPath } : {}),
    ...(session.updatedAt ? { updatedAt: session.updatedAt } : {}),
    status: "available"
  }));
}

/**
 * One explicit, read-only scan. The Manager calls this through the package's own worker; nothing
 * here mutates the Claude Code home, and a missing CLI or empty store is reported as actionable
 * state instead of an error page.
 */
export async function scanClaudeCodeAgentAdapter(
  ctx: AgentManagerApiContext,
  options: ClaudeCodeScanOptions = {}
): Promise<{ agents: { claudeCode: ClaudeCodeScanRow }; cwdOptions: string[] }> {
  const environment = await readClaudeCodeEnvironment({
    ...options.discovery,
    ...(options.claudeBin ? { preferredBin: options.claudeBin } : {}),
    ...(typeof options.claudeLimit === "number" ? { sessionLimit: options.claudeLimit } : {}),
    ...(typeof options.claudeOffset === "number" ? { sessionOffset: options.claudeOffset } : {}),
    ...(text(options.claudeQuery) ? { sessionQuery: text(options.claudeQuery) } : {})
  });
  const installed = Boolean(environment.bin);
  const installCandidates = [
    ...(environment.bin ? [{ label: path.basename(environment.bin), path: environment.bin }] : []),
    { label: `官方 npm 包：@anthropic-ai/claude-code`, url: claudeCodeNpmUrl },
    { label: "Claude Code 官方文档", url: claudeCodeDocsUrl }
  ];
  const projects = projectOptionsFromPaths(environment.projects.filter(project => project.exists).map(project => project.path));
  const cwdOptions = environment.projects.filter(project => project.exists).map(project => project.path);
  const warnings = discoveryWarnings({
    installed,
    loggedIn: environment.auth.loggedIn,
    sessionCount: environment.sessions.total,
    desktop: environment.desktop,
    unreadableProjects: environment.sessions.unreadableProjects,
    rejectedCandidates: environment.rejectedCandidates
  });
  const row: ClaudeCodeScanRow = {
    ...agentScanManifestFields("claudeCode", ctx.manifest),
    installed,
    installCandidates,
    auth: {
      required: true,
      loggedIn: environment.auth.loggedIn,
      loginUrl: claudeCodeDocsUrl,
      message: environment.auth.message
    },
    projects,
    sessions: sessionRows(environment.sessions),
    sessionPage: {
      offset: options.claudeOffset ?? 0,
      limit: options.claudeLimit ?? 100,
      returned: environment.sessions.sessions.length,
      hasMore: environment.sessions.hasMore,
      ...(environment.sessions.nextOffset === undefined ? {} : { nextOffset: environment.sessions.nextOffset })
    },
    hasProject: true,
    hasSession: true,
    canListProjects: true,
    canListSessions: true,
    canFilterSessionsByProject: true,
    canDeployPlugin: false,
    canHealthCheck: true,
    cli: {
      binPath: environment.bin,
      candidates: environment.bins,
      version: environment.version,
      confirmedBy: environment.confirmedBy,
      rejectedCandidates: environment.rejectedCandidates,
      loggedIn: environment.auth.loggedIn,
      authSource: environment.auth.source,
      ...(environment.auth.authMethod ? { authMethod: environment.auth.authMethod } : {}),
      ...(environment.auth.configDirectory ? { configDirectory: environment.auth.configDirectory } : {}),
      ...(environment.auth.loginExpiresAt !== undefined ? { loginExpiresAt: environment.auth.loginExpiresAt } : {})
    },
    sessionStore: {
      root: environment.home.projectsRoot,
      format: "jsonl-best-effort",
      unreadableProjects: environment.sessions.unreadableProjects
    },
    desktop: environment.desktop,
    warnings
  };
  return { agents: { claudeCode: row }, cwdOptions };
}

export function claudeCodeInstallGuidance(): Readonly<{ command: string; docsUrl: string; npmUrl: string; message: string }> {
  return {
    command: claudeCodeInstallCommand,
    docsUrl: claudeCodeDocsUrl,
    npmUrl: claudeCodeNpmUrl,
    message: "安装会下载 Claude Code 的原生二进制（约数百 MB）。安装后运行 claude auth login 完成登录，再点击扫描。"
  };
}

export function claudeCodeLoginGuidance(): Readonly<{ kind: "manual"; command: string; docsUrl: string; message: string }> {
  return {
    kind: "manual",
    command: claudeCodeLoginCommand,
    docsUrl: claudeCodeDocsUrl,
    message: "Claude Code 的登录是交互式浏览器授权，RabiRoute 不代跑该流程。请在终端运行 claude auth login 完成授权，然后点击刷新状态。"
  };
}

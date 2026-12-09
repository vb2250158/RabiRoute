import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import type { AgentManagerApiContext, AgentScanOptions, AgentScanProject, AgentScanSession } from "@rabiroute/host-api/agentAdapters/managerTypes";
import { agentScanManifestFields, normalizeComparablePath } from "@rabiroute/host-api/agentAdapters/managerScanShared";
import {
  GEMINI_CLI_DOC_URL,
  GEMINI_CLI_INSTALL_COMMAND,
  discoverGemini,
  findGeminiOnPath,
  isGeminiCliInstalled,
  readGeminiAuthState,
  resolveGeminiHome,
  resolveGeminiLaunch,
  type GeminiLaunch
} from "../geminiCliContract.js";

/** Read-only executable discovery; nothing is spawned and no session is created. */
export function detectGeminiLaunch(env: NodeJS.ProcessEnv = process.env): { launch: GeminiLaunch; executablePath?: string } {
  const launch = resolveGeminiLaunch({ env });
  if (launch.kind === "node-entry") {
    return { launch, executablePath: launch.entryPath };
  }
  const onPath = findGeminiOnPath({ env });
  return { launch, ...(onPath ? { executablePath: onPath } : {}) };
}

export function isGeminiInstalled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isGeminiCliInstalled({ env });
}

function toScanProject(project: { label: string; path: string; exists: boolean; slug: string }): AgentScanProject {
  return { id: project.slug, label: project.label, path: project.path, exists: project.exists };
}

function toScanSession(session: { id: string; name: string; projectPath?: string; updatedAt?: string; userNamed: boolean }): AgentScanSession {
  return {
    id: session.id,
    name: session.name,
    ...(session.projectPath ? { projectPath: session.projectPath } : {}),
    ...(session.updatedAt ? { updatedAt: session.updatedAt } : {}),
    userNamed: session.userNamed
  };
}

function uniquePaths(values: Array<string | undefined>): string[] {
  const seen = new Map<string, string>();
  for (const value of values) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    const key = normalizeComparablePath(trimmed);
    if (!key || seen.has(key)) continue;
    seen.set(key, trimmed);
  }
  return [...seen.values()];
}

/**
 * Owns the Gemini CLI scan payload.
 *
 * Antigravity data under the shared `~/.gemini` parent is excluded by
 * construction: only `projects.json`, `tmp/<slug>/chats` and the documented
 * Gemini CLI credential files are read.
 */
export function scanGeminiCliAgentAdapter(ctx: AgentManagerApiContext, options: AgentScanOptions = {}) {
  void options;
  const env = process.env;
  const geminiHome = resolveGeminiHome(env);
  const discovery = discoverGemini(geminiHome);
  const { launch, executablePath } = detectGeminiLaunch(env);
  const installed = launch.kind === "node-entry" || Boolean(executablePath);
  const auth = readGeminiAuthState(geminiHome, env);

  const installCandidates: Array<{ label: string; path?: string; url?: string }> = [];
  if (executablePath) installCandidates.push({ label: path.basename(executablePath), path: executablePath });
  installCandidates.push({ label: GEMINI_CLI_INSTALL_COMMAND, url: GEMINI_CLI_DOC_URL });

  const projects = discovery.projects.map(toScanProject);
  const sessions = discovery.sessions.map(toScanSession);
  const warnings = [...discovery.warnings];

  if (!installed) {
    warnings.unshift(`未发现 Gemini CLI 可执行入口。执行 ${GEMINI_CLI_INSTALL_COMMAND} 安装后重启 RabiRoute，再点击刷新。`);
  }
  if (installed && !auth.loggedIn) {
    warnings.push("尚未完成 Gemini CLI 认证：headless 模式需要一次交互式登录，或设置 GEMINI_API_KEY。");
  }
  if (installed && sessions.length === 0 && !discovery.looksLikeAntigravityOnly) {
    warnings.push("尚未发现 Gemini CLI 会话。先在目标项目目录运行一次 gemini，本包才能列出可续投的会话。");
  }
  warnings.push("尚未完成真实端到端烟测：需要在本机安装并登录 Gemini CLI，确认两次连续投递复用同一会话 ID。");

  const rootDir = ctx.rootDir;
  const cwdOptions = uniquePaths([
    ...projects.map(project => project.path),
    ...sessions.map(session => session.projectPath),
    fs.existsSync(rootDir) ? rootDir : undefined,
    os.homedir()
  ]).filter(value => fs.existsSync(value));

  return {
    agents: {
      geminiCli: {
        ...agentScanManifestFields("geminiCli", ctx.manifest),
        installed,
        installCandidates,
        auth,
        projects,
        sessions,
        warnings
      }
    },
    cwdOptions
  };
}

/** Read-only status used by the settings card and the install receipt. */
export function getGeminiCliStatus(): Record<string, unknown> {
  const env = process.env;
  const geminiHome = resolveGeminiHome(env);
  const discovery = discoverGemini(geminiHome);
  const { launch, executablePath } = detectGeminiLaunch(env);
  const auth = readGeminiAuthState(geminiHome, env);
  return {
    installed: launch.kind === "node-entry" || Boolean(executablePath),
    launchKind: launch.kind,
    executablePath: executablePath ?? (launch.kind === "node-entry" ? launch.entryPath : launch.command),
    geminiHome,
    auth,
    projectCount: discovery.projects.length,
    sessionCount: discovery.sessions.length,
    antigravityDirs: discovery.antigravityDirs,
    geminiCliEntries: discovery.geminiCliEntries,
    looksLikeAntigravityOnly: discovery.looksLikeAntigravityOnly,
    warnings: discovery.warnings
  };
}

import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import type { AgentManagerApiContext, AgentScanOptions, AgentScanProject, AgentScanSession } from "@rabiroute/host-api/agentAdapters/managerTypes";
import { agentScanManifestFields, normalizeComparablePath } from "@rabiroute/host-api/agentAdapters/managerScanShared";
import {
  QWEN_CODE_DOC_URL,
  QWEN_CODE_INSTALL_COMMAND,
  describeSessionState,
  discoverQwen,
  findQwenOnPath,
  isQwenCodeInstalled,
  readQwenAuthState,
  resolveQwenHome,
  resolveQwenLaunch,
  resolveQwenRuntimeBaseDir,
  type QwenLaunch
} from "../qwenCodeContract.js";

/** Read-only executable discovery; nothing is spawned and no session is created. */
export function detectQwenLaunch(env: NodeJS.ProcessEnv = process.env): { launch: QwenLaunch; executablePath?: string } {
  const launch = resolveQwenLaunch({ env });
  if (launch.kind === "node-entry") {
    return { launch, executablePath: launch.entryPath };
  }
  const onPath = findQwenOnPath({ env });
  return { launch, ...(onPath ? { executablePath: onPath } : {}) };
}

export function isQwenInstalled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isQwenCodeInstalled({ env });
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
 * Owns the Qwen Code scan payload.
 *
 * Only the documented Qwen Code locations are read: `QWEN_HOME`/`~/.qwen`,
 * `<runtimeBaseDir>/projects/<slug>/chats`, the title sidecars and the
 * credential/settings files. `qwen serve` daemons, IM channels and the Qwen
 * desktop app are never inspected or adopted as a second owner.
 */
export function scanQwenCodeAgentAdapter(ctx: AgentManagerApiContext, options: AgentScanOptions = {}) {
  void options;
  const env = process.env;
  const discovery = discoverQwen(env);
  const { launch, executablePath } = detectQwenLaunch(env);
  const installed = launch.kind === "node-entry" || Boolean(executablePath);
  const auth = readQwenAuthState(discovery.qwenHome, env);

  const installCandidates: Array<{ label: string; path?: string; url?: string }> = [];
  if (executablePath) installCandidates.push({ label: path.basename(executablePath), path: executablePath });
  installCandidates.push({ label: QWEN_CODE_INSTALL_COMMAND, url: QWEN_CODE_DOC_URL });

  const projects = discovery.projects.map(toScanProject);
  const sessions = discovery.sessions.map(toScanSession);
  const warnings = [...discovery.warnings];

  if (!installed) {
    warnings.unshift(`未发现 Qwen Code 可执行入口。执行 ${QWEN_CODE_INSTALL_COMMAND} 安装后重启 RabiRoute，再点击刷新。`);
  }
  if (installed && !auth.loggedIn) {
    warnings.push("尚未完成 Qwen Code 认证：headless 模式需要一次交互式登录，或设置 OPENAI_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY 等认证变量。");
  }
  if (installed && sessions.length === 0) {
    warnings.push("尚未发现 Qwen Code 会话。先在目标项目目录运行一次 qwen，本包才能列出可续投的会话。");
  }
  warnings.push("尚未完成真实端到端烟测：需要在本机安装并登录 Qwen Code，确认两次连续投递复用同一会话 ID。");

  const rootDir = ctx.rootDir;
  const cwdOptions = uniquePaths([
    ...projects.map(project => project.path),
    ...sessions.map(session => session.projectPath),
    fs.existsSync(rootDir) ? rootDir : undefined,
    os.homedir()
  ]).filter(value => fs.existsSync(value));

  return {
    agents: {
      qwenCode: {
        ...agentScanManifestFields("qwenCode", ctx.manifest),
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
export function getQwenCodeStatus(): Record<string, unknown> {
  const env = process.env;
  const qwenHome = resolveQwenHome(env);
  const runtimeBaseDir = resolveQwenRuntimeBaseDir(env);
  const discovery = discoverQwen(env);
  const { launch, executablePath } = detectQwenLaunch(env);
  const auth = readQwenAuthState(qwenHome, env);
  const boundSessionId = env.QWEN_CODE_SESSION_ID?.trim() ?? "";
  return {
    installed: launch.kind === "node-entry" || Boolean(executablePath),
    launchKind: launch.kind,
    executablePath: executablePath ?? (launch.kind === "node-entry" ? launch.entryPath : launch.command),
    qwenHome,
    runtimeBaseDir,
    auth,
    projectCount: discovery.projects.length,
    sessionCount: discovery.sessions.length,
    qwenCliEntries: discovery.qwenCliEntries,
    boundSessionState: boundSessionId ? describeSessionState(runtimeBaseDir, boundSessionId) : "absent",
    warnings: discovery.warnings
  };
}

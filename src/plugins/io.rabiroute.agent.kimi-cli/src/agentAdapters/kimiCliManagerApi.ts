import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import type { AgentManagerApiContext, AgentScanOptions, AgentScanProject, AgentScanSession } from "@rabiroute/host-api/agentAdapters/managerTypes";
import { agentScanManifestFields, normalizeComparablePath } from "@rabiroute/host-api/agentAdapters/managerScanShared";
import {
  KIMI_CODE_DOC_URL,
  KIMI_CODE_INSTALL_COMMAND,
  KIMI_CODE_INSTALL_SCRIPT_PS1,
  describeLegacyHome,
  discoverKimi,
  findKimiOnPath,
  isKimiCliInstalled,
  readKimiAuthState,
  resolveKimiHome,
  resolveKimiLaunch,
  type KimiLaunch
} from "../kimiCliContract.js";

/** Read-only executable discovery; nothing is spawned and no session is created. */
export function detectKimiLaunch(env: NodeJS.ProcessEnv = process.env): { launch: KimiLaunch; executablePath?: string } {
  const launch = resolveKimiLaunch({ env });
  if (launch.kind === "node-entry") {
    return { launch, executablePath: launch.entryPath };
  }
  const onPath = findKimiOnPath({ env });
  return { launch, ...(onPath ? { executablePath: onPath } : {}) };
}

export function isKimiInstalled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isKimiCliInstalled({ env });
}

function toScanProject(project: { label: string; path: string; exists: boolean }): AgentScanProject {
  return { label: project.label, path: project.path, exists: project.exists };
}

function toScanSession(session: { id: string; name: string; projectPath?: string; updatedAt?: string; userNamed: boolean; archived?: boolean }): AgentScanSession {
  return {
    id: session.id,
    name: session.name,
    ...(session.projectPath ? { projectPath: session.projectPath } : {}),
    ...(session.updatedAt ? { updatedAt: session.updatedAt } : {}),
    ...(session.archived === true ? { status: "archived" } : {}),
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
 * Owns the Kimi Code CLI scan payload.
 *
 * Only `$KIMI_CODE_HOME` (default `~/.kimi-code`) is read: provider config,
 * credential presence, and `sessions/<workspaceId>/<sessionId>/state.json`.
 * The archived Python product keeps its data in `~/.kimi` and is never mixed in.
 */
export function scanKimiCliAgentAdapter(ctx: AgentManagerApiContext, options: AgentScanOptions = {}) {
  void options;
  const env = process.env;
  const kimiHome = resolveKimiHome(env);
  const discovery = discoverKimi(env);
  const { launch, executablePath } = detectKimiLaunch(env);
  const installed = launch.kind === "node-entry" || Boolean(executablePath);
  const auth = readKimiAuthState(kimiHome, env);

  const installCandidates: Array<{ label: string; path?: string; url?: string }> = [];
  if (executablePath) installCandidates.push({ label: path.basename(executablePath), path: executablePath });
  installCandidates.push({ label: KIMI_CODE_INSTALL_COMMAND, url: KIMI_CODE_DOC_URL });
  installCandidates.push({ label: KIMI_CODE_INSTALL_SCRIPT_PS1, url: KIMI_CODE_DOC_URL });

  const projects = discovery.projects.map(toScanProject);
  const sessions = discovery.sessions.map(toScanSession);
  const warnings = [...discovery.warnings];

  if (!installed) {
    warnings.unshift(
      `未发现 Kimi Code CLI 可执行入口。执行 ${KIMI_CODE_INSTALL_COMMAND}，或在 PowerShell 里运行官方安装脚本后重启 RabiRoute，再点击刷新。`
    );
  }
  if (installed && !auth.loggedIn) {
    warnings.push("尚未完成 Kimi Code CLI 登录：headless 模式需要 kimi login 或可用的供应商凭据。");
  }
  if (installed && !auth.hasDefaultModel) {
    warnings.push("config.toml 未设置 default_model：新建会话前请在路由里填写模型，或在 CLI 里设置 default_model。");
  }
  if (installed && sessions.length === 0 && discovery.kimiHomeExists) {
    warnings.push("尚未发现 Kimi Code 会话。先在目标目录运行一次 kimi，本包才能列出可续投的会话。");
  }
  const legacy = describeLegacyHome(path.join(os.homedir(), ".kimi"));
  if (legacy) warnings.push(legacy);
  warnings.push("尚未完成真实端到端烟测：需要在本机安装并登录 Kimi Code CLI，确认两次连续投递复用同一会话 ID。");

  const rootDir = ctx.rootDir;
  const cwdOptions = uniquePaths([
    ...projects.map(project => project.path),
    ...sessions.map(session => session.projectPath),
    fs.existsSync(rootDir) ? rootDir : undefined,
    os.homedir()
  ]).filter(value => fs.existsSync(value));

  return {
    agents: {
      kimiCli: {
        ...agentScanManifestFields("kimiCli", ctx.manifest),
        installed,
        installCandidates,
        auth,
        projects,
        sessions,
        warnings,
        binPath: executablePath,
        statePath: kimiHome
      }
    },
    cwdOptions
  };
}

/** Read-only status used by the settings card and the install receipt. */
export function getKimiCliStatus(): Record<string, unknown> {
  const env = process.env;
  const kimiHome = resolveKimiHome(env);
  const discovery = discoverKimi(env);
  const { launch, executablePath } = detectKimiLaunch(env);
  const auth = readKimiAuthState(kimiHome, env);
  return {
    installed: launch.kind === "node-entry" || Boolean(executablePath),
    launchKind: launch.kind,
    executablePath: executablePath ?? (launch.kind === "node-entry" ? launch.entryPath : launch.command),
    kimiHome,
    auth,
    projectCount: discovery.projects.length,
    sessionCount: discovery.sessions.length,
    dataEntries: discovery.dataEntries,
    warnings: discovery.warnings
  };
}

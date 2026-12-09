import fs from "node:fs";
import path from "node:path";
import { agentAdapterManifest } from "@rabiroute/host-api/shared/agentAdapterCapabilities";
import {
  codebuddyHomeDir,
  codebuddyLogsDir,
  codebuddyLiveSessionsDir,
  discoverCodebuddyCliCandidates,
  resolveCodebuddyCli,
  type CodebuddyCliEntry
} from "../codebuddyHome.js";
import { codebuddyAuthHint, readCodebuddyAdapterState } from "../codebuddyCli.js";
import { listCodebuddySessions, type CodebuddySessionSummary } from "../codebuddySessions.js";
import type {
  AgentManagerApiContext,
  AgentScanProject,
  AgentScanResult,
  AgentScanSession
} from "@rabiroute/host-api/agentAdapters/managerApi";

/**
 * Manager-facing CodeBuddy discovery.
 *
 * Read-only by contract: it resolves the CLI, its version and home, the native
 * conversation store and the last recorded delivery state. It never creates a
 * conversation, never starts a turn and never runs a login probe. Only a real
 * delivery or an explicit "check login" request may talk to the model.
 */

const DEFAULT_LIMIT = 200;

function readLiveProcessSessions(home: string): Array<{ sessionId: string; cwd?: string; pid?: number; url?: string; stale: boolean }> {
  const directory = codebuddyLiveSessionsDir(home);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
  const now = Date.now();
  const sessions: Array<{ sessionId: string; cwd?: string; pid?: number; url?: string; stale: boolean }> = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(directory, entry.name), "utf8")) as {
        sessionId?: unknown;
        cwd?: unknown;
        pid?: unknown;
        url?: unknown;
        lastHeartbeat?: unknown;
        updatedAt?: unknown;
      };
      const sessionId = typeof parsed.sessionId === "string" ? parsed.sessionId : undefined;
      if (!sessionId) continue;
      const heartbeat = typeof parsed.lastHeartbeat === "number" ? parsed.lastHeartbeat : typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0;
      sessions.push({
        sessionId,
        ...(typeof parsed.cwd === "string" ? { cwd: parsed.cwd } : {}),
        ...(typeof parsed.pid === "number" ? { pid: parsed.pid } : {}),
        ...(typeof parsed.url === "string" ? { url: parsed.url } : {}),
        // A registry row is only evidence of a live process while it keeps beating.
        stale: !heartbeat || now - heartbeat > 5 * 60 * 1000
      });
    } catch {
      // A half-written registry row is skipped.
    }
  }
  return sessions;
}

function uniqueProjectPaths(paths: readonly string[], rootDir: string): AgentScanProject[] {
  const byKey = new Map<string, AgentScanProject>();
  for (const raw of paths) {
    const value = raw.trim();
    if (!value) continue;
    const key = path.resolve(value).toLowerCase();
    if (byKey.has(key)) continue;
    byKey.set(key, { label: path.basename(value) || value, path: value, exists: fs.existsSync(value) });
  }
  if (fs.existsSync(rootDir)) {
    const key = path.resolve(rootDir).toLowerCase();
    if (!byKey.has(key)) byKey.set(key, { label: path.basename(rootDir) || rootDir, path: rootDir, exists: true });
  }
  return [...byKey.values()];
}

function scanSession(summary: CodebuddySessionSummary, live: boolean): AgentScanSession {
  return {
    id: summary.id,
    // CodeBuddy names conversations itself; the native title is the visible name.
    name: summary.name,
    ...(summary.projectPath ? { projectPath: summary.projectPath } : {}),
    ...(summary.updatedAt ? { updatedAt: summary.updatedAt } : {}),
    userNamed: summary.titled,
    live
  };
}

export type CodebuddyScanOptions = Readonly<{
  codebuddyLimit?: number;
  codebuddyOffset?: number;
  codebuddyQuery?: string;
  codebuddyWorkspace?: string;
}>;

export async function scanCodebuddyAgentAdapter(
  ctx: AgentManagerApiContext,
  options: CodebuddyScanOptions = {}
): Promise<{ agents: { codebuddy: AgentScanResult }; cwdOptions: string[] }> {
  const manifest = ctx.manifest ?? agentAdapterManifest("codebuddy");
  const limit = Math.max(1, Math.min(500, Math.floor(options.codebuddyLimit ?? DEFAULT_LIMIT)));
  const offset = Math.max(0, Math.floor(options.codebuddyOffset ?? 0));
  const query = String(options.codebuddyQuery || "").trim().toLowerCase();
  const workspace = String(options.codebuddyWorkspace || "").trim();
  const home = codebuddyHomeDir();
  const warnings: string[] = [];

  const candidates: CodebuddyCliEntry[] = discoverCodebuddyCliCandidates(home);
  const resolved = resolveCodebuddyCli(home);
  const installed = Boolean(resolved);
  const installCandidates = candidates.map(entry => ({
    label: `${entry.source} v${entry.version}`,
    path: entry.path
  }));
  if (!installed) {
    warnings.push(
      "未找到 CodeBuddy CLI。请安装 npm 包 @tencent-ai/codebuddy-code（安装后提供 codebuddy 命令），或在路由里填写 CLI 路径。"
    );
  }

  let sessions: CodebuddySessionSummary[] = [];
  let projects: string[] = [];
  let totalFiles = 0;
  let truncated = false;
  try {
    const listing = listCodebuddySessions(home);
    sessions = listing.sessions;
    projects = listing.projects;
    totalFiles = listing.totalFiles;
    truncated = listing.truncated;
  } catch (error) {
    warnings.push(`读取 CodeBuddy 会话目录失败：${error instanceof Error ? error.message : String(error)}`);
  }
  if (sessions.length === 0) {
    warnings.push(`未在 ${path.join(home, "projects")} 发现 CodeBuddy 会话记录；先在 CodeBuddy 里完成一次对话，或直接新建会话名。`);
  }
  if (truncated) {
    warnings.push(`会话记录超过 ${totalFiles} 个，本次只索引最近 ${sessions.length} 个；请用搜索缩小范围。`);
  }

  const live = readLiveProcessSessions(home);
  const liveIds = new Set(live.filter(item => !item.stale).map(item => item.sessionId));
  const staleCount = live.filter(item => item.stale).length;
  if (staleCount > 0) {
    warnings.push(`有 ${staleCount} 条 CodeBuddy 进程登记已过期；这些进程不再接收投递，会话本身仍可在 CLI 中续接。`);
  }

  const filtered = sessions.filter(session => {
    if (workspace && session.projectPath && path.resolve(session.projectPath).toLowerCase() !== path.resolve(workspace).toLowerCase()) return false;
    if (!query) return true;
    return session.name.toLowerCase().includes(query) || session.id.toLowerCase().includes(query)
      || (session.projectPath ?? "").toLowerCase().includes(query);
  });
  const page = filtered.slice(offset, offset + limit);
  const hasMore = filtered.length > offset + page.length;
  const scanSessions = page.map(session => scanSession(session, liveIds.has(session.id)));
  if (filtered.length > 0 && scanSessions.length === 0) {
    warnings.push(`偏移 ${offset} 已超过当前 ${filtered.length} 个匹配会话。`);
  }

  const projectPaths = [
    ...projects,
    ...live.filter(item => !item.stale && item.cwd).map(item => item.cwd as string)
  ];
  const scanProjects = uniqueProjectPaths(projectPaths, ctx.rootDir);

  const state = readCodebuddyAdapterState();
  const auth = codebuddyAuthHint();
  const logsRoot = codebuddyLogsDir(home);

  return {
    agents: {
      codebuddy: {
        type: manifest.type,
        label: manifest.label,
        maturity: manifest.maturity,
        ...(manifest.transport ? { transport: { ...manifest.transport } } : {}),
        ...(manifest.host ? { host: { name: manifest.host.name, required: manifest.host.required } } : {}),
        installed,
        ...(installCandidates.length ? { installCandidates } : {}),
        auth: {
          required: true,
          // Never claim a login that was not proven by a real request.
          ...(auth.loggedIn === undefined ? {} : { loggedIn: auth.loggedIn }),
          message: auth.message
        },
        projects: scanProjects,
        sessions: scanSessions,
        sessionPage: {
          offset,
          limit,
          returned: scanSessions.length,
          hasMore,
          ...(hasMore ? { nextOffset: offset + scanSessions.length } : {})
        },
        warnings: [
          ...warnings,
          `CodeBuddy 会话与项目来自原生记录目录 ${path.join(home, "projects")}；投递由本地 CLI 的 --resume 续接同一会话。`,
          ...(state.lastNotificationError ? [`最近一次投递失败（${state.lastDeliveryErrorCategory ?? "unknown"}）：${state.lastNotificationError}`] : []),
          ...(fs.existsSync(logsRoot) ? [`诊断日志目录：${logsRoot}`] : [])
        ]
      }
    },
    cwdOptions: scanProjects.map(project => project.path)
  };
}

/** Read-only status for the settings card and the manager operations. */
export async function getCodebuddyStatus(): Promise<Record<string, unknown>> {
  const home = codebuddyHomeDir();
  const candidates = discoverCodebuddyCliCandidates(home);
  const resolved = candidates[0];
  const state = readCodebuddyAdapterState();
  const auth = codebuddyAuthHint();
  return {
    installed: Boolean(resolved),
    binPath: resolved?.path ?? "",
    version: resolved?.version ?? "",
    source: resolved?.source ?? "",
    candidateCount: candidates.length,
    home,
    projectsDir: path.join(home, "projects"),
    loggedIn: auth.loggedIn ?? null,
    authMessage: auth.message,
    statePath: state.statePath ?? "",
    lastDeliveryAt: state.lastNotificationAt ?? "",
    lastDeliverySessionId: state.lastDeliverySessionId ?? "",
    lastDeliveryObserved: state.lastDeliveryObserved ?? null,
    lastDeliveryErrorCategory: state.lastDeliveryErrorCategory ?? "",
    lastDeliveryError: state.lastNotificationError ?? "",
    lastReplyPreview: state.lastReplyPreview ?? ""
  };
}

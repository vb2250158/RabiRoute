import fs from "node:fs";
import type { AgentManagerApiContext, AgentScanOptions, AgentScanProject, AgentScanSession } from "@rabiroute/host-api/agentAdapters/managerTypes";
import { agentScanManifestFields, normalizeComparablePath } from "@rabiroute/host-api/agentAdapters/managerScanShared";
import { discoverGoose, type GooseDiscovery, type GooseProject } from "../gooseDiscovery.js";
import type { GooseAuthState, GooseSessionRow } from "../gooseContract.js";
import { spawnGooseProbe } from "../gooseProbe.js";

/**
 * Owns the goose scan payload.
 *
 * A scan only reads: it never runs a prompt, creates a session, or writes
 * goose's configuration or database. Sessions come from the official
 * `goose session list --format json` surface first and goose's SQLite store
 * (opened read-only) as the fallback.
 */

export type GooseScanRequest = {
  gooseBin?: string;
  gooseLimit?: number;
  gooseOffset?: number;
  gooseQuery?: string;
};

export function toGooseScanProject(project: GooseProject): AgentScanProject {
  return { label: project.label, path: project.path, exists: project.exists };
}

/**
 * The shared `AgentScanResult.auth` shape only knows `loggedIn`.
 *
 * For goose, "logged in" can only honestly mean "a provider and model are
 * configured": the credential itself lives in goose's keyring/secrets and Rabi
 * must not read it. Provider, model, method and explaining details stay beside
 * it so the card can state exactly what was and was not confirmed.
 */
export function toGooseScanAuth(auth: GooseAuthState): {
  required: true; loggedIn: boolean; loginUrl: string; message: string;
} {
  return {
    required: true,
    loggedIn: auth.configured,
    loginUrl: auth.loginUrl,
    message: auth.message
  };
}

export function toGooseScanSession(session: GooseSessionRow): AgentScanSession {
  return {
    id: session.id,
    name: session.name,
    ...(session.workingDir ? { projectPath: session.workingDir } : {}),
    ...(session.updatedAt ? { updatedAt: session.updatedAt } : {}),
    userNamed: session.userNamed
  };
}

/** Query filtering keeps the saved ID visible even when the page would hide it. */
export function filterGooseSessions(sessions: readonly GooseSessionRow[], query: string | undefined): GooseSessionRow[] {
  const needle = query?.trim().toLowerCase();
  if (!needle) return [...sessions];
  return sessions.filter(session => session.name.toLowerCase().includes(needle)
    || (session.workingDir ?? "").toLowerCase().includes(needle)
    || session.id.toLowerCase().includes(needle));
}

export function paginateGooseSessions(sessions: readonly GooseSessionRow[], offset: number, limit: number): {
  page: GooseSessionRow[]; hasMore: boolean; nextOffset?: number;
} {
  const start = Math.max(0, Math.trunc(offset) || 0);
  const size = Math.max(1, Math.min(2000, Math.trunc(limit) || 100));
  const page = sessions.slice(start, start + size);
  const hasMore = start + page.length < sessions.length;
  return { page, hasMore, ...(hasMore ? { nextOffset: start + page.length } : {}) };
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

export type GooseScanPayload = ReturnType<typeof buildGooseScanPayload>;

function buildGooseScanPayload(discovery: GooseDiscovery, options: GooseScanRequest) {
  const filtered = filterGooseSessions(discovery.sessions, options.gooseQuery);
  const { page, hasMore, nextOffset } = paginateGooseSessions(filtered, options.gooseOffset ?? 0, options.gooseLimit ?? 100);
  const warnings = [...discovery.warnings];
  if (filtered.length === 0 && options.gooseQuery?.trim()) {
    warnings.push(`没有匹配「${options.gooseQuery.trim()}」的 goose 会话。`);
  }
  if (discovery.auth.configured && discovery.auth.method === "config") {
    warnings.push("credential 由 goose 自己管理（系统钥匙串或 secrets.yaml），Rabi 只确认 provider/model 已配置。");
  }
  return {
    installed: discovery.installed,
    launchKind: discovery.launchKind,
    binPath: discovery.binPath,
    ...(discovery.version ? { version: discovery.version } : {}),
    configFile: discovery.paths.configFile,
    secretsFile: discovery.paths.secretsFile,
    dataDir: discovery.paths.dataDir,
    sessionsDb: discovery.paths.sessionsDb,
    sessionDbPresent: discovery.sessionDbPresent,
    sessionSource: discovery.sessionSource,
    installCommand: discovery.installCommand,
    provider: discovery.auth.provider ?? "",
    model: discovery.auth.model ?? "",
    loginCommand: discovery.auth.loginCommand,
    // Shared AgentScanResult.auth shape: `loggedIn` means "a provider is configured".
    // goose stores the credential itself in its own keyring/secrets, so Rabi cannot
    // honestly claim more than that.
    auth: toGooseScanAuth(discovery.auth),
    authDetails: discovery.auth.details,
    authMethod: discovery.auth.method,
    projects: discovery.projects.map(toGooseScanProject),
    sessions: page.map(toGooseScanSession),
    sessionPage: {
      offset: Math.max(0, Math.trunc(options.gooseOffset ?? 0) || 0),
      limit: Math.max(1, Math.trunc(options.gooseLimit ?? 100) || 100),
      returned: page.length,
      hasMore,
      ...(nextOffset !== undefined ? { nextOffset } : {})
    },
    sessionCount: filtered.length,
    warnings: [...new Set(warnings)]
  };
}

/** The scan worker entry: one owner reads its own platform, never a prompt or a new session. */
export async function scanGooseAgentAdapter(
  ctx: AgentManagerApiContext,
  options: (AgentScanOptions & GooseScanRequest) = {}
): Promise<{ agents: { goose: GooseScanPayload & ReturnType<typeof agentScanManifestFields> }; cwdOptions: string[] }> {
  const discovery = await discoverGoose({
    ...(options.gooseBin?.trim() ? { bin: options.gooseBin.trim() } : {}),
    ...(options.gooseLimit !== undefined ? { sessionLimit: Math.max(1, Math.min(2000, options.gooseLimit)) } : {}),
    runner: spawnGooseProbe
  });
  const payload = buildGooseScanPayload(discovery, options);
  const scan = { ...agentScanManifestFields("goose", ctx.manifest), ...payload };
  const rootDir = ctx.rootDir;
  const cwdOptions = uniquePaths([
    ...payload.projects.map(project => project.path),
    ...payload.sessions.map(session => session.projectPath),
    rootDir
  ]).filter(value => {
    try { return fs.statSync(value).isDirectory(); } catch { return false; }
  });
  return { agents: { goose: scan }, cwdOptions };
}

/** Read-only status used by the settings card and the control operation. */
export async function getGooseStatus(): Promise<Record<string, unknown>> {
  const discovery = await discoverGoose({ runner: spawnGooseProbe });
  return {
    installed: discovery.installed,
    launchKind: discovery.launchKind,
    binPath: discovery.binPath,
    ...(discovery.version ? { version: discovery.version } : {}),
    configFile: discovery.paths.configFile,
    configFileExists: discovery.paths.configFileExists,
    secretsFile: discovery.paths.secretsFile,
    dataDir: discovery.paths.dataDir,
    sessionsDb: discovery.paths.sessionsDb,
    sessionDbPresent: discovery.sessionDbPresent,
    sessionSource: discovery.sessionSource,
    installCommand: discovery.installCommand,
    auth: discovery.auth,
    projectCount: discovery.projects.length,
    sessionCount: discovery.sessions.length,
    warnings: discovery.warnings
  };
}

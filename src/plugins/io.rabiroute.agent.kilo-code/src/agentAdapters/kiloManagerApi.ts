import fs from "node:fs";
import path from "node:path";
import type {
  AgentManagerApiContext,
  AgentScanOptions,
  AgentScanProject,
  AgentScanResult
} from "@rabiroute/host-api/agentAdapters/managerTypes";
import {
  agentScanManifestFields,
  collectAgentCwdOptions,
  getRuntimeList,
  projectOptionsFromPaths
} from "@rabiroute/host-api/agentAdapters/managerScanShared";
import {
  KILO_CLI_DOC_URL,
  KILO_EXTENSION_ID,
  KILO_INSTALL_COMMAND,
  KILO_JETBRAINS_URL,
  KILO_MARKETPLACE_URL,
  KILO_NPM_PACKAGE,
  KILO_NPM_URL,
  KILO_RELEASES_URL,
  KILO_REPO_URL,
  KILO_SESSION_LIMIT,
  discoverKiloEnvironment,
  type KiloDataFacts,
  type KiloDeliveryCapabilities,
  type KiloEnvironment
} from "../kiloDiscovery.js";
import { readKiloSessionList, type KiloSessionListResult } from "../kiloCli.js";
import { toKiloScanSessions } from "../kiloSessions.js";

/** Detail block owned by this card; the shared Agent scan contract stays unchanged. */
export type KiloScanDetail = Readonly<{
  cli: KiloEnvironment["cli"];
  extension: KiloEnvironment["extension"];
  auth: KiloEnvironment["auth"];
  capabilities: KiloDeliveryCapabilities;
  paths: KiloDataFacts;
  install: Readonly<{
    command: string;
    npmPackage: string;
    documentationUrl: string;
    cliDocsUrl: string;
    npmUrl: string;
    repositoryUrl: string;
    releasesUrl: string;
    marketplaceUrl: string;
    jetbrainsUrl: string;
    extensionId: string;
  }>;
  /** Real local interfaces that are deliberately NOT this adapter's delivery path. */
  interfaces: Readonly<{
    localServer: Readonly<{ command: string; isDeliveryPath: false; protocol: string }>;
    acp: Readonly<{ command: string; isDeliveryPath: false }>;
    mcp: Readonly<{ direction: "outbound-tools"; isDeliveryPath: false }>;
  }>;
  sessions: Readonly<{ attempted: boolean; ok: boolean; error: string; limit: number; returned: number; scope: "all-projects" }>;
}>;

export type KiloScanResult = AgentScanResult & Readonly<{ kilo: KiloScanDetail }>;

export type KiloScanResponse = Readonly<{
  agents: { kiloCode: KiloScanResult };
  cwdOptions: string[];
}>;

/** Test seams: production always uses the native discovery and session reads below. */
export type KiloScanDeps = Readonly<{
  discover?: typeof discoverKiloEnvironment;
  readSessions?: () => Promise<KiloSessionListResult>;
}>;

function routeKiloBins(ctx: AgentManagerApiContext): string[] {
  const bins: string[] = [];
  for (const runtime of getRuntimeList(ctx)) {
    const definition = runtime.definition as Record<string, unknown> | undefined;
    const bin = definition?.["kiloBin"];
    if (typeof bin === "string" && bin.trim()) bins.push(bin.trim());
  }
  return [...new Set(bins)];
}

function missingRouteBinWarning(routeBins: readonly string[]): string[] {
  const missing = routeBins.filter(bin => !fs.existsSync(bin));
  return missing.length
    ? missing.map(bin => `当前 Route 指定的 Kilo Code CLI 路径不存在：${bin}。请重新扫描并改回 PATH 或 npm 全局目录里的 kilo。`)
    : [];
}

function candidateEntries(environment: KiloEnvironment, routeBins: readonly string[]): Array<{ label: string; path?: string; url?: string }> {
  const candidates: Array<{ label: string; path?: string; url?: string }> = [];
  if (environment.cli.bin) {
    const source = environment.cli.binSource === "route"
      ? "Route 指定"
      : environment.cli.binSource === "npm-global"
        ? "npm 全局"
        : environment.cli.binSource === "env"
          ? "KILO_BIN"
          : "PATH";
    candidates.push({ label: `已发现 ${source} kilo`, path: environment.cli.bin });
  }
  for (const bin of routeBins) candidates.push({ label: "Route 指定路径", path: bin });
  for (const dir of environment.extension.extensionDirs) {
    candidates.push({ label: "Kilo Code 编辑器扩展（仅查看入口，不接收消息）", path: dir });
  }
  for (const dir of environment.extension.storageDirs) {
    candidates.push({ label: "扩展 globalStorage（与 CLI 共用会话库）", path: dir });
  }
  candidates.push({ label: `安装命令：${KILO_INSTALL_COMMAND}`, url: KILO_NPM_URL });
  candidates.push({ label: "Kilo Code CLI 文档", url: KILO_CLI_DOC_URL });
  candidates.push({ label: "Kilo Code 源码仓库", url: KILO_REPO_URL });
  candidates.push({ label: "GitHub Releases（预编译二进制）", url: KILO_RELEASES_URL });
  candidates.push({ label: "VS Code 扩展市场", url: KILO_MARKETPLACE_URL });
  candidates.push({ label: "JetBrains 插件", url: KILO_JETBRAINS_URL });
  return candidates;
}

function authMessage(environment: KiloEnvironment): string {
  if (!environment.cli.detected) {
    return `未检测到 Kilo Code CLI，无法投递；先执行 \`${KILO_INSTALL_COMMAND}\` 安装，再运行 \`kilo auth login\` 登录。`;
  }
  return environment.auth.detail;
}

function uniqueProjectPaths(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const key = process.platform === "win32" ? trimmed.replace(/\\/g, "/").toLowerCase() : trimmed.replace(/\\/g, "/");
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

/**
 * Read-only scan owned by this package.
 *
 * Capability flags are declared from what the environment can actually do:
 * - the CLI gives one real delivery path, `kilo session list` gives real sessions
 *   and `--session` gives real continuation, so those flags follow `cli.detected`;
 * - the IDE extension shares the same store but is not a delivery entry, so it
 *   never raises `canDeliver` and never produces a session row.
 *
 * Sessions are only reported when the list read actually succeeded, and an empty
 * list is only reported as "no sessions" after a successful read.
 */
export async function scanKiloAgentAdapter(
  ctx: AgentManagerApiContext,
  options: AgentScanOptions = {},
  deps: KiloScanDeps = {}
): Promise<KiloScanResponse> {
  void options;
  const discover = deps.discover ?? discoverKiloEnvironment;
  const runtimes = getRuntimeList(ctx);
  const routeBins = routeKiloBins(ctx);
  const existingRouteBin = routeBins.find(bin => fs.existsSync(bin)) ?? "";
  const cwdOptions = collectAgentCwdOptions(ctx.rootDir, runtimes, ["kiloCwd"]);

  // The data directory is not a Route field: Kilo Code has no `KILO_DATA_DIR`, and the
  // CLI child inherits this process's environment, so scanning and delivering always see
  // the same XDG-selected store.
  const environment = await discover(existingRouteBin ? { routeBin: existingRouteBin } : {});
  const warnings = [...new Set([...environment.warnings, ...missingRouteBinWarning(routeBins)])];

  let sessionResult: KiloSessionListResult | undefined;
  let sessionsAttempted = false;
  if (environment.cli.detected) {
    sessionsAttempted = true;
    sessionResult = deps.readSessions
      ? await deps.readSessions()
      : await readKiloSessionList({ bin: environment.cli.bin, limit: KILO_SESSION_LIMIT });
    if (!sessionResult.ok) {
      warnings.push(`读取 Kilo Code 会话列表失败：${sessionResult.error}。会话下拉暂不可用；投递仍可用，已保存的会话 ID 不会因这次读取失败而失效。`);
    }
  }

  const records = sessionResult?.ok ? sessionResult.records : [];
  const sessions = environment.cli.detected ? toKiloScanSessions(records) : [];
  const discoveredProjects = uniqueProjectPaths([
    ...sessions.flatMap(session => (session.projectPath ? [session.projectPath] : [])),
    ...cwdOptions
  ]);
  const projects: AgentScanProject[] = ctx.projects ?? projectOptionsFromPaths(discoveredProjects);

  if (environment.cli.detected && sessionResult?.ok && sessions.length === 0) {
    warnings.push("Kilo Code CLI 已安装，但 `kilo session list` 还没有任何会话：先手动运行一次 `kilo run \"…\"`，这里才会出现可续接的会话。");
  }

  const result: KiloScanResult = {
    ...agentScanManifestFields("kiloCode", ctx.manifest),
    installed: environment.cli.detected,
    installCandidates: candidateEntries(environment, routeBins),
    auth: {
      required: true,
      loggedIn: environment.auth.loggedIn,
      message: authMessage(environment)
    },
    projects,
    // Real rows only: an unreadable list is reported through `kilo.sessions.ok=false`
    // and the warnings above instead of being presented as "no sessions".
    sessions,
    sessionPage: {
      offset: 0,
      limit: KILO_SESSION_LIMIT,
      returned: sessions.length,
      hasMore: records.length >= KILO_SESSION_LIMIT
    },
    warnings,
    binPath: environment.cli.bin,
    statePath: environment.data.dataDir,
    transport: { protocol: "process", mode: "kilo-cli-one-shot" },
    host: { name: "Kilo Code CLI", required: true },
    kilo: {
      cli: environment.cli,
      extension: environment.extension,
      auth: environment.auth,
      capabilities: environment.capabilities,
      paths: environment.data,
      install: {
        command: KILO_INSTALL_COMMAND,
        npmPackage: KILO_NPM_PACKAGE,
        documentationUrl: KILO_CLI_DOC_URL,
        cliDocsUrl: KILO_CLI_DOC_URL,
        npmUrl: KILO_NPM_URL,
        repositoryUrl: KILO_REPO_URL,
        releasesUrl: KILO_RELEASES_URL,
        marketplaceUrl: KILO_MARKETPLACE_URL,
        jetbrainsUrl: KILO_JETBRAINS_URL,
        extensionId: KILO_EXTENSION_ID
      },
      interfaces: {
        localServer: { command: "kilo serve --port 0", isDeliveryPath: false, protocol: "http+sse" },
        acp: { command: "kilo acp", isDeliveryPath: false },
        mcp: { direction: "outbound-tools", isDeliveryPath: false }
      },
      sessions: {
        attempted: sessionsAttempted,
        ok: sessionResult?.ok === true,
        error: sessionResult && !sessionResult.ok ? sessionResult.error : "",
        limit: KILO_SESSION_LIMIT,
        returned: records.length,
        scope: "all-projects"
      }
    }
  };
  return { agents: { kiloCode: result }, cwdOptions };
}

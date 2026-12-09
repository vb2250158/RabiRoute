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
  CLINE_DOC_URL,
  CLINE_EXTENSION_ID,
  CLINE_HISTORY_LIMIT,
  CLINE_HUB_DASHBOARD_DEFAULT_URL,
  CLINE_INSTALL_COMMAND,
  CLINE_MARKETPLACE_URL,
  CLINE_NPM_URL,
  CLINE_REPO_URL,
  discoverClineEnvironment,
  type ClineDeliveryCapabilities,
  type ClineEnvironment
} from "../clineDiscovery.js";
import { readClineHistory, type ClineHistoryReadResult } from "../clineCli.js";
import { toClineScanSessions } from "../clineSessions.js";

/** Detail block owned by this card; the shared Agent scan contract stays unchanged. */
export type ClineScanDetail = Readonly<{
  cli: ClineEnvironment["cli"];
  extension: ClineEnvironment["extension"];
  auth: ClineEnvironment["auth"];
  capabilities: ClineDeliveryCapabilities;
  paths: Readonly<{ clineHome: string; dataDir: string; sessionsDbPath: string; providersPath: string; logPath: string }>;
  install: Readonly<{
    command: string;
    documentationUrl: string;
    npmUrl: string;
    repositoryUrl: string;
    marketplaceUrl: string;
    extensionId: string;
  }>;
  hub: Readonly<{ dashboardUrl: string; isDeliveryPath: false }>;
  history: Readonly<{ attempted: boolean; ok: boolean; error: string; limit: number; returned: number }>;
}>;

export type ClineScanResult = AgentScanResult & Readonly<{ cline: ClineScanDetail }>;

export type ClineScanResponse = Readonly<{
  agents: { cline: ClineScanResult };
  cwdOptions: string[];
}>;

/** Test seams: production always uses the native discovery and history reads below. */
export type ClineScanDeps = Readonly<{
  discover?: typeof discoverClineEnvironment;
  readHistory?: () => Promise<ClineHistoryReadResult>;
}>;

function routeClineBins(ctx: AgentManagerApiContext): string[] {
  const bins: string[] = [];
  for (const runtime of getRuntimeList(ctx)) {
    const definition = runtime.definition as Record<string, unknown> | undefined;
    for (const key of ["clineBin"]) {
      const bin = definition?.[key];
      if (typeof bin === "string" && bin.trim()) bins.push(bin.trim());
    }
  }
  return [...new Set(bins)];
}

function missingRouteBinWarning(routeBins: readonly string[]): string[] {
  const missing = routeBins.filter(bin => !fs.existsSync(bin));
  return missing.length
    ? missing.map(bin => `当前 Route 指定的 Cline CLI 路径不存在：${bin}。请重新扫描并改回 PATH 或 npm 全局目录里的 cline。`)
    : [];
}

function candidateEntries(environment: ClineEnvironment, routeBins: readonly string[]): Array<{ label: string; path?: string; url?: string }> {
  const candidates: Array<{ label: string; path?: string; url?: string }> = [];
  if (environment.cli.bin) {
    const source = environment.cli.binSource === "route" ? "Route 指定" : environment.cli.binSource === "npm-global" ? "npm 全局" : "本机";
    candidates.push({ label: `已发现 ${source} cline`, path: environment.cli.bin });
  }
  for (const bin of routeBins) candidates.push({ label: "Route 指定路径", path: bin });
  for (const dir of environment.extension.extensionDirs) {
    candidates.push({ label: "Cline VS Code 扩展（仅查看入口，不可注入）", path: dir });
  }
  for (const dir of environment.extension.taskDirs) {
    candidates.push({ label: "扩展任务目录（只读，不是 CLI 会话）", path: dir });
  }
  candidates.push({ label: `安装命令：${CLINE_INSTALL_COMMAND}`, url: CLINE_NPM_URL });
  candidates.push({ label: "Cline CLI 文档", url: CLINE_DOC_URL });
  candidates.push({ label: "Cline 源码仓库", url: CLINE_REPO_URL });
  candidates.push({ label: "VS Code 扩展市场", url: CLINE_MARKETPLACE_URL });
  return candidates;
}

function authMessage(environment: ClineEnvironment): string {
  if (!environment.cli.detected) {
    return `未检测到 Cline CLI，无法投递；先执行 \`${CLINE_INSTALL_COMMAND}\` 安装，再运行 \`cline auth\` 登录。`;
  }
  return environment.auth.loggedIn
    ? environment.auth.detail
    : environment.auth.detail;
}

function projectPaths(environment: ClineEnvironment, cwdOptions: readonly string[], sessionPaths: readonly string[]): string[] {
  const values = [
    ...sessionPaths,
    ...cwdOptions,
    ...(environment.cli.detected ? [path.dirname(environment.dataDir)] : [])
  ].filter(value => value.trim() !== "");
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const key = process.platform === "win32" ? value.replace(/\\/g, "/").toLowerCase() : value.replace(/\\/g, "/");
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(value);
  }
  return result;
}

/**
 * Read-only scan owned by this package.
 *
 * Capability flags are declared from what the environment can actually do:
 * - the CLI gives one real delivery path, `cline history` gives real sessions and
 *   `--id` gives real continuation, so those flags follow `cli.detected`;
 * - the VS Code extension can only be opened, so it never raises `canDeliver` and
 *   never produces a session row.
 *
 * Sessions are only reported when the history read actually succeeded, and callers
 * must not treat an empty list as "no sessions exist here" when it did not.
 */
export async function scanClineAgentAdapter(
  ctx: AgentManagerApiContext,
  options: AgentScanOptions = {},
  deps: ClineScanDeps = {}
): Promise<ClineScanResponse> {
  void options;
  const discover = deps.discover ?? discoverClineEnvironment;
  const runtimes = getRuntimeList(ctx);
  const routeBins = routeClineBins(ctx);
  const existingRouteBin = routeBins.find(bin => fs.existsSync(bin)) ?? "";
  const cwdOptions = collectAgentCwdOptions(ctx.rootDir, runtimes, ["clineCwd"]);

  const environment = await discover({ routeBin: existingRouteBin });
  const warnings = [...new Set([...environment.warnings, ...missingRouteBinWarning(routeBins)])];

  let historyResult: ClineHistoryReadResult | undefined;
  let historyAttempted = false;
  if (environment.cli.detected) {
    historyAttempted = true;
    historyResult = deps.readHistory
      ? await deps.readHistory()
      : await readClineHistory({ bin: environment.cli.bin, limit: CLINE_HISTORY_LIMIT });
    if (!historyResult.ok) {
      warnings.push(`读取 Cline 会话列表失败：${historyResult.error}。会话下拉暂不可用；投递仍可用，已有会话不会因这次读取失败而失效。`);
    }
  }

  const records = historyResult?.ok ? historyResult.records : [];
  const sessions = environment.cli.detected ? toClineScanSessions(records) : [];
  const discoveredProjects = projectPaths(
    environment,
    cwdOptions,
    sessions.flatMap(session => (session.projectPath ? [session.projectPath] : []))
  );
  const projects: AgentScanProject[] = ctx.projects ?? projectOptionsFromPaths([...new Set(discoveredProjects)]);

  if (environment.cli.detected && historyResult?.ok && sessions.length === 0) {
    warnings.push("Cline CLI 已安装，但 `cline history` 还没有任何会话：先手动运行一次 `cline \"...\"`，这里才会出现可续接的会话。");
  }

  const result: ClineScanResult = {
    ...agentScanManifestFields("cline", ctx.manifest),
    installed: environment.cli.detected,
    installCandidates: candidateEntries(environment, routeBins),
    auth: {
      required: true,
      loggedIn: environment.auth.loggedIn,
      message: authMessage(environment)
    },
    projects,
    // Real rows only: an unreadable history is reported through `cline.history.ok=false`
    // and the warnings above instead of being presented as "no sessions".
    sessions,
    warnings,
    binPath: environment.cli.bin,
    statePath: environment.dataDir,
    transport: { protocol: "process", mode: "cline-cli-headless" },
    host: { name: "Cline CLI", required: true },
    cline: {
      cli: environment.cli,
      extension: environment.extension,
      auth: environment.auth,
      capabilities: environment.capabilities,
      paths: {
        clineHome: environment.clineHome,
        dataDir: environment.dataDir,
        sessionsDbPath: environment.sessionsDbPath,
        providersPath: environment.providersPath,
        logPath: environment.logPath
      },
      install: {
        command: CLINE_INSTALL_COMMAND,
        documentationUrl: CLINE_DOC_URL,
        npmUrl: CLINE_NPM_URL,
        repositoryUrl: CLINE_REPO_URL,
        marketplaceUrl: CLINE_MARKETPLACE_URL,
        extensionId: CLINE_EXTENSION_ID
      },
      hub: {
        dashboardUrl: CLINE_HUB_DASHBOARD_DEFAULT_URL,
        isDeliveryPath: false
      },
      history: {
        attempted: historyAttempted,
        ok: historyResult?.ok === true,
        error: historyResult && !historyResult.ok ? historyResult.error : "",
        limit: CLINE_HISTORY_LIMIT,
        returned: records.filter(record => !record.isSubagent).length
      }
    }
  };
  return { agents: { cline: result }, cwdOptions };
}

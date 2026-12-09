import fs from "node:fs";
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
  TRAE_CLI_INSTALL_COMMAND,
  TRAE_DOWNLOAD_PAGE_URL,
  TRAE_INSTALL_DOC_URL,
  discoverTraeEnvironment,
  type TraeDeliveryCapabilities,
  type TraeEnvironment
} from "../traeDiscovery.js";

/** Detail block owned by this card; the shared Agent scan contract stays unchanged. */
export type TraeScanDetail = Readonly<{
  cli: TraeEnvironment["cli"];
  ide: TraeEnvironment["ide"];
  auth: TraeEnvironment["auth"];
  capabilities: TraeDeliveryCapabilities;
  paths: Readonly<{ traeHome: string; cliHome: string; stateDir: string; configPath: string; configExists: boolean }>;
  install: Readonly<{ command: string; documentationUrl: string; downloadUrl: string }>;
}>;

export type TraeScanResult = AgentScanResult & Readonly<{ trae: TraeScanDetail }>;

export type TraeScanResponse = Readonly<{
  agents: { trae: TraeScanResult };
  cwdOptions: string[];
}>;

/** Test seam only: production always uses the native discovery above. */
export type TraeScanDeps = Readonly<{ discover?: typeof discoverTraeEnvironment }>;

function routeTraeBins(ctx: AgentManagerApiContext): string[] {
  const bins: string[] = [];
  for (const runtime of getRuntimeList(ctx)) {
    const definition = runtime.definition as Record<string, unknown> | undefined;
    const bin = definition?.traeBin;
    if (typeof bin === "string" && bin.trim()) bins.push(bin.trim());
  }
  return [...new Set(bins)];
}

function missingRouteBinWarning(routeBins: readonly string[]): string[] {
  const missing = routeBins.filter(bin => !fs.existsSync(bin));
  return missing.length
    ? missing.map(bin => `当前 Route 指定的 TraeCode CLI 路径不存在：${bin}。请重新扫描并改回 PATH 或安装目录里的 traecli。`)
    : [];
}

function candidateEntries(environment: TraeEnvironment, routeBins: readonly string[]): Array<{ label: string; path?: string; url?: string }> {
  const candidates: Array<{ label: string; path?: string; url?: string }> = [];
  if (environment.cli.bin) candidates.push({ label: `已发现 ${environment.cli.binSource === "route" ? "Route 指定" : "本机"} traecli`, path: environment.cli.bin });
  if (environment.cli.launcherPath && environment.cli.launcherPath !== environment.cli.bin && fs.existsSync(environment.cli.launcherPath)) {
    candidates.push({ label: "安装器启动脚本", path: environment.cli.launcherPath });
  }
  for (const bin of routeBins) candidates.push({ label: "Route 指定路径", path: bin });
  if (environment.ide.executables.length) {
    for (const executable of environment.ide.executables) candidates.push({ label: "Trae IDE（仅查看入口）", path: executable });
  }
  candidates.push({ label: "TRAE CLI 安装文档", url: TRAE_INSTALL_DOC_URL });
  candidates.push({ label: "TRAE 下载页", url: TRAE_DOWNLOAD_PAGE_URL });
  return candidates;
}

function authMessage(environment: TraeEnvironment): string {
  if (!environment.cli.detected) {
    return "未检测到 TraeCode CLI，无法投递；安装后用 `traecli login` 登录。";
  }
  return environment.auth.loggedIn
    ? "已读到 TraeCode CLI 登录状态。"
    : environment.auth.detail;
}

/**
 * Read-only scan owned by this package. It discovers install/auth/workspace facts and
 * declares capabilities truthfully: `traecli exec` has no session surface, so the scan
 * never reports sessions and the card must not render a session picker.
 *
 * `deps.discover` exists so scan structure and capability fields can be asserted
 * without spawning probes on the host that runs the tests.
 */
export async function scanTraeAgentAdapter(
  ctx: AgentManagerApiContext,
  options: AgentScanOptions = {},
  deps: TraeScanDeps = {}
): Promise<TraeScanResponse> {
  void options;
  const discover = deps.discover ?? discoverTraeEnvironment;
  const runtimes = getRuntimeList(ctx);
  const routeBins = routeTraeBins(ctx);
  const existingRouteBin = routeBins.find(bin => fs.existsSync(bin)) ?? "";
  const cwdOptions = collectAgentCwdOptions(ctx.rootDir, runtimes, ["traeCwd"]);
  const environment = await discover({
    routeCwdOptions: cwdOptions,
    routeBin: existingRouteBin,
    stateRoot: ctx.rootDir
  });
  const projects: AgentScanProject[] = ctx.projects ?? projectOptionsFromPaths([...environment.projectPaths]);
  const warnings = [...new Set([...environment.warnings, ...missingRouteBinWarning(routeBins)])];
  const result: TraeScanResult = {
    ...agentScanManifestFields("trae", ctx.manifest),
    installed: environment.cli.detected,
    installCandidates: candidateEntries(environment, routeBins),
    auth: {
      required: true,
      loggedIn: environment.auth.loggedIn,
      message: authMessage(environment)
    },
    projects,
    // TraeCode CLI `exec` is one-shot: no listable sessions exist for this owner.
    sessions: [],
    warnings,
    trae: {
      cli: environment.cli,
      ide: environment.ide,
      auth: environment.auth,
      capabilities: environment.capabilities,
      paths: {
        traeHome: environment.traeHome,
        cliHome: environment.cliHome,
        stateDir: environment.stateDir,
        configPath: environment.configPath,
        configExists: environment.configExists
      },
      install: {
        command: TRAE_CLI_INSTALL_COMMAND,
        documentationUrl: TRAE_INSTALL_DOC_URL,
        downloadUrl: TRAE_DOWNLOAD_PAGE_URL
      }
    }
  };
  return { agents: { trae: result }, cwdOptions };
}

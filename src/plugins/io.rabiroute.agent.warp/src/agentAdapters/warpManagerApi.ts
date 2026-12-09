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
  WARP_AGENT_CLI_DOCS_URL,
  WARP_AGENT_CLI_QUICKSTART_URL,
  WARP_AGENT_CLI_REFERENCE_URL,
  WARP_DOCS_URL,
  WARP_DOWNLOAD_URL,
  WARP_FILE_LOCATIONS_URL,
  WARP_INSTALL_DOCS_URL,
  WARP_MCP_DOCS_URL,
  WARP_NO_EXTERNAL_API_ISSUE_URL,
  WARP_NO_HOOKS_ISSUE_URL,
  WARP_NO_PANE_INPUT_ISSUE_URL,
  WARP_OZ_CLI_DOCS_URL,
  WARP_URI_SCHEME_DOCS_URL,
  discoverWarpEnvironment,
  type WarpAppFacts,
  type WarpCapabilities,
  type WarpCliFacts,
  type WarpEnvironment,
  type WarpFailure,
  type WarpSurfaceInventory
} from "../warpDiscovery.js";

/** Detail block owned by this card; the shared Agent scan contract stays unchanged. */
export type WarpScanDetail = Readonly<{
  app: WarpAppFacts;
  cli: WarpCliFacts;
  /** Every programmatic surface an integrator might expect, pinned to its observed state. */
  surfaces: WarpSurfaceInventory;
  capabilities: WarpCapabilities;
  blocker: WarpFailure | null;
  /** Every failure class this adapter can report, with the action that resolves it. */
  failures: ReadonlyArray<Readonly<{ kind: string; message: string }>>;
  install: Readonly<{
    downloadUrl: string;
    documentationUrl: string;
    installDocsUrl: string;
    fileLocationsUrl: string;
    uriSchemeDocsUrl: string;
    agentCliDocsUrl: string;
    agentCliQuickstartUrl: string;
    agentCliReferenceUrl: string;
    mcpDocsUrl: string;
    ozCliDocsUrl: string;
    /** Public evidence for each closed surface, so the card can link the source. */
    evidence: Readonly<{
      noHooksIssueUrl: string;
      noPaneInputIssueUrl: string;
      noExternalApiIssueUrl: string;
    }>;
  }>;
}>;

export type WarpScanResult = AgentScanResult & Readonly<{ warp: WarpScanDetail }>;

export type WarpScanResponse = Readonly<{
  agents: { warp: WarpScanResult };
  cwdOptions: string[];
}>;

/** Test seam only: production always uses the native discovery above. */
export type WarpScanDeps = Readonly<{ discover?: typeof discoverWarpEnvironment }>;

/**
 * Failure taxonomy the card renders. Each entry is a real, distinguishable outcome of this
 * adapter; none of them is a session or turn failure, because this adapter never starts one.
 */
export function warpFailureTaxonomy(): WarpScanDetail["failures"] {
  return [
    { kind: "not-installed", message: "未安装：按官方下载页安装 Warp（本端不代为安装），装好后重新扫描。" },
    { kind: "not-logged-in", message: "未登录：Warp 没有公开的本地登录状态查询接口，本端不会假装已登录；请在 Warp 里确认账号状态。" },
    { kind: "no-injection-entry", message: "无可用注入入口：Warp 没有非交互 prompt 参数、本地 HTTP/WS 接口或 Hook，只能人工接力。" },
    { kind: "workspace-missing", message: "workspace 不存在：把工作目录改成已存在的项目目录，或留空让 Warp 使用上次打开的工作区。" },
    { kind: "clipboard-unavailable", message: "剪贴板不可用：手动打开 prompt 文件复制内容。" },
    { kind: "timeout", message: "超时：打开 Warp 的动作超时，手动启动 Warp 后再粘贴剪贴板内容。" }
  ];
}

function routeExecutables(ctx: AgentManagerApiContext): string[] {
  const executables: string[] = [];
  for (const runtime of getRuntimeList(ctx)) {
    // `warpExe`/`warpCwd` are this package's route fields; the shared
    // GatewayDefinitionLike type does not enumerate every adapter's keys.
    const definition = runtime.definition as Record<string, unknown> | undefined;
    const exe = definition?.warpExe;
    if (typeof exe === "string" && exe.trim()) executables.push(exe.trim());
  }
  return [...new Set(executables)];
}

function candidateEntries(environment: WarpEnvironment, routeExes: readonly string[]): NonNullable<AgentScanResult["installCandidates"]> {
  const candidates: NonNullable<AgentScanResult["installCandidates"]> = [];
  const routeSet = new Set(routeExes);
  for (const executable of environment.app.executables) {
    candidates.push({
      label: routeSet.has(executable) ? "Route 指定主程序" : "已发现 Warp 主程序",
      path: executable
    });
  }
  for (const directory of [...environment.app.dataDirs, ...environment.app.configDirs, ...environment.app.stateDirs]) {
    candidates.push({ label: "Warp 文档目录（只读）", path: directory });
  }
  if (environment.cli.launcherPath) {
    candidates.push({ label: "Warp Agent CLI 启动器（只能启动交互式 TUI）", path: environment.cli.launcherPath });
  }
  if (environment.cli.pathLauncher) {
    candidates.push({ label: "PATH 上的 warp（交互式 TUI，不接收 prompt）", path: environment.cli.pathLauncher });
  }
  if (environment.cli.legacyOzLauncher) {
    candidates.push({ label: "PATH 上的 oz（旧云平台 CLI，本端不采用）", path: environment.cli.legacyOzLauncher });
  }
  candidates.push({ label: "Warp 下载页", url: WARP_DOWNLOAD_URL });
  candidates.push({ label: "Warp 安装文档", url: WARP_INSTALL_DOCS_URL });
  candidates.push({ label: "Warp Agent CLI 文档", url: WARP_AGENT_CLI_DOCS_URL });
  candidates.push({ label: "文件与目录位置", url: WARP_FILE_LOCATIONS_URL });
  candidates.push({ label: "warp:// 深链文档", url: WARP_URI_SCHEME_DOCS_URL });
  return candidates;
}

/**
 * Read-only scan owned by this package.
 *
 * Warp cannot be addressed programmatically, so `sessions` is always empty and the card
 * must not render a session picker. `installed` describes the Warp app; the Warp Agent CLI
 * is reported separately because it is a different install target with no prompt channel.
 *
 * `deps.discover` exists so the honest degradation can be asserted without a real Warp
 * installation on the machine that runs the tests.
 */
export async function scanWarpAgentAdapter(
  ctx: AgentManagerApiContext,
  options: AgentScanOptions = {},
  deps: WarpScanDeps = {}
): Promise<WarpScanResponse> {
  void options;
  const discover = deps.discover ?? discoverWarpEnvironment;
  const runtimes = getRuntimeList(ctx);
  const routeExes = routeExecutables(ctx);
  const cwdOptions = collectAgentCwdOptions(ctx.rootDir, runtimes, ["warpCwd"]);
  const environment = await discover({
    routeCwdOptions: cwdOptions,
    routeExe: routeExes[0] ?? "",
    stateRoot: ctx.rootDir
  });
  const projects: AgentScanProject[] = ctx.projects ?? projectOptionsFromPaths([...environment.projectPaths]);
  const result: WarpScanResult = {
    ...agentScanManifestFields("warp", ctx.manifest),
    installed: environment.app.detected,
    installCandidates: candidateEntries(environment, routeExes),
    auth: {
      required: true,
      // No local login probe exists; the field is deliberately absent instead of
      // claiming a state the adapter cannot read.
      message: environment.app.detected
        ? "Warp 没有公开的本地登录状态查询接口：请在 Warp 里确认账号是否可用。登录与否都不改变本端只是人工接力的事实。"
        : "未检测到 Warp，无法判断登录状态。"
    },
    projects,
    // Warp conversations live inside the app pane or the interactive TUI and have no
    // programmable listing.
    sessions: [],
    warnings: [...environment.warnings],
    warp: {
      app: environment.app,
      cli: environment.cli,
      surfaces: environment.surfaces,
      capabilities: environment.capabilities,
      blocker: environment.blocker,
      failures: warpFailureTaxonomy(),
      install: {
        downloadUrl: WARP_DOWNLOAD_URL,
        documentationUrl: WARP_DOCS_URL,
        installDocsUrl: WARP_INSTALL_DOCS_URL,
        fileLocationsUrl: WARP_FILE_LOCATIONS_URL,
        uriSchemeDocsUrl: WARP_URI_SCHEME_DOCS_URL,
        agentCliDocsUrl: WARP_AGENT_CLI_DOCS_URL,
        agentCliQuickstartUrl: WARP_AGENT_CLI_QUICKSTART_URL,
        agentCliReferenceUrl: WARP_AGENT_CLI_REFERENCE_URL,
        mcpDocsUrl: WARP_MCP_DOCS_URL,
        ozCliDocsUrl: WARP_OZ_CLI_DOCS_URL,
        evidence: {
          noHooksIssueUrl: WARP_NO_HOOKS_ISSUE_URL,
          noPaneInputIssueUrl: WARP_NO_PANE_INPUT_ISSUE_URL,
          noExternalApiIssueUrl: WARP_NO_EXTERNAL_API_ISSUE_URL
        }
      }
    }
  };
  return { agents: { warp: result }, cwdOptions };
}

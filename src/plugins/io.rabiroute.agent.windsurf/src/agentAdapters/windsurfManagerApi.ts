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
  WINDSURF_CASCADE_DOCS_URL,
  WINDSURF_DOCS_URL,
  WINDSURF_DOWNLOAD_URL,
  WINDSURF_HOOKS_DOCS_URL,
  WINDSURF_MCP_DOCS_URL,
  WINDSURF_NEXT_DOWNLOAD_URL,
  discoverWindsurfEnvironment,
  type WindsurfCapabilities,
  type WindsurfCodeiumFacts,
  type WindsurfEnvironment,
  type WindsurfFailure,
  type WindsurfIdeFacts
} from "../windsurfDiscovery.js";

/** Detail block owned by this card; the shared Agent scan contract stays unchanged. */
export type WindsurfScanDetail = Readonly<{
  ide: WindsurfIdeFacts;
  codeium: WindsurfCodeiumFacts;
  capabilities: WindsurfCapabilities;
  blocker: WindsurfFailure | null;
  /** Every failure class this adapter can report, with the action that resolves it. */
  failures: ReadonlyArray<Readonly<{ kind: string; message: string }>>;
  install: Readonly<{
    downloadUrl: string;
    nextDownloadUrl: string;
    documentationUrl: string;
    cascadeDocsUrl: string;
    hooksDocsUrl: string;
    mcpDocsUrl: string;
  }>;
}>;

export type WindsurfScanResult = AgentScanResult & Readonly<{ windsurf: WindsurfScanDetail }>;

export type WindsurfScanResponse = Readonly<{
  agents: { windsurf: WindsurfScanResult };
  cwdOptions: string[];
}>;

/** Test seam only: production always uses the native discovery above. */
export type WindsurfScanDeps = Readonly<{ discover?: typeof discoverWindsurfEnvironment }>;

/**
 * Failure taxonomy the card renders. Each entry is a real, distinguishable outcome of
 * this adapter; none of them is a session or turn failure, because this adapter never
 * starts one.
 */
export function windsurfFailureTaxonomy(): WindsurfScanDetail["failures"] {
  return [
    { kind: "not-installed", message: "未安装：按官方下载页安装 Windsurf（本端不代为安装），装好后重新扫描。" },
    { kind: "not-logged-in", message: "未登录：Windsurf 没有公开的本地登录状态查询接口，本端不会假装已登录；请在 IDE 里确认账号状态。" },
    { kind: "no-injection-entry", message: "无可用注入入口：Windsurf 不提供 Agent CLI 或本地 prompt API，只能人工接力。" },
    { kind: "workspace-missing", message: "workspace 不存在：把工作目录改成已存在的项目目录，或留空让 IDE 使用上次打开的工作区。" },
    { kind: "timeout", message: "超时：打开编辑器的动作超时，手动启动 Windsurf 后再粘贴剪贴板内容。" }
  ];
}

function routeExecutables(ctx: AgentManagerApiContext): string[] {
  const executables: string[] = [];
  for (const runtime of getRuntimeList(ctx)) {
    const definition = runtime.definition as Record<string, unknown> | undefined;
    const exe = definition?.windsurfExe;
    if (typeof exe === "string" && exe.trim()) executables.push(exe.trim());
  }
  return [...new Set(executables)];
}

function candidateEntries(environment: WindsurfEnvironment, routeExes: readonly string[]): NonNullable<AgentScanResult["installCandidates"]> {
  const candidates: NonNullable<AgentScanResult["installCandidates"]> = [];
  const routeSet = new Set(routeExes);
  for (const executable of environment.ide.executables) {
    candidates.push({
      label: routeSet.has(executable) ? "Route 指定主程序" : "已发现 Windsurf 主程序",
      path: executable
    });
  }
  for (const directory of environment.ide.installDirs) {
    candidates.push({ label: "安装目录", path: directory });
  }
  if (environment.ide.pathLauncher) {
    candidates.push({ label: "PATH 启动器（只能启动编辑器）", path: environment.ide.pathLauncher });
  }
  candidates.push({ label: "Windsurf 下载页", url: WINDSURF_DOWNLOAD_URL });
  candidates.push({ label: "Windsurf Next 下载页", url: WINDSURF_NEXT_DOWNLOAD_URL });
  candidates.push({ label: "Windsurf 安装文档", url: WINDSURF_DOCS_URL });
  candidates.push({ label: "Cascade 文档", url: WINDSURF_CASCADE_DOCS_URL });
  return candidates;
}

/**
 * Read-only scan owned by this package.
 *
 * Windsurf cannot be addressed programmatically, so `sessions` is always empty and the
 * card must not render a session picker. `installed` describes the editor only; there
 * is no separate CLI to report as installed or missing.
 *
 * `deps.discover` exists so the honest degradation can be asserted without a real
 * Windsurf installation on the machine that runs the tests.
 */
export async function scanWindsurfAgentAdapter(
  ctx: AgentManagerApiContext,
  options: AgentScanOptions = {},
  deps: WindsurfScanDeps = {}
): Promise<WindsurfScanResponse> {
  void options;
  const discover = deps.discover ?? discoverWindsurfEnvironment;
  const runtimes = getRuntimeList(ctx);
  const routeExes = routeExecutables(ctx);
  const cwdOptions = collectAgentCwdOptions(ctx.rootDir, runtimes, ["windsurfCwd"]);
  const environment = await discover({
    routeCwdOptions: cwdOptions,
    routeExe: routeExes[0] ?? "",
    stateRoot: ctx.rootDir
  });
  const projects: AgentScanProject[] = ctx.projects ?? projectOptionsFromPaths([...environment.projectPaths]);
  const result: WindsurfScanResult = {
    ...agentScanManifestFields("windsurf", ctx.manifest),
    installed: environment.ide.detected,
    installCandidates: candidateEntries(environment, routeExes),
    auth: {
      required: true,
      // No local login probe exists; the field is deliberately absent instead of
      // claiming a state the adapter cannot read.
      message: environment.ide.detected
        ? "Windsurf 没有公开的本地登录状态查询接口：请在 IDE 里确认账号是否可用。登录与否都不改变本端只是人工接力的事实。"
        : "未检测到 Windsurf，无法判断登录状态。"
    },
    projects,
    // Cascade sessions live inside the editor and have no programmable listing.
    sessions: [],
    warnings: [...environment.warnings],
    windsurf: {
      ide: environment.ide,
      codeium: environment.codeium,
      capabilities: environment.capabilities,
      blocker: environment.blocker,
      failures: windsurfFailureTaxonomy(),
      install: {
        downloadUrl: WINDSURF_DOWNLOAD_URL,
        nextDownloadUrl: WINDSURF_NEXT_DOWNLOAD_URL,
        documentationUrl: WINDSURF_DOCS_URL,
        cascadeDocsUrl: WINDSURF_CASCADE_DOCS_URL,
        hooksDocsUrl: WINDSURF_HOOKS_DOCS_URL,
        mcpDocsUrl: WINDSURF_MCP_DOCS_URL
      }
    }
  };
  return { agents: { windsurf: result }, cwdOptions };
}

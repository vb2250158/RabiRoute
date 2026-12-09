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
  ZED_ACP_URL,
  ZED_AGENTS_DOCS_URL,
  ZED_CLI_DOCS_URL,
  ZED_DOWNLOAD_URL,
  ZED_EXTERNAL_AGENTS_DOCS_URL,
  ZED_INSTALL_DOCS_URL,
  ZED_TERMINAL_THREADS_DOCS_URL,
  ZED_WINDOWS_URL,
  discoverZedEnvironment,
  type ZedAgentServersFacts,
  type ZedCapabilities,
  type ZedCliFacts,
  type ZedEditorFacts,
  type ZedEnvironment,
  type ZedFailure,
  type ZedLayoutFacts
} from "../zedDiscovery.js";

/** Detail block owned by this card; the shared Agent scan contract stays unchanged. */
export type ZedScanDetail = Readonly<{
  cli: ZedCliFacts;
  editor: ZedEditorFacts;
  layout: ZedLayoutFacts;
  agentServers: ZedAgentServersFacts;
  capabilities: ZedCapabilities;
  blocker: ZedFailure | null;
  /** Every failure class this adapter can report, with the action that resolves it. */
  failures: ReadonlyArray<Readonly<{ kind: string; message: string }>>;
  install: Readonly<{
    downloadUrl: string;
    windowsUrl: string;
    installDocsUrl: string;
    cliDocsUrl: string;
    agentsDocsUrl: string;
    externalAgentsDocsUrl: string;
    terminalThreadsDocsUrl: string;
    acpUrl: string;
  }>;
}>;

export type ZedScanResult = AgentScanResult & Readonly<{ zed: ZedScanDetail }>;

export type ZedScanResponse = Readonly<{
  agents: { zed: ZedScanResult };
  cwdOptions: string[];
}>;

/** Test seam only: production always uses the native discovery above. */
export type ZedScanDeps = Readonly<{ discover?: typeof discoverZedEnvironment }>;

/**
 * Failure taxonomy the card renders. Each entry is a real, distinguishable outcome of
 * this adapter; none of them is a session or turn failure, because this adapter never
 * starts one.
 */
export function zedFailureTaxonomy(): ZedScanDetail["failures"] {
  return [
    { kind: "not-installed", message: "未安装：按官方下载页安装 Zed（本端不代为安装），装好后重新扫描。" },
    { kind: "not-logged-in", message: "未登录：Zed 没有公开的本地登录状态查询接口，本端不会假装已登录；请在编辑器里确认账号或自带 API key。" },
    { kind: "no-injection-entry", message: "无可用注入入口：Zed 是 ACP 客户端，只启动和托管 Agent 子进程，不提供接收 prompt 的本地端口、CLI 或扩展缝。" },
    { kind: "cli-missing", message: "缺少 zed CLI：只找到主程序时无法传入工作目录参数；按 CLI 文档把安装目录加入 PATH，或直接填写 CLI 路径。" },
    { kind: "workspace-missing", message: "workspace 不存在：把工作目录改成已存在的项目目录，或留空让编辑器使用上次打开的工作区。" },
    { kind: "clipboard-unavailable", message: "剪贴板不可用：手动打开 prompt 文件复制内容。" },
    { kind: "timeout", message: "超时：打开编辑器的动作超时，手动启动 Zed 后再粘贴剪贴板内容。" }
  ];
}

function routeExecutables(ctx: AgentManagerApiContext): string[] {
  const executables: string[] = [];
  for (const runtime of getRuntimeList(ctx)) {
    const definition = runtime.definition as Record<string, unknown> | undefined;
    const exe = definition?.zedExe;
    if (typeof exe === "string" && exe.trim()) executables.push(exe.trim());
  }
  return [...new Set(executables)];
}

function candidateEntries(environment: ZedEnvironment, routeExes: readonly string[]): NonNullable<AgentScanResult["installCandidates"]> {
  const candidates: NonNullable<AgentScanResult["installCandidates"]> = [];
  const routeSet = new Set(routeExes);
  for (const executable of environment.cli.executables) {
    candidates.push({
      label: routeSet.has(executable) ? "Route 指定 CLI" : "已发现 zed CLI（只能打开编辑器）",
      path: executable
    });
  }
  for (const executable of environment.editor.appExecutables) {
    candidates.push({ label: "已发现 Zed 主程序", path: executable });
  }
  for (const directory of environment.editor.installDirs) {
    candidates.push({ label: "安装目录", path: directory });
  }
  if (environment.cli.pathLauncher) {
    candidates.push({ label: "PATH 启动器（只能启动编辑器）", path: environment.cli.pathLauncher });
  }
  candidates.push({ label: "Zed 下载页", url: ZED_DOWNLOAD_URL });
  candidates.push({ label: "Zed Windows 说明", url: ZED_WINDOWS_URL });
  candidates.push({ label: "Zed 安装文档", url: ZED_INSTALL_DOCS_URL });
  candidates.push({ label: "CLI 参考", url: ZED_CLI_DOCS_URL });
  return candidates;
}

/**
 * Read-only scan owned by this package.
 *
 * Zed cannot be addressed programmatically: it is the ACP client that spawns agents, so
 * `sessions` is always empty and the card must not render a session picker. `installed`
 * describes the editor; the CLI and the GUI binary are reported separately because only
 * the CLI has documented path/argv semantics.
 *
 * `deps.discover` exists so the honest degradation can be asserted without a real Zed
 * installation on the machine that runs the tests.
 */
export async function scanZedAgentAdapter(
  ctx: AgentManagerApiContext,
  options: AgentScanOptions = {},
  deps: ZedScanDeps = {}
): Promise<ZedScanResponse> {
  void options;
  const discover = deps.discover ?? discoverZedEnvironment;
  const runtimes = getRuntimeList(ctx);
  const routeExes = routeExecutables(ctx);
  const cwdOptions = collectAgentCwdOptions(ctx.rootDir, runtimes, ["zedCwd"]);
  const environment = await discover({
    routeCwdOptions: cwdOptions,
    routeExe: routeExes[0] ?? "",
    stateRoot: ctx.rootDir
  });
  const projects: AgentScanProject[] = ctx.projects ?? projectOptionsFromPaths([...environment.projectPaths]);
  const result: ZedScanResult = {
    ...agentScanManifestFields("zed", ctx.manifest),
    installed: environment.editor.detected,
    installCandidates: candidateEntries(environment, routeExes),
    auth: {
      required: true,
      // No local sign-in probe exists; the field is deliberately absent instead of
      // claiming a state the adapter cannot read.
      message: environment.editor.detected
        ? "Zed 没有公开的本地登录状态查询接口：请在编辑器里确认是否已登录 Zed 账号，或是否配置了自带 API key / 本地模型。登录与否都不改变本端只是人工接力的事实。"
        : "未检测到 Zed，无法判断登录状态。"
    },
    projects,
    // Agent Panel threads live inside the editor; Zed starts agents, it does not accept
    // prompts from them.
    sessions: [],
    warnings: [...environment.warnings],
    zed: {
      cli: environment.cli,
      editor: environment.editor,
      layout: environment.layout,
      agentServers: environment.agentServers,
      capabilities: environment.capabilities,
      blocker: environment.blocker,
      failures: zedFailureTaxonomy(),
      install: {
        downloadUrl: ZED_DOWNLOAD_URL,
        windowsUrl: ZED_WINDOWS_URL,
        installDocsUrl: ZED_INSTALL_DOCS_URL,
        cliDocsUrl: ZED_CLI_DOCS_URL,
        agentsDocsUrl: ZED_AGENTS_DOCS_URL,
        externalAgentsDocsUrl: ZED_EXTERNAL_AGENTS_DOCS_URL,
        terminalThreadsDocsUrl: ZED_TERMINAL_THREADS_DOCS_URL,
        acpUrl: ZED_ACP_URL
      }
    }
  };
  return { agents: { zed: result }, cwdOptions };
}

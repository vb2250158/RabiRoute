import fs from "node:fs";
import path from "node:path";
import type {
  AgentManagerApiContext,
  AgentScanOptions,
  AgentScanProject,
  AgentScanResult,
  AgentScanSession
} from "@rabiroute/host-api/agentAdapters/managerTypes";
import {
  agentScanManifestFields,
  collectAgentCwdOptions,
  getRuntimeList,
  projectOptionsFromPaths
} from "@rabiroute/host-api/agentAdapters/managerScanShared";
import {
  ROO_CODE_CLI_MIN_NODE_MAJOR,
  ROO_CODE_CLI_README_URL,
  ROO_CODE_CLI_RELEASE_PLATFORMS,
  ROO_CODE_CUSTOM_STORAGE_SETTING,
  ROO_CODE_DOCS_URL,
  ROO_CODE_EXTENSION_ID,
  ROO_CODE_INSTALL_COMMAND,
  ROO_CODE_INSTALL_SCRIPT_URL,
  ROO_CODE_MARKETPLACE_URL,
  ROO_CODE_PROVIDERS,
  ROO_CODE_PROVIDER_ENV,
  ROO_CODE_RELEASES_URL,
  ROO_CODE_REPO_URL,
  discoverRooCodeEnvironment,
  type RooCodeAuthFacts,
  type RooCodeCapabilities,
  type RooCodeEnvironment,
  type RooCodeExtensionFacts,
  type RooCodeFailure
} from "../rooCodeDiscovery.js";
import { readRooCodeSessions, type RooCodeSessionsReadResult } from "../rooCodeCli.js";
import { mergeRooCodeSessionLists, toRooCodeScanSessions, type RooCodeSessionList } from "../rooCodeSessions.js";

/** Detail block owned by this card; the shared Agent scan contract stays unchanged. */
export type RooCodeScanDetail = Readonly<{
  cli: RooCodeEnvironment["cli"];
  extension: RooCodeExtensionFacts;
  auth: RooCodeAuthFacts;
  capabilities: RooCodeCapabilities;
  platform: Readonly<{
    id: string;
    cliSupported: boolean;
    publishedPlatforms: readonly string[];
    nodeVersion: string;
    nodeSupported: boolean;
    minNodeMajor: number;
  }>;
  paths: Readonly<{
    rooHome: string;
    cliInstallDir: string;
    cliBinDir: string;
    /** The store `roo list sessions` reads; the editor extension does not write here. */
    cliTasksDir: string;
    cliSettingsPath: string;
  }>;
  install: Readonly<{
    command: string;
    scriptUrl: string;
    releasesUrl: string;
    readmeUrl: string;
    repositoryUrl: string;
    documentationUrl: string;
    marketplaceUrl: string;
    extensionId: string;
    customStorageSetting: string;
  }>;
  /** Per-workspace session reads; the CLI cannot list sessions globally. */
  sessionsRead: Readonly<{
    attempted: boolean;
    ok: boolean;
    error: string;
    workspaces: readonly string[];
    returned: number;
  }>;
  blocker: RooCodeFailure | null;
  /** Documented provider ids and the environment variable each one reads. */
  providers: ReadonlyArray<Readonly<{ id: string; envVar: string; active: boolean }>>;
  /** Every failure class this adapter can report, with the action that resolves it. */
  failures: ReadonlyArray<Readonly<{ kind: string; message: string }>>;
}>;

export type RooCodeScanResult = AgentScanResult & Readonly<{ rooCode: RooCodeScanDetail }>;

export type RooCodeScanResponse = Readonly<{
  agents: { rooCode: RooCodeScanResult };
  cwdOptions: string[];
}>;

/** Test seams: production always uses the native discovery and session reads below. */
export type RooCodeScanDeps = Readonly<{
  discover?: typeof discoverRooCodeEnvironment;
  readSessions?: (options: { bin?: string; workspace?: string }) => Promise<RooCodeSessionsReadResult>;
}>;

/** Bounds how many workspaces one scan spawns the CLI for. */
const MAX_SESSION_WORKSPACES = 5;

export function rooCodeFailureTaxonomy(): RooCodeScanDetail["failures"] {
  return [
    { kind: "not-installed", message: "未安装：在 macOS/Linux 上执行官方安装脚本（本端不代为安装），装好后重新扫描。" },
    { kind: "platform-unsupported", message: "当前平台无官方 CLI 构建（只有 darwin-arm64 / linux-arm64 / linux-x64）；Windows 会被 install.sh 直接拒绝，只能打开编辑器人工接力。" },
    { kind: "no-api-key", message: "没有 API key：Roo Code CLI 从环境变量取密钥（anthropic→ANTHROPIC_API_KEY、openai-native→OPENAI_API_KEY、gemini→GOOGLE_API_KEY、openrouter→OPENROUTER_API_KEY、vercel-ai-gateway→VERCEL_AI_GATEWAY_API_KEY），没有交互登录。" },
    { kind: "extension-bundle-missing", message: "CLI 找不到扩展 bundle：用官方安装脚本重装，或把 ROO_EXTENSION_PATH 指向含 extension.js 的目录。" },
    { kind: "workspace-missing", message: "workspace 不存在：把工作目录改成已存在的项目目录；会话列表与续接都以该目录为准。" },
    { kind: "session-not-found", message: "保存的会话不属于当前工作区：Roo Code CLI 只能续接同一 workspace 的任务，请改回原工作目录或重新选择会话。" },
    { kind: "timeout", message: "超时：CLI 在超时时间内没有结束，已被终止；可用原提示词文件重试。" }
  ];
}

function routeRooCodeBins(ctx: AgentManagerApiContext): string[] {
  const bins: string[] = [];
  for (const runtime of getRuntimeList(ctx)) {
    const definition = runtime.definition as Record<string, unknown> | undefined;
    const bin = definition?.rooBin;
    if (typeof bin === "string" && bin.trim()) bins.push(bin.trim());
  }
  return [...new Set(bins)];
}

/**
 * Workspaces the CLI is asked about. Only an explicitly configured `rooCwd` counts: the
 * shared cwd heuristic also returns the state root and its siblings, and listing sessions
 * for directories the user never chose would turn "no tasks there" into a misleading
 * warning about their project.
 */
function routeWorkspaces(ctx: AgentManagerApiContext): string[] {
  const values: string[] = [];
  for (const runtime of getRuntimeList(ctx)) {
    const definition = runtime.definition as Record<string, unknown> | undefined;
    const workspace = definition?.rooCwd;
    if (typeof workspace === "string" && workspace.trim()) values.push(workspace.trim());
  }
  return [...new Set(values)];
}

function missingRouteBinWarning(routeBins: readonly string[]): string[] {
  const missing = routeBins.filter(bin => !fs.existsSync(bin));
  return missing.length
    ? missing.map(bin => `当前 Route 指定的 Roo Code CLI 路径不存在：${bin}。请重新扫描并改回 PATH 或 ~/.roo/cli/bin/roo。`)
    : [];
}

function candidateEntries(environment: RooCodeEnvironment, routeBins: readonly string[]): NonNullable<AgentScanResult["installCandidates"]> {
  const candidates: NonNullable<AgentScanResult["installCandidates"]> = [];
  if (environment.cli.bin) {
    const source = environment.cli.binSource === "route"
      ? "Route 指定"
      : environment.cli.binSource === "env"
        ? "ROO_BIN"
        : environment.cli.binSource === "installer"
          ? "官方安装脚本"
          : "PATH";
    candidates.push({
      label: environment.cli.detected ? `已发现 ${source} roo` : `${source} 上的 roo（身份未确认，不可用）`,
      path: environment.cli.bin
    });
  }
  for (const bin of routeBins) candidates.push({ label: "Route 指定路径", path: bin });
  for (const dir of environment.extension.extensionDirs) {
    candidates.push({ label: "Roo Code 扩展（仅查看入口，不可注入）", path: dir });
  }
  for (const dir of environment.extension.taskDirs) {
    candidates.push({ label: "扩展任务目录（只读，不是 CLI 会话）", path: dir });
  }
  candidates.push({ label: `已发布 CLI 平台：${ROO_CODE_CLI_RELEASE_PLATFORMS.join(" / ")}`, url: ROO_CODE_RELEASES_URL });
  candidates.push({ label: `安装命令：${ROO_CODE_INSTALL_COMMAND}`, url: ROO_CODE_INSTALL_SCRIPT_URL });
  candidates.push({ label: "Roo Code CLI 文档（安装 / 参数 / 会话）", url: ROO_CODE_CLI_README_URL });
  candidates.push({ label: "Roo Code 文档站点", url: ROO_CODE_DOCS_URL });
  candidates.push({ label: "Roo Code 源码仓库", url: ROO_CODE_REPO_URL });
  candidates.push({ label: "VS Code 扩展市场", url: ROO_CODE_MARKETPLACE_URL });
  return candidates;
}

function projectPaths(environment: RooCodeEnvironment, workspaces: readonly string[], sessionPaths: readonly string[]): string[] {
  const values = [
    ...sessionPaths,
    ...workspaces,
    ...(environment.extension.detected ? environment.extension.customStoragePaths : [])
  ].filter(value => value.trim() !== "");
  return [...new Set(values)];
}

/**
 * Read-only scan owned by this package.
 *
 * Capability flags are declared from what the environment can actually do:
 * - the CLI gives one real delivery path, `roo list sessions` gives real sessions and
 *   `--session-id` gives real continuation, so those flags follow `cli.detected`;
 * - listing is workspace-scoped and has no global form, so `sessions` is only populated
 *   for workspaces the Route or scan can name, and the card must not offer a global list;
 * - the editor extension can only be opened, so it never raises `canDeliver` and never
 *   produces a session row.
 *
 * Sessions are only reported when the read actually succeeded, and callers must not treat
 * an empty list as "no sessions exist here" when it did not.
 */
export async function scanRooCodeAgentAdapter(
  ctx: AgentManagerApiContext,
  options: AgentScanOptions = {},
  deps: RooCodeScanDeps = {}
): Promise<RooCodeScanResponse> {
  void options;
  const discover = deps.discover ?? discoverRooCodeEnvironment;
  const runtimes = getRuntimeList(ctx);
  const routeBins = routeRooCodeBins(ctx);
  const existingRouteBin = routeBins.find(bin => fs.existsSync(bin)) ?? "";
  const cwdOptions = collectAgentCwdOptions(ctx.rootDir, runtimes, ["rooCwd"]);

  const environment = await discover({ routeBin: existingRouteBin, routeCwdOptions: cwdOptions });
  const warnings = [...new Set([...environment.warnings, ...missingRouteBinWarning(routeBins)])];

  const workspaces = routeWorkspaces(ctx).slice(0, MAX_SESSION_WORKSPACES);
  const read = deps.readSessions
    ?? ((candidate: { bin?: string; workspace?: string }) => readRooCodeSessions(candidate));

  let sessions: AgentScanSession[] = [];
  let sessionsAttempted = false;
  let sessionsOk = false;
  let sessionsError = "";
  if (environment.cli.detected) {
    if (workspaces.length === 0) {
      warnings.push(
        "Roo Code CLI 的会话列表按工作区读取（`roo list sessions -w <workspace>`），当前 Route 还没有工作目录：先选择工作目录，这里才会出现可续接的会话。"
      );
    } else {
      sessionsAttempted = true;
      const lists: RooCodeSessionList[] = [];
      const errors: string[] = [];
      for (const workspace of workspaces) {
        const result = await read({ bin: environment.cli.bin, workspace });
        if (result.ok) lists.push(result.list);
        else errors.push(`${workspace}：${result.error}`);
      }
      if (lists.length > 0) {
        sessionsOk = errors.length === 0;
        sessions = toRooCodeScanSessions(mergeRooCodeSessionLists(lists));
      }
      if (errors.length > 0) {
        sessionsError = errors.join("；");
        warnings.push(
          `读取 Roo Code 会话列表失败：${sessionsError}。会话下拉暂不可用；投递仍可用，已保存的会话不会因这次读取失败而失效。`
        );
      }
      if (sessionsOk && sessions.length === 0) {
        warnings.push("Roo Code CLI 已安装，但该工作区还没有任务：先手动运行一次 `roo --print \"...\"`，这里才会出现可续接的会话。");
      }
    }
  }

  const discoveredProjects = projectPaths(
    environment,
    workspaces,
    sessions.flatMap(session => (session.projectPath ? [session.projectPath] : []))
  );
  const projects: AgentScanProject[] = ctx.projects ?? projectOptionsFromPaths(discoveredProjects);

  const result: RooCodeScanResult = {
    ...agentScanManifestFields("rooCode", ctx.manifest),
    installed: environment.cli.detected,
    installCandidates: candidateEntries(environment, routeBins),
    auth: {
      required: true,
      loggedIn: environment.auth.loggedIn,
      message: environment.auth.detail
    },
    projects,
    // Real rows only: an unreadable listing is reported through `rooCode.sessionsRead` and
    // the warnings above instead of being presented as "no sessions".
    sessions,
    warnings,
    binPath: environment.cli.bin,
    statePath: environment.rooHome,
    transport: { protocol: "process", mode: "roo-code-cli-print" },
    host: { name: "Roo Code CLI", required: true },
    rooCode: {
      cli: environment.cli,
      extension: environment.extension,
      auth: environment.auth,
      capabilities: environment.capabilities,
      platform: {
        id: environment.platformId,
        cliSupported: environment.cliPlatformSupported,
        publishedPlatforms: [...ROO_CODE_CLI_RELEASE_PLATFORMS],
        nodeVersion: environment.nodeVersion,
        nodeSupported: environment.nodeSupported,
        minNodeMajor: ROO_CODE_CLI_MIN_NODE_MAJOR
      },
      paths: {
        rooHome: environment.rooHome,
        cliInstallDir: environment.cliInstallDir,
        cliBinDir: environment.cliBinDir,
        cliTasksDir: environment.cliTasksDir,
        cliSettingsPath: environment.cliSettingsPath
      },
      install: {
        command: ROO_CODE_INSTALL_COMMAND,
        scriptUrl: ROO_CODE_INSTALL_SCRIPT_URL,
        releasesUrl: ROO_CODE_RELEASES_URL,
        readmeUrl: ROO_CODE_CLI_README_URL,
        repositoryUrl: ROO_CODE_REPO_URL,
        documentationUrl: ROO_CODE_DOCS_URL,
        marketplaceUrl: ROO_CODE_MARKETPLACE_URL,
        extensionId: ROO_CODE_EXTENSION_ID,
        customStorageSetting: ROO_CODE_CUSTOM_STORAGE_SETTING
      },
      sessionsRead: {
        attempted: sessionsAttempted,
        ok: sessionsOk,
        error: sessionsError,
        workspaces,
        returned: sessions.length
      },
      blocker: environment.blocker,
      providers: ROO_CODE_PROVIDERS.map(id => ({
        id,
        envVar: ROO_CODE_PROVIDER_ENV[id],
        active: id === environment.auth.provider
      })),
      failures: rooCodeFailureTaxonomy()
    }
  };
  return { agents: { rooCode: result }, cwdOptions };
}

/** Exported for the card's diagnostics block; keeps the paths list in one place. */
export function rooCodeDefaultTaskPaths(environment: Pick<RooCodeEnvironment, "cliTasksDir" | "extension">): string[] {
  return [
    environment.cliTasksDir,
    ...environment.extension.taskDirs.filter(directory => path.resolve(directory) !== path.resolve(environment.cliTasksDir))
  ];
}

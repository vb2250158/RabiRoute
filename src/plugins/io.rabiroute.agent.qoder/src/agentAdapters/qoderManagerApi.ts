import path from "node:path";
import type { AgentAdapterDescriptor } from "@rabiroute/plugin-sdk";
import { agentAdapterManifest } from "@rabiroute/host-api/shared/agentAdapterCapabilities";
import type {
  AgentManagerApiContext,
  AgentScanProject,
  AgentScanResult,
  AgentScanSession
} from "@rabiroute/host-api/agentAdapters/managerTypes";
import {
  parseQoderRouterRecord,
  probeQoderVariants,
  qoderHomeFor,
  qoderVariantProfiles,
  resolveQoderIde,
  type QoderProbe,
  type QoderProjectRecord,
  type QoderSessionRecord,
  type QoderVariant,
  type QoderVariantProbe,
  type QoderVariantSelection
} from "../qoderDiscovery.js";
import { createNodeQoderProbe } from "../qoderProbe.js";

/**
 * Manager-facing scan. Read-only: it never signs in, never creates a session,
 * never launches the CLI and never writes into either Qoder user directory.
 */

export type QoderScanOptions = Readonly<{
  manifest?: AgentAdapterDescriptor;
  probe?: QoderProbe;
  variant?: QoderVariantSelection;
  home?: string;
  cliBin?: string;
  limit?: number;
  httpReachable?: (url: string, timeoutMs: number) => Promise<boolean>;
}>;

export type QoderVariantScan = Readonly<{
  variant: QoderVariant;
  label: string;
  home: string;
  homeSource: string;
  homeExists: boolean;
  documentationUrl: string;
  installed: boolean;
  idePath?: string;
  cliPath?: string;
  cliSource?: string;
  dispatcherPath?: string;
  loggedIn: boolean;
  accountName?: string;
  clientVersion?: string;
  snapshotAt?: string;
  ideRunning?: boolean;
  routerEndpoint?: string;
  sessionCount: number;
  projectCount: number;
  warnings: string[];
}>;
export type QoderScanSession = AgentScanSession & Readonly<{
  variant: QoderVariant;
  home: string;
  projectKey: string;
  projectPathSource?: string;
  segmentCount: number;
}>;

export type QoderScanProject = AgentScanProject & Readonly<{
  variant: QoderVariant;
  home: string;
  pathSource: string;
}>;

export type QoderScanResult = AgentScanResult & {
  hasProject: true;
  hasSession: boolean;
  canListSessions: boolean;
  variants: QoderVariantScan[];
  delivery: Readonly<{
    cliAvailable: boolean;
    cliPath?: string;
    variant?: QoderVariant;
    reason?: string;
  }>;
  sessions?: QoderScanSession[];
  projects?: QoderScanProject[];
};

async function defaultHttpReachable(url: string, timeoutMs: number): Promise<boolean> {
  try {
    const response = await fetch(url, { method: "GET", signal: AbortSignal.timeout(timeoutMs) });
    return response.status < 500;
  } catch {
    return false;
  }
}

/**
 * The IDE writes `mcp-router.json` when it launches. The recorded PID goes stale
 * on exit, so the IDE counts as running only when the PID is alive *and* the
 * advertised router answers. This is a liveness signal, never a delivery path.
 */
async function readQoderIdeRuntime(
  probe: QoderProbe,
  home: string,
  httpReachable: (url: string, timeoutMs: number) => Promise<boolean>
): Promise<{ routerEndpoint?: string; ideRunning: boolean }> {
  const record = parseQoderRouterRecord(probe.readTextFile(path.join(home, "mcp-router.json"), 8 * 1024));
  if (!record) return { ideRunning: false };
  const pidAlive = record.pid === undefined ? undefined : probe.processAlive(record.pid);
  const reachable = record.baseUrl ? await httpReachable(record.baseUrl, 1200) : false;
  return {
    ...(record.baseUrl ? { routerEndpoint: record.baseUrl } : {}),
    ideRunning: pidAlive !== false && reachable
  };
}

function variantScan(
  probe: QoderVariantProbe,
  runtime: Readonly<{ routerEndpoint?: string; ideRunning?: boolean }> = {}
): QoderVariantScan {
  return {
    variant: probe.variant,
    label: probe.label,
    home: probe.home,
    homeSource: probe.homeSource,
    homeExists: probe.homeExists,
    documentationUrl: probe.documentationUrl,
    installed: Boolean(probe.ide || probe.cli),
    ...(probe.ide ? { idePath: probe.ide.path } : {}),
    ...(probe.cli ? { cliPath: probe.cli.path, cliSource: probe.cli.source } : {}),
    ...(probe.dispatcher ? { dispatcherPath: probe.dispatcher } : {}),
    loggedIn: probe.loggedIn,
    ...(probe.accountName ? { accountName: probe.accountName } : {}),
    ...(probe.clientVersion ? { clientVersion: probe.clientVersion } : {}),
    ...(probe.snapshotAt ? { snapshotAt: probe.snapshotAt } : {}),
    ...(runtime.ideRunning === undefined ? {} : { ideRunning: runtime.ideRunning }),
    ...(runtime.routerEndpoint ? { routerEndpoint: runtime.routerEndpoint } : {}),
    sessionCount: probe.sessions.length,
    projectCount: probe.projects.length,
    warnings: probe.warnings
  };
}

/** Both distributions stay separate in the payload so a user can tell where a session came from. */
function mergeSessions(variants: readonly QoderVariantProbe[], limit: number): QoderScanSession[] {
  const sessions: QoderScanSession[] = [];
  for (const variant of variants) {
    for (const session of variant.sessions) {
      sessions.push(toScanSession(session, variant));
    }
  }
  sessions.sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));
  return sessions.slice(0, limit);
}

function toScanSession(session: QoderSessionRecord, variant: QoderVariantProbe): QoderScanSession {
  return {
    id: session.id,
    name: session.name,
    ...(session.projectPath ? { projectPath: session.projectPath } : {}),
    updatedAt: session.updatedAt,
    userNamed: false,
    variant: session.variant,
    home: session.home,
    projectKey: session.projectKey,
    ...(session.projectPathSource ? { projectPathSource: session.projectPathSource } : {}),
    segmentCount: session.segmentCount
  };
}

function mergeProjects(variants: readonly QoderVariantProbe[]): QoderScanProject[] {
  const byKey = new Map<string, QoderScanProject>();
  for (const variant of variants) {
    for (const project of variant.projects) {
      const key = `${project.variant}:${project.path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()}`;
      if (byKey.has(key)) continue;
      byKey.set(key, toScanProject(project));
    }
  }
  return [...byKey.values()];
}

function toScanProject(project: QoderProjectRecord): QoderScanProject {
  return {
    label: project.label,
    path: project.path,
    exists: project.exists,
    variant: project.variant,
    home: project.home,
    pathSource: project.pathSource
  };
}

function authMessage(variants: readonly QoderVariantProbe[]): { loggedIn: boolean; message: string } {
  const signedIn = variants.filter(variant => variant.loggedIn);
  if (signedIn.length === 0) {
    const homes = variants.map(variant => `${variant.label}（${variant.home}）`).join("、");
    return { loggedIn: false, message: `未在 ${homes} 读到已登录的 .qoder-app-status.json。` };
  }
  const described = signedIn.map(variant => {
    const account = variant.accountName ? `账号「${variant.accountName}」` : "账号名未记录";
    const version = variant.clientVersion ? `，客户端 ${variant.clientVersion}` : "";
    const snapshot = variant.snapshotAt ? `，状态快照 ${variant.snapshotAt}` : "";
    return `${variant.label}：${account}${version}${snapshot}`;
  });
  return { loggedIn: true, message: `读取到 ${described.join("；")}。登录状态来自 Qoder 写出的快照文件，不代表 CLI 已登录或可执行。` };
}

function deliveryState(variants: readonly QoderVariantProbe[], selection: QoderVariantSelection, preferred: QoderVariant | undefined) {
  const ordered = selection === "auto"
    ? [...variants].sort((left, right) => Number(right.loggedIn) - Number(left.loggedIn))
    : variants;
  const chosen = preferred ? ordered.find(variant => variant.variant === preferred) ?? ordered[0] : ordered[0];
  if (!chosen) return { cliAvailable: false, reason: "未发现 Qoder 用户数据目录。" };
  if (!chosen.cli) {
    return {
      cliAvailable: false,
      variant: chosen.variant,
      reason: `${chosen.label} 未找到 ${qoderVariantProfiles[chosen.variant].cliCommand}；当前只能扫描，不能投递。`
    };
  }
  if (!chosen.loggedIn) {
    return { cliAvailable: false, variant: chosen.variant, cliPath: chosen.cli.path, reason: `${chosen.label} 有 CLI 但没有可读取的登录状态。` };
  }
  return { cliAvailable: true, variant: chosen.variant, cliPath: chosen.cli.path };
}

export async function scanQoderAgent(options: QoderScanOptions = {}): Promise<QoderScanResult> {
  const manifest = options.manifest ?? agentAdapterManifest("qoder");
  const probe = options.probe ?? createNodeQoderProbe();
  const selection: QoderVariantSelection = options.variant ?? "auto";
  const httpReachable = options.httpReachable ?? defaultHttpReachable;
  const limit = Math.max(1, options.limit ?? 400);

  const variants = probeQoderVariants({
    probe,
    selection,
    ...(options.home ? { configuredHome: options.home } : {}),
    ...(selection === "auto" ? {} : { configuredVariant: selection }),
    ...(options.cliBin ? { configuredCliBin: options.cliBin } : {}),
    limit
  });

  const runtimeByVariant = new Map<QoderVariant, { routerEndpoint?: string; ideRunning: boolean }>();
  for (const variant of variants) {
    runtimeByVariant.set(
      variant.variant,
      variant.homeExists
        ? await readQoderIdeRuntime(probe, variant.home, httpReachable)
        : { ideRunning: false }
    );
  }

  const variantScans = variants.map(variant => variantScan(variant, runtimeByVariant.get(variant.variant) ?? { ideRunning: false }));
  const sessions = mergeSessions(variants, limit);
  const projects = mergeProjects(variants);
  const auth = authMessage(variants);
  const delivery = deliveryState(variants, selection, undefined);

  const warnings: string[] = [];
  for (const variant of variants) {
    for (const warning of variant.warnings) warnings.push(warning);
  }
  warnings.push("尚未完成真实端到端烟测：本机未安装 Qoder CLI，扫描、会话绑定和投递链路未经真实验证，因此当前等级为实验。");
  warnings.push("Qoder 没有提供可投递的 IDE 消息接口：ipc/ 为空、host-actions 只回写结果、mcp-router 是 IDE 自身的 MCP 路由。RabiRoute 只通过 CLI 投递。");
  warnings.push("投递走 CLI，不要求 IDE 正在运行；IDE 运行状态只用于说明当前环境，不是投递前置条件。");
  if (sessions.length === 0) warnings.push("未发现任何 Qoder 会话日志（logs/sessions/<项目>/<会话>/segments）。会话下拉需要先在本机运行过一次 Qoder CLI 任务。");
  const ideInstalled = variants.some(variant => variant.ide);
  if (ideInstalled && !delivery.cliAvailable) warnings.push("已安装 Qoder IDE，但没有可投递的 CLI；IDE 内部 worker 不是公开的消息合同，不会被用来冒充 CLI。");
  const signedOutVariants = variants.filter(variant => variant.homeExists && !variant.loggedIn);
  for (const variant of signedOutVariants) warnings.push(`${variant.label} 存在数据目录但未读到登录状态：${variant.home}`);

  const installCandidates = variants.flatMap(variant => {
    const profile = qoderVariantProfiles[variant.variant];
    const candidates: NonNullable<AgentScanResult["installCandidates"]> = [
      { label: `${variant.label} 命令行 ${profile.cliCommand}`, path: path.join(variant.home, ...profile.cliRelativePath) },
      { label: `${variant.label} 下载与 CLI 安装说明`, url: variant.documentationUrl }
    ];
    const ide = resolveQoderIde(probe, variant.variant);
    if (ide) candidates.unshift({ label: `${variant.label} IDE`, path: ide.path });
    return candidates;
  });

  const endpoints = variantScans
    .filter(variant => variant.routerEndpoint)
    .map(variant => ({ label: `${variant.label} 本地 MCP 路由（非投递接口）`, url: variant.routerEndpoint as string, healthy: variant.ideRunning === true }));

  const result: QoderScanResult = {
    type: manifest.type,
    label: manifest.label,
    maturity: manifest.maturity,
    transport: { ...manifest.transport },
    ...(manifest.host ? { host: { ...manifest.host } } : {}),
    installed: variants.some(variant => Boolean(variant.ide || variant.cli)),
    installCandidates,
    auth: {
      required: true,
      loggedIn: auth.loggedIn,
      ...(delivery.variant ? { loginUrl: qoderVariantProfiles[delivery.variant].documentationUrl } : {}),
      message: auth.message
    },
    ...(endpoints.length ? { endpoints } : {}),
    projects,
    sessions,
    hasProject: true,
    hasSession: sessions.length > 0,
    canListSessions: true,
    variants: variantScans,
    delivery,
    warnings: [...new Set(warnings)]
  };
  return result;
}

/** Worker entry: one variant owner settles its own result; a broken variant never blanks the others. */
export async function scanQoderAgentAdapter(
  ctx: AgentManagerApiContext,
  options: QoderScanOptions = {}
): Promise<{ agents: { qoder: QoderScanResult }; cwdOptions: string[] }> {
  const result = await scanQoderAgent({ ...options, manifest: options.manifest ?? ctx.manifest });
  const cwdOptions = [...new Set(
    (result.projects ?? []).filter(project => project.exists).map(project => project.path)
  )];
  return { agents: { qoder: result }, cwdOptions };
}

/** Resolves the data directory a route should address without scanning sessions. */
export function resolveQoderRouteHome(
  options: Readonly<{ probe?: QoderProbe; variant?: QoderVariantSelection; home?: string }>
): string | undefined {
  const probe = options.probe ?? createNodeQoderProbe();
  const selection: QoderVariantSelection = options.variant ?? "auto";
  if (options.home?.trim()) return options.home.trim();
  const variants = selection === "auto" ? ["global", "cn"] as const : [selection] as const;
  for (const variant of variants) {
    const home = qoderHomeFor(probe, variant);
    if (probe.directoryExists(home)) return home;
  }
  return undefined;
}

export type QoderStatusOptions = Readonly<{
  probe?: QoderProbe;
  variant?: QoderVariantSelection;
  home?: string;
  cliBin?: string;
}>;

export type QoderStatus = Readonly<{
  installed: boolean;
  cliAvailable: boolean;
  signedIn: boolean;
  variants: QoderVariantScan[];
  delivery: QoderScanResult["delivery"];
  warnings: string[];
}>;

/**
 * Health read: installation, CLI and login facts only. It deliberately skips the
 * session walk so a status poll never behaves like a full scan.
 */
export async function getQoderStatus(options: QoderStatusOptions = {}): Promise<QoderStatus> {
  const probe = options.probe ?? createNodeQoderProbe();
  const selection: QoderVariantSelection = options.variant ?? "auto";
  const variants = probeQoderVariants({
    probe,
    selection,
    ...(options.home ? { configuredHome: options.home } : {}),
    ...(selection === "auto" ? {} : { configuredVariant: selection }),
    ...(options.cliBin ? { configuredCliBin: options.cliBin } : {}),
    skipSessions: true
  });
  const delivery = deliveryState(variants, selection, undefined);
  const warnings: string[] = [];
  if (!variants.some(variant => variant.homeExists)) warnings.push("未发现 Qoder 用户数据目录（~/.qoder 或 ~/.qoder-cn）。");
  if (!delivery.cliAvailable) warnings.push(delivery.reason ?? "没有可投递的 Qoder CLI。");
  if (variants.some(variant => variant.homeExists && !variant.loggedIn)) warnings.push("至少一个已安装的 Qoder 发行版没有可读取的登录状态。");
  return {
    installed: variants.some(variant => Boolean(variant.ide || variant.cli)),
    cliAvailable: delivery.cliAvailable,
    signedIn: variants.some(variant => variant.loggedIn),
    variants: variants.map(variant => variantScan(variant)),
    delivery,
    warnings
  };
}

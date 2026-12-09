import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentAdapterDescriptor } from "@rabiroute/plugin-sdk";
import type { AgentManagerApiContext, AgentScanProject, AgentScanResult, AgentScanSession } from "@rabiroute/host-api/agentAdapters/managerTypes";
import { agentScanManifestFields, normalizeComparablePath } from "@rabiroute/host-api/agentAdapters/managerScanShared";
import {
  OPENHANDS_CANVAS_INSTALL_COMMAND,
  OPENHANDS_CANVAS_START_COMMAND,
  OPENHANDS_DEFAULT_BASE_URL,
  OPENHANDS_DOCKER_COMMAND,
  OPENHANDS_DOC_URL,
  OPENHANDS_MAX_PAGE_SIZE,
  OPENHANDS_REPO_URL,
  OPENHANDS_AGENT_SERVER_COMMAND,
  OPENHANDS_SERVER_DOC_URL,
  detectOpenHandsLaunch,
  findExecutableOnPath,
  nodeSatisfiesOpenHands,
  normalizeBaseUrl,
  openHandsNextStep,
  resolveOpenHandsStateDir,
  type OpenHandsConversation,
  type OpenHandsFormFacts,
  type OpenHandsNextStep
} from "../openhandsContract.js";
import { OpenHandsAgentServerClient, OpenHandsServerError } from "../openhandsAgentServer.js";

/**
 * Owns the OpenHands scan payload.
 *
 * Read-only: one `/alive` probe plus at most one conversation page. Nothing here
 * installs OpenHands, starts its server, creates a conversation or sends a prompt.
 */

export type OpenHandsScanOptions = Readonly<{
  manifest?: AgentAdapterDescriptor;
  openhandsBaseUrl?: string;
  openhandsSessionApiKey?: string;
  openhandsLimit?: number;
  openhandsQuery?: string;
  client?: OpenHandsAgentServerClient;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof globalThis.fetch;
}>;

export type OpenHandsForms = OpenHandsFormFacts & {
  /** `docker` exists on PATH. Container presence is NOT probed or claimed. */
  dockerCliPath?: string;
  nodeVersion: string;
  nodeSatisfies: boolean;
};

export type OpenHandsManagerScanResult = AgentScanResult & {
  hasProject: true;
  hasSession: true;
  canListSessions: true;
  baseUrl: string;
  forms: OpenHandsForms;
  triState: OpenHandsNextStep;
  sessionPage?: { offset: number; limit: number; returned: number; hasMore: boolean; nextOffset?: number };
};

function safeStatDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/** Collects the facts the card must show, without claiming anything unproven. */
export function collectOpenHandsForms(
  options: Readonly<{ env?: NodeJS.ProcessEnv; service: boolean; home?: string; platform?: NodeJS.Platform }>
): OpenHandsForms {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const launch = detectOpenHandsLaunch({ env, platform });
  const stateDirPath = resolveOpenHandsStateDir(options.home ?? os.homedir());
  const dockerCliPath = findExecutableOnPath(platform === "win32" ? ["docker.exe", "docker.cmd"] : ["docker"], { env, platform });
  const nodeVersion = process.version;
  return {
    cli: launch.kind === "cli",
    ...(launch.kind === "cli" ? { cliPath: launch.command } : {}),
    service: options.service,
    dockerCli: Boolean(dockerCliPath),
    ...(dockerCliPath ? { dockerCliPath } : {}),
    stateDir: safeStatDirectory(stateDirPath),
    stateDirPath,
    nodeVersion,
    nodeSatisfies: nodeSatisfiesOpenHands(nodeVersion)
  };
}

function toScanProject(conversation: OpenHandsConversation): AgentScanProject[] {
  const workspacePath = conversation.workspacePath?.trim();
  if (!workspacePath) return [];
  return [{
    id: normalizeComparablePath(workspacePath),
    label: path.basename(workspacePath) || workspacePath,
    path: workspacePath,
    exists: safeStatDirectory(workspacePath)
  }];
}

function uniqueProjects(conversations: readonly OpenHandsConversation[]): AgentScanProject[] {
  const byKey = new Map<string, AgentScanProject>();
  for (const conversation of conversations) {
    for (const project of toScanProject(conversation)) {
      if (!byKey.has(project.id!)) byKey.set(project.id!, project);
    }
  }
  return [...byKey.values()];
}

function toScanSession(conversation: OpenHandsConversation): AgentScanSession {
  return {
    id: conversation.id,
    name: conversation.name,
    ...(conversation.workspacePath ? { projectPath: conversation.workspacePath } : {}),
    ...(conversation.updatedAt ? { updatedAt: conversation.updatedAt } : {}),
    ...(conversation.executionStatus ? { status: conversation.executionStatus } : {}),
    // OpenHands derives names automatically; a user edit is not detectable.
    userNamed: false,
    live: conversation.live
  };
}

async function probeSessions(
  client: OpenHandsAgentServerClient,
  options: Readonly<{ limit: number }>
): Promise<{ conversations: OpenHandsConversation[]; brokenIds: string[]; nextPageId?: string } | { error: string; failureClass?: string }> {
  try {
    const page = await client.searchConversations({ limit: options.limit });
    return { conversations: page.conversations, brokenIds: page.brokenIds, ...(page.nextPageId ? { nextPageId: page.nextPageId } : {}) };
  } catch (error) {
    if (error instanceof OpenHandsServerError) return { error: error.message, failureClass: error.failure.class };
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

export async function scanOpenHandsAgent(options: OpenHandsScanOptions = {}): Promise<OpenHandsManagerScanResult> {
  const env = options.env ?? process.env;
  const limit = Math.min(Math.max(Number(options.openhandsLimit) || OPENHANDS_MAX_PAGE_SIZE, 1), OPENHANDS_MAX_PAGE_SIZE);

  let baseUrl = OPENHANDS_DEFAULT_BASE_URL;
  const warnings: string[] = [];
  let baseUrlError: string | undefined;
  try {
    baseUrl = normalizeBaseUrl(options.openhandsBaseUrl?.trim() || env.OPENHANDS_BASE_URL || OPENHANDS_DEFAULT_BASE_URL);
  } catch (error) {
    baseUrlError = error instanceof Error ? error.message : String(error);
    warnings.push(baseUrlError);
  }

  const client = options.client ?? new OpenHandsAgentServerClient({
    baseUrl,
    apiKey: options.openhandsSessionApiKey?.trim() || env.OPENHANDS_SESSION_API_KEY || "",
    timeoutMs: 15_000,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {})
  });

  const alive = baseUrlError
    ? { healthy: false, detail: "服务地址无效，未探测健康状态。", status: 0 }
    : await client.alive();

  const forms = collectOpenHandsForms({ env, service: alive.healthy });
  const triState = openHandsNextStep(forms);

  let conversations: OpenHandsConversation[] = [];
  let brokenIds: string[] = [];
  let nextPageId: string | undefined;
  let authenticated = false;
  let probeError: string | undefined;
  let probeFailureClass: string | undefined;

  if (alive.healthy) {
    const probed = await probeSessions(client, { limit });
    if ("error" in probed) {
      probeError = probed.error;
      probeFailureClass = probed.failureClass;
    } else {
      conversations = probed.conversations;
      brokenIds = probed.brokenIds;
      nextPageId = probed.nextPageId;
      authenticated = true;
    }
  }

  const projects = uniqueProjects(conversations);
  const sessions = conversations
    .map(toScanSession)
    .sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));

  if (triState.state === "not-installed") warnings.push(triState.detail);
  if (triState.state === "service-stopped") warnings.push(triState.detail);
  if (forms.dockerCli && !forms.service) {
    warnings.push("检测到 docker 可执行文件，但本包不查询容器列表，因此没有证明 OpenHands 容器正在运行。");
  }
  if (!forms.nodeSatisfies) {
    warnings.push(`当前 Node ${forms.nodeVersion} 低于 Agent Canvas 要求的 ${"24"}；只能使用 Docker 镜像或自行部署的 Agent Server。`);
  }
  if (probeError && probeFailureClass === "auth") {
    warnings.push("Agent Server 在线但拒绝会话列表请求：需要配置会话 API Key（X-Session-API-Key）。");
  } else if (probeError) {
    warnings.push(`会话列表读取失败：${probeError}`);
  }
  if (alive.healthy && !probeError && sessions.length === 0) {
    warnings.push("服务在线，但还没有任何会话。让 Rabi 首次投递会自动建一个会话，或在 Agent Canvas 里先建一个对话。");
  }
  if (brokenIds.length) {
    warnings.push(`有 ${brokenIds.length} 个会话在服务端无法读取（状态损坏），不会被列为可投递目标。`);
  }
  if (nextPageId) {
    warnings.push(`会话超过一页（上限 ${limit}）；已按最新时间返回这一页，更多会话请在扫描请求里翻页或缩小范围。`);
  }
  warnings.push("本机未安装 OpenHands：扫描、地址与鉴权字段按官方 REST 合同实现并有单测，但「真实投递并复用同一会话」尚未在本机验证。");

  const installed = triState.state !== "not-installed";
  const installCandidates: Array<{ label: string; path?: string; url?: string }> = [];
  if (forms.cliPath) installCandidates.push({ label: path.basename(forms.cliPath), path: forms.cliPath });
  if (forms.dockerCliPath) installCandidates.push({ label: path.basename(forms.dockerCliPath), path: forms.dockerCliPath });
  installCandidates.push({ label: OPENHANDS_CANVAS_INSTALL_COMMAND, url: OPENHANDS_DOC_URL });
  installCandidates.push({ label: "OpenHands Agent Server（REST 合同）", url: OPENHANDS_SERVER_DOC_URL });
  installCandidates.push({ label: "OpenHands 仓库", url: OPENHANDS_REPO_URL });

  const returned = sessions.length;
  return {
    ...agentScanManifestFields(options.manifest?.type ?? "openhands", options.manifest),
    installed,
    hasProject: true,
    hasSession: true,
    canListSessions: true,
    baseUrl,
    installCandidates,
    auth: {
      required: true,
      loggedIn: authenticated,
      loginUrl: baseUrl,
      message: authenticated
        ? "已通过会话 API Key 读取会话列表。"
        : alive.healthy
          ? "服务在线，但会话列表需要有效的会话 API Key。"
          : "服务未响应健康检查；不能判断鉴权状态。"
    },
    endpoints: [{ label: "OpenHands Agent Server", url: baseUrl, healthy: alive.healthy }],
    projects,
    sessions,
    sessionPage: { offset: 0, limit, returned, hasMore: Boolean(nextPageId), ...(nextPageId ? { nextOffset: returned } : {}) },
    forms,
    triState,
    warnings,
    ...(forms.cliPath ? { binPath: forms.cliPath } : {}),
    statePath: forms.stateDirPath
  };
}

export async function scanOpenHandsAgentAdapter(
  ctx: AgentManagerApiContext,
  options: OpenHandsScanOptions = {}
): Promise<{ agents: { openhands: AgentScanResult }; cwdOptions: string[] }> {
  const result = await scanOpenHandsAgent({ ...options, manifest: options.manifest ?? ctx.manifest });
  const cwdOptions = [...new Set([
    ...(result.projects ?? []).map(project => project.path),
    ...(result.sessions ?? []).map(session => session.projectPath).filter((value): value is string => Boolean(value)),
    ...(fs.existsSync(ctx.rootDir) ? [ctx.rootDir] : []),
    os.homedir()
  ])].filter(value => fs.existsSync(value));
  return { agents: { openhands: result }, cwdOptions };
}

/** Read-only status for the settings card; never lists sessions or sends a prompt. */
export async function getOpenHandsStatus(options: OpenHandsScanOptions = {}): Promise<Record<string, unknown>> {
  const env = options.env ?? process.env;
  let baseUrl = OPENHANDS_DEFAULT_BASE_URL;
  let baseUrlError: string | undefined;
  try {
    baseUrl = normalizeBaseUrl(options.openhandsBaseUrl?.trim() || env.OPENHANDS_BASE_URL || OPENHANDS_DEFAULT_BASE_URL);
  } catch (error) {
    baseUrlError = error instanceof Error ? error.message : String(error);
  }
  const client = options.client ?? new OpenHandsAgentServerClient({
    baseUrl,
    apiKey: options.openhandsSessionApiKey?.trim() || env.OPENHANDS_SESSION_API_KEY || "",
    timeoutMs: 5_000,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {})
  });
  const alive = baseUrlError ? { healthy: false, detail: baseUrlError, status: 0 } : await client.alive();
  const forms = collectOpenHandsForms({ env, service: alive.healthy });
  return {
    installed: alive.healthy || forms.cli || forms.stateDir,
    baseUrl,
    forms,
    triState: openHandsNextStep(forms),
    endpoint: { url: baseUrl, healthy: alive.healthy, detail: alive.detail, status: alive.status },
    hasCredential: client.hasCredential,
    commands: {
      install: OPENHANDS_CANVAS_INSTALL_COMMAND,
      startCanvas: OPENHANDS_CANVAS_START_COMMAND,
      startServer: OPENHANDS_AGENT_SERVER_COMMAND,
      docker: OPENHANDS_DOCKER_COMMAND
    },
    nodeSatisfies: nodeSatisfiesOpenHands(process.version),
    warnings: [
      alive.detail,
      ...(forms.nodeSatisfies ? [] : [`当前 Node ${process.version} 低于 Agent Canvas 要求的 24。`])
    ]
  };
}

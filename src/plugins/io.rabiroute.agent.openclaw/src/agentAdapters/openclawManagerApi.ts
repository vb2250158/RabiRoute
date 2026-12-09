import fs from "node:fs";
import { agentAdapterManifest } from "@rabiroute/host-api/shared/agentAdapterCapabilities";
import { agentScanManifestFields } from "@rabiroute/host-api/agentAdapters/managerScanShared";
import type { AgentManagerApiContext, AgentScanResult } from "@rabiroute/host-api/agentAdapters/managerTypes";
import { openClawFailure, summarizeRaw } from "../openclawErrors.js";
import {
  locateOpenClawRuntime,
  nodeOpenClawProbeFs,
  readGatewayConfig,
  type OpenClawRuntimeLayout
} from "../openclawRuntime.js";
import { probeOpenClaw, type OpenClawProbe, type OpenClawSessionRecord } from "../openclawCli.js";

export type OpenClawScanOptions = Readonly<{
  env?: NodeJS.ProcessEnv;
  runtimeRoot?: string;
  layout?: OpenClawRuntimeLayout;
  probe?: OpenClawProbe;
}>;

export type OpenClawManagerScanResult = AgentScanResult & Readonly<{
  hasProject: false;
  hasSession: true;
  canListSessions: true;
  runtime: Readonly<{
    installed: boolean;
    unpacked: boolean;
    appVersion: string | null;
    runtimeVersion: string | null;
    versionDir: string | null;
    runtimeRoot: string | null;
    cliEntry: string | null;
    nodeBinary: string | null;
    cliWrapper: string | null;
    pendingArchives: number;
    configFile: string | null;
    deviceAuth: boolean;
    deviceIdentity: boolean;
  }>;
  gateway: Readonly<{
    url: string;
    healthy: boolean;
    bind: string | null;
    authMode: string | null;
    configured: boolean;
    pendingPairings: number;
    pairedDevices: number;
    pairingRequestIds: string[];
    pairingLocalFallback: boolean;
    detail: string;
  }>;
  statePath: string;
  /** Where the session list came from: local store snapshot or the CLI fallback. */
  sessionsSource: "store" | "cli" | "none";
  sessionsDetail: string;
}>;

const UNVERIFIED_WARNING =
  "尚未完成真实端到端验证：本机 OpenClaw 未完成设备配对与模型凭据，扫描→绑定→同一会话连续两次投递这一段尚未跑通，因此本适配器为实验状态。";

/**
 * The generated compatibility table only learns about this package after the
 * shared metadata step runs. Until then `agentAdapterManifest` answers with an
 * "unavailable" transport, so the package states its own declared identity and
 * lets the generated table win as soon as it carries one.
 */
const DECLARED_MANIFEST = {
  type: "openclaw",
  label: "OpenClaw",
  maturity: "experimental" as const,
  transport: { protocol: "gateway-ws", mode: "openclaw-gateway" },
  host: { name: "OpenClaw Gateway", required: true },
  capabilities: {}
};

function openClawManifest() {
  const installed = agentAdapterManifest("openclaw");
  return installed.transport.protocol === "unavailable" ? DECLARED_MANIFEST : installed;
}

function sessionView(session: OpenClawSessionRecord, live: boolean) {
  return {
    id: session.sessionId,
    ownerId: session.agentId,
    name: session.name,
    ...(session.updatedAt ? { updatedAt: session.updatedAt } : {}),
    status: "available",
    live
  };
}

/**
 * Read-only scan. `sessions` comes from the local OpenClaw session store, so a
 * stopped gateway still yields a session list; only `endpoints[].healthy`
 * reflects the gateway, and `auth.loggedIn` reflects pairing approval.
 */
export async function scanOpenClawAgent(options: OpenClawScanOptions = {}): Promise<OpenClawManagerScanResult> {
  const env = options.env ?? process.env;
  const manifest = openClawManifest();
  const probeFs = nodeOpenClawProbeFs();
  const layout = options.layout ?? locateOpenClawRuntime({ env, runtimeRoot: options.runtimeRoot });
  const probe = options.probe ?? (layout.unpacked
    ? await probeOpenClaw({ env, layout })
    : { layout, gatewayUrl: "", gatewayHealthy: false, gatewayDetail: "", pairing: null, pairingFallback: false, sessions: [], sessionsDetail: "", sessionsSource: "none" as const });
  const configRaw = layout.configFile ? probeFs.readFile(layout.configFile) : null;
  const gatewayConfig = readGatewayConfig(configRaw);
  const pendingPairings = probe.pairing?.pending ?? 0;
  const pairedDevices = probe.pairing?.paired ?? 0;
  const pairingReady = probe.gatewayHealthy && pendingPairings === 0;
  const warnings: string[] = [UNVERIFIED_WARNING];

  if (!layout.installed) {
    warnings.push("未找到 QClaw 安装目录。请先安装 QClaw 桌面版；安装后回到本卡片点「刷新 OpenClaw」。");
  } else if (!layout.unpacked) {
    warnings.push(
      `已检测到 QClaw ${layout.appVersion ?? "(版本未知)"}，但内置 OpenClaw 运行时尚未解包：缺少 ${layout.cliEntry ?? "node_modules/openclaw/openclaw.mjs"}。`
      + ` 启动一次 QClaw 桌面版让它完成解包后刷新（检测到 ${layout.pendingArchives.length} 个待解包分片）。`
    );
  } else if (!probe.gatewayHealthy) {
    warnings.push(
      `OpenClaw 运行时可用（${layout.runtimeVersion ?? "版本未知"}），但网关 ${probe.gatewayUrl || "(地址未知)"} 没有响应。`
      + " 在 QClaw 中启动 OpenClaw 网关，或运行 `openclaw gateway`，然后刷新。"
    );
  } else if (pendingPairings > 0) {
    warnings.push(
      `网关已在线，但设备配对仍在等待批准（requestId: ${probe.pairing?.requestIds[0] ?? "未知"}）。`
      + " 在 QClaw 配对提示中批准，或运行 `openclaw devices approve <requestId>`；未批准前投递会被网关拒绝。"
    );
  }
  if (probe.sessions.length === 0 && layout.unpacked) {
    warnings.push("未发现 OpenClaw 会话记录；先在 OpenClaw 里完成一次对话，或在 QClaw 中使用该 agent。");
  }
  if (probe.pairingFallback) {
    warnings.push("配对表由本地回退读取：网关未响应时 `devices list` 读的是本地缓存，批准状态可能滞后。");
  }

  const sessions = probe.sessions.map(session => sessionView(session, probe.gatewayHealthy));
  return {
    ...agentScanManifestFields("openclaw", manifest),
    installed: layout.installed,
    installCandidates: [
      ...(layout.versionDir ? [{ label: "QClaw 安装目录", path: layout.versionDir }] : []),
      ...(layout.runtimeRoot ? [{ label: "OpenClaw 运行时", path: layout.runtimeRoot }] : []),
      ...(layout.cliEntry ? [{ label: "OpenClaw CLI", path: layout.cliEntry }] : []),
      { label: "OpenClaw 文档", url: "https://docs.openclaw.ai" }
    ],
    auth: {
      required: true,
      loggedIn: pairingReady,
      message: !layout.installed
        ? "未安装 QClaw"
        : !layout.unpacked
          ? "运行时尚未解包"
          : !probe.gatewayHealthy
            ? "网关未启动"
            : pendingPairings > 0
              ? `设备配对待批准（requestId: ${probe.pairing?.requestIds[0] ?? "未知"}）`
              : `网关已连接；已配对设备 ${pairedDevices} 个`
    },
    endpoints: [{ label: "OpenClaw Gateway", url: probe.gatewayUrl || "(未配置)", healthy: probe.gatewayHealthy }],
    projects: [],
    sessions,
    warnings,
    hasProject: false,
    hasSession: true,
    canListSessions: true,
    runtime: {
      installed: layout.installed,
      unpacked: layout.unpacked,
      appVersion: layout.appVersion,
      runtimeVersion: layout.runtimeVersion,
      versionDir: layout.versionDir,
      runtimeRoot: layout.runtimeRoot,
      cliEntry: layout.cliEntry,
      nodeBinary: layout.nodeBinary,
      cliWrapper: layout.cliWrapper,
      pendingArchives: layout.pendingArchives.length,
      configFile: layout.configFile && probeFs.exists(layout.configFile) ? layout.configFile : null,
      deviceAuth: Boolean(layout.deviceAuthPath && probeFs.exists(layout.deviceAuthPath)),
      deviceIdentity: Boolean(layout.devicePath && probeFs.exists(layout.devicePath))
    },
    gateway: {
      url: probe.gatewayUrl,
      healthy: probe.gatewayHealthy,
      bind: gatewayConfig.bind,
      authMode: gatewayConfig.authMode,
      configured: Boolean(layout.configFile && probeFs.exists(layout.configFile)),
      pendingPairings,
      pairedDevices,
      pairingRequestIds: probe.pairing?.requestIds ?? [],
      pairingLocalFallback: probe.pairingFallback,
      detail: summarizeRaw(probe.gatewayDetail)
    },
    statePath: layout.configDir ?? "",
    sessionsSource: probe.sessionsSource,
    sessionsDetail: probe.sessionsDetail,
    transport: { ...manifest.transport }
  };
}

/** Contract entry used by the package-owned scan worker. */
export async function scanOpenClawAgentAdapter(
  ctx: AgentManagerApiContext,
  options: OpenClawScanOptions = {}
): Promise<{ agents: { openclaw: OpenClawManagerScanResult }; cwdOptions: string[] }> {
  const runtimeRoot = (ctx.manifest as { runtimeRoot?: string } | undefined)?.runtimeRoot;
  return {
    agents: { openclaw: await scanOpenClawAgent({ ...options, ...(runtimeRoot ? { runtimeRoot } : {}) }) },
    cwdOptions: []
  };
}

/** Status avoids roster scans and never creates a session or a turn. */
export async function getOpenClawStatus(options: OpenClawScanOptions = {}): Promise<Record<string, unknown>> {
  const scan = await scanOpenClawAgent(options);
  return {
    installed: scan.installed,
    runtime: scan.runtime,
    gateway: scan.gateway,
    loggedIn: scan.auth?.loggedIn ?? false,
    sessionCount: scan.sessions?.length ?? 0,
    warnings: scan.warnings ?? []
  };
}

/** Exposed so the Manager-side provider can reuse one failure shape. */
export function openClawStatusFailure(error: unknown): Record<string, unknown> {
  const failure = openClawFailure("OPENCLAW_CLI_FAILED", error instanceof Error ? error.message : String(error));
  return { ...failure };
}

export function openClawConfigPresent(layout: OpenClawRuntimeLayout): boolean {
  try { return Boolean(layout.configFile && fs.existsSync(layout.configFile)); } catch { return false; }
}

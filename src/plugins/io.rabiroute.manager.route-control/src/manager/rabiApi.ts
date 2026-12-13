import { createHash } from "node:crypto";
import { timeoutCatalog } from "@rabiroute/host-api/shared/timeoutCatalog";
import { getTimeoutMs, validateTimeoutOverrides, readRegisteredTimeoutCatalog } from "@rabiroute/host-api/shared/timeoutSettings";
import { localAgentTargetKey, normalizeRouteAgentTargets, type RemoteAgentTarget } from "@rabiroute/host-api/shared/routeAgentTargets";
import { apiDigest, type ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import type { ManagerConfig } from "@rabiroute/host-api/manager/configRepository";
import { normalizeAgentInstanceBindings, type AgentInstanceBinding } from "@rabiroute/host-api/shared/agentInstance";
import http from "node:http";
import { readRabiLinkHome, RabiLinkHomeError } from "@rabiroute/host-api/manager/rabiLinkHome";
import { RabiLinkDeviceLabels, type DeviceLabels } from "./rabiLinkDeviceLabels.js";
import { createComputerPreviewCache } from "./rabiLinkComputerPreviewCache.js";
import { instanceIdentityResetAvailable } from "@rabiroute/host-api/manager/identityResetRoutes";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gatewayAdapterTypes, hasBuiltinRabiLinkChat, normalizeDshPrimaryBot, type GatewayDefinition, type GatewayConfigFile } from "@rabiroute/host-api/shared/gatewayConfigModel";
import { isAgentAdapterType } from "@rabiroute/host-api/shared/agentAdapterCapabilities";
import { sanitizeConfigName } from "@rabiroute/host-api/shared/routeIdentity";
import { routeFolderPath } from "@rabiroute/host-api/shared/routePaths";
import type { RabiGlobalConfigStore, RabiLinkRelayGlobalConfig } from "@rabiroute/host-api/manager/globalConfig";
import type { GatewayRuntime } from "@rabiroute/host-api/manager/runtimeRegistry";
import type { RouteCatalogPersonaPresentation } from "@rabiroute/host-api/manager/routeCatalogTransaction";
import { readPersonaLastActiveAt } from "@rabiroute/host-api/personaChatHistory";
import { checkedRoleDirectory } from "@rabiroute/host-api/roleLifecycle";
import { recordDataMutationAudit } from "@rabiroute/host-api/observability/dataMutationAudit";
import {
  discoverManagerLanEndpoints,
  verifyManagerDiscoveryEndpoint,
  type DiscoveredManagerEndpoint
} from "@rabiroute/host-api/manager/managerLanDiscoveryConsumer";

export type RouteAgentActivity = "working" | "idle" | "unconfigured" | "session_missing"
  | "agent_unreachable" | "timeout" | "unsupported" | "error";

export type RabiApiContext = {
  rootDir: string;
  routeRoot: string;
  managerPort: number;
  managerHost: string;
  applicationGenerationId: string;
  managerInstanceId: string;
  version: () => string;
  globalConfig: RabiGlobalConfigStore;
  hostAccountRelay?(): (RabiLinkRelayGlobalConfig & { accountId?: string }) | undefined;
  runtimes: () => Iterable<GatewayRuntime>;
  runtimeStatus: (runtime: GatewayRuntime) => Record<string, unknown>;
  readRouteAgentActivity?: (definition: GatewayDefinition, signal?: AbortSignal) => Promise<RouteAgentActivity>;
  readConfig: () => GatewayConfigFile;
  writeConfig: (
    config: GatewayConfigFile,
    expectedContentHash: string | undefined,
    operationId: string
  ) => Promise<GatewayConfigFile>;
  loadRuntimes: () => Promise<void>;
  routeCatalogVersion: () => Readonly<{
    contentHash: string;
    routeConfigHash: string;
    presentationHash: string;
    revision: number;
  }>;
  routeCatalogPersonas: () => readonly RouteCatalogPersonaPresentation[];
  syncRunningGateways: () => void;
  syncRabiLinkRelay: () => Promise<void>;
  /** Notify the original Speech owner only after a committed endpoint configuration change. */
  reconcileSpeechConfiguration?: () => void;
  scanAgentAdapters: () => Promise<Record<string, unknown>>;
  routeDataDir: (definition: GatewayDefinition) => string;
};

type RabiInstance = {
  guid: string;
  name: string;
  computerName: string;
  deviceType: string;
  baseUrl: string;
  host: string;
  port: number;
  version?: string;
  addresses?: string[];
  self?: boolean;
  applicationGenerationId: string;
  managerInstanceId: string;
};

import { publicRabiLinkRelayConfig } from "@rabiroute/host-api/shared/rabiLinkRelayPublicConfig";
export { publicRabiLinkRelayConfig } from "@rabiroute/host-api/shared/rabiLinkRelayPublicConfig";

export type AgentBindingPatch = {
  agentAdapter?: string;
  codexCwd?: string;
  codexThreadId?: string;
  codexThreadName?: string;
  copilotThreadName?: string;
  copilotCwd?: string;
  copilotCliBin?: string;
  marvisAppId?: string;
  agentInstanceBindings?: Record<string, AgentInstanceBinding>;
  remoteAgentTargets?: RemoteAgentTarget[];
  primaryAgentTarget?: string;
  astrbotUrl?: string;
  astrbotUsername?: string;
  astrbotPassword?: string;
  astrbotProjectId?: string;
  astrbotSessionId?: string;
  grokBotProfilePath?: string;
  grokBotBackendUrl?: string;
  grokBotAgentId?: string;
  grokBotSessionId?: string;
  grokBotSessionName?: string;
  dshSessionId?: string;
  dshSessionName?: string;
  dshCwd?: string;
  dshBaseUrl?: string;
};

function localIpv4Addresses(): string[] {
  const result: string[] = [];
  for (const items of Object.values(os.networkInterfaces())) {
    for (const item of items ?? []) {
      if (item.family === "IPv4" && !item.internal) result.push(item.address);
    }
  }
  return [...new Set(result)];
}

function hostFromRequest(request: http.IncomingMessage, fallbackPort: number): { host: string; port: number; baseUrl: string } {
  const hostHeader = String(request.headers.host || `127.0.0.1:${fallbackPort}`);
  const rawHost = hostHeader.replace(/^\[/, "").replace(/\]$/, "");
  const [hostPart, portPart] = rawHost.split(":");
  const host = hostPart || "127.0.0.1";
  const port = Number(portPart || fallbackPort) || fallbackPort;
  return { host, port, baseUrl: `http://${host}:${port}` };
}

function identityPayload(ctx: RabiApiContext, request: http.IncomingMessage): { code: number; data: RabiInstance & Record<string, unknown> } {
  const config = ctx.globalConfig.read();
  const fromRequest = hostFromRequest(request, ctx.managerPort);
  const publicHost = fromRequest.host === "127.0.0.1" || fromRequest.host === "localhost"
    ? localIpv4Addresses()[0] || fromRequest.host
    : fromRequest.host;
  const port = fromRequest.port || ctx.managerPort;
  return {
    code: 0,
    data: {
      guid: config.rabiGuid,
      name: config.rabiName,
      computerName: os.hostname(),
      deviceType: "RabiRoute Manager",
      host: publicHost,
      port,
      baseUrl: `http://${publicHost}:${port}`,
      version: ctx.version(),
      applicationGenerationId: ctx.applicationGenerationId,
      managerInstanceId: ctx.managerInstanceId,
      addresses: localIpv4Addresses(),
      managerHost: ctx.managerHost,
      rabiLinkRelay: publicRabiLinkRelayConfig(config.rabiLinkRelay),
      agentUploads: config.agentUploads,
      agentDeliveryMode: config.agentDeliveryMode,
      configPath: ctx.globalConfig.configPath,
      canResetInstanceId: instanceIdentityResetAvailable(),
      self: true
    }
  };
}

type MobileAdapterState = {
  type: string;
  label: string;
  state: "connected" | "ready" | "login_required" | "waiting" | "stopped" | "disabled" | "attention";
  summary: string;
};

type MobileRouteStatusInput = {
  enabled?: boolean;
  running: boolean;
  messageAdapters?: string[];
  messageAdaptersDisabled?: string[];
  runtimeStatus?: Record<string, unknown>;
};

function recordValue(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : {};
}

function adapterLabel(type: string): string {
  return ({
    napcat: "QQ",
    weixin: "个人微信",
    wecom: "企业微信",
    feishu: "飞书",
    rabilink: "手机消息",
    speech: "语音",
    wearable: "穿戴设备",
    heartbeat: "定时触发",
    webhook: "Webhook",
    rolePanel: "角色面板"
  } as Record<string, string>)[type] ?? type;
}

/**
 * Builds the deliberately small status contract used by mobile clients.
 * It never forwards account ids, paths, message samples, raw errors, logs,
 * ports, URLs, process ids, or other diagnostics from gatewayStatus.
 */
export function mobileAdapterStates(input: MobileRouteStatusInput): MobileAdapterState[] {
  const adapters = [...new Set((input.messageAdapters ?? []).map((value) => String(value || "").trim().toLowerCase()).filter(Boolean))];
  const disabled = new Set((input.messageAdaptersDisabled ?? []).map((value) => String(value || "").trim().toLowerCase()).filter(Boolean));
  const runtimeStatus = recordValue(input.runtimeStatus);
  const gatewayStatus = recordValue(runtimeStatus.gatewayStatus);
  const liveAdapters = recordValue(gatewayStatus.messageAdapters);
  const napcatInstancesValue = gatewayStatus.napcatInstances;
  const napcatInstances = Array.isArray(napcatInstancesValue)
    ? napcatInstancesValue.map(recordValue)
    : Object.values(recordValue(napcatInstancesValue)).map(recordValue);

  return adapters.map((type): MobileAdapterState => {
    const label = adapterLabel(type);
    if (input.enabled === false || disabled.has(type)) {
      return { type, label, state: "disabled", summary: "已停用" };
    }
    if (!input.running) {
      return { type, label, state: "stopped", summary: "等待 Rabi PC 启动" };
    }

    const live = recordValue(liveAdapters[type]);
    if (type === "weixin") {
      return live.loggedIn === true
        ? { type, label, state: "connected", summary: "已登录" }
        : { type, label, state: "login_required", summary: "未登录" };
    }
    if (type === "napcat") {
      const legacy = recordValue(gatewayStatus.napcat);
      const connected = napcatInstances.some((item) => item.connected === true)
        || legacy.connected === true
        || live.connected === true;
      return connected
        ? { type, label, state: "connected", summary: "已连接" }
        : { type, label, state: "waiting", summary: "等待 QQ 连接" };
    }
    if (type === "wecom") {
      const connected = live.connected === true && live.authenticated !== false;
      return connected
        ? { type, label, state: "connected", summary: "已连接" }
        : { type, label, state: "waiting", summary: "等待连接" };
    }
    if (type === "feishu") {
      return live.connected === true
        ? { type, label, state: "connected", summary: "已连接" }
        : { type, label, state: "waiting", summary: "等待连接" };
    }
    if (String(live.status || "").toLowerCase() === "error") {
      return { type, label, state: "attention", summary: "需要在 Rabi PC 检查" };
    }
    return {
      type,
      label,
      state: "ready",
      summary: type === "rabilink" ? "已就绪" : "运行中"
    };
  });
}

function routeSummary(
  runtime: GatewayRuntime,
  runtimeStatus: Record<string, unknown>,
  rootDir: string,
  defaultRolesRoot: string,
  personaPresentations: readonly RouteCatalogPersonaPresentation[],
  mobilePresentation = false
): Record<string, unknown> {
  const definition = runtime.definition;
  const roleId = definition.agentRoleId ?? "";
  const rolesRoot = resolveRolesRoot(rootDir, definition.rolesDir, defaultRolesRoot);
  const presentation = definition.agentRoleDeviceId ? undefined : routeCatalogPersona(personaPresentations, rolesRoot, roleId);
  const avatar = roleId ? personaAvatarFromCatalog(roleId, presentation) : {};
  const enabled = definition.enabled !== false;
  const running = Boolean(runtime.process);
  const messageAdapters = definition.messageAdapters ?? [definition.messageAdapterType ?? "napcat"];
  const messageAdaptersDisabled = definition.messageAdaptersDisabled ?? [];
  if (mobilePresentation) {
    const chatAvailable = hasBuiltinRabiLinkChat(definition);
    // Keep older mobile catalogs usable while the saved connector list remains unchanged.
    const mobileAdapters = chatAvailable ? [...new Set([...messageAdapters, "rabilink"])] : messageAdapters;
    const mobileDisabledAdapters = chatAvailable ? messageAdaptersDisabled.filter(type => type !== "rabilink") : messageAdaptersDisabled;
    const adapterStates = mobileAdapterStates({
      enabled,
      running,
      messageAdapters: mobileAdapters,
      messageAdaptersDisabled: mobileDisabledAdapters,
      runtimeStatus
    });
    return {
      id: definition.id,
      name: definition.name,
      routeName: definition.routeName,
      configName: sanitizeConfigName(definition.configName) || definition.id,
      voiceCallProtocol: 1,
      enabled,
      running,
      messageAdapters: mobileAdapters,
      messageAdaptersDisabled: mobileDisabledAdapters,
      agentRoleId: roleId,
      personaDisplayName: presentation?.displayName || roleId,
      personaSourceWorkerId: definition.agentRoleDeviceId || "",
      chatAvailable,
      adapterStates,
      ...avatar
    };
  }
  return {
    id: definition.id,
    name: definition.name,
    configName: sanitizeConfigName(definition.configName) || definition.id,
    routeName: definition.routeName,
    enabled,
    running,
    agentAdapters: definition.agentAdapters ?? ["codex"],
    primaryAgentAdapter: definition.primaryAgentAdapter,
    codexCwd: definition.codexCwd ?? "",
    codexThreadId: definition.codexThreadId ?? "",
    codexThreadName: definition.codexThreadName ?? "",
    copilotThreadName: definition.copilotThreadName ?? "",
    copilotCwd: definition.copilotCwd ?? "",
    copilotCliBin: definition.copilotCliBin ?? "",
    marvisAppId: definition.marvisAppId ?? "",
    remoteAgentTargets: definition.remoteAgentTargets,
    primaryAgentTarget: definition.primaryAgentTarget,
    astrbotUrl: definition.astrbotUrl ?? "",
    astrbotProjectId: definition.astrbotProjectId ?? "",
    astrbotSessionId: definition.astrbotSessionId ?? "",

    grokBotProfilePath: definition.grokBotProfilePath ?? "",

    grokBotBackendUrl: definition.grokBotBackendUrl ?? "",

    grokBotAgentId: definition.grokBotAgentId ?? "",

    grokBotSessionId: definition.grokBotSessionId ?? "",

    grokBotSessionName: definition.grokBotSessionName ?? "",
    messageAdapters,
    messageAdaptersDisabled,
    agentRoleId: roleId,
    personaDisplayName: presentation?.displayName || roleId,
    ...avatar,
    runtimeStatus
  };
}

function resolveRolesRoot(rootDir: string, value: unknown, fallback: string): string {
  const configured = String(value || "").trim();
  if (!configured) return path.resolve(fallback);
  return path.isAbsolute(configured) ? path.resolve(configured) : path.resolve(rootDir, configured);
}

function routeCatalogPersonaKey(rolesRoot: string, roleId: string): string {
  return `${path.resolve(rolesRoot).replace(/\\/g, "/").toLowerCase()}\0${roleId.toLowerCase()}`;
}

function routeCatalogPersona(
  presentations: readonly RouteCatalogPersonaPresentation[],
  rolesRoot: string,
  roleId: string
): RouteCatalogPersonaPresentation | undefined {
  const expected = routeCatalogPersonaKey(rolesRoot, roleId);
  return presentations.find(item => routeCatalogPersonaKey(item.rolesRoot, item.roleId) === expected);
}

function personaAvatarFromCatalog(
  roleId: string,
  presentation: RouteCatalogPersonaPresentation | undefined
): Record<string, unknown> {
  const version = presentation?.avatarVersion;
  return {
    avatarConfigured: presentation?.avatarConfigured === true,
    ...(version ? {
      avatarUrl: `/api/roles/${encodeURIComponent(roleId)}/avatar?v=${encodeURIComponent(version)}`,
      avatarVersion: version
    } : {})
  };
}

export function personaProfileIds(
  presentations: readonly RouteCatalogPersonaPresentation[],
  boundRoleIds: Iterable<string>
): RouteCatalogPersonaPresentation[] {
  const known = new Set([...boundRoleIds].map((value) => String(value || "").trim()).filter(Boolean));
  const profiles: RouteCatalogPersonaPresentation[] = [];
  for (const presentation of presentations) {
    if (!presentation.isPersona || known.has(presentation.roleId)) continue;
    known.add(presentation.roleId);
    profiles.push(presentation);
  }
  return profiles;
}

async function localRoutes(ctx: RabiApiContext, includeProfiles = false, mobilePresentation = false): Promise<Record<string, unknown>> {
  const defaultRolesRoot = path.join(ctx.rootDir, "data", "roles");
  const routeCatalog = ctx.routeCatalogVersion();
  const personaPresentations = ctx.routeCatalogPersonas();
  const runtimes = [...ctx.runtimes()];
  const routes = runtimes.map((runtime) => routeSummary(
    runtime,
    ctx.runtimeStatus(runtime),
    ctx.rootDir,
    defaultRolesRoot,
    personaPresentations,
    mobilePresentation
  ));
  const profilesById = new Map<string, RouteCatalogPersonaPresentation>();
  if (includeProfiles) {
    const boundRoleIds = new Set(routes.map((route) => String(route.agentRoleId || "").trim()).filter(Boolean));
    for (const profile of personaProfileIds(personaPresentations, boundRoleIds)) {
        profilesById.set(`role:${profile.roleId}`, profile);
        routes.push({
          id: `role:${profile.roleId}`,
          name: profile.displayName,
          configName: "",
          routeName: "",
          enabled: false,
          running: false,
          agentAdapters: [],
          messageAdapters: [],
          messageAdaptersDisabled: [],
          agentRoleId: profile.roleId,
          personaDisplayName: profile.displayName,
          ...personaAvatarFromCatalog(profile.roleId, profile),
          chatAvailable: false,
          adapterStates: [],
          isPersonaOnly: true,
          ...(mobilePresentation ? {} : { runtimeStatus: {} })
        });
    }
  }
  if (mobilePresentation) {
    const owner = ctx.globalConfig.read();
    const reads = new Map<string, Promise<number>>();
    const hostname = os.hostname();
    async function addActivity(route: Record<string, unknown>, index: number) {
      route.ownerWorkerId = owner.rabiLinkRelay.deviceId;
      route.ownerComputerName = hostname;
      const definition = runtimes[index]?.definition;
      const roleId = String(route.agentRoleId || "");
      if (!roleId || definition?.agentRoleDeviceId) return;
      const root = definition ? resolveRolesRoot(ctx.rootDir, definition.rolesDir, defaultRolesRoot)
        : profilesById.get(String(route.id))?.rolesRoot;
      if (!root) return;
      const key = routeCatalogPersonaKey(root, roleId);
      let read = reads.get(key);
      if (!read) {
        read = checkedRoleDirectory(root, roleId).then(readPersonaLastActiveAt).catch(() => 0);
        reads.set(key, read);
      }
      const activity = await read;
      if (activity > 0) route.lastActiveAt = activity;
    }
    for (let index = 0; index < routes.length; index += 4) {
      await Promise.all(routes.slice(index, index + 4).map((route, offset) => addActivity(route, index + offset)));
    }
  }
  return { code: 0, data: { routes }, routeCatalog };
}

function findGateway(config: GatewayConfigFile, routeId: string): GatewayDefinition | undefined {
  return config.gateways.find((gateway) => gateway.id === routeId || sanitizeConfigName(gateway.configName) === routeId);
}

function routeOptionsFromAgentScan(route: GatewayDefinition, scan: Record<string, any>): Record<string, unknown> {
  const agents = scan.agents ?? {};
  const activeAdapters = Array.isArray(route.agentAdapters) ? route.agentAdapters : ["codex"];
  return {
    route: {
      id: route.id,
      name: route.name,
      configName: sanitizeConfigName(route.configName) || route.id,
      routeName: route.routeName,
      agentAdapters: activeAdapters,
      primaryAgentAdapter: route.primaryAgentAdapter,
      codexCwd: route.codexCwd ?? "",
      codexThreadId: route.codexThreadId ?? "",
      codexThreadName: route.codexThreadName ?? "",
      copilotThreadName: route.copilotThreadName ?? "",
      copilotCwd: route.copilotCwd ?? "",
      astrbotProjectId: route.astrbotProjectId ?? "",
      astrbotSessionId: route.astrbotSessionId ?? "",

      grokBotProfilePath: route.grokBotProfilePath ?? "",

      grokBotBackendUrl: route.grokBotBackendUrl ?? "",

      grokBotAgentId: route.grokBotAgentId ?? "",

      grokBotSessionId: route.grokBotSessionId ?? "",

      grokBotSessionName: route.grokBotSessionName ?? ""
    },
    cwdOptions: scan.cwdOptions ?? [],
    threadNames: scan.threadNames ?? [],
    agents: activeAdapters.reduce((result: Record<string, unknown>, adapter) => {
      result[adapter] = agents[adapter] ?? null;
      return result;
    }, {}),
    allAgents: agents
  };
}

async function localAgentOptions(ctx: RabiApiContext, routeId: string): Promise<Record<string, unknown>> {
  const config = ctx.readConfig();
  const route = findGateway(config, routeId);
  if (!route) return { code: -1, message: `Route not found: ${routeId}` };
  const scan = await ctx.scanAgentAdapters() as Record<string, any>;
  return { code: 0, data: routeOptionsFromAgentScan(route, scan) };
}

function readJsonlTail(filePath: string, limit: number, afterId: string): Record<string, unknown>[] {
  if (!fs.existsSync(filePath)) return [];
  const rows = fs.readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line) as Record<string, unknown>;
      } catch {
        return null;
      }
    })
    .filter((item): item is Record<string, unknown> => Boolean(item));
  const afterIndex = afterId ? rows.findIndex((item) => String(item.id ?? "") === afterId) : -1;
  const selected = afterIndex >= 0 ? rows.slice(afterIndex + 1) : rows.slice(-limit);
  return selected.slice(-limit);
}

function apiErrorStatus(error: unknown, fallback = 500): number {
  const statusCode = Number((error as { statusCode?: unknown } | null)?.statusCode);
  return Number.isInteger(statusCode) && statusCode >= 400 && statusCode <= 599 ? statusCode : fallback;
}

export type RouteMutationContract = Readonly<{
  operationId: string;
  expectedContentHash: string;
}>;

function requestHeader(request: http.IncomingMessage, name: string): string {
  const value = request.headers[name.toLowerCase()];
  return String(Array.isArray(value) ? value[0] ?? "" : value ?? "").trim();
}

export function requireRouteMutationContract(request: http.IncomingMessage): RouteMutationContract {
  const operationId = requestHeader(request, "idempotency-key");
  const rawIfMatch = requestHeader(request, "if-match");
  const quotedHash = /^"([a-f0-9]{64})"$/i.exec(rawIfMatch)?.[1];
  const expectedContentHash = (/^[a-f0-9]{64}$/i.test(rawIfMatch) ? rawIfMatch : quotedHash ?? "")
    .toLowerCase();
  if (!/^[A-Za-z0-9:._-]{1,256}$/.test(operationId)) {
    throw Object.assign(new Error("A valid Idempotency-Key is required for this Route mutation."), {
      statusCode: 400,
      code: "idempotency_key_required"
    });
  }
  if (/^W\//i.test(rawIfMatch) || !/^[a-f0-9]{64}$/.test(expectedContentHash)) {
    throw Object.assign(new Error("A strong If-Match Route catalog hash is required for this mutation."), {
      statusCode: 428,
      code: "route_catalog_precondition_required"
    });
  }
  return Object.freeze({ operationId, expectedContentHash });
}

function routeMutationProxyHeaders(contract: RouteMutationContract): Record<string, string> {
  return {
    "content-type": "application/json",
    "idempotency-key": contract.operationId,
    "if-match": contract.expectedContentHash
  };
}

function nestedErrorCodes(error: unknown): string[] {
  let current = error as ({ code?: unknown; cause?: unknown } | null);
  const codes: string[] = [];
  for (let depth = 0; current && depth < 4; depth += 1) {
    if (typeof current.code === "string" && current.code) codes.push(current.code);
    current = current.cause && typeof current.cause === "object"
      ? current.cause as { code?: unknown; cause?: unknown }
      : null;
  }
  return codes;
}

export function publicRouteMutationFailure(error: unknown): Readonly<{
  statusCode: number;
  errorCode: string;
  message: string;
}> {
  const codes = nestedErrorCodes(error);
  const code = codes[0] || "";
  if (codes.includes("ROUTE_CATALOG_REVISION_CONFLICT") || codes.includes("route_catalog_conflict")) {
    return Object.freeze({
      statusCode: 412,
      errorCode: "route_catalog_conflict",
      message: "Route catalog changed; reload and retry with its new hash."
    });
  }
  if (codes.includes("ROUTE_CATALOG_IDEMPOTENCY_CONFLICT") || codes.includes("route_catalog_idempotency_conflict")) {
    return Object.freeze({
      statusCode: 409,
      errorCode: "route_catalog_idempotency_conflict",
      message: "Idempotency-Key is already committed for a different Route mutation."
    });
  }
  const statusCode = apiErrorStatus(error, 503);
  if (statusCode === 400 || statusCode === 428) {
    return Object.freeze({
      statusCode,
      errorCode: code || "route_mutation_contract_invalid",
      message: error instanceof Error ? error.message : "Route mutation contract is invalid."
    });
  }
  return Object.freeze({
    statusCode: statusCode === 409 ? 409 : 503,
    errorCode: code || "route_catalog_unavailable",
    message: statusCode === 409
      ? "Route catalog mutation conflicts with an existing operation."
      : "Route catalog is temporarily unavailable. Retry with the same Idempotency-Key."
  });
}

function localRabiLinkReplies(ctx: RabiApiContext, routeId: string, requestUrl: URL): Record<string, unknown> {
  const config = ctx.readConfig();
  const route = findGateway(config, routeId);
  if (!route) return { code: -1, message: `Route not found: ${routeId}` };
  const configName = sanitizeConfigName(route.configName) || route.id;
  const limit = Math.max(1, Math.min(100, Number(requestUrl.searchParams.get("limit") || 20) || 20));
  const afterId = String(requestUrl.searchParams.get("afterId") || "");
  const filePath = path.join(routeFolderPath(ctx.routeRoot, configName), "rabilink-replies.jsonl");
  return {
    code: 0,
    data: {
      route: {
        id: route.id,
        name: route.name,
        configName,
        routeName: route.routeName
      },
      file: path.relative(ctx.rootDir, filePath).replace(/\\/g, "/"),
      replies: readJsonlTail(filePath, limit, afterId)
    }
  };
}

async function setLocalAgentBinding(
  ctx: RabiApiContext,
  routeId: string,
  patch: AgentBindingPatch,
  mutation: RouteMutationContract
): Promise<Record<string, unknown>> {
  const config = ctx.readConfig();
  const route = findGateway(config, routeId);
  if (!route) return { code: -1, message: `Route not found: ${routeId}` };
  if (patch.agentAdapter) {
    if (!isAgentAdapterType(patch.agentAdapter)) {
      return { code: -1, message: `Unsupported agent adapter: ${patch.agentAdapter}` };
    }
    route.agentAdapters = [...new Set([...(route.agentAdapters ?? []), patch.agentAdapter])];
    route.primaryAgentTarget = localAgentTargetKey(patch.agentAdapter);
    route.primaryAgentAdapter = patch.agentAdapter;
  }
  if (patch.codexCwd !== undefined) route.codexCwd = String(patch.codexCwd || "");
  if (patch.codexThreadId !== undefined) route.codexThreadId = String(patch.codexThreadId || "");
  if (patch.codexThreadName !== undefined) route.codexThreadName = String(patch.codexThreadName || "");
  if (patch.copilotThreadName !== undefined) route.copilotThreadName = String(patch.copilotThreadName || "");
  if (patch.copilotCwd !== undefined) route.copilotCwd = String(patch.copilotCwd || "");
  if (patch.copilotCliBin !== undefined) route.copilotCliBin = String(patch.copilotCliBin || "");
  if (patch.marvisAppId !== undefined) route.marvisAppId = String(patch.marvisAppId || "");
  if (patch.astrbotUrl !== undefined) route.astrbotUrl = String(patch.astrbotUrl || "");
  if (patch.astrbotUsername !== undefined) route.astrbotUsername = String(patch.astrbotUsername || "");
  if (patch.astrbotPassword !== undefined) route.astrbotPassword = String(patch.astrbotPassword || "");
  if (patch.astrbotProjectId !== undefined) route.astrbotProjectId = String(patch.astrbotProjectId || "");
  if (patch.remoteAgentTargets !== undefined) route.remoteAgentTargets = patch.remoteAgentTargets;
  if (patch.primaryAgentTarget !== undefined) route.primaryAgentTarget = patch.primaryAgentTarget;
  // Legacy input migrates once; never replaces explicit instance targets.
  if (patch.agentInstanceBindings !== undefined && patch.remoteAgentTargets === undefined && route.remoteAgentTargets === undefined) route.agentInstanceBindings = normalizeAgentInstanceBindings(patch.agentInstanceBindings);
  if (patch.astrbotSessionId !== undefined) route.astrbotSessionId = String(patch.astrbotSessionId || "");
  if (patch.grokBotProfilePath !== undefined) route.grokBotProfilePath = String(patch.grokBotProfilePath || "");
  if (patch.grokBotBackendUrl !== undefined) route.grokBotBackendUrl = String(patch.grokBotBackendUrl || "");
  if (patch.grokBotAgentId !== undefined) route.grokBotAgentId = String(patch.grokBotAgentId || "");
  if (patch.grokBotSessionId !== undefined) route.grokBotSessionId = String(patch.grokBotSessionId || "");
  if (patch.grokBotSessionName !== undefined) route.grokBotSessionName = String(patch.grokBotSessionName || "");
  if (patch.dshSessionId !== undefined) route.dshSessionId = String(patch.dshSessionId || "");
  if (patch.dshSessionName !== undefined) route.dshSessionName = String(patch.dshSessionName || "");
  if (patch.dshCwd !== undefined) route.dshCwd = String(patch.dshCwd || "");
  if (patch.dshBaseUrl !== undefined) route.dshBaseUrl = String(patch.dshBaseUrl || "");
  const targets = normalizeRouteAgentTargets(route);
  Object.assign(route, targets);
  delete route.agentInstanceBindings;
  const normalized = await ctx.writeConfig(config, mutation.expectedContentHash, mutation.operationId);
  ctx.syncRunningGateways();
  const updated = findGateway(normalized, routeId) ?? route;
  const routeCatalog = ctx.routeCatalogVersion();
  return {
    code: 0,
    data: { route: updated },
    receipt: {
      state: "committed",
      operationId: mutation.operationId,
      routeConfigHash: routeCatalog.routeConfigHash
    },
    routeCatalog
  };
}

async function discoverInstances(ctx: RabiApiContext, request: http.IncomingMessage, requestUrl: URL): Promise<RabiInstance[]> {
  if (requestUrl.searchParams.has("ports")) {
    throw Object.assign(new Error("The ports discovery query is retired; Manager discovery uses DNS-SD and generation fencing."), { statusCode: 400 });
  }
  const timeoutMs = requestUrl.searchParams.has("timeoutMs")
    ? Math.max(1, Math.min(getTimeoutMs("manager.instances.discoveryMaximum", 3000), Number(requestUrl.searchParams.get("timeoutMs"))))
    : getTimeoutMs("manager.instances.discovery", 450);
  const found = new Map<string, RabiInstance>();
  const self = identityPayload(ctx, request).data;
  found.set(self.guid, self);
  const discovery = await discoverManagerLanEndpoints({ timeoutMs });
  for (const endpoint of discovery.endpoints) {
    found.set(endpoint.guid, {
      ...endpoint,
      self: endpoint.guid === self.guid
    });
  }
  return [...found.values()].sort((left, right) => Number(Boolean(right.self)) - Number(Boolean(left.self)) || left.name.localeCompare(right.name));
}

async function findInstance(ctx: RabiApiContext, request: http.IncomingMessage, requestUrl: URL, guid: string): Promise<RabiInstance | null> {
  const self = identityPayload(ctx, request).data;
  if (guid === self.guid) return self;
  return (await discoverInstances(ctx, request, requestUrl)).find((item) => item.guid === guid) ?? null;
}

async function proxyJson(instance: RabiInstance, path: string, init: RequestInit, timeoutMs = getTimeoutMs("manager.instances.proxy", 3000), assertCurrent: () => void = () => {}): Promise<{ status: number; body: unknown }> {
  const deadlineAt = performance.now() + timeoutMs;
  if (!instance.self) {
    await verifyManagerDiscoveryEndpoint(instance as DiscoveredManagerEndpoint, { timeoutMs });
  }
  assertCurrent();
  const controller = new AbortController();
  const remainingMs = deadlineAt - performance.now();
  if (remainingMs <= 0) controller.abort();
  const timer = setTimeout(() => controller.abort(), Math.max(1, remainingMs));
  try {
    const headers = new Headers(init.headers);
    headers.set("x-rabiroute-expected-application-generation-id", instance.applicationGenerationId);
    headers.set("x-rabiroute-expected-manager-instance-id", instance.managerInstanceId);
    const response = await fetch(`${instance.baseUrl}${path}`, { ...init, headers, redirect: "error", signal: init.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal });
    const declaredLength = Number(response.headers.get("content-length") || 0);
    const maxResponseBytes = 4 * 1024 * 1024;
    if (declaredLength > maxResponseBytes) throw Object.assign(new Error("Remote Manager response exceeds the bounded proxy size."), { statusCode: 502 });
    const responseBytes = new Uint8Array(await response.arrayBuffer());
    if (responseBytes.byteLength > maxResponseBytes) throw Object.assign(new Error("Remote Manager response exceeds the bounded proxy size."), { statusCode: 502 });
    const text = new TextDecoder("utf-8", { fatal: true }).decode(responseBytes);
    let body: unknown = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = { code: -1, message: text };
    }
    return { status: response.status, body };
  } finally {
    clearTimeout(timer);
  }
}

function isSelfGuid(ctx: RabiApiContext, guid: string): boolean {
  return ctx.globalConfig.read().rabiGuid === guid;
}


function messageProcessingStatePaths(ctx: RabiApiContext, route: GatewayDefinition): { agents: string; affinity: string } {
  const dir = path.join(ctx.routeDataDir(route), "message-groups");
  return { agents: path.join(dir, "agents.json"), affinity: path.join(dir, "routing-affinity.json") };
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    return fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, "utf8")) as T : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonFile(filePath: string, value: unknown): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  } catch (error) {
    recordDataMutationAudit({
      level: "error",
      group: "message.processing",
      event: "message_agent_state_write_failed",
      owner: "rabi-api",
      action: "persist-message-agent-state",
      target: { type: "message-agent-state", id: path.basename(filePath) },
      dataSource: { kind: "file", id: `message-groups/${path.basename(filePath)}` },
      outcome: "failed",
      error
    });
    throw error;
  }
  recordDataMutationAudit({
    group: "message.processing",
    event: "message_agent_state_written",
    owner: "rabi-api",
    action: "persist-message-agent-state",
    target: { type: "message-agent-state", id: path.basename(filePath) },
    dataSource: { kind: "file", id: `message-groups/${path.basename(filePath)}` },
    outcome: "committed"
  });
}

function messageProcessingPayload(ctx: RabiApiContext, route: GatewayDefinition): Record<string, unknown> {
  const paths = messageProcessingStatePaths(ctx, route);
  const agents = readJsonFile<{ workers?: unknown[] }>(paths.agents, {});
  const affinity = readJsonFile<{ workers?: unknown[] }>(paths.affinity, {});
  return {
    code: 0,
    data: {
      route: { id: route.id, name: route.name, messageProcessingAgents: route.messageProcessingAgents ?? {} },
      stateFiles: {
        agents: path.relative(ctx.rootDir, paths.agents).replace(/\\/g, "/"),
        affinity: path.relative(ctx.rootDir, paths.affinity).replace(/\\/g, "/")
      },
      workers: Array.isArray(agents.workers) ? agents.workers : [],
      affinities: Array.isArray(affinity.workers) ? affinity.workers : []
    }
  };
}

function managedMessageWorker(worker: Record<string, unknown>, route: GatewayDefinition, adapter?: string): boolean {
  const workerAdapter = String(worker.agentAdapter || (String(worker.threadId || "").startsWith("session-") ? "dsh" : "codex"));
  const expectedWorkspace = workerAdapter === "dsh" ? route.dshCwd : route.codexCwd;
  const title = String(worker.threadName || "");
  return (!adapter || workerAdapter === adapter)
    && (!expectedWorkspace || path.resolve(String(worker.workspace || "")) === path.resolve(expectedWorkspace))
    && title.includes("协助处理消息");
}

function requiredDshCleanupUrl(route: GatewayDefinition): string {
  const baseUrl = route.dshBaseUrl?.trim().replace(/\/+$/, "");
  if (!baseUrl) throw new Error("DSH cleanup requires the original Route dshBaseUrl; no owner address was guessed.");
  return baseUrl;
}

async function listDshMessageWorkers(route: GatewayDefinition, signal?: AbortSignal): Promise<Record<string, unknown>[]> {
  const baseUrl = requiredDshCleanupUrl(route);
  const response = await fetch(`${baseUrl}/api/session.list`, {
    method: "POST",
    signal,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: "client-request",
      rpcId: `rabi-message-workers-${Date.now()}`,
      method: "session.list",
      payload: {}
    })
  });
  const body = await response.json() as Record<string, any>;
  const items = body.result?.ok === true && Array.isArray(body.result.value?.items)
    ? body.result.value.items as Record<string, any>[]
    : undefined;
  if (!response.ok || items === undefined) {
    throw new Error(String(body.result?.error?.message || body.message || `DSH session.list failed with HTTP ${response.status}`));
  }
  return items.flatMap((item) => {
    const sessionId = String(item.sessionId || "");
    const workspace = String(item.cwd || "");
    const title = String(item.projections?.values?.title || "");
    const worker = { agentAdapter: "dsh", threadId: sessionId, threadName: title, workspace };
    return sessionId && managedMessageWorker(worker, route, "dsh") ? [worker] : [];
  });
}

async function deleteDshSession(baseUrl: string, sessionId: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/api/session.delete`, {
    method: "POST",
    signal,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "client-request", rpcId: `rabi-cleanup-${sessionId}`, method: "session.delete", payload: { sessionId } })
  });
  const body = await response.json() as Record<string, any>;
  if (!response.ok || body.result?.ok !== true) {
    throw new Error(String(body.result?.error?.message || body.message || `DSH session.delete failed with HTTP ${response.status}`));
  }
  return body;
}

async function localMessageProcessingCleanup(
  ctx: RabiApiContext,
  route: GatewayDefinition,
  body: { adapter?: string; keepSessionIds?: string[] },
  assertCurrent: () => void = () => {},
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const paths = messageProcessingStatePaths(ctx, route);
  const state = readJsonFile<{ schemaVersion?: number; updatedAt?: string; workers?: Record<string, unknown>[] }>(paths.agents, {});
  const affinity = readJsonFile<{ schemaVersion?: number; updatedAt?: string; workers?: Record<string, unknown>[] }>(paths.affinity, {});
  const keep = new Set((body.keepSessionIds ?? []).map(String));
  const workers = Array.isArray(state.workers) ? state.workers : [];
  const candidates = new Map<string, Record<string, unknown>>();
  for (const worker of workers) {
    if (managedMessageWorker(worker, route, body.adapter)) candidates.set(String(worker.threadId || ""), worker);
  }
  if (!body.adapter || body.adapter === "dsh") {
    for (const worker of await listDshMessageWorkers(route, signal)) candidates.set(String(worker.threadId || ""), worker);
  }
  assertCurrent();
  const selected = [...candidates.values()].filter(worker => !keep.has(String(worker.threadId || "")));
  const deleted: string[] = [];
  const failed: Array<Record<string, string>> = [];
  for (const worker of selected) {
    assertCurrent();
    const threadId = String(worker.threadId || "");
    const adapter = String(worker.agentAdapter || (threadId.startsWith("session-") ? "dsh" : "codex"));
    try {
      if (adapter === "dsh" && threadId) {
        await deleteDshSession(requiredDshCleanupUrl(route), threadId, signal);
      }
      deleted.push(threadId);
    } catch (error) {
      failed.push({ threadId, message: error instanceof Error ? error.message : String(error) });
    }
  }
  assertCurrent();
  const deletedSet = new Set(deleted);
  writeJsonFile(paths.agents, {
    schemaVersion: state.schemaVersion ?? 2,
    updatedAt: new Date().toISOString(),
    workers: workers.filter(worker => !deletedSet.has(String(worker.threadId || "")))
  });
  const affinityWorkers = Array.isArray(affinity.workers) ? affinity.workers : [];
  writeJsonFile(paths.affinity, {
    schemaVersion: affinity.schemaVersion ?? 1,
    updatedAt: new Date().toISOString(),
    workers: affinityWorkers.filter(worker => !deletedSet.has(String(worker.threadId || "")))
  });
  return { code: failed.length ? -1 : 0, data: { selected: selected.map(worker => String(worker.threadId || "")), deleted, failed, kept: [...keep] } };
}

/** Owns native Rabi discovery and Route mutations; routing and JSON decoding belong to the registry. */
export function createRabiApiOwner(ctx: RabiApiContext, phoneModel?: (deviceId: string) => string | undefined) {
  const deviceLabels = new RabiLinkDeviceLabels(path.join(ctx.rootDir || ctx.globalConfig.rootDir || ".", "data", "rabilink-device-labels"));
  const previewCache = createComputerPreviewCache();
  const homeConfig = () => {
    const config = ctx.globalConfig.read();
    return { relay: { ...(ctx.hostAccountRelay?.() ?? config.rabiLinkRelay) }, deviceGuid: config.rabiGuid };
  };
  const previewIdentity = () => {
    const { relay, deviceGuid } = homeConfig();
    if (!relay.enabled || !relay.url || !relay.token || !deviceGuid) return undefined;
    const account = "accountId" in relay && typeof relay.accountId === "string" && relay.accountId;
    const scope = apiDigest([relay.url.replace(/\/+$/, ""), relay.deviceId,
      account ? ["account", account] : ["legacy", relay.token]]);
    return { owner: deviceGuid, scope };
  };
  const homeDirectory = async (signal?: AbortSignal, optional = false) => {
    const { relay, deviceGuid } = homeConfig();
    if (optional && !relay.enabled) return { scope: "", legacyScope: "", checkedAt: "", devices: [] };
    const { devices, checkedAt, applicationId } = await readRabiLinkHome(relay, { deviceGuid, rabiPcVersion: ctx.version() }, signal);
    const current = homeConfig();
    if (current.relay.enabled !== relay.enabled || current.relay.url !== relay.url || current.relay.token !== relay.token
      || current.relay.deviceId !== relay.deviceId || current.deviceGuid !== deviceGuid) {
      throw new RabiLinkHomeError(409, "RABILINK_HOME_CONFIG_CHANGED", "RabiLink 配置已变更，请重新刷新。");
    }
    const relayUrl = relay.url.trim().replace(/\/+$/, "");
    const legacyScope = apiDigest([relayUrl, ["legacy", relay.token]]).slice("sha256:".length);
    const scope = applicationId ? apiDigest([relayUrl, ["app", applicationId]]).slice("sha256:".length) : legacyScope;
    const namedDevices = devices.map(device => {
      const model = device.deviceKind === "phone" ? phoneModel?.(device.id) : undefined;
      return model ? { ...device, registeredName: device.name, name: model, deviceModel: model } : device;
    });
    return { devices: namedDevices, checkedAt, scope, legacyScope };
  };
  const homeDevices = async (signal?: AbortSignal, optional = false) => {
    const { scope, legacyScope, devices, checkedAt } = await homeDirectory(signal, optional);
    return { devices: scope ? deviceLabels.list(scope, legacyScope, devices) : [], checkedAt, scope };
  };
  const findHomeDevice = <T extends { id: string }>(devices: T[], id: string): T => {
    const matches = devices.filter(device => device.id === id);
    if (matches.length !== 1) {
      throw new RabiLinkHomeError(matches.length ? 409 : 404, "RABILINK_DEVICE_ID_UNAVAILABLE", "设备标识不存在或不唯一，请刷新设备列表。");
    }
    return matches[0]!;
  };
  const homeResponse = async (read: () => Promise<unknown>): Promise<ApiOperationResult> => {
    const headers = { "cache-control": "no-store" };
    try {
      return { status: 200, body: { code: 0, data: await read() }, headers };
    } catch (error) {
      const safe = error instanceof RabiLinkHomeError ? error : new RabiLinkHomeError(502, "RABILINK_HOME_UPSTREAM_FAILED", "无法读取或保存 RabiLink 设备信息，请稍后重试。");
      return { status: safe.statusCode, body: { code: -1, errorCode: safe.errorCode, message: safe.message }, headers };
    }
  };
  const success = (body: unknown): ApiOperationResult => ({ status: 200, body });
  const failed = (error: unknown, fallback = 500): ApiOperationResult => ({ status: apiErrorStatus(error, fallback), body: { code: -1, message: error instanceof Error ? error.message : String(error) } });
  const mutationFailed = (error: unknown): ApiOperationResult => {
    const failure = publicRouteMutationFailure(error);
    return { status: failure.statusCode, body: { code: -1, errorCode: failure.errorCode, message: failure.message } };
  };
  const missingInstance = (guid: string): ApiOperationResult => ({ status: 404, body: { code: -1, message: `RabiRoute instance not found: ${guid}` } });
  const missingRoute = (routeId: string): ApiOperationResult => ({ status: 404, body: { code: -1, message: `Route not found: ${routeId}` } });
  const routePath = (guid: string, routeId: string, suffix: string) => `/api/rabi/instances/${encodeURIComponent(guid)}/routes/${encodeURIComponent(routeId)}/${suffix}`;
  const remote = async (request: http.IncomingMessage, url: URL, guid: string, target: string, init: RequestInit, assertCurrent: () => void = () => {}): Promise<ApiOperationResult> => {
    try {
      const instance = await findInstance(ctx, request, url, guid);
      assertCurrent();
      return instance ? await proxyJson(instance, target, init, getTimeoutMs("manager.instances.proxy", 3000), assertCurrent) : missingInstance(guid);
    } catch (error) { return failed(error, 502); }
  };
  const phoneOperation = async (channel: "files" | "location" | "screen", deviceId: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<ApiOperationResult> => {
    const { relay } = homeConfig();
    const headers = { "cache-control": "no-store" };
    const prefix = `PHONE_${channel.toUpperCase()}`;
    if (!relay.enabled || !relay.url.trim() || !relay.token.trim()) {
      return { status: 503, body: { code: -1, errorCode: "RABILINK_HOME_NOT_CONFIGURED" }, headers };
    }
    try {
      const base = new URL(relay.url);
      if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw new Error("Invalid Relay URL");
      const deadline = AbortSignal.timeout(35_000);
      const response = await fetch(base.href.replace(/\/+$/, "") + "/api/rabilink/mobile/" + channel, {
        method: "POST", redirect: "error", signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
        headers: { "x-rabilink-token": relay.token, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ ...input, targetId: deviceId })
      });
      const current = homeConfig().relay;
      if (!current.enabled || current.url !== relay.url || current.token !== relay.token) {
        await response.body?.cancel();
        return { status: 409, body: { code: -1, errorCode: prefix + "_CREDENTIAL_CHANGED" }, headers };
      }
      const body: unknown = await response.json();
      return { status: response.status, body, headers };
    } catch {
      signal?.throwIfAborted();
      return { status: 502, body: { code: -1, errorCode: prefix + "_TRANSPORT_UNCONFIRMED" }, headers };
    }
  };
  const phoneScreenEvents = async (deviceId: string, guid: string, signal?: AbortSignal, lastEventId?: string): Promise<ApiOperationResult> => {
    const { relay } = homeConfig();
    const fail = (status: number, errorCode: string): ApiOperationResult => ({ status, body: { code: -1, errorCode } });
    if (!relay.enabled || !relay.url.trim() || !relay.token.trim()) return fail(503, "RABILINK_HOME_NOT_CONFIGURED");
    const controller = new AbortController();
    const upstreamSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const openingDeadline = setTimeout(() => controller.abort(), 10_000);
    const assertCurrent = () => {
      const current = homeConfig().relay;
      if (!current.enabled || current.url !== relay.url || current.token !== relay.token) controller.abort();
      upstreamSignal.throwIfAborted();
    };
    try {
      const base = new URL(relay.url);
      if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw new Error("Invalid Relay URL");
      const endpoint = new URL(base.href.replace(/\/+$/, "") + "/api/rabilink/mobile/screen/events");
      endpoint.search = new URLSearchParams({ targetId: deviceId, targetGuid: guid }).toString();
      const response = await fetch(endpoint, { redirect: "error", signal: upstreamSignal,
        headers: { "x-rabilink-token": relay.token, accept: "text/event-stream",
          ...(lastEventId ? { "last-event-id": lastEventId } : {}) } });
      assertCurrent();
      if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
        await response.body?.cancel();
        return fail(response.ok ? 502 : response.status, "PHONE_SCREEN_EVENTS_UNAVAILABLE");
      }
      const reader = response.body.getReader();
      return { status: 200, headers: { "cache-control": "no-store", "x-accel-buffering": "no" }, stream: {
        signal: upstreamSignal,
        cancel: async () => { controller.abort(); await reader.cancel().catch(() => undefined); },
        frames: (async function* () {
          const decoder = new TextDecoder();
          let buffer = "";
          try {
            for (;;) {
              const next = await reader.read();
              assertCurrent();
              if (next.done) return;
              buffer += decoder.decode(next.value, { stream: true });
              let boundary: RegExpExecArray | null;
              while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
                assertCurrent();
                const frame = buffer.slice(0, boundary.index);
                buffer = buffer.slice(boundary.index + boundary[0].length);
                if (frame.length > 1024) throw new Error("Phone screen event frame too large.");
                const lines = frame.split(/\r?\n/);
                const event = lines.find(line => line.startsWith("event: "))?.slice(7);
                if (event === "ready") yield { event, data: {} };
                else if (event === "phone_screen_changed") {
                  const id = lines.find(line => line.startsWith("id: "))?.slice(4);
                  yield { event, data: {}, ...(id && /^[A-Za-z0-9_-]{1,80}$/.test(id) ? { id } : {}) };
                } else if (frame.startsWith(":")) yield { comment: "keepalive" };
              }
              if (buffer.length > 1024) throw new Error("Phone screen event frame too large.");
            }
          } finally { await reader.cancel().catch(() => undefined); }
        })()
      } };
    } catch {
      controller.abort();
      signal?.throwIfAborted();
      return fail(502, "PHONE_SCREEN_EVENTS_UNAVAILABLE");
    } finally { clearTimeout(openingDeadline); }
  };
  return Object.freeze({
    assertLifecycle(request: http.IncomingMessage): ApiOperationResult | undefined {
      const expectedGeneration = String(request.headers["x-rabiroute-expected-application-generation-id"] || "").trim();
      const expectedManager = String(request.headers["x-rabiroute-expected-manager-instance-id"] || "").trim();
      if (Boolean(expectedGeneration) !== Boolean(expectedManager)) return { status: 400, body: { code: -1, message: "Manager lifecycle fencing requires both generation and instance headers." } };
      if ((expectedGeneration && expectedGeneration !== ctx.applicationGenerationId) || (expectedManager && expectedManager !== ctx.managerInstanceId)) return { status: 409, body: { code: -1, message: "The requested Manager generation is no longer active." } };
    },
    identity: (request: http.IncomingMessage) => success(identityPayload(ctx, request)),
    timeouts: () => {
      const overrides = ctx.globalConfig.read().timeoutOverrides;
      return { ...success({ code: 0, data: { overrides, catalog: currentTimeoutCatalog() } }), headers: { etag: timeoutSettingsEtag(overrides, ctx.applicationGenerationId, ctx.managerInstanceId), "cache-control": "no-store" } };
    },
    updateTimeouts(body: { overrides?: unknown }, assertCurrent: () => void, expectedEtag: string): ApiOperationResult {
      try {
        const overrides = validateTimeoutOverrides(body?.overrides);
        assertCurrent();
        if (expectedEtag !== timeoutSettingsEtag(ctx.globalConfig.read().timeoutOverrides, ctx.applicationGenerationId, ctx.managerInstanceId)) return { status: expectedEtag ? 412 : 428, body: { code: -1, message: "Timeout settings changed. Reload before saving.", errorCode: "TIMEOUT_SETTINGS_CONFLICT" } };
        const saved = ctx.globalConfig.patch({ timeoutOverrides: overrides });
        return { ...success({ code: 0, data: { overrides: saved.timeoutOverrides, catalog: currentTimeoutCatalog() } }), headers: { etag: timeoutSettingsEtag(saved.timeoutOverrides, ctx.applicationGenerationId, ctx.managerInstanceId), "cache-control": "no-store" } };
      } catch (error) { return failed(error, 400); }
    },
    async updateIdentity(body: Partial<{ rabiName: string; rabiLinkRelay: unknown; agentUploads: { maxFileMiB: number }; agentDeliveryMode: ReturnType<RabiGlobalConfigStore["getAgentDeliveryMode"]> }>, assertCurrent: () => void): Promise<ApiOperationResult> {
      try {
        assertCurrent();
        const current = ctx.globalConfig.read();
        const relayPatch = body.rabiLinkRelay && typeof body.rabiLinkRelay === "object" && !Array.isArray(body.rabiLinkRelay) ? body.rabiLinkRelay as Record<string, unknown> : undefined;
        const nextRelay = relayPatch ? { ...current.rabiLinkRelay, ...relayPatch } : current.rabiLinkRelay;
        const { provideModelServices: _previousOffering, modelScope: _previousScope, modelOverrides: _previousOverrides, modelCategoryScope: _previousCategories, ...previousConnection } = current.rabiLinkRelay;
        const { provideModelServices: _nextOffering, modelScope: _nextScope, modelOverrides: _nextOverrides, modelCategoryScope: _nextCategories, ...nextConnection } = nextRelay;
        if (JSON.stringify(previousConnection) !== JSON.stringify(nextConnection)
          && nextRelay.enabled === true && (!String(nextRelay.url || "").trim() || !String(nextRelay.token || "").trim())) throw new Error("开启 RabiLink Relay 前，请先填写服务器地址和应用 token。");
        const config = ctx.globalConfig.patch({ rabiName: body.rabiName, rabiLinkRelay: body.rabiLinkRelay as any, agentUploads: body.agentUploads, agentDeliveryMode: body.agentDeliveryMode });
        if (current.rabiLinkRelay.speechServiceMode !== config.rabiLinkRelay.speechServiceMode
          || current.rabiLinkRelay.speechServiceUrl !== config.rabiLinkRelay.speechServiceUrl) ctx.reconcileSpeechConfiguration?.();
        if (body.agentDeliveryMode === undefined || body.rabiName !== undefined || body.agentUploads !== undefined || (relayPatch && Object.keys(relayPatch).length)) {
          await ctx.syncRabiLinkRelay();
        }
        const { provideModelServices: _savedOffering, modelScope: _savedScope, modelOverrides: _savedOverrides, modelCategoryScope: _savedCategories, ...savedConnection } = config.rabiLinkRelay;
        if (JSON.stringify(previousConnection) !== JSON.stringify(savedConnection)) {
          for (const runtime of ctx.runtimes()) {
            if (hasBuiltinRabiLinkChat(runtime.definition) || gatewayAdapterTypes(runtime.definition).includes("rabilink")) runtime.needsRestart = true;
          }
          ctx.syncRunningGateways();
        }
        return success({ code: 0, data: { ...config, rabiLinkRelay: publicRabiLinkRelayConfig(config.rabiLinkRelay) } });
      } catch (error) { return failed(error, 400); }
    },
    homeDevices,
    home(signal?: AbortSignal): Promise<ApiOperationResult> {
      return homeResponse(async () => {
        const identity = previewIdentity();
        const { devices, checkedAt } = await homeDevices(signal);
        const current = previewIdentity();
        if (identity && identity.owner === current?.owner && identity.scope === current.scope) {
          void previewCache.save(identity.owner, identity.scope, checkedAt, devices);
        }
        return { devices, checkedAt };
      });
    },
    computerPreview(): Promise<ApiOperationResult> {
      return homeResponse(async () => {
        const identity = previewIdentity();
        if (!identity) return { hosts: [] };
        const hosts = await previewCache.read(identity.owner, identity.scope);
        const current = previewIdentity();
        return { hosts: current?.owner === identity.owner && current.scope === identity.scope ? hosts : [] };
      });
    },
    homeDevice(deviceId: string, signal?: AbortSignal): Promise<ApiOperationResult> {
      return homeResponse(async () => findHomeDevice((await homeDevices(signal)).devices, deviceId));
    },
    phoneFiles: (deviceId: string, input: Record<string, unknown>, signal?: AbortSignal) =>
      phoneOperation("files", deviceId, input, signal),
    phoneLocation: (deviceId: string, input: Record<string, unknown>, signal?: AbortSignal) =>
      phoneOperation("location", deviceId, input, signal),
    phoneScreen: (deviceId: string, input: Record<string, unknown>, signal?: AbortSignal) =>
      phoneOperation("screen", deviceId, input, signal),
    phoneScreenEvents,
    updateDeviceLabels(deviceId: string, body: DeviceLabels & { guid: string; expectedRevision: string }, assertCurrent: () => void, signal?: AbortSignal): Promise<ApiOperationResult> {
      return homeResponse(async () => {
        const { scope, legacyScope, devices } = await homeDirectory(signal);
        const device = findHomeDevice(devices, deviceId);
        if (device.guid !== body.guid) throw new RabiLinkHomeError(409, "RABILINK_DEVICE_CHANGED", "设备身份已变更，请刷新设备列表。");
        assertCurrent();
        return deviceLabels.save(scope, legacyScope, device, body, body.expectedRevision);
      });
    },
    async instances(request: http.IncomingMessage, url: URL): Promise<ApiOperationResult> {
      try { return success({ code: 0, data: { instances: await discoverInstances(ctx, request, url) } }); } catch (error) { return failed(error); }
    },
    async routes(request: http.IncomingMessage, url: URL, guid: string): Promise<ApiOperationResult> {
      return isSelfGuid(ctx, guid) ? success(await localRoutes(ctx, url.searchParams.get("includeProfiles") === "true", url.searchParams.get("presentation") === "mobile"))
        : remote(request, url, guid, `/api/rabi/instances/${encodeURIComponent(guid)}/routes${url.search}`, { method: "GET" });
    },
    async agentOptions(request: http.IncomingMessage, url: URL, guid: string, routeId: string): Promise<ApiOperationResult> {
      if (!isSelfGuid(ctx, guid)) return remote(request, url, guid, routePath(guid, routeId, "agent-options"), { method: "GET" });
      try { const body = await localAgentOptions(ctx, routeId); return { status: body.code === 0 ? 200 : 404, body }; } catch (error) { return failed(error); }
    },
    async agentActivity(request: http.IncomingMessage, url: URL, guid: string, routeId: string, signal?: AbortSignal): Promise<ApiOperationResult> {
      if (!isSelfGuid(ctx, guid)) return remote(request, url, guid, routePath(guid, routeId, "agent-activity"), { method: "GET", signal });
      const route = findGateway(ctx.readConfig(), routeId);
      if (!route) return { status: 404, body: { code: -1, errorCode: "ROUTE_NOT_FOUND", message: `Route not found: ${routeId}` } };
      const status = await ctx.readRouteAgentActivity?.(route, signal).catch(() => "error" as const) ?? "unsupported";
      return { ...success({ code: 0, data: { status } }), headers: { "cache-control": "no-store" } };
    },
    replies(request: http.IncomingMessage, url: URL, guid: string, routeId: string): ApiOperationResult | Promise<ApiOperationResult> {
      return isSelfGuid(ctx, guid) ? success(localRabiLinkReplies(ctx, routeId, url)) : remote(request, url, guid, routePath(guid, routeId, "rabilink-replies") + url.search, { method: "GET" });
    },
    async agentBinding(request: http.IncomingMessage, url: URL, guid: string, routeId: string, body: AgentBindingPatch, mutation: RouteMutationContract, assertCurrent: () => void): Promise<ApiOperationResult> {
      if (!isSelfGuid(ctx, guid)) return remote(request, url, guid, routePath(guid, routeId, "agent-binding"), { method: "PATCH", headers: routeMutationProxyHeaders(mutation), body: JSON.stringify(body) }, assertCurrent);
      try { assertCurrent(); return success(await setLocalAgentBinding(ctx, routeId, body, mutation)); } catch (error) { return mutationFailed(error); }
    },
    async setPersonaPrimaryDsBot(roleId: string, body: { target: unknown }, mutation: RouteMutationContract, assertCurrent: () => void): Promise<ApiOperationResult> {
      let target: ReturnType<typeof normalizeDshPrimaryBot>;
      try { target = normalizeDshPrimaryBot(body.target); } catch (error) { return failed(error, 400); }
      if (!target?.dshBaseUrl) return failed(new Error("A verified local DSBot destination is required."), 400);
      const persona = ctx.routeCatalogPersonas().find(item => item.roleId === roleId && item.isPersona && !item.archivedAt && !item.lifecycleError);
      if (!persona) return failed(new Error("This Rabi persona is unavailable."), 404);
      const config = ctx.readConfig();
      const matches = config.gateways.filter(route => route.agentRoleId === roleId && !route.agentRoleDeviceId);
      if (matches.length > 1) return failed(new Error("This Rabi persona has multiple Routes. Select its primary Agent in Rabi."), 409);
      let route = matches[0];
      if (!route) {
        const roleKey = sanitizeConfigName(roleId) || "role";
        const occupied = new Set(config.gateways.map(item => (item.configName || item.id).toLowerCase()));
        let id = roleKey;
        for (let suffix = 1; occupied.has(id.toLowerCase()); suffix += 1) id = `role-${roleKey}-${suffix}`;
        route = { id, configName: id, name: persona.displayName || roleId, agentRoleId: roleId, agentRoleFile: "persona.md",
          roleConnection: true, enabled: true, gatewayPort: 0, messageAdapters: [], agentAdapters: [] };
        config.gateways.push(route);
      }
      route.agentAdapters = [...new Set([...(route.agentAdapters ?? []), "dsh" as const])];
      route.primaryAgentTarget = localAgentTargetKey("dsh");
      route.primaryAgentAdapter = "dsh";
      route.dshBaseUrl ||= target.dshBaseUrl;
      route.dshPrimaryBot = target;
      try {
        assertCurrent();
        await ctx.writeConfig(config, mutation.expectedContentHash, mutation.operationId);
        ctx.syncRunningGateways();
        const routeCatalog = ctx.routeCatalogVersion();
        return success({ code: 0, data: { roleId, routeId: route.id },
          receipt: { state: "committed", operationId: mutation.operationId, routeConfigHash: routeCatalog.routeConfigHash }, routeCatalog });
      } catch (error) { return mutationFailed(error); }
    },
    async messageProcessing(request: http.IncomingMessage, url: URL, guid: string, routeId: string, body: { adapter?: string; maxAgents?: number } | undefined, mutation: RouteMutationContract | undefined, assertCurrent: () => void): Promise<ApiOperationResult> {
      if (!isSelfGuid(ctx, guid)) return remote(request, url, guid, routePath(guid, routeId, "message-processing"), { method: body === undefined ? "GET" : "PATCH", ...(body === undefined ? {} : { headers: routeMutationProxyHeaders(mutation!), body: JSON.stringify(body) }) }, assertCurrent);
      try {
        assertCurrent();
        const config = ctx.readConfig(), route = findGateway(config, routeId);
        if (!route) return missingRoute(routeId);
        if (body === undefined) return success(messageProcessingPayload(ctx, route));
        const maxAgents = Math.max(1, Math.min(32, Math.floor(Number(body.maxAgents)) || 1));
        route.messageProcessingAgents = { ...(route.messageProcessingAgents ?? {}) };
        for (const adapter of body.adapter ? [body.adapter] : ["codex", "dsh"]) {
          if (!isAgentAdapterType(adapter)) continue;
          route.messageProcessingAgents[adapter] = { ...(route.messageProcessingAgents[adapter] ?? { enabled: false, model: "gpt-5.6-luna", reasoningEffort: "medium" }), maxAgents };
        }
        const normalized = await ctx.writeConfig(config, mutation!.expectedContentHash, mutation!.operationId);
        ctx.syncRunningGateways();
        const routeCatalog = ctx.routeCatalogVersion();
        return success({ ...messageProcessingPayload(ctx, findGateway(normalized, routeId) ?? route), receipt: { state: "committed", operationId: mutation!.operationId, routeConfigHash: routeCatalog.routeConfigHash }, routeCatalog });
      } catch (error) { return mutationFailed(error); }
    },
    async cleanup(request: http.IncomingMessage, url: URL, guid: string, routeId: string, body: { adapter?: string; keepSessionIds?: string[] }, assertCurrent: () => void, signal?: AbortSignal): Promise<ApiOperationResult> {
      if (!isSelfGuid(ctx, guid)) return remote(request, url, guid, routePath(guid, routeId, "message-processing-cleanup"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal }, assertCurrent);
      try { assertCurrent(); const route = findGateway(ctx.readConfig(), routeId); return route ? success(await localMessageProcessingCleanup(ctx, route, body, assertCurrent, signal)) : missingRoute(routeId); } catch (error) { return failed(error, 400); }
    }
  });
}

export type ManagerConfigurationContext = Readonly<{
  rootDir: string; readonly routeRoot: string; readonly rolesRoot: string;
  readManagerConfig(): ManagerConfig;
  writeManagerConfig(config: ManagerConfig): void;
  ensureDataDirs(): Promise<void>;
}>;

/** The existing Manager configuration store remains the only path-setting owner. */
export function createManagerConfigurationOwner(ctx: ManagerConfigurationContext) {
  const read = () => {
    const result: { code: number; routeDir?: string; rolesDir?: string; directoryDiagnostics?: Array<{field:string;code:string;message:string}>; rawDirectoryConfig?: Record<string,unknown> } = { code: 0 };
    const diagnostics: Array<{field:string;code:string;message:string}> = [];
    for (const field of ["routeDir", "rolesDir"] as const) {
      try { result[field] = path.relative(ctx.rootDir, field === "routeDir" ? ctx.routeRoot : ctx.rolesRoot).replace(/\\/g, "/"); }
      catch (error) { diagnostics.push({ field, code: error && typeof error === "object" && "code" in error ? String(error.code) : "MANAGER_DIRECTORY_UNAVAILABLE", message: error instanceof Error ? error.message : String(error) }); }
    }
    if (diagnostics.length) {
      const config = ctx.readManagerConfig();
      result.directoryDiagnostics = diagnostics;
      result.rawDirectoryConfig = { ...(config.routeDir !== undefined ? {routeDir:config.routeDir} : {}), ...(config.rolesDir !== undefined ? {rolesDir:config.rolesDir} : {}) };
    }
    return result;
  };
  return Object.freeze({ read, async update(body: Record<string, unknown>, assertCurrent: () => void) {
    assertCurrent();
    const config = ctx.readManagerConfig();
    if (body.routeDir !== undefined) config.routeDir = (body.routeDir || undefined) as string | undefined;
    if (body.rolesDir !== undefined) config.rolesDir = (body.rolesDir || undefined) as string | undefined;
    ctx.writeManagerConfig(config);
    await ctx.ensureDataDirs();
    return read();
  } });
}

function timeoutSettingsEtag(overrides: Record<string, number>, generationId: string, instanceId: string): string {
  return '"' + createHash("sha256").update(JSON.stringify([generationId, instanceId, Object.entries(overrides).sort(([a], [b]) => a.localeCompare(b))])).digest("hex") + '"';
}

function currentTimeoutCatalog() {
  return [...new Map([...timeoutCatalog, ...readRegisteredTimeoutCatalog()].map(entry => [entry.key, entry])).values()];
}

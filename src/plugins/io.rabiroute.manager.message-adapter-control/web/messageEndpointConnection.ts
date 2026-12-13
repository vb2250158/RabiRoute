import type { AgentScanResult, GatewayDefinition, MessageAdapterScanResult, MessageAdapterType, RuntimeStatus } from "../../../../ribiwebgui/src/types";
import { isAdapterDisabled } from "../../../../ribiwebgui/src/utils/gatewayHelpers";
import { NapcatState } from "@shared/napcatStateContract";

export type EndpointConnection = "setup" | "disconnected" | "connected" | "issue";
export type ConnectorTileStatus = "loading" | "unchecked" | "starting" | "stopping" | "connecting" | "recovering" | "waiting" | "setup" | "login" | "offline" | "failed" | "switch";
type NapcatRuntimeInstance = { routeId?: string; id: string; botUserId?: string; connected?: boolean; online?: boolean };
export type NapcatHealth = {
  enabled: boolean;
  ok: boolean;
  state?: NapcatState;
  scanState?: string;
  /** Display name of the instance that owns this observation. */
  instanceName?: string;
  message?: string;
  needsUserAction?: boolean;
  loginInfo?: { userId?: string; nickname?: string; online?: boolean; source?: string };
  http?: { ok?: boolean; online?: boolean; nickname?: string };
};

function liveConnection(connected: boolean | undefined, knownAccount: boolean): EndpointConnection {
  if (connected === true) return "connected";
  return connected === false && knownAccount ? "issue" : "disconnected";
}

export function messageEndpointConnection(route: GatewayDefinition | undefined, runtime: RuntimeStatus, type: MessageAdapterType): EndpointConnection {
  if (type !== "napcat" && type !== "qqbot" && type !== "weixin" && type !== "wecom" && type !== "feishu") return "setup";
  if (!route || isAdapterDisabled(route, type)) return "disconnected";
  if (runtime.id !== route.id || route.enabled === false) return "disconnected";
  const status = runtime.gatewayStatus;
  const adapter = status?.messageAdapters?.[type] ?? status?.[type];
  if (type === "napcat") {
    const configured = route.napcatInstances?.find(instance => instance.enabled !== false);
    const instances = status?.napcatInstances as NapcatRuntimeInstance[] | Record<string, NapcatRuntimeInstance> | undefined;
    const current = Array.isArray(instances)
      ? instances.find(instance => instance.routeId === route.id && instance.id === configured?.id)
      : instances?.[configured?.id ?? ""];
    const expected = configured?.botUserId;
    if (current?.connected === true && expected && current.botUserId && String(current.botUserId) !== String(expected)) return "issue";
    return liveConnection(runtime.running === false || current?.online === false ? false : current?.connected, Boolean(expected));
  }
  if (type === "weixin") {
    if (adapter?.sessionPhase === "invalid" || adapter?.sessionPhase === "temporarily_unreachable") return "issue";
    return liveConnection(runtime.running === false ? false : adapter?.loggedIn, adapter?.credentialsRetained === true);
  }
  if (type === "qqbot") {
    if (!route.qqbotAccountId) return "disconnected";
    if (runtime.running === false || adapter?.status === "error") return "issue";
    return liveConnection(adapter?.accountId === route.qqbotAccountId ? adapter.connected : undefined, true);
  }
  const authorized = type === "wecom" ? Boolean(route.wecomBotId) : Boolean(route.feishuAppId);
  const connected = runtime.running === false || adapter?.status === "error" || adapter?.connected === false ? false : adapter?.authenticated;
  return liveConnection(connected, authorized);
}

export type MessageEndpointObservation = {
  route: GatewayDefinition;
  runtime: RuntimeStatus;
  type: MessageAdapterType;
  scan?: MessageAdapterScanResult;
  scanComplete: boolean;
  scanError: string;
  scanErrorRetryable?: boolean;
  napcatHealth?: Record<string, NapcatHealth>;
};

export function messageEndpointTileStatus(input: MessageEndpointObservation): ConnectorTileStatus {
  const { route, runtime, type, scan } = input;
  const status = runtime.gatewayStatus;
  const adapter = status?.messageAdapters?.[type] ?? status?.[type];
  const applicable = type !== "qqbot" || Boolean(route.qqbotAccountId && adapter?.accountId === route.qqbotAccountId);
  if (applicable && adapter?.sessionPhase === "restoring") return "recovering";
  if (applicable && adapter?.status === "connecting") return "connecting";
  if (!input.scanComplete && !input.scanError) return "loading";

  const connection = messageEndpointConnection(route, runtime, type);
  const accounts = Object.values(input.napcatHealth ?? {}).filter(item => item.enabled);
  if (type === "qqbot") {
    if (!route.qqbotAccountId) return "setup";
    if (applicable && adapter?.status === "authorization_required") return "login";
  }
  if (type === "weixin" && (adapter?.loginRequired === true
    || adapter?.sessionPhase === "invalid" || adapter?.sessionPhase === "never_logged_in")) return "login";
  if ((type === "wecom" && !route.wecomBotId) || (type === "feishu" && !route.feishuAppId)) return "setup";
  if (type === "napcat" && connection !== "connected" && accounts.length && accounts.every(account =>
    account.state === NapcatState.LoginRequired || account.state === NapcatState.QuickLoginInvalid
    || account.state === NapcatState.QrLoginRequired || account.state === NapcatState.ManualLogin)) return "login";
  if (applicable && (adapter?.status === "error" || adapter?.status === "blocked")) return "failed";
  if (input.scanError || scan?.scan?.state === "timeout" || scan?.scan?.state === "error") return "offline";
  if (connection === "connected") return "switch";
  if (type === "napcat") {
    if (accounts.some(item => item.ok)) return "switch";
    if (accounts.length && accounts.every(item => item.state === NapcatState.Unbound)) return "setup";
    if (accounts.length) return "offline";
  }
  if (connection === "disconnected" || connection === "issue") return "offline";
  if (scan?.health?.state === "needs_login") return "login";
  if (scan?.health && ["offline", "timeout", "error"].includes(scan.health.state)) return "offline";
  if (scan?.requirements?.some(requirement => requirement.required && requirement.ok === false)) {
    return scan.requirements.some(requirement => requirement.required && requirement.id === "runtime" && requirement.ok === false)
      ? "offline" : "setup";
  }
  if (scan?.health?.state === "unconfigured") return "setup";
  return "switch";
}

export function canRefreshMessageConnection(input: MessageEndpointObservation): boolean {
  if (messageEndpointTileStatus(input) !== "offline") return false;
  if (input.scanError) return input.scanErrorRetryable === true;
  const { type, route, runtime, scan } = input;
  if (scan?.scan?.state === "timeout" || scan?.scan?.state === "error") return true;
  const adapter = runtime.gatewayStatus?.messageAdapters?.[type] ?? runtime.gatewayStatus?.[type];
  if (type === "weixin") return adapter?.sessionPhase === "temporarily_unreachable" && adapter?.credentialsRetained === true;
  if (type === "qqbot") return route.qqbotTransport === "websocket" && adapter?.accountId === route.qqbotAccountId && adapter?.status === "disconnected";
  if (type === "napcat") {
    const accounts = Object.values(input.napcatHealth ?? {}).filter(item => item.enabled);
    return accounts.some(item => item.scanState === "timeout" || item.scanState === "error" || item.state === NapcatState.Unreachable
      || item.state === NapcatState.Offline || item.state === NapcatState.OnebotNotReady);
  }
  return true;
}

export function agentTileStatus(input: { scan?: AgentScanResult; error: string }): ConnectorTileStatus {
  const { scan } = input;
  if (!scan && !input.error) return "unchecked";
  if (input.error) return "offline";
  if (scan?.auth?.required && scan.auth.loggedIn === false) return "login";
  if (scan?.hostReady === false) return "offline";
  if (scan?.hostReady === true) return "switch";
  if (!scan?.installed) return "setup";
  if (scan.endpoints?.length && scan.endpoints.every(endpoint => endpoint.healthy === false)) return "offline";
  return "switch";
}

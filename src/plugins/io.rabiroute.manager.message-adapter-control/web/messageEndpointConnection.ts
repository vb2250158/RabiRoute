import type { AgentScanResult, GatewayDefinition, MessageAdapterScanResult, MessageAdapterType, RuntimeStatus } from "../../../../ribiwebgui/src/types";
import { isAdapterDisabled } from "../../../../ribiwebgui/src/utils/gatewayHelpers";

export type EndpointConnection = "setup" | "disconnected" | "connected" | "issue";
export type ConnectorTileStatus = "initializing" | "failed" | "switch";
type NapcatRuntimeInstance = { routeId?: string; id: string; botUserId?: string; connected?: boolean; online?: boolean };
export type NapcatHealth = { enabled: boolean; ok: boolean };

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

export function messageEndpointTileStatus(input: {
  route: GatewayDefinition;
  runtime: RuntimeStatus;
  type: MessageAdapterType;
  scan?: MessageAdapterScanResult;
  scanComplete: boolean;
  scanError: string;
  napcatHealth?: Record<string, NapcatHealth>;
}): ConnectorTileStatus {
  const { route, runtime, type, scan } = input;
  const status = runtime.gatewayStatus;
  const adapter = status?.messageAdapters?.[type] ?? status?.[type];
  const applicable = type !== "qqbot" || Boolean(route.qqbotAccountId && adapter?.accountId === route.qqbotAccountId);
  if (applicable && (adapter?.status === "connecting" || adapter?.sessionPhase === "restoring")) return "initializing";
  if (applicable && adapter?.status === "error") return "failed";
  if (!input.scanComplete && !input.scanError) return "initializing";
  if (input.scanError || scan?.scan?.state === "timeout" || scan?.scan?.state === "error") return "failed";

  const connection = messageEndpointConnection(route, runtime, type);
  if (connection === "connected") return "switch";
  if (type === "napcat") {
    const accounts = Object.values(input.napcatHealth ?? {}).filter(item => item.enabled);
    if (accounts.some(item => item.ok)) return "switch";
    if (accounts.length) return "failed";
  }
  if (connection === "disconnected" || connection === "issue") return "failed";
  if (scan?.requirements?.some(requirement => requirement.required && requirement.ok === false)) return "failed";
  if (scan?.health && ["offline", "needs_login", "timeout", "error"].includes(scan.health.state)) return "failed";
  return "switch";
}

export function agentTileStatus(input: { scan?: AgentScanResult; error: string; pending: boolean }): ConnectorTileStatus {
  const { scan } = input;
  if (input.pending || (!scan && !input.error)) return "initializing";
  if (input.error || !scan?.installed || (scan.auth?.required && scan.auth.loggedIn === false)
    || scan.plugins?.some(plugin => !plugin.installed || plugin.healthy === false)
    || (scan.endpoints?.length && scan.endpoints.every(endpoint => endpoint.healthy === false))) return "failed";
  return "switch";
}

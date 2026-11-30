import { readAgentInstanceDirectory } from "../../../../../ribiwebgui/src/connectedAgentInstances";
import { normalizeAgentInstanceBinding, type AgentInstance } from "@shared/agentInstance";
import { configuredRouteAgentTarget, isRouteAgentTargetEnabled, localAgentTargetKey, normalizeRouteAgentTargets, remoteAgentTargetKey, type RouteAgentTarget } from "@shared/routeAgentTargets";
import { normalizeAgentDeliveryTarget, normalizeDsBotConnectionOrigin, type AgentSessionDestination, type AgentDsBotDestination } from "@shared/agentDeliveryTarget";
import { isAgentThreadCapableAdapter } from "@shared/agentAdapterCapabilities";
import { agentInstanceDisplayName } from "@shared/agentInstance";
import type { GatewayDefinition } from "@shared/gatewayConfigModel";

export type SessionTarget = AgentSessionDestination;
export type DeliverySession = {
  id: string; name?: string; projectPath?: string; cwd?: string; title?: string;
  kind?: string | number; memberAgentIds?: string[]; nativeAgentId?: string; nativeAgentName?: string;
};

export function isGroupSession(row: DeliverySession): boolean {
  return row.kind === "ROOM" || row.kind === "GROK_BOT_AGENT_KIND_ROOM" || row.kind === 2 || row.kind === "2";
}

export function deliverySessions(rows: readonly DeliverySession[], target: SessionTarget): DeliverySession[] {
  if (target.agentAdapter !== "grokBot") return [...rows];
  return rows.filter(row => target.deliveryType === "group" ? isGroupSession(row) : !isGroupSession(row));
}

export function senderIdentities(rows: readonly DeliverySession[], room?: DeliverySession, group = true): DeliverySession[] {
  const members = new Set(room?.memberAgentIds ?? []);
  return [...new Map(rows.filter(row => !isGroupSession(row) && row.nativeAgentId && (!group || members.has(row.nativeAgentId)))
    .map(row => [row.nativeAgentId!, row])).values()];
}

export function changeDeliveryType(target: SessionTarget, deliveryType: "private" | "group"): SessionTarget {
  const { senderAgentId, senderAgentName, ...rest } = target;
  return { ...rest, deliveryType, sendMode: "direct", sessionId: "", sessionName: "", workspace: "" };
}

export function changeSendMode(target: SessionTarget, sendMode: "direct" | "identity"): SessionTarget {
  const { senderAgentId, senderAgentName, ...rest } = target;
  return { ...rest, ...(target.agentAdapter === "grokBot" ? { deliveryType: target.deliveryType ?? "private" } : {}), sendMode };
}

export function chooseDeliverySession(target: SessionTarget, row: DeliverySession): SessionTarget | undefined {
  if (!deliverySessions([row], target).length) return undefined;
  const { senderAgentId, senderAgentName, ...rest } = target;
  return { ...rest, ...(target.agentAdapter === "grokBot" ? { deliveryType: target.deliveryType ?? "private", sendMode: target.sendMode ?? "direct" } : {}),
    sessionId: row.id, sessionName: row.name || row.title || row.id, workspace: row.projectPath || row.cwd || "" };
}

export function chooseSenderIdentity(target: SessionTarget, rows: readonly DeliverySession[], room: DeliverySession | undefined, nativeAgentId: string): SessionTarget | undefined {
  if (target.sendMode !== "identity") return undefined;
  const sender = senderIdentities(rows, room, target.deliveryType === "group").find(row => row.nativeAgentId === nativeAgentId);
  return sender ? { ...target, senderAgentId: nativeAgentId, senderAgentName: sender.nativeAgentName || sender.name || sender.title || nativeAgentId } : undefined;
}

export type DsBotCatalog = { dshBaseUrl?: string; schemaVersion: 1; botScopeId: string; runtimeId: string; bots: Array<{ botId: string; botName: string; roleId?: string; workspace?: string }> };

/** Catalog identity comes from the selected DSH owner, never from session names or persona matches. */
export function readDsBotCatalog(value: unknown): DsBotCatalog {
  if (!value || typeof value !== "object") throw new Error("Invalid DSBot catalog");
  const raw = value as Partial<DsBotCatalog>;
  if (raw.schemaVersion !== 1 || typeof raw.botScopeId !== "string" || !raw.botScopeId || typeof raw.runtimeId !== "string" || !raw.runtimeId || !Array.isArray(raw.bots)
    || raw.bots.some(bot => !bot || typeof bot.botId !== "string" || !bot.botId || typeof bot.botName !== "string" || !bot.botName)
    || new Set(raw.bots.map(bot => bot.botId)).size !== raw.bots.length) throw new Error("Invalid DSBot catalog");
  return { schemaVersion: 1, botScopeId: raw.botScopeId, runtimeId: raw.runtimeId, bots: raw.bots, ...(typeof raw.dshBaseUrl === "string" ? { dshBaseUrl: normalizeDsBotConnectionOrigin(raw.dshBaseUrl) } : {}) };
}

export function chooseDsBot(agent: RouteAgentTarget, catalog: DsBotCatalog, botId: string): AgentDsBotDestination | undefined {
  const bot = catalog.bots.find(bot => bot.botId === botId);
  if (!bot || agent.provider !== "dsh" || !agent.id) return undefined;
  const target = normalizeAgentDeliveryTarget({ kind: "ds_bot", agentAdapter: "dsh", agentTargetId: agent.id, botScopeId: catalog.botScopeId, botId: bot.botId, botName: bot.botName,
    ...(agent.binding ? { instanceBinding: agent.binding } : { dshBaseUrl: catalog.dshBaseUrl }) });
  return target.kind === "ds_bot" ? target : undefined;
}

/** Connected owner catalogs provide the binding; target IDs are only generated with the existing owner helper. */
export type AutomationDeviceAgent = RouteAgentTarget & { device: string; deviceName: string; agentName?: string };

export function automationDeviceKey(binding?: Pick<NonNullable<RouteAgentTarget["binding"]>, "ownerDeviceId" | "instanceId">): string {
  return binding ? JSON.stringify([binding.ownerDeviceId ?? "", binding.instanceId]) : "local";
}

export function automationDirectoryTargets(instances: readonly AgentInstance[]): AutomationDeviceAgent[] {
  const targets = new Map<string, AutomationDeviceAgent>();
  for (const instance of instances) {
    if (!instance || !Array.isArray(instance.agents) || !instance.connected || instance.enabled === false || instance.local && !instance.ownerDeviceId) continue;
    for (const agent of instance.agents) {
      const provider = agent?.provider === "codex-desktop" ? "codex" : agent?.provider;
      if (!agent || !isAgentThreadCapableAdapter(provider) || agent.enabled === false) continue;
      let binding;
      try { binding = normalizeAgentInstanceBinding({ instanceId: instance.instanceId, agentId: agent.agentId, ...(instance.ownerDeviceId ? { ownerDeviceId: instance.ownerDeviceId } : {}) }); }
      catch { continue; }
      if (!binding) continue;
      const id = remoteAgentTargetKey(binding);
      targets.set(id, { id, provider, binding, device: automationDeviceKey(binding), deviceName: agentInstanceDisplayName(instance), agentName: agent.name });
    }
  }
  return [...targets.values()];
}

export function configuredAutomationAgents(routes: readonly GatewayDefinition[]): RouteAgentTarget[] {
  const targets = new Map<string, RouteAgentTarget>();
  for (const route of routes) {
    if (route.enabled === false) continue;
    const config = normalizeRouteAgentTargets(route);
    const ids = [...config.agentAdapters.map(localAgentTargetKey), ...config.remoteAgentTargets.map(item => item.id)];
    for (const id of ids) {
      if (!isRouteAgentTargetEnabled(config, id) || targets.has(id)) continue;
      const target = configuredRouteAgentTarget(config, id);
      if (target && isAgentThreadCapableAdapter(target.provider)) targets.set(id, target);
    }
  }
  return [...targets.values()];
}

/** Reuse the authenticated instance directory entry point, including its independent-host failure isolation. */
export async function automationAgentDirectory(fetcher: typeof fetch, signal?: AbortSignal) {
  const response = await fetcher("/api/webgui-access", { signal });
  const body = await response.json();
  if (!response.ok) throw new Error("Agent directory access unavailable");
  const headers: Record<string, string> = typeof body.data?.token === "string" ? { "x-rabiroute-webgui-token": body.data.token } : {};
  return readAgentInstanceDirectory(fetcher, headers, signal);
}

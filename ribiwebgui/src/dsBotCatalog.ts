import { normalizeAgentDeliveryTarget, normalizeDsBotConnectionOrigin, type AgentDsBotDestination } from '@shared/agentDeliveryTarget';
import type { RouteAgentTarget } from '@shared/routeAgentTargets';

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

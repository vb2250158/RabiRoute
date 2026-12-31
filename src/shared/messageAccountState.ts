/** Account-card data only. A conversation key never includes changing connection state. */
export type MessageAccountState = {
  gatewayId: string;
  adapter: string;
  instanceId?: string;
  enabled: boolean;
  running?: boolean;
  connected?: boolean;
  loggedIn?: boolean;
  authenticated?: boolean;
  label?: string;
  roleId?: string;
  remoteRole?: boolean;
  roleTitle?: string;
};

type Observation = Record<string, unknown>;

function observation(value: unknown): Observation | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Observation : undefined;
}

/** One shared table covers all connections. A duplicate identity is never a login. */
export function indexNapcatAccounts(rows: readonly unknown[], defaultRoute?: string) {
  const routes = new Map<string, Map<string, Observation | undefined>>();
  for (const value of rows) {
    const item = observation(value);
    if (!item) continue;
    const route = item.routeId ?? defaultRoute;
    if (typeof route !== 'string') continue;
    let accounts = routes.get(route);
    if (!accounts) routes.set(route, accounts = new Map());
    if (typeof item.id !== 'string') continue;
    accounts.set(item.id, accounts.has(item.id) || (item.instanceId !== undefined && item.instanceId !== item.id)
      ? undefined : item);
  }
  return routes;
}

type AccountKey = { gatewayId: string; instanceId?: string; acceptsLegacyInstance?: boolean };

export function napcatObservation(
  target: AccountKey, rows: ReturnType<typeof indexNapcatAccounts> | undefined,
  legacy: unknown, configuredCount?: number
): Observation | undefined {
  const { gatewayId, instanceId, acceptsLegacyInstance } = target;
  if (!instanceId) return;
  const exact = rows?.get(gatewayId);
  if (exact) return exact.get(instanceId);
  if (!acceptsLegacyInstance || (configuredCount !== undefined && configuredCount !== 1)) return;
  const entry = observation(legacy);
  if (entry && (entry.routeId === undefined || entry.routeId === gatewayId)
    && (entry.id === undefined || entry.id === instanceId)
    && (entry.instanceId === undefined || entry.instanceId === instanceId)) return entry;
}

type Account = { botUserId?: unknown; botNickname?: unknown };

export function napcatAccountLabel(fallback: string, configured?: Account, live?: Account): string {
  const savedId = String(configured?.botUserId ?? '').trim();
  const liveId = live?.botUserId;
  const userId = (typeof liveId === 'string' || typeof liveId === 'number' ? String(liveId).trim() : '') || savedId;
  const savedName = typeof configured?.botNickname === 'string' ? configured.botNickname.trim() : '';
  const liveName = typeof live?.botNickname === 'string' ? live.botNickname.trim() : '';
  // Some older diagnostics merge the saved display name into a new login.
  const nickname = userId === savedId ? liveName || savedName : savedId && liveName === savedName ? '' : liveName;
  return [userId, nickname].filter(Boolean).join(' / ') || fallback;
}

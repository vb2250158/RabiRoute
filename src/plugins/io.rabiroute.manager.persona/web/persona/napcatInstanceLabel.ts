type Account = { id?: string; routeId?: string; botUserId?: string | number; botNickname?: string };
type Runtime = {
  napcatInstances?: Account[];
  gatewayStatus?: { napcatInstances?: Account[]; napcat?: Account };
};

export function napcatInstanceLabel(
  item: { gatewayId: string; instanceId?: string; name: string; acceptsLegacyInstance?: boolean },
  runtime: Runtime
): string {
  const configured = runtime.napcatInstances?.find(account => account.id === item.instanceId);
  const status = runtime.gatewayStatus;
  // Diagnostics repeat the Manager-wide instance list on every route.
  const live = status?.napcatInstances?.find(account =>
    account.routeId === item.gatewayId && account.id === item.instanceId
  ) ?? (item.acceptsLegacyInstance ? status?.napcat : undefined);
  const savedId = String(configured?.botUserId ?? '').trim();
  const userId = String(live?.botUserId ?? '').trim() || savedId;
  const nickname = live?.botNickname?.trim() || (userId === savedId ? configured?.botNickname?.trim() : '');
  return [userId, nickname].filter(Boolean).join(' / ') || item.name;
}

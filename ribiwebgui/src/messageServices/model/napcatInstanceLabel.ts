import { indexNapcatAccounts, napcatAccountLabel, napcatObservation } from '@shared/messageAccountState';

type Account = { id?: string; routeId?: string; botUserId?: string | number; botNickname?: string };
type Runtime = {
  napcatInstances?: Account[];
  gatewayStatus?: { napcatInstances?: Account[]; napcat?: Account };
};

export function napcatInstanceObservation(
  item: { gatewayId: string; instanceId?: string; acceptsLegacyInstance?: boolean },
  runtime: { napcatInstances?: readonly unknown[]; gatewayStatus?: Record<string, unknown> }
) {
  const status = runtime.gatewayStatus;
  const rows = status?.napcatInstances;
  return napcatObservation(item, Array.isArray(rows) ? indexNapcatAccounts(rows) : undefined,
    status?.napcat, runtime.napcatInstances?.length);
}

export function napcatInstanceLabel(
  item: { gatewayId: string; instanceId?: string; name: string; acceptsLegacyInstance?: boolean },
  runtime: Runtime
): string {
  const configured = runtime.napcatInstances?.find(account => account.id === item.instanceId);
  return napcatAccountLabel(item.name, configured, napcatInstanceObservation(item, runtime));
}

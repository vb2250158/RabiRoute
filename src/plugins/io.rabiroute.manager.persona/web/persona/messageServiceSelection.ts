import type { LoginInstance } from './messageLogins';

export type MessageServiceInstance = LoginInstance & { acceptsLegacyInstance?: boolean };

export const messageInstanceKey = (item: MessageServiceInstance) =>
  JSON.stringify([item.gatewayId, item.adapter, item.instanceId]);

/** A partial or repeated target must never fall through to the first account. */
export function resolveHistoryTarget(items: MessageServiceInstance[], query: Record<string, unknown>) {
  const { gatewayId, routeId, adapter, instanceId } = query;
  if ([gatewayId, routeId, adapter, instanceId].every(value => value === undefined)) return undefined;
  if ([gatewayId, routeId, adapter, instanceId].some(value => value !== undefined &&
    (typeof value !== 'string' || !value.trim()))) return null;
  if (gatewayId && routeId && gatewayId !== routeId) return null;
  const gateway = gatewayId || routeId;
  if (!gateway || !adapter) return null;
  const matches = items.filter(item => item.gatewayId === gateway && item.adapter === adapter &&
    (instanceId === undefined || instanceId === item.instanceId));
  return matches.length === 1 ? matches[0] : null;
}

type Connection = { enabled?: boolean; loggedIn?: boolean; connected?: boolean; authenticated?: boolean };
type Runtime = {
  id: string; enabled?: boolean; running?: boolean;
  gatewayStatus?: Record<string, unknown>;
};

export function messageInstanceState(item: MessageServiceInstance, runtime?: Runtime) {
  if (!runtime || runtime.id !== item.gatewayId) return '状态未知';
  if (runtime.enabled === false) return '已停用';
  const status = runtime.gatewayStatus;
  const accounts = status?.napcatInstances;
  let connection: Connection | undefined;
  if (item.adapter === 'napcat' && item.instanceId && Array.isArray(accounts)) {
    connection = accounts.find(account => account?.routeId === item.gatewayId && account.id === item.instanceId);
  } else if (!item.instanceId || item.acceptsLegacyInstance) {
    const adapters = status?.messageAdapters as Record<string, Connection> | undefined;
    connection = adapters?.[item.adapter] ?? status?.[item.adapter] as Connection | undefined;
  }
  if (connection?.enabled === false) return '已停用';
  if (runtime.running === false || connection?.connected === false) return '未连接';
  if (connection?.loggedIn === false || connection?.authenticated === false) return '尚未登录';
  if (connection?.loggedIn === true || connection?.authenticated === true) return '已登录';
  if (connection?.connected === true) return '已连接';
  return '状态未知';
}

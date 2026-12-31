import type { MessageAccountState } from '@shared/messageAccountState';
import type { RuntimeStatus } from '../../types';
import { napcatInstanceObservation } from './napcatInstanceLabel';
import type { LoginInstance } from './messageLogins';

/** Receiving targets belong to Automation. Only a configured binding belongs on the account card. */
export function messageRoleBinding(runtime: Pick<RuntimeStatus, 'messageServiceConnection' | 'agentRoleId' | 'roleInfo'> | undefined) {
  if (typeof runtime?.agentRoleId === 'string') return runtime.agentRoleId.trim();
  // Older role-based connections may expose the binding only through roleInfo.
  return runtime?.messageServiceConnection ? '' : runtime?.roleInfo?.selectedRoleId?.trim() ?? '';
}

export function isRemoteMessageRole(
  runtime: Pick<RuntimeStatus, 'agentRoleDeviceId' | 'roleInfo'> | undefined, roleId: string
) {
  const info = runtime?.roleInfo;
  return !!runtime?.agentRoleDeviceId || (!!roleId && info?.selectedRoleId === roleId
    && (!!info.selectedRoleDeviceId || info.selectedRoleSource === 'remote'));
}

export type MessageServiceInstance = LoginInstance & { acceptsLegacyInstance?: boolean };

export const messageInstanceKey = (item: Pick<MessageServiceInstance, 'gatewayId' | 'adapter' | 'instanceId'>) =>
  JSON.stringify([item.gatewayId, item.adapter, item.instanceId]);

/** Preserve the selected conversation when a different card is renamed or reordered. */
export function reconcileMessageDirectory(
  previous: MessageServiceInstance[], next: MessageServiceInstance[], revoke: (item: MessageServiceInstance) => void
): MessageServiceInstance[] {
  const remaining = new Map(previous.map(item => [messageInstanceKey(item), item]));
  let changed = previous.length !== next.length;
  const result = next.map((item, index) => {
    const key = messageInstanceKey(item);
    const saved = remaining.get(key);
    // A change in history permissions retires even a matching account key.
    const reusable = saved && saved.acceptsLegacyInstance === item.acceptsLegacyInstance;
    if (reusable) remaining.delete(key);
    const row = reusable && saved.name === item.name ? saved : item;
    if (row !== previous[index]) changed = true;
    return row;
  });
  for (const item of remaining.values()) revoke(item);
  return changed ? result : previous;
}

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
  napcatInstances?: readonly unknown[];
};

export function messageInstanceState(item: MessageServiceInstance, runtime?: Runtime) {
  if (!runtime || runtime.id !== item.gatewayId) return '状态未知';
  if (runtime.enabled === false) return '已停用';
  const status = runtime.gatewayStatus;
  let connection: Connection | undefined;
  if (item.adapter === 'napcat' && item.instanceId) {
    connection = napcatInstanceObservation(item, runtime);
  } else if (!item.instanceId || item.acceptsLegacyInstance) {
    const adapters = status?.messageAdapters as Record<string, Connection> | undefined;
    connection = adapters?.[item.adapter] ?? status?.[item.adapter] as Connection | undefined;
  }
  return accountConnectionState(connection, runtime.running);
}

export function accountConnectionState(connection: Connection | undefined, running?: boolean) {
  if (connection?.enabled === false) return '已停用';
  if (running === false || connection?.connected === false) return '未连接';
  if (connection?.loggedIn === false || connection?.authenticated === false) return '尚未登录';
  if (connection?.loggedIn === true || connection?.authenticated === true) return '已登录';
  if (connection?.connected === true) return '已连接';
  return '状态未知';
}

/** A response must address exactly one account per key before it may replace a visible list. */
export function validMessageDirectory(rows: unknown): rows is MessageServiceInstance[] {
  if (!Array.isArray(rows)) return false;
  const keys = new Set<string>();
  for (const item of rows) {
    if (!item || typeof item.name !== 'string' ||
      typeof item.gatewayId !== 'string' || !item.gatewayId.trim() ||
      typeof item.adapter !== 'string' || !item.adapter.trim() ||
      ((item.adapter === 'napcat' || item.instanceId !== undefined) &&
        (typeof item.instanceId !== 'string' || !item.instanceId.trim())) ||
      (item.acceptsLegacyInstance !== undefined && typeof item.acceptsLegacyInstance !== 'boolean')) return false;
    const key = messageInstanceKey(item);
    if (keys.has(key)) return false;
    keys.add(key);
  }
  return true;
}

/** Only an absent field denotes the earlier directory contract. Malformed data cannot revive a cached login. */
export function readAccountStates(instances: MessageServiceInstance[], value: unknown): Map<string, MessageAccountState> | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length !== instances.length) return null;
  const expected = new Set(instances.map(messageInstanceKey));
  const states = new Map<string, MessageAccountState>();
  for (const state of value) {
    if (!state || typeof state.gatewayId !== 'string' || typeof state.adapter !== 'string'
      || (state.instanceId !== undefined && typeof state.instanceId !== 'string')
      || typeof state.enabled !== 'boolean'
      || ['running', 'connected', 'loggedIn', 'authenticated', 'remoteRole'].some(k => state[k] !== undefined && typeof state[k] !== 'boolean')
      || ['label', 'roleId', 'roleTitle'].some(k => state[k] !== undefined && typeof state[k] !== 'string')) return null;
    const key = messageInstanceKey(state);
    if (!expected.delete(key)) return null;
    states.set(key, state);
  }
  return states;
}

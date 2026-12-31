export type AccountDirectory = 'message-services' | 'message-accounts';
export function messageApi(directory: AccountDirectory = 'message-services'): string {
  return directory === 'message-accounts' ? '/api/message-accounts' : '/api/message-services';
}
export type MessageServiceHistoryScope = { directory?: AccountDirectory; gatewayId: string; adapter: string; instanceId?: string; acceptsLegacyInstance?: boolean };

/** Prefixes retain the account identity so a revoked account can clear every stored scope. */
export function messageHistoryPreviewScope(scope: MessageServiceHistoryScope) {
  return [scope.directory ?? 'message-services', scope.adapter, scope.gatewayId, scope.instanceId ?? '',
    scope.acceptsLegacyInstance === true ? 'with-legacy' : 'instance-only'];
}

export function messageServiceHistoryUrl(
  scope: MessageServiceHistoryScope,
  view: 'conversations' | 'messages',
  parameters: URLSearchParams
): string {
  const query = new URLSearchParams(parameters);
  query.set('gatewayId', scope.gatewayId);
  query.set('adapter', scope.adapter);
  if (scope.instanceId) query.set('instanceId', scope.instanceId);
  else query.delete('instanceId');
  query.delete('routeId');
  return `${messageApi(scope.directory)}/${view}?${query}`;
}

/** Only the account that started a history read may react to an access error. */
export function accountHistoryResource(url: URL, scope?: MessageServiceHistoryScope) {
  const native = url.pathname === '/api/agent/qq/history';
  if (!native && !/^\/api\/message-(?:accounts|services)\/(?:messages|conversations)$/.test(url.pathname)) return;
  if (!scope) return 'inactive';
  const exact = (name: string, value?: string) => {
    const values = url.searchParams.getAll(name);
    return value ? values.length === 1 && values[0] === value : values.length === 0;
  };
  if (!exact('instanceId', scope.instanceId)) return 'inactive';
  if (native) return scope.adapter === 'napcat' && exact('routeId', scope.gatewayId) ? 'native' : 'inactive';
  return url.pathname.startsWith(messageApi(scope.directory) + '/') && exact('gatewayId', scope.gatewayId)
    && exact('adapter', scope.adapter) && !url.searchParams.has('routeId') ? 'account' : 'inactive';
}

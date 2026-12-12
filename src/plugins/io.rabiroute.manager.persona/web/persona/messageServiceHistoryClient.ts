export type MessageServiceHistoryScope = { gatewayId: string; adapter: string; instanceId?: string };

export function messageServiceHistoryUrl(
  scope: MessageServiceHistoryScope,
  view: 'conversations' | 'messages',
  parameters: URLSearchParams
): string {
  const query = new URLSearchParams(parameters);
  query.set('gatewayId', scope.gatewayId);
  query.set('adapter', scope.adapter);
  if (scope.instanceId) query.set('instanceId', scope.instanceId);
  return `/api/message-services/${view}?${query}`;
}

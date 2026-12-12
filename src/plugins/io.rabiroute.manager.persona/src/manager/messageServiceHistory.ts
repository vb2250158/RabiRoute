import { createHash } from 'node:crypto';
import path from 'node:path';
import type { ApiOperationDefinition, ApiOperationInput } from '@rabiroute/host-api/manager/apiOperationContract';
import type { RecentMessageContextQuery, MessageContextRecord } from '@rabiroute/host-api/messageContextStore';
import type { QqConversation } from '@rabiroute/host-api/shared/qqConversationHistory';
import { getTimeoutMs } from '@rabiroute/host-api/shared/timeoutSettings';
import type { MessageEndpointHistoryContext } from './messageEndpointHistoryRoutes.js';
import { preparePersonaResourceAdmission } from './personaResourceAdmission.js';

type Instance = {
  gatewayId: string;
  adapter: string;
  instanceId?: string;
  name: string;
  acceptsLegacyInstance: boolean;
};
type HistorySource = { directory: string; ownsRoute: boolean };
type MessageServiceContext = Pick<MessageEndpointHistoryContext, 'identity' | 'queryHistory'> & {
  instances(): Instance[];
  sources(gatewayId: string): HistorySource[];
};

export function messageServiceHistorySources(routeDirectory: string | undefined, otherRouteDirectories: readonly string[], roleDirectories: readonly string[]): HistorySource[] {
  const directoryKey = (directory: string) => {
    const absolute = path.resolve(directory);
    return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
  };
  const sources = new Map(roleDirectories.map(directory => [directoryKey(directory), { directory, ownsRoute: false }]));
  if (!routeDirectory) return [...sources.values()];
  const routeKey = directoryKey(routeDirectory);
  const ownsRoute = !sources.has(routeKey) && !otherRouteDirectories.some(directory => directoryKey(directory) === routeKey);
  sources.delete(routeKey);
  return [{ directory: routeDirectory, ownsRoute }, ...sources.values()];
}

const string = { type: 'string' };
const fields = { gatewayId: string, adapter: string, instanceId: string, conversationKey: string, cursor: string };
function response(status: number, body: unknown) {
  return { status, headers: { 'cache-control': 'no-store' }, body };
}

function belongsToInstance(instance: Instance, source: HistorySource, record: Pick<MessageContextRecord, 'gatewayId' | 'instanceId'>): boolean {
  const matchingRoute = record.gatewayId === instance.gatewayId || (!record.gatewayId && source.ownsRoute);
  return matchingRoute && (!instance.instanceId || record.instanceId === instance.instanceId
    || (!record.instanceId && instance.acceptsLegacyInstance && source.ownsRoute));
}

function parseCursor(cursor: string | undefined): Record<string, string> {
  if (!cursor) return {};
  const data: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString());
  if (!data || typeof data !== 'object' || Array.isArray(data)
    || Object.values(data).some(value => typeof value !== 'string')) throw new Error('Invalid message service cursor.');
  return data as Record<string, string>;
}

export function createMessageServiceOperations(context: MessageServiceContext): ApiOperationDefinition[] {
  const operation = (view: 'instances' | 'conversations' | 'messages'): ApiOperationDefinition => {
    const contract = {
      operationId: `manager.message-services.${view}.read`,
      contractVersion: '1.0.0',
      method: 'GET' as const, pathTemplate: `/api/message-services/${view}`,
      exposure: 'public' as const, transport: 'http' as const,
      description: 'Read this RabiPC’s configured message instances or the saved conversations of one instance.',
      request: { path: { type: 'object', additionalProperties: false }, headers: { type: 'object' },
        query: { type: 'object', additionalProperties: false, properties: view === 'instances' ? {} : fields,
          required: view === 'instances' ? [] : view === 'messages' ? ['gatewayId', 'adapter', 'conversationKey'] : ['gatewayId', 'adapter'] },
        body: { kind: 'none' as const } },
      responses: { default: { mediaType: 'application/json; charset=utf-8', schema: { type: 'object' } } },
      effects: { mode: 'read', description: 'Read the current endpoint directory and existing indexed history.' },
      recovery: { strategy: 'repeatable-read', description: 'Reload the selected endpoint and obtain a new cursor when its source changes.' },
      validators: [{ id: 'message-service-scope', description: 'Resolve exact instance identities from this Manager and recheck request provenance before returning records.' }]
    };
    async function handler(input: ApiOperationInput) {
      const guard = preparePersonaResourceAdmission(input.request, input.signal, context.identity);
      try {
        if (view === 'instances') return response(200, { code: 0, data: { instances: context.instances() } });
        const query = input.url.searchParams;
        const findInstance = () => context.instances().find(item => item.gatewayId === query.get('gatewayId')
          && item.adapter === query.get('adapter') && (item.instanceId || '') === (query.get('instanceId') || ''));
        const currentInstance = findInstance();
        if (!currentInstance) return response(404, { code: -1, message: '消息端实例不存在或已移除。' });
        const instance = { ...currentInstance };
        const sourceScope = (source: HistorySource) => [source.directory, source.ownsRoute] as const;
        const sources = context.sources(instance.gatewayId).map(source => ({ ...source }));
        const sourceKeys = sources.map(sourceScope);
        const cursorScope = createHash('sha256').update(JSON.stringify([instance.gatewayId, instance.adapter, instance.instanceId,
          instance.acceptsLegacyInstance, query.get('conversationKey'), sourceKeys])).digest('base64url');
        const cursor = parseCursor(query.get('cursor') || undefined);
        if (query.has('cursor') && cursor.scope !== cursorScope) return response(409, { code: -1, message: '消息来源已更改，请刷新。' });
        const conversations = new Map<string, QqConversation>();
        const records = new Map<string, MessageContextRecord>();
        const next: Record<string, string> = { scope: cursorScope };
        const signal = input.signal ?? new AbortController().signal;
        const deadlineAt = performance.now() + getTimeoutMs('history.request', 2500);
        let partial = false;
        let completed = 0;
        for (let start = 0; start < sources.length; start += 3) {
          const group = sources.slice(start, start + 3);
          const outcomes = await Promise.allSettled(group.map((source, offset) => {
            const index = String(start + offset);
            const cursorValue = cursor[index];
            if (cursorValue === '') return Promise.resolve(null);
            const historyQuery: RecentMessageContextQuery = {
              adapter: instance.adapter, includeArchives: true, limit: 75,
              endpointScope: { gatewayId: instance.gatewayId, instanceId: instance.instanceId,
                routeOwned: source.ownsRoute, allowLegacyInstance: instance.acceptsLegacyInstance },
              ...(view === 'conversations'
                ? { page: { conversations: true, catalogOnly: true, conversationCursor: cursorValue } }
                : { conversationKey: query.get('conversationKey')!, page: { cursor: cursorValue } })
            };
            return context.queryHistory(source.directory, historyQuery, { signal, deadlineAt });
          }));
          guard();
          for (const [offset, outcome] of outcomes.entries()) {
            const index = String(start + offset), source = group[offset]!;
            if (outcome.status === 'rejected') {
              if ((outcome.reason as { statusCode?: number })?.statusCode === 409) return response(409, { code: -1, message: '消息来源已更改，请刷新。' });
              partial = true;
              next[index] = cursor[index] ?? '';
              continue;
            }
            const result = outcome.value;
            completed += 1;
            if (!result || Array.isArray(result) || !result.page) { next[index] = ''; continue; }
            partial ||= result.coverage?.indexCoverage === 'partial';
            if (view === 'conversations') {
              const rows = (result.page.conversations ?? []).filter(row => belongsToInstance(instance, source, row));
              for (const row of rows) if (row.time >= (conversations.get(row.conversationKey)?.time ?? -Infinity)) conversations.set(row.conversationKey, row);
              next[index] = result.page.nextConversationCursor ?? '';
            } else {
              for (const row of result.entries) {
                if (!belongsToInstance(instance, source, row)) continue;
                const key = row.id || JSON.stringify([row.messageId, row.time, row.direction, row.text]);
                if (!records.has(key)) records.set(key, row);
              }
              next[index] = result.page.nextCursor ?? '';
            }
          }
        }
        guard();
        if (partial && completed === 0) return response(503, { code: -1, message: '聊天记录暂时无法读取，请刷新。' });
        if (JSON.stringify(findInstance()) !== JSON.stringify(instance)
          || JSON.stringify(context.sources(instance.gatewayId).map(sourceScope)) !== JSON.stringify(sourceKeys)) {
          return response(409, { code: -1, message: '消息来源已更改，请刷新。' });
        }
        const nextCursor = Object.entries(next).some(([key, value]) => key !== 'scope' && value)
          ? Buffer.from(JSON.stringify(next)).toString('base64url') : null;
        return response(200, { code: 0, data: view === 'conversations'
          ? { conversations: [...conversations.values()], nextConversationCursor: nextCursor, partial }
          : { entries: [...records.values()].sort((a, b) => b.time - a.time), nextCursor, coverage: { indexCoverage: partial ? 'partial' : 'complete' } } });
      } catch (error) {
        input.signal?.throwIfAborted();
        const status = (error as { statusCode?: number }).statusCode ?? 400;
        return response(status, { code: -1, message: error instanceof Error ? error.message : String(error) });
      }
    }
    return { contract, handler };
  };
  return [operation('instances'), operation('conversations'), operation('messages')];
}

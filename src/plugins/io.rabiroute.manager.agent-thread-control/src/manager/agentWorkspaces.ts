import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { ApiOperationDefinition, ApiOperationResult } from '@rabiroute/host-api/manager/apiOperationContract';
import { agentAdapterCapabilities, isAgentAdapterType } from '@rabiroute/host-api/shared/agentAdapterCapabilities';
import type { AgentThreadControlOwner } from './agentThreadControlRoutes.js';
import type { createAgentThreadDirectory } from './agentThreadDirectory.js';
import { WEB_CHAT_ADAPTER } from '../../../../shared/agentWebChat.js';
import { agentSessionProject } from '../../../../shared/agentSessionMessages.js';
import { sharedMessages } from './agentSharedMessages.js';

type Directory = ReturnType<typeof createAgentThreadDirectory>;
type Source = ReturnType<Directory['snapshot']>['sources'][number];
type Thread = Source['threads'][number];
type Choice = { sourceId: string; kind: 'thread' | 'project' | 'agent'; key: string };
type Grant = Choice & { id: string };
type RecordValue = Record<string, unknown>;
type Command =
  | { action: 'catalog' }
  | { action: 'resolve'; choices: Choice[] }
  | { action: 'sessions'; grants: Grant[]; mine: boolean }
  | { action: 'read'; scope: Choice; threadKey: string; cursor?: string }
  | { action: 'send'; scope: Choice; threadKey: string; deliveryId: string; prompt: string };
type Ports = {
  workspaceActivity?(grantIds: string[]): void;
  workspaceRequest(request: IncomingMessage, url: URL, body: RecordValue, signal?: AbortSignal):
    ApiOperationResult | Promise<ApiOperationResult>;
  readCodexMessages(id: string, cursor?: string, signal?: AbortSignal): Promise<RecordValue>;
};
const headers = { 'cache-control': 'private, no-store' };
const fail = (status: number, errorCode: string): ApiOperationResult => ({ status, headers, body: { code: -1, errorCode } });
const inaccessible = () => fail(404, 'WORKSPACE_SOURCE_UNAVAILABLE');
const ok = (data: object) => ({ status: 200, headers, body: { code: 0, data } });
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);
const identity = (source: Source, kind: Choice['kind'], name: string) => hash([source.provider, source.sourceId, kind, name]);
const capabilities = (source: Source) => isAgentAdapterType(source.provider) ? agentAdapterCapabilities(source.provider).agentServices : undefined;
const writable = (source: Source, thread?: Thread) => capabilities(source)?.sendMessages === true && !thread?.readOnly;
const available = (source: Source) => source.state === 'ready' && !source.deviceId && capabilities(source)?.readMessageHistory === true;

function describe(source: Source) {
  const projects = new Map<string, { key: string; name: string; path: string; count: number }>();
  const threads = source.threads.flatMap(row => {
    if (row.archived) return [];
    const project = agentSessionProject(row.cwd);
    const projectKey = project.key ? identity(source, 'project', project.key) : undefined;
    if (projectKey) {
      const group = projects.get(projectKey) ?? { key: projectKey, name: project.title, path: project.path, count: 0 };
      group.count++;
      projects.set(projectKey, group);
    }
    return [{ key: identity(source, 'thread', row.id), name: row.title, projectKey, canSend: writable(source, row), updatedAt: row.updatedAt }];
  });
  return { sourceId: source.sourceId, provider: source.provider, label: source.label, computer: source.computer,
    canSend: writable(source), key: identity(source, 'agent', source.agentId), complete: source.complete,
    projects: [...projects.values()], threads };
}

function covers(source: Source, row: Thread, choice: Choice) {
  if (row.archived || source.sourceId !== choice.sourceId) return false;
  if (choice.kind === 'agent') return identity(source, 'agent', source.agentId) === choice.key;
  if (choice.kind === 'thread') return identity(source, 'thread', row.id) === choice.key;
  const project = agentSessionProject(row.cwd).key;
  return choice.kind === 'project' && Boolean(project) && identity(source, 'project', project) === choice.key;
}

// Client-side query values never become a native path, URL, instance ID,
// adapter option or authority. Always intersect the grant with a fresh local directory.
export function createWorkspaceOwner(directory: Directory, threads: AgentThreadControlOwner, ports: Pick<Ports, 'readCodexMessages' | 'workspaceActivity'>) {
  const positions = new Map<string, { source: string; thread: string; cursors: (string | undefined)[] }>();
  const find = (scope: Choice, key: string) => {
    const source = directory.snapshot(true).sources.find(item => item.sourceId === scope.sourceId && available(item));
    const thread = source?.threads.find(item => identity(source, 'thread', item.id) === key && covers(source, item, scope));
    return source && thread ? { source, thread } : undefined;
  };

  // This host observes the same directory which resolved the grants. Send
  // only the opaque IDs whose covered rows changed. The relay intersects
  // those IDs with current ownership again, including after a login change.
  const observed = new Map<string, { grant: Grant; signature: string }>();
  const remember = (grants: Grant[], rows: { threadKey: string; sourceId: string; title: string; updatedAt?: string | null;
    state?: string; canSend: boolean; project: string; grantIds: string[] }[], notify = false) => {
    if (!ports.workspaceActivity) return;
    const byGrant = new Map<string, string[]>();
    for (const row of rows) {
      const signature = hash([row.threadKey, row.sourceId, row.title, row.project, row.updatedAt, row.state, row.canSend]);
      for (const id of row.grantIds) {
        const list = byGrant.get(id) ?? [];
        list.push(signature);
        byGrant.set(id, list);
      }
    }
    const changed = [];
    for (const grant of grants) {
      const signature = hash(byGrant.get(grant.id) ?? []);
      const previous = observed.get(grant.id);
      if (previous && previous.signature !== signature) changed.push(grant.id);
      if (!notify) observed.delete(grant.id);
      observed.set(grant.id, { grant, signature });
    }
    while (observed.size > 10000) observed.delete(observed.keys().next().value!);
    for (let i = 0; i < changed.length; i += 1000) ports.workspaceActivity(changed.slice(i, i + 1000));
  };
  function matchingSessions(sources: Source[], grants: Grant[], mine: boolean) {
    const resolved = new Set<string>();
    const sessions = sources.flatMap(source => {
      const matching = grants.filter(g => g.sourceId === source.sourceId);
      if (!matching.length) return [];
      const byScope = new Map<string, string[]>();
      for (const grant of matching) {
        const ids = byScope.get(grant.key) ?? [];
        ids.push(grant.id);
        byScope.set(grant.key, ids);
      }
      const agent = byScope.get(identity(source, 'agent', source.agentId)) ?? [];
      return source.threads.flatMap(row => {
        if (row.archived) return [];
        const threadKey = identity(source, 'thread', row.id), project = agentSessionProject(row.cwd);
        const grantIds = [...agent, ...byScope.get(threadKey) ?? [],
          ...(project.key && byScope.get(identity(source, 'project', project.key)) || [])];
        if (!grantIds.length) return [];
        for (const id of grantIds) resolved.add(id);
        return [{ threadKey, grantIds, sourceId: source.sourceId, title: row.title, project: project.title, provider: source.provider,
          updatedAt: row.updatedAt, state: row.state, canSend: writable(source, row),
          ...(mine ? { native: { id: row.id, sourceId: source.sourceId, agentId: source.agentId, instanceId: source.instanceId, host: source.host } } : {}) }];
      });
    });
    return { sessions, unavailable: grants.filter(g => !resolved.has(g.id)).map(g => g.id) };
  }
  directory.onWorkspaceChange?.(() => {
    if (!observed.size) return;
    const grants = [...observed.values()].map(row => row.grant);
    const local = directory.snapshot(true).sources.filter(available);
    remember(grants, matchingSessions(local, grants, false).sessions, true);
  });

  async function readPage(command: Extract<Command, { action: 'read' }>, source: Source, thread: Thread, signal?: AbortSignal) {
    const codex = source.host && source.provider === 'codex';
    const read = async (cursor?: string) => {
      signal?.throwIfAborted();
      if (codex) return ports.readCodexMessages(thread.id, cursor, signal);
      const result = await directory.read(source, thread.id, { limit: 200, cursor }, signal);
      if (result.thread !== undefined && (result.thread as { id?: string })?.id !== thread.id) throw new Error('Owner mismatch');
      if (!result.history || typeof result.history !== 'object') throw new Error('Missing history');
      return result.history as RecordValue;
    };
    const previous = command.cursor ? positions.get(command.cursor) : undefined;
    if (command.cursor && (previous?.thread !== command.threadKey || previous.source !== source.sourceId)) return inaccessible();
    const cursors = previous ? [...previous.cursors] : [];
    let page = await read(cursors.pop());
    const forward = ['codex', 'workbuddy'].includes(source.provider) && page.direction !== 'older';
    if (!previous && forward) {
      const seen = new Set<string>();
      let at: string | undefined;
      while (typeof page.nextCursor === 'string' && page.nextCursor && !(page.coverage as RecordValue)?.pendingTail) {
        if (seen.has(page.nextCursor)) throw new Error('Stalled history');
        seen.add(page.nextCursor);
        cursors.push(at);
        at = page.nextCursor;
        page = await read(at);
      }
    }
    if (!find(command.scope, command.threadKey)) return inaccessible();
    const summary = sharedMessages(source.provider, page);
    if (!forward && summary.nextCursor) cursors.push(summary.nextCursor);
    const nextCursor = cursors.length ? randomUUID() : undefined;
    if (nextCursor) {
      while (positions.size >= 2048) positions.delete(positions.keys().next().value!);
      positions.set(nextCursor, { source: source.sourceId, thread: command.threadKey, cursors });
    }
    return ok({ messages: summary.messages, nextCursor, canSend: writable(source, thread) });
  }

  return async (command: Command, request: IncomingMessage, signal?: AbortSignal): Promise<ApiOperationResult> => {
    const sources = directory.snapshot(true).sources.filter(available);
    if (command.action === 'catalog') return ok({ sources: sources.filter(s => s.threads.length).map(describe) });
    if (command.action === 'resolve') {
      const catalogs = new Map<string, ReturnType<typeof describe>>();
      const choices = command.choices.map(scope => {
        const source = sources.find(s => s.sourceId === scope.sourceId);
        if (!source) return;
        const catalog = catalogs.get(scope.sourceId) ?? describe(source);
        catalogs.set(scope.sourceId, catalog);
        const common = { ...scope, provider: source.provider, label: source.label, canSend: catalog.canSend };
        if (scope.kind === 'agent' && catalog.key === scope.key) return { ...common, name: source.label };
        if (scope.kind === 'project') {
          const project = catalog.projects.find(item => item.key === scope.key);
          if (project) return { ...common, name: project.name };
        }
        if (scope.kind === 'thread') {
          const thread = catalog.threads.find(item => item.key === scope.key);
          if (thread) return { ...common, name: thread.name, canSend: thread.canSend };
        }
      });
      return choices.some(choice => !choice) ? inaccessible() : ok({ choices });
    }
    if (command.action === 'sessions') {
      const result = matchingSessions(sources, command.grants, command.mine);
      remember(command.grants, result.sessions);
      return ok(result);
    }
    if (!['read', 'send'].includes(command.action)) return inaccessible();
    const selected = find(command.scope, command.threadKey);
    if (!selected) return inaccessible();
    const { source, thread } = selected;
    if (command.action === 'read') {
      try { return await readPage(command, source, thread, signal); }
      catch { return fail(409, 'WORKSPACE_HISTORY_UNAVAILABLE'); }
    }
    if (!writable(source, thread)) return fail(403, 'WORKSPACE_READ_ONLY');
    if (!/^webchat-[a-f0-9]{32}$/.test(command.deliveryId) || !command.prompt?.trim()) return inaccessible();
    const { provider, instanceId, agentId } = source;
    const threadId = thread.id;
    if (!isAgentAdapterType(provider)) return inaccessible();
    const prepared = threads.prepare(request, signal);
    const target = directory.target(source);
    if (!target || !target.online || !target.supported) return inaccessible();
    const response = await prepared.execute({
      action: 'send', agentAdapter: provider, threadId, deliveryId: command.deliveryId, prompt: command.prompt,
      ...(source.host ? { agentTargetId: 'local:' + provider, dshBaseUrl: target.dshBaseUrl } : { instanceBinding: { instanceId, agentId } }),
      responsePolicy: 'none', createIfMissing: false,
      messageSource: { type: 'message_adapter', messageAdapter: WEB_CHAT_ADAPTER, conversationType: 'agent_session',
        conversationId: threadId.length <= 300 ? threadId : 'sha256:' + createHash('sha256').update(threadId).digest('hex'),
        messageId: command.deliveryId, senderName: 'WebChat 用户' }
    }, true);
    const { body, status } = response;
    const delivery = body.delivery as RecordValue | undefined;
    const error = body.error as RecordValue | undefined;
    if (status >= 200 && status < 300 && body.status === 'delivered' && delivery?.targetThreadId === threadId) return ok({ state: 'accepted' });
    if (!body.uncertain && error?.code === 'DELIVERY_NOT_SENT' && error.commitState === 'not_started') return ok({ state: 'failed' });
    return ok({ state: 'uncertain' });
  };
}

const empty = { type: 'object', additionalProperties: false };
const string = { type: 'string', minLength: 1 };
const actions = ['list', 'watch', 'sessions', 'catalog', 'create', 'invite', 'revokeInvite', 'preview', 'join', 'leave',
  'removeMember', 'add', 'removeSource', 'delete', 'read', 'send', 'receipt'];
const client = { ...empty, required: ['action'], properties: { action: { enum: actions },
  name: string, code: string, spaceId: string, grantId: string, memberId: string, address: string,
  threadKey: string, cursor: string, prompt: { ...string, maxLength: 50000 }, requestId: string, canSend: { type: 'boolean' },
  choices: { type: 'array', maxItems: 100, items: { ...empty, required: ['sourceId', 'kind', 'key'],
    properties: { sourceId: string, kind: { enum: ['agent', 'project', 'thread'] }, key: string } } } } };
const ticket = { ...empty, required: ['ticket'], properties: { ticket: { ...string, pattern: '^[a-zA-Z0-9_-]{32}$' } } };
const json = { mediaType: 'application/json', schema: { type: 'object', required: ['code'], properties: {
  code: { type: 'integer' }, data: { type: 'object' }, errorCode: { type: 'string' }
} } };
export function createWorkspaceOperations(directory: Directory, threads: AgentThreadControlOwner, ports: Ports): ApiOperationDefinition[] {
  const execute = createWorkspaceOwner(directory, threads, ports);
  return [false, true].map((owner): ApiOperationDefinition => ({
    contract: { operationId: owner ? 'manager.agent.shared-workspaces.owner' : 'manager.agent.shared-workspaces',
      contractVersion: '1.0.0', method: 'POST', pathTemplate: '/api/agent/shared-workspaces' + (owner ? '/owner' : ''),
      exposure: owner ? 'internal' : 'public', transport: 'http',
      description: owner ? 'Redeem one account-worker lease, verifying the current grant at the native owner.'
        : 'Manage shared workspaces, list scoped threads, read public messages and send to one exact session using the signed-in account.',
      request: { path: empty, query: empty, headers: { type: 'object' }, deadlineMs: 55000,
        body: { kind: 'json', maxBytes: 250000, schema: owner ? ticket : client } },
      responses: Object.fromEntries([200, 400, 401, 403, 404, 409, 413, 429, 503].map(status => [String(status), json])),
      effects: { mode: 'native-owner-action', description: 'Account membership, scoped grants or a single existing session delivery.',
        ...(!owner ? { request: { bodyPath: ['action'], modes: { list: 'read', watch: 'read', sessions: 'read', catalog: 'read',
          preview: 'read', read: 'read', receipt: 'read' } } } : {}) },
      recovery: { strategy: 'read-original-resource', description: 'Read list for membership. Use receipt with the original requestId and exact grant before retrying any send.' },
      validators: [{ id: 'agent-shared-grant', description: 'The current account and the original device must both authorize this exact thread. No caller selects a raw native route.' }] },
    discovery: { title: owner ? '原电脑核对共享会话' : '管理共享工作区和共享 Agent 会话',
      summary: '同一工作区可加入多个 Agent 工作区、Agent 端和单独会话，按成员授权查看或发言。',
      keywords: ['共享工作区', '共享会话', 'shared workspace'], category: { id: 'agents', title: 'Agent 协作' },
      relatedOperations: ['manager.agent.list_threads', 'manager.agent.read_thread'] },
    async handler(input) {
      if (!directory.authorize(input.request) || owner !== directory.peerRequest(input.request)) return fail(403, 'WORKSPACE_ACCESS_DENIED');
      const body = input.body as RecordValue;
      if (!owner && !actions.includes(String(body.action))) return fail(400, 'WORKSPACE_INVALID_REQUEST');
      try {
        const response = await ports.workspaceRequest(input.request, input.url, owner ? { action: 'claim', ticket: body.ticket } : body, input.signal);
        if (!owner || response.status !== 200) return { ...response, headers };
        if (!directory.authorize(input.request) || !directory.peerRequest(input.request)) return fail(403, 'WORKSPACE_ACCESS_DENIED');
        return await execute((response.body as { data: Command }).data, input.request, input.signal);
      } catch { return fail(503, 'WORKSPACE_OWNER_UNAVAILABLE'); }
    }
  }));
}

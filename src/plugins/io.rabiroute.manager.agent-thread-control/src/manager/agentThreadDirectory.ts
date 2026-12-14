import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { ApiOperationDefinition } from '@rabiroute/host-api/manager/apiOperationContract';

type ThreadState = 'running' | 'idle' | 'waiting' | 'unknown';
type SourceState = 'ready' | 'offline' | 'unsupported' | 'unavailable' | 'stale';
type Target = { instanceId: string; agentId: string; provider: string; computer: string; label: string;
  online: boolean; supported: boolean; local: boolean; dshBaseUrl?: string };
type Thread = { id: string; title: string; cwd?: string; updatedAt?: string; state: ThreadState; archived?: true; rootSession?: boolean; readOnly?: true };
type Source = Omit<Target, 'online' | 'supported' | 'local' | 'dshBaseUrl'> & {
  deviceId?: string; host?: boolean; state: SourceState; observedAt: number | null; complete: boolean; activityComplete: boolean; threads: Thread[];
};
type Peer = { deviceId: string; name: string; online: boolean };
type History = { limit: number; cursor?: string };
type OwnerRead = { thread?: unknown; history?: unknown };
type Ports = {
  targets(): Target[];
  list(target: Target, offset: number, signal: AbortSignal): Promise<{ threads: unknown[]; nextOffset?: unknown; complete?: boolean; activityComplete?: boolean }>;
  activeCodex(signal: AbortSignal): Promise<{ idleSessionIds?: string[]; activeSessions: { id: string; title: string }[] }>;
  peerScope(): string;
  peers(signal: AbortSignal): Promise<Peer[]>;
  peerRead(deviceId: string, path: string, signal: AbortSignal): Promise<unknown>;
  read(target: Target, id: string, history?: History, signal?: AbortSignal): Promise<OwnerRead>;
  authorize(request: IncomingMessage): boolean;
  peerRequest(request: IncomingMessage): boolean;
};

const root = '/api/agent/thread-directory';
const localPath = `${root}/local-snapshot`;
const period = 15_000;
const maxAge = 60_000;
const sourceKey = ({ deviceId, instanceId, agentId }: Pick<Source, 'deviceId' | 'instanceId' | 'agentId'>) =>
  createHash('sha256').update(JSON.stringify([deviceId ?? null, instanceId, agentId])).digest('hex').slice(0, 32);
const str = (value: unknown, limit = 4096) => typeof value === 'string' && value.length <= limit ? value : undefined;

function thread(value: unknown, includeArchived = false): Thread | undefined {
  if (!value || typeof value !== 'object') return;
  const raw = value as Record<string, unknown>;
  const id = str(raw.id), title = str(raw.title, 2048);
  if (!id || (raw.archived === true && !includeArchived)) return;
  const type = (raw.status as { type?: unknown } | undefined)?.type;
  const flags = (raw.status as { activeFlags?: unknown } | undefined)?.activeFlags;
  const state = ['running', 'idle', 'waiting', 'unknown'].includes(String(raw.state)) ? raw.state as ThreadState
    : Array.isArray(flags) && flags.some(flag => flag === 'waitingOnApproval' || flag === 'waitingOnUserInput') ? 'waiting'
    : raw.active === true || type === 'active' ? 'running'
    : type === 'idle' || type == null && raw.active === false ? 'idle' : 'unknown';
  return { id, title: title || id, cwd: str(raw.cwd), updatedAt: str(raw.updatedAt, 64), state,
    ...(typeof raw.rootSession === 'boolean' ? { rootSession: raw.rootSession } : {}),
    ...(raw.readOnly === true ? { readOnly: true } : {}),
    ...(raw.archived === true ? { archived: true } : {}) };
}

function unchecked(source: Source, state: SourceState): Source {
  return { ...source, state, complete: false, activityComplete: false };
}

async function boundedMap<T, U>(values: readonly T[], limit: number, run: (value: T) => Promise<U>): Promise<U[]> {
  let next = 0;
  const rows: U[] = [];
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (next < values.length) {
      const index = next++;
      rows[index] = await run(values[index]!);
    }
  }));
  return rows;
}

/** One in-memory projection per Manager. Exact cache misses and explicit history reads consult the original owner. */
export function createAgentThreadDirectory(ports: Ports, options: { now?: () => number; interval?: number } = {}) {
  const now = options.now ?? Date.now;
  const stop = new AbortController();
  let local: Source[] = [], codex: Source[] = [];
  let peers = new Map<string, Source[]>();
  let scope: string | undefined;
  let localReady = false, codexReady = false, peerReady = false;

  async function refreshTarget(target: Target, prior?: Source): Promise<Source> {
    const { instanceId, agentId, provider, computer, label } = target;
    const base: Source = { instanceId, agentId, provider, computer, label, host: target.local, state: 'ready',
      observedAt: prior?.observedAt ?? null, complete: false, activityComplete: false, threads: prior?.threads ?? [] };
    if (!target.online) return unchecked(base, 'offline');
    if (!target.supported) return unchecked(base, 'unsupported');
    const useCodexActivity = target.local && provider === 'codex';
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(useCodexActivity || provider === 'dsh' ? 30_000 : 8_000)]);
    try {
      const rows = new Map<string, Thread>();
      let offset = 0, complete = false, activityComplete = false;
      // The activity request has its own deadline. A missing page must not hide
      // confirmed running tasks, and an activity timeout must not discard the page.
      const activity = useCodexActivity
        ? ports.activeCodex(AbortSignal.any([stop.signal, AbortSignal.timeout(30_000)])).catch(() => undefined)
        : undefined;
      let listed = false;
      try {
        for (let page = 0; page < (useCodexActivity ? 1 : 4); page++) {
          signal.throwIfAborted();
          const result = await ports.list(target, offset, signal);
          activityComplete ||= result.activityComplete === true;
          for (const raw of result.threads) {
            const row = thread(raw);
            if (row) rows.set(row.id, row);
          }
          if (result.nextOffset == null) { complete = result.complete !== false; break; }
          if (typeof result.nextOffset !== 'number' || !Number.isSafeInteger(result.nextOffset) || result.nextOffset <= offset) break;
          offset = result.nextOffset;
        }
        signal.throwIfAborted();
        listed = true;
      } catch (error) {
        if (!useCodexActivity) throw error;
        rows.clear();
        complete = false;
      }
      if (activity) {
        const active = await activity;
        if (!listed && !active) return unchecked(base, 'unavailable');
        if (active) {
          activityComplete = true;
          // Activity already examined these rollouts. A missing ID is never proof of completion.
          const idle = new Set(active.idleSessionIds);
          if (idle.size) {
            for (const row of prior?.threads ?? []) {
              if (idle.has(row.id) && !rows.has(row.id) && row.state === 'running') {
                rows.set(row.id, { ...row, state: 'idle' });
              }
            }
            for (const [id, row] of rows) {
              if (row.state === 'unknown' && idle.has(id)) rows.set(id, { ...row, state: 'idle' });
            }
          }
          for (const record of active.activeSessions) {
            const row = rows.get(record.id) ?? thread(record);
            if (row) rows.set(row.id, { ...row, state: 'running' });
          }
        }
      }
      stop.signal.throwIfAborted();
      const threads = [...rows.values()];
      return { ...base, observedAt: now(), complete, threads,
        activityComplete: activityComplete || (!useCodexActivity && complete && threads.length > 0 && threads.every(row => row.state !== 'unknown')) };
    } catch { return unchecked(base, 'unavailable'); }
  }

  // Refresh this Manager's activity independently of the slower inventory scan.
  async function refreshCodex() {
    const targets = ports.targets().filter(target => target.local && target.provider === 'codex');
    const previous = new Map(codex.map(source => [sourceKey(source), source]));
    const rows = await boundedMap(targets, 1, target => refreshTarget(target, previous.get(sourceKey(target))));
    if (!stop.signal.aborted) { codex = rows; codexReady = true; }
  }

  async function refreshLocal() {
    const previous = new Map(local.map(source => [sourceKey(source), source]));
    const targets = ports.targets().filter(target => !target.local || target.provider !== 'codex');
    // Publish each result as it arrives. Drop removed bindings immediately and never
    // retain a running flag for a node that was already offline when the scan began.
    local = targets.map(target => {
      const prior = previous.get(sourceKey(target));
      if (prior?.provider === target.provider && target.online && target.supported) return prior;
      const { instanceId, agentId, provider, computer, label } = target;
      return { instanceId, agentId, provider, computer, label, host: target.local,
        state: !target.online ? 'offline' : !target.supported ? 'unsupported' : 'unavailable',
        observedAt: null, complete: false, activityComplete: false, threads: [] };
    });
    const queue = targets.map((target, index) => ({ target, index }))
      .sort((a, b) => Number(b.target.provider === 'codex') - Number(a.target.provider === 'codex'));
    await boundedMap(queue, 4, async ({ target, index }) => {
      if (stop.signal.aborted) return;
      const prior = previous.get(sourceKey(target));
      const result = await refreshTarget(target, prior?.provider === target.provider ? prior : undefined);
      if (!stop.signal.aborted) local[index] = result;
    });
    if (!stop.signal.aborted) localReady = true;
  }

  async function refreshPeers() {
    const current = ports.peerScope();
    if (current !== scope) { scope = current; peers.clear(); peerReady = false; }
    if (!current) { peerReady = true; return; }
    let devices: Peer[];
    try { devices = await ports.peers(stop.signal); }
    catch { peerReady = false; peers.clear(); return; }
    if (stop.signal.aborted || ports.peerScope() !== current) return;
    const present = new Set(devices.map(peer => peer.deviceId));
    for (const id of peers.keys()) if (!present.has(id)) peers.delete(id);
    await boundedMap(devices, 4, async peer => {
      if (stop.signal.aborted || ports.peerScope() !== current) return;
      const previous = peers.get(peer.deviceId) ?? [];
      const absent = (): Source => ({ deviceId: peer.deviceId, instanceId: peer.deviceId, agentId: '', provider: '',
        label: peer.name, computer: peer.name, state: 'unavailable', observedAt: null, complete: false, activityComplete: false, threads: [] });
      const fallback = (state: SourceState) => (previous.length ? previous : [absent()]).map(source => unchecked(source, state));
      let rows: Source[];
      if (!peer.online) rows = fallback('offline');
      else {
        try {
          const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(6_000)]);
          const remote = await ports.peerRead(peer.deviceId, localPath, signal) as { ready?: boolean; sources?: Source[] };
          if (remote.ready !== true || !Array.isArray(remote.sources)) throw new Error('Peer snapshot unavailable.');
          if (!remote.sources.length) rows = [{ ...absent(), state: 'ready', complete: true, activityComplete: true, observedAt: now() }];
          else rows = remote.sources.map(source => {
            const age = source.observedAt;
            return { ...source, deviceId: peer.deviceId, observedAt: typeof age === 'number' && Number.isFinite(age) ? now() - Math.max(0, age) : null,
            threads: source.threads.map(row => thread(row)).filter((row): row is Thread => Boolean(row)) };
          });
        } catch { rows = fallback('unavailable'); }
      }
      if (!stop.signal.aborted && ports.peerScope() === current) peers.set(peer.deviceId, rows);
    });
    if (!stop.signal.aborted && ports.peerScope() === current) peerReady = true;
  }

  function snapshot(localOnly = false) {
    const peerVisible = !localOnly && scope === ports.peerScope();
    const sources = [...codex, ...local, ...(peerVisible ? [...peers.values()].flat() : [])].map(source => {
      const verified = source.state === 'ready' && source.observedAt !== null && now() - source.observedAt <= maxAge;
      return { ...(source.state === 'ready' && !verified ? unchecked(source, 'stale') : source), sourceId: sourceKey(source),
        threads: verified ? source.threads : source.threads.map(row => ({ ...row, state: 'unknown' as const })) };
    });
    return { ready: localReady && codexReady, peerReady: localOnly || (peerVisible && peerReady), sources };
  }

  function start() {
    const lanes = [refreshCodex, refreshLocal, refreshPeers].map(refresh => {
      let pending: Promise<void> = Promise.resolve();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const run = () => {
        if (stop.signal.aborted) return;
        pending = refresh().catch(() => {}).finally(() => {
          if (!stop.signal.aborted) timer = setTimeout(run, options.interval ?? period).unref();
        });
      };
      run();
      return { clear: () => clearTimeout(timer), pending: () => pending };
    });
    return async () => {
      stop.abort();
      for (const lane of lanes) lane.clear();
      await Promise.all(lanes.map(lane => lane.pending()));
    };
  }

  return { snapshot, start, authorize: ports.authorize, peerRequest: ports.peerRequest, exportLocal: () => {
    const result = snapshot(true);
    return { ready: result.ready, sources: result.sources.map(({ sourceId: _id, ...source }) => ({ ...source,
      observedAt: source.observedAt === null ? null : now() - source.observedAt })) };
  }, async read(source: Source, id: string, history?: History, signal?: AbortSignal): Promise<OwnerRead> {
    if (source.deviceId) {
      const query = new URLSearchParams({ sourceId: sourceKey({ ...source, deviceId: undefined }), threadId: id,
        ...(history ? { historyLimit: String(history.limit), ...(history.cursor ? { historyCursor: history.cursor } : {}) } : {}) });
      const response = await ports.peerRead(source.deviceId, `${root}/read?${query}`, signal ?? AbortSignal.timeout(10_000));
      return response as OwnerRead;
    }
    const target = ports.targets().find(value => sourceKey(value) === sourceKey(source));
    if (!target?.online || !target.supported) throw new Error('Original Agent endpoint unavailable.');
    return ports.read(target, id, history, signal);
  } };
}

const listId = 'manager.agent.list_threads', readId = 'manager.agent.read_thread';
const empty = { type: 'object', additionalProperties: false };
const string = { type: 'string', minLength: 1, maxLength: 4096 };
const integer = { type: 'string', pattern: '^[0-9]{1,6}$' };
const json = { mediaType: 'application/json', schema: { type: 'object', required: ['code'], properties: {
  code: { type: 'integer' }, data: { type: 'object' }, errorCode: { type: 'string' }, message: { type: 'string' }
} } };
const headers = { 'cache-control': 'private, no-store' };
const ok = (data: object) => ({ status: 200, headers, body: { code: 0, data } });
const fail = (status: number, errorCode: string, message: string) => ({ status, headers, body: { code: -1, errorCode, message } });
const forbidden = () => fail(403, 'AGENT_THREAD_DIRECTORY_FORBIDDEN', 'An authorized Manager connection is required.');
const category = { id: 'agents', title: 'Agent 协作' };
const searchable = { scope: 'agent-threads', kinds: ['agent_thread'], legend: 'Rabi 各电脑的 Agent 会话与运行状态 / Agent sessions and activity across computers' };
const define = (operationId: string, pathTemplate: string, properties: object, description: string): ApiOperationDefinition['contract'] => ({
  operationId, contractVersion: '1.0.0', method: 'GET', pathTemplate, exposure: 'public', transport: 'http', description,
  request: { path: empty, query: { ...empty, properties }, headers: { type: 'object' }, body: { kind: 'none' } },
  responses: { '200': json, '400': json, '403': json, '404': json, '503': json },
  effects: { mode: 'read', description }, recovery: { strategy: 'repeatable-read', description: 'Retry using the same sourceId and threadId. Refresh happens asynchronously.' },
  validators: [{ id: 'agent-thread-directory-source', description: 'Read within the current Manager and authorized peers. Peer ingress can only read this Manager’s own sources.' }]
});

export function createAgentThreadDirectoryOperations(owner: ReturnType<typeof createAgentThreadDirectory>): ApiOperationDefinition[] {
  const list = define(listId, root, { q: string, provider: string, deviceId: string, state: { enum: ['running', 'waiting', 'idle', 'unknown'] },
    limit: integer, offset: integer, scope: { enum: ['local', 'all'] }, view: { enum: ['overview'] } },
  'List cached Agent tasks and source coverage across authorized computers, or only this Manager.');
  const sourceState = ({ threads, ...source }: ReturnType<typeof owner.snapshot>['sources'][number]) => ({ ...source, threadCount: threads.length });
  const buildRows = (sources: ReturnType<typeof owner.snapshot>['sources']) => sources.flatMap(source => source.threads.map(row => ({
    ...row, sourceId: source.sourceId, provider: source.provider, deviceId: source.deviceId, instanceId: source.instanceId,
    computer: source.computer, observedAt: source.observedAt, sourceState: source.state
  })));
  return [{
    contract: { ...list, searchable }, discovery: { category, title: '查询所有电脑 Agent 会话和运行状态',
      summary: '直接读取 Rabi 缓存，按电脑、Agent 端和状态筛选；来源覆盖区分离线、过期和不支持。',
      keywords: ['list_threads', '运行中', '哪些任务在运行', '跨电脑', 'Codex', 'DSH', 'Agent activity', 'running threads'],
      relatedOperations: [readId], examples: [{ title: '查看联网电脑上确认运行的 Agent 会话', input: { query: { state: 'running' } } }] },
    handler(input) {
      if (!owner.authorize(input.request)) return forbidden();
      const q = input.url.searchParams;
      const localOnly = owner.peerRequest(input.request) || q.get('scope') === 'local';
      const data = owner.snapshot(localOnly);
      const sources = data.sources.filter(source => (!q.has('provider') || source.provider === q.get('provider')) &&
        (!q.has('deviceId') || source.deviceId === q.get('deviceId') || source.instanceId === q.get('deviceId')));
      // First pages stay in provider order. The global MCP ranking cannot be used
      // as a continuation offset or to distinguish Codex roots from workers.
      if (q.get('view') === 'overview') {
        if (q.has('state') || q.has('q') || q.has('offset')) return fail(400, 'AGENT_OVERVIEW_FILTER', 'Use the default view for ranked search and pagination.');
        const limit = Math.min(30, Math.max(1, Number(q.get('limit') ?? '30')));
        return ok({ ready: data.ready, peerReady: data.peerReady, sources: sources.map(source => {
          const info = sourceState(source);
          if (source.state !== 'ready') return info;
          const roots = source.host && source.provider === 'codex';
          if (roots && source.threads.length && !source.threads.some(row => row.rootSession === true)) return info;
          const rows = roots ? source.threads.filter(row => row.rootSession) : source.threads;
          const items = rows.slice(0, limit);
          return { ...info, items, hasMore: rows.length > limit || !source.complete };
        }) });
      }
      const terms = (q.get('q') ?? '').toLowerCase().split(/\s+/u).filter(Boolean);
      const rows = buildRows(sources).filter(row => (!q.has('state') || row.state === q.get('state')) &&
        terms.every(term => [row.id, row.title, row.cwd, row.provider, row.computer].some(value => value?.toLowerCase().includes(term))));
      rows.sort((a, b) => (b.state === 'running' ? 1 : 0) - (a.state === 'running' ? 1 : 0) ||
        (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || a.sourceId.localeCompare(b.sourceId) || a.id.localeCompare(b.id));
      const offset = Number(q.get('offset') ?? '0'), limit = Math.max(1, Math.min(200, Number(q.get('limit') ?? '50')));
      return ok({ threads: rows.slice(offset, offset + limit), sources: sources.map(sourceState),
        ready: data.ready, peerReady: data.peerReady,
        complete: data.ready && data.peerReady && sources.every(source => q.get('state') === 'running' ? source.activityComplete : source.complete),
        total: rows.length, nextOffset: offset + limit < rows.length ? offset + limit : null });
    },
    searchLanes: ({ request }) => !owner.authorize(request) ? [] : [{ key: 'rabi-agent-thread-directory', source: searchable.scope, agent: null, async read({ query }) {
      if (!owner.authorize(request)) return { items: [], complete: false, version: 'revoked' };
      const data = owner.snapshot(owner.peerRequest(request));
      const rows = query.agent ? [] : buildRows(data.sources);
      const items = rows.map(row => {
        const detailUrl = `${root}/read?${new URLSearchParams({ sourceId: row.sourceId, threadId: row.id })}`;
        const status = { running: '运行中 running active', waiting: '等待输入 waiting', idle: '空闲 idle', unknown: '状态未知 unknown' }[row.state];
        return { source: searchable.scope, kind: 'agent_thread', agent: null, label: row.title,
          excerpt: [row.computer, row.provider, status, row.cwd].filter(Boolean).join(' · '),
          origin: { sessionId: row.id, sourceId: row.sourceId, deviceId: row.deviceId ?? row.instanceId, provider: row.provider, threadState: row.state },
          detailUrl, handle: { operationId: readId, detailUrl, sourceId: row.sourceId, sessionId: row.id },
          searchText: [row.id, row.title, row.cwd, row.computer, row.provider, status].filter(Boolean).join(' '),
          ...(row.updatedAt && Number.isFinite(Date.parse(row.updatedAt)) ? { updatedAt: row.updatedAt } : {}),
          evidence: { state: row.state === 'unknown' ? 'unknown' as const : 'confirmed' as const,
            observedAt: row.observedAt === null ? null : new Date(row.observedAt).toISOString(), evidenceRefs: [detailUrl] } };
      });
      const complete = data.ready && data.peerReady && data.sources.every(source => source.complete);
      return { items, complete, version: createHash('sha256').update(JSON.stringify(items.map(item => [item.origin, item.updatedAt, item.label]))).digest('hex'),
        ...(complete ? {} : { gaps: [{ code: 'AGENT_THREAD_DIRECTORY_PARTIAL', message: 'Some Agent sources are warming, stale, unsupported, offline, or capped. Check list_threads coverage.' }] }) };
    } }]
  }, {
    contract: define(readId, `${root}/read`, { sourceId: { type: 'string', pattern: '^[a-f0-9]{32}$' }, threadId: string,
      historyLimit: integer, historyCursor: string }, 'Read one exact Rabi thread by sourceId and threadId; optional history uses only its original owner.'),
    discovery: { category, title: '读取指定电脑上的 Agent 会话', summary: '使用列表或搜索返回的来源 ID 和会话 ID；可按需读取原会话历史。',
      keywords: ['read_thread', '读取会话', '聊天历史', 'session details'], relatedOperations: [listId, 'manager.agent.threads.action'],
      inputSources: [
        { field: 'query.sourceId', operationId: listId, resultPath: '/data/threads', valuePath: '/sourceId' },
        { field: 'query.threadId', operationId: listId, resultPath: '/data/threads', valuePath: '/id' }
      ] },
    async handler(input) {
      if (!owner.authorize(input.request)) return forbidden();
      const q = input.url.searchParams;
      if (!q.has('sourceId') || !q.has('threadId')) return fail(400, 'AGENT_THREAD_ID_REQUIRED', 'Provide sourceId and threadId returned by Rabi.');
      const source = owner.snapshot(owner.peerRequest(input.request)).sources.find(row => row.sourceId === q.get('sourceId'));
      if (!source) return fail(404, 'AGENT_THREAD_SOURCE_NOT_FOUND', 'This Agent source is not in the current directory.');
      const id = q.get('threadId')!;
      const cached = source.threads.find(item => item.id === id);
      const history = q.has('historyLimit') || q.has('historyCursor') ? {
        limit: Math.max(1, Math.min(200, Number(q.get('historyLimit') ?? '20'))),
        ...(q.has('historyCursor') ? { cursor: q.get('historyCursor')! } : {})
      } : undefined;
      const coverage = sourceState(source);
      if (cached && !history) return ok({ thread: cached, source: coverage, cached: true });
      if (source.state !== 'ready') return fail(503, 'AGENT_THREAD_OWNER_UNAVAILABLE', 'Original Agent source is unavailable.');
      try {
        const raw = await owner.read(source, id, history, input.signal);
        if (!owner.authorize(input.request)) return forbidden();
        if (!owner.snapshot(owner.peerRequest(input.request)).sources.some(item => item.sourceId === source.sourceId)) return forbidden();
        const result = thread(raw.thread, true);
        if (history && result?.id !== id) return fail(503, 'AGENT_THREAD_HISTORY_UNAVAILABLE', 'The original owner did not confirm the requested thread.');
        const row = result?.id === id ? result : cached;
        if (!row) return fail(404, 'AGENT_THREAD_NOT_FOUND', 'The original owner did not return this thread.');
        if (history && raw.history === undefined) return fail(503, 'AGENT_THREAD_HISTORY_UNAVAILABLE', 'Original Agent did not provide history.');
        return ok({ thread: row, source: coverage, cached: row === cached, ...(history ? { history: raw.history } : {}) });
      } catch (cause) {
        const status = (cause as { statusCode?: number })?.statusCode;
        return status === 404 ? fail(404, 'AGENT_THREAD_NOT_FOUND', 'The original owner did not return this thread.')
          : fail(503, 'AGENT_THREAD_OWNER_UNAVAILABLE', 'The original Agent did not answer this exact read.');
      }
    }
  }, {
    contract: define('manager.agent.thread-directory.local-snapshot', localPath, {}, 'Export only this Manager’s cached Agent inventory for authorized Rabi peers.'),
    handler: ({ request }) => owner.authorize(request) && owner.peerRequest(request) ? ok(owner.exportLocal()) : forbidden()
  }];
}

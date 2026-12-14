import { ManagerEventHub } from '../../../../manager/managerEvents.js';
import assert from 'node:assert/strict';
import { createServer, IncomingMessage } from 'node:http';
import { once } from 'node:events';
import { Socket, type AddressInfo } from 'node:net';
import { setTimeout } from 'node:timers/promises';
import test from 'node:test';
import { ManagerPluginRouteRegistry } from '../../../../manager/managerPluginRouteRegistry.js';
import { createAgentThreadDirectory, createAgentThreadDirectoryOperations } from './agentThreadDirectory.js';

test('Rabi reads cached running tasks across owners, retains exact identity, and fences stale status', async t => {
  let clock = 100_000, scope = 'account-one', offline = false, pages = 0, wrongHistory = false;
  let release!: () => void;
  const firstScan = new Promise<void>(resolve => { release = resolve; });
  const local = { instanceId: 'desktop', agentId: 'local:codex', provider: 'codex', computer: 'Development PC',
    label: 'Codex', online: true, supported: true, local: true };
  const directory = createAgentThreadDirectory({
    targets: () => [local, { ...local, agentId: 'local:dsh', provider: 'dsh', label: 'DSH' }],
    async list(target, offset) {
      pages++;
      if (target.provider === 'codex') return { threads: [
        { id: 'worker', title: 'Child', rootSession: false },
        { id: 'historical', title: 'Local history', rootSession: true, readOnly: true }
      ], nextOffset: 200 };
      await firstScan;
      return offset === 0
        ? { threads: [{ id: 'same', title: 'Shared title', status: { type: 'active', activeFlags: ['waitingOnApproval'] } }], nextOffset: 200 }
        : { threads: [{ id: 'dsh-active', title: 'Local DSH task', active: true }], nextOffset: null };
    },
    async activeCodex() { return { activeSessions: [{ id: 'same', title: 'Shared title' }] }; },
    peerScope: () => scope,
    async peers() { return [{ deviceId: 'peer', name: 'Peer PC', online: !offline }]; },
    async peerRead(device, path) {
      assert.equal(device, 'peer');
      if (path.includes('/read?')) {
        assert.match(path, /threadId=same/);
        return { thread: { id: wrongHistory ? 'other' : 'same', title: 'Shared title' }, history: { source: 'peer' } };
      }
      return { ready: true, sources: [{ instanceId: 'other-desktop', agentId: 'local:dsh', provider: 'dsh', label: 'DSH',
        computer: 'Peer PC', state: 'ready', complete: true, activityComplete: true, observedAt: 20,
        threads: [{ id: 'same', title: 'Shared title', state: 'running' }] }] };
    },
    async read(_target, id, history) {
      if (history) return { history: { source: 'local' } };
      return { thread: { id, title: 'Exact older task', state: 'idle' } };
    },
    authorize: request => request.headers['test-unauthorized'] !== 'yes',
    peerRequest: request => request.headers['test-peer'] === 'yes'
  }, { now: () => clock, interval: 1_000 });
  const operations = createAgentThreadDirectoryOperations(directory);
  const [list, read, localSnapshot] = operations;
  const registry = new ManagerPluginRouteRegistry();
  const registration = registry.registerOperations('thread-directory-test', operations);
  const server = createServer((request, response) => {
    if (!registry.handle(request, new URL(request.url!, 'http://fixture'), response)) response.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await registration.dispose();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  type Listed = { id: string; sourceId: string; provider: string; state: string; deviceId?: string };
  const invoke = async (op: typeof list, query: string, peer = false) => {
    const response = await fetch(base + op.contract.pathTemplate + query, { headers: peer ? { 'test-peer': 'yes' } : {} });
    const body = await response.json() as { data?: { ready: boolean; threads?: Listed[]; thread?: Listed; history?: unknown } };
    return { status: response.status, body };
  };
  const dispose = directory.start();
  t.after(async () => { release(); await dispose(); });

  const cold = await invoke(list!, '?state=running');
  assert.equal(cold.body.data?.ready, false);
  assert.ok(cold.body.data?.threads?.some(row => row.deviceId === 'peer'));
  assert.ok(cold.body.data?.threads?.some(row => row.provider === 'codex'), 'a slow local source does not hold back another one');
  const reads = pages;
  const overview = await (await fetch(base + list!.contract.pathTemplate + '?view=overview&scope=local&limit=1')).json() as {
    data: {sources: {provider:string;items?: {id:string;readOnly?:boolean}[];hasMore?:boolean}[]}
  };
  const first = overview.data.sources.find(source => source.provider === 'codex');
  assert.equal(first?.items?.[0]?.id, 'historical');
  assert.equal(first?.items?.[0]?.readOnly, true);
  assert.equal(first?.hasMore, true);
  assert.equal(overview.data.sources.find(source => source.provider === 'dsh')?.items, undefined);
  assert.equal(pages, reads);
  release();
  for (let attempt = 0; !directory.snapshot().ready && attempt < 50; attempt++) await setTimeout(2);
  const result = await invoke(list!, '?state=running');
  const threads = result.body.data?.threads ?? [];
  assert.equal(threads.length, 3);
  assert.equal(threads.filter(row => row.id === 'same').length, 2);
  assert.equal(new Set(threads.map(row => row.sourceId)).size, 3);
  assert.equal((await invoke(list!, '?state=running', true)).body.data?.threads?.length, 2);

  const localCodex = threads.find(row => row.provider === 'codex');
  assert.ok(localCodex);
  assert.equal((await invoke(read!, '?sourceId=' + localCodex.sourceId + '&threadId=same')).body.data?.thread?.state, 'running');
  assert.equal((await invoke(read!, '?sourceId=' + localCodex.sourceId + '&threadId=older')).status, 404);
  assert.deepEqual((await invoke(read!, '?sourceId=' + localCodex.sourceId + '&threadId=same&historyLimit=1')).body.data?.history, { source: 'local' });
  assert.equal((await invoke(list!, '?state=waiting')).body.data?.threads?.[0]?.provider, 'dsh');
  const remote = threads.find(row => row.deviceId === 'peer');
  assert.ok(remote);
  const remoteRead = '?sourceId=' + remote.sourceId + '&threadId=same';
  assert.equal((await invoke(read!, remoteRead, true)).status, 404);
  assert.deepEqual((await invoke(read!, remoteRead + '&historyLimit=10')).body.data?.history, { source: 'peer' });
  wrongHistory = true;
  assert.equal((await invoke(read!, remoteRead + '&historyLimit=10')).status, 503);
  wrongHistory = false;
  assert.equal((await invoke(localSnapshot!, '')).status, 403);
  assert.equal((await invoke(localSnapshot!, '', true)).status, 200);
  assert.equal((await fetch(base + list!.contract.pathTemplate, { headers: { 'test-unauthorized': 'yes' } })).status, 403);

  const pageCount = pages;
  const socket = new Socket();
  t.after(() => socket.destroy());
  const [lane] = list!.searchLanes!({ request: new IncomingMessage(socket), roles: [] });
  const search = await lane!.read({ query: { q: 'Shared' } } as Parameters<typeof lane.read>[0]);
  assert.equal(search.items.filter(item => item.origin.sessionId === 'same').length, 3);
  assert.equal(pages, pageCount, 'search and detail use the cache');

  offline = true;
  for (let attempt = 0; directory.snapshot().sources.find(row => row.deviceId === 'peer')?.state !== 'offline' && attempt < 400; attempt++) await setTimeout(4);
  assert.equal((await invoke(read!, remoteRead)).body.data?.thread?.state, 'running');
  assert.equal((await invoke(list!, '?state=running')).body.data?.threads?.length, 3);
  scope = 'account-two';
  assert.equal((await invoke(read!, remoteRead)).status, 404);
  clock += 70_000;
  assert.ok(directory.snapshot(true).sources.every(source =>
    source.state === 'stale' && source.threads.some(row => row.state === 'running')));
});

test('Codex activity refreshes independently and one failed owner read cannot discard the other', async t => {
  const target = { instanceId: 'host', agentId: 'local:codex', provider: 'codex', computer: 'PC',
    label: 'Codex', online: true, supported: true, local: true };
  let release!: () => void;
  const busy = new Promise<void>(resolve => { release = resolve; });
  let count = 0, activityReads = 0;
  const directory = createAgentThreadDirectory({
    targets: () => [target, { ...target, agentId: 'local:dsh', provider: 'dsh' }],
    async list(source) {
      if (source.provider === 'dsh') await busy;
      else if (++count === 1) throw new Error('index unavailable');
      return { threads: [{ id: 'root', title: 'Root', rootSession: true }] };
    },
    async activeCodex() {
      if (++activityReads > 1) throw new Error('activity unavailable');
      return { activeSessions: [{ id: 'active', title: 'Active' }] };
    },
    peerScope: () => '', peers: async () => [], peerRead: async () => ({}),
    read: async () => ({}), authorize: () => true, peerRequest: () => false
  }, { interval: 30 });
  const dispose = directory.start();
  t.after(async () => { release(); await dispose(); });
  const codex = () => directory.snapshot().sources.find(source => source.provider === 'codex');
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(codex()?.threads[0]?.state, 'running');
  assert.equal(codex()?.complete, false);
  assert.equal(codex()?.activityComplete, true);
  for (let n = 0; n < 50 && count < 2; n++) await setTimeout(5);
  assert.equal(directory.snapshot().ready, false);
  assert.equal(codex()?.threads[0]?.id, 'root');
  assert.equal(codex()?.activityComplete, false);
  assert.equal(codex()?.threads[0]?.state, undefined);
});

test('only verified Codex idle observations end turns, without another owner read', async t => {
  let reads = 0;
  const directory = createAgentThreadDirectory({
    targets: () => [{ instanceId: 'local', agentId: 'codex', provider: 'codex', computer: 'PC',
      label: 'Codex', online: true, supported: true, local: true }],
    list: async () => ({ threads: [{ id: 'finished' }, { id: 'unknown' }, { id: 'live' }] }),
    activeCodex: async () => ({ activeSessions: [{ id: 'live', title: 'Live' }], idleSessionIds: ['finished'] }),
    peerScope: () => '', peers: async () => [], peerRead: async () => ({}),
    read: async () => { reads++; return {}; }, authorize: () => true, peerRequest: () => false
  });
  const dispose = directory.start();
  t.after(dispose);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(directory.snapshot().sources[0].threads.map(row => row.state), ['idle', undefined, 'running']);
  assert.equal(reads, 0);
});

test('activity is applied by exact ID without waiting for source IO or converting disconnects into completion', async t => {
  const hub = new ManagerEventHub();
  const node = { instanceId: 'host', agentId: 'local:codex', provider: 'codex', computer: 'PC',
    label: 'Codex', online: true, supported: true, local: true };
  let reads = 0, changed = 0, clock = 1;
  const directory = createAgentThreadDirectory({
    events: () => {
      const stream = hub.open()!;
      return { frames: stream.frames as AsyncIterable<{ event?: string; data?: unknown }>, cancel: () => stream.cancel(undefined) };
    },
    changed: () => { changed++; },
    targets: () => [node], list: async () => { reads++; return { threads: [{ id: 'one', title: 'Title', rootSession: true }] }; },
    activeCodex: async () => ({ activeSessions: [] }),
    peerScope: () => '', peers: async () => [], peerRead: async () => ({}),
    read: async () => { throw new Error('unexpected cache miss'); }, authorize: () => true, peerRequest: () => false
  }, { now: () => clock });
  const dispose = directory.start();
  t.after(dispose);
  const event = async (threadId: string | null, active: boolean) => {
    hub.publish('codex_session_activity', { threadId, active });
    await new Promise<void>(resolve => setImmediate(resolve));
  };
  await new Promise<void>(resolve => setImmediate(resolve));
  const state = () => directory.snapshot().sources[0].threads[0].state;
  assert.equal(state(), undefined);
  await event('one', true);
  clock += 70_000;
  assert.equal(state(), 'running');
  await event(null, false);
  assert.equal(state(), 'running');
  const started = performance.now();
  for (let n = 0; n < 100; n++) {
    const data = directory.cachedRequest({ action: 'list', agentAdapter: 'codex', agentTargetId: 'local:codex' }, { allowedWorkspaces: [], defaultWorkspace: '' })?.data;
    assert.equal((data?.threads as {active?: boolean}[])[0].active, true);
  }
  assert.ok(performance.now() - started < 500);
  await event('one', false);
  assert.equal(state(), 'idle');
  assert.equal(reads, 1);
  await setTimeout(70);
  assert.ok(changed);
});

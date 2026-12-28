import { desktopPetWorkSessionKey } from '../../../../shared/desktopPetWorkIdentity.js';
import { ManagerEventHub } from '../../../../manager/managerEvents.js';
import assert from 'node:assert/strict';
import { createServer, IncomingMessage } from 'node:http';
import { once } from 'node:events';
import { Socket, type AddressInfo } from 'node:net';
import { setTimeout } from 'node:timers/promises';
import test from 'node:test';
import { ManagerPluginRouteRegistry } from '../../../../manager/managerPluginRouteRegistry.js';
import { providerInventory, createAgentThreadDirectory, createAgentThreadDirectoryOperations } from './agentThreadDirectory.js';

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

test('settled directory reads detach from later deadlines and shutdown, including failed owners', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settled: AbortSignal[] = [];
  const directory = createAgentThreadDirectory({
    targets: () => ['codex', 'claudeCode', 'codebuddy'].map(provider => ({ instanceId: 'host', agentId: provider,
      provider, computer: 'PC', label: provider, online: true, supported: true, local: true })),
    async list(target, _offset, signal) {
      // Some native readers only check the signal without installing an abort listener.
      signal.throwIfAborted();
      settled.push(signal);
      if (target.provider === 'codebuddy') throw new Error('index unavailable');
      return { threads: [] };
    },
    async activeCodex(signal) { settled.push(signal); return { activeSessions: [] }; },
    peerScope: () => 'scope',
    async peers(signal) { settled.push(signal); return [{ deviceId: 'peer', name: 'Peer', online: true }]; },
    async peerRead(_device, _path, signal) { settled.push(signal); return { ready: true, sources: [] }; },
    read: async () => ({}), authorize: () => true, peerRequest: () => false
  }, { interval: 15_000 });
  const close = directory.start();
  for (let round = 0; round < 12; round++) {
    if (round) t.mock.timers.tick(15_000);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  await close();
  t.mock.timers.tick(90_000);
  assert.equal(settled.length, 12 * 6);
  assert.equal(settled.filter(signal => signal.aborted).length, 0);
  const sources = directory.snapshot().sources;
  assert.equal(sources.find(row => row.provider === 'claudeCode')?.state, 'ready');
  assert.equal(sources.find(row => row.provider === 'codebuddy')?.state, 'unavailable');
});

test('directory deadlines are independent and shutdown cancels only outstanding reads', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const waits = new Map<string, AbortSignal>();
  async function pending(name: string, signal: AbortSignal): Promise<never> {
    waits.set(name, signal);
    await once(signal, 'abort');
    throw signal.reason;
  }
  const directory = createAgentThreadDirectory({
    targets: () => ['codex', 'claudeCode', 'minimaxCode'].map(provider => ({ instanceId: 'host', agentId: provider,
      provider, computer: 'PC', label: provider, online: true, supported: true, local: true })),
    async list(target, _offset, signal) {
      if (target.provider === 'codex') return { threads: [{ id: 'kept', title: 'Kept' }] };
      return pending(target.provider, signal);
    },
    activeCodex: signal => pending('activity', signal),
    peerScope: () => 'scope', peers: async () => [{ deviceId: 'peer', name: 'Peer', online: true }],
    peerRead: (_device, _path, signal) => pending('peer', signal),
    read: async () => ({}), authorize: () => true, peerRequest: () => false
  }, { interval: 90_000 });
  const close = directory.start();
  t.after(close);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(waits.size, 4);
  for (const [name, elapsed] of [['peer', 6_000], ['claudeCode', 2_000], ['activity', 22_000]] as const) {
    t.mock.timers.tick(elapsed - 1);
    assert.equal(waits.get(name)?.aborted, false);
    t.mock.timers.tick(1);
    assert.equal(waits.get(name)?.reason?.name, 'TimeoutError');
  }
  await new Promise<void>(resolve => setImmediate(resolve));
  const codex = directory.snapshot().sources.find(row => row.provider === 'codex');
  assert.equal(codex?.threads[0]?.id, 'kept');
  assert.equal(codex?.activityComplete, false);
  assert.equal(waits.get('minimaxCode')?.aborted, false);
  await close();
  assert.equal(waits.get('minimaxCode')?.reason?.name, 'AbortError');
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

test('local native catalogs do not require managed tasks or alter remote and unsupported providers', async () => {
  const providers = ['claudeCode', 'codebuddy', 'iflow', 'opencode', 'antigravityCli', 'aider', 'marvis'];
  const nodes = providers.map(provider => ({ provider, agentId: 'local:' + provider, instanceId: 'host',
    computer: 'PC', label: provider, supported: false, online: true, local: true }));
  const calls: string[] = [];
  const inventory = providerInventory({
    targets: () => [...nodes, { ...nodes[0], local: false }],
    list: async () => ({ threads: ['remote'] })
  }, () => ({ allowedWorkspaces: ['scope'], invokeAgentOperation: async <T>(provider: string, op: string, input: unknown) => {
    assert.deepEqual((input as {allowedWorkspaces: string[]}).allowedWorkspaces, ['scope']);
    calls.push(provider + '/' + op);
    return (op === 'directory.list' ? { threads: [provider] } : [provider]) as T;
  }}));
  const targets = inventory.targets();
  assert.deepEqual(targets.filter(t => t.supported).map(t => t.provider), providers.slice(0, 5));
  for (const target of targets.filter(t => t.supported))
    assert.deepEqual((await inventory.list(target, 0, new AbortController().signal)).threads, [target.provider]);
  assert.deepEqual(calls, ['claudeCode/directory.list', 'codebuddy/directory.list', 'iflow/threads.list',
    'opencode/threads.list', 'antigravityCli/threads.list']);
  assert.deepEqual((await inventory.list(targets[7], 0, new AbortController().signal)).threads, ['remote']);
});

test('native execution states and local hooks update cached lists without scanning or crossing owners', async t => {
  const hub = new ManagerEventHub();
  let reads = 0, changes = 0;
  const node = { instanceId: 'host', agentId: 'local:claudeCode', provider: 'claudeCode', computer: 'PC',
    label: 'local', online: true, supported: true, local: true };
  const directory = createAgentThreadDirectory({
    events: () => {
      const stream = hub.open()!;
      return { frames: stream.frames as AsyncIterable<{ event?: string; data?: unknown }>, cancel: () => stream.cancel(undefined) };
    },
    targets: () => [node, { ...node, local: false, instanceId: 'other' }, { ...node, agentId: 'local:iflow', provider: 'iflow' }],
    list: async () => {
      reads++;
      return { threads: ['active', 'running', 'completed', 'CASCADE_RUN_STATUS_IDLE', 'awaiting_user_input', 'inactive']
        .map((status, i) => ({ id: String(i), title: 'Title', status })) };
    },
    activeCodex: async () => ({ activeSessions: [] }), changed: () => { changes++; },
    peerScope: () => '', peers: async () => [], peerRead: async () => ({}),
    read: async () => ({}), authorize: () => true, peerRequest: () => false
  });
  t.after(directory.start());
  await setTimeout(70);
  const source = () => directory.snapshot().sources.find(row => row.host && row.provider === node.provider)!;
  assert.deepEqual(source().threads.map(row => row.state), [undefined, 'running', 'idle', 'idle', 'waiting', undefined]);
  const send = async (turnKey: string, state: string, start = false) => {
    hub.publish('agent_session_activity', { provider: node.provider, sessionKey: desktopPetWorkSessionKey({ sessionId: '0' }),
      turnKey, state, start });
    await new Promise<void>(resolve => setImmediate(resolve));
  };
  await send('one', 'running', true);
  assert.deepEqual(directory.snapshot().sources.map(row => row.threads[0].state), ['running', undefined, undefined]);
  await send('two', 'running', true);
  await send('one', 'idle');
  assert.equal(source().threads[0].state, 'running');
  await send('two', 'waiting');
  assert.equal(source().threads[0].state, 'waiting');
  await send('two', 'idle');
  assert.equal(source().threads[0].state, 'idle');
  await setTimeout(80);
  assert.ok(changes >= 2);
  assert.equal(reads, 3);
});

test('MiniMax index events update the shared list and notify the UI without scanning another provider', async t => {
  const hub = new ManagerEventHub();
  let other = 0, notifications = 0, status = 'idle';
  const node = { instanceId: 'host', agentId: 'local:minimaxCode', provider: 'minimaxCode', computer: 'PC',
    label: 'MiniMax Code', online: true, supported: true, local: true };
  const owner = createAgentThreadDirectory({
    events: () => {
      const stream = hub.open()!;
      return { frames: stream.frames as AsyncIterable<{ event?: string; data?: unknown }>, cancel: () => stream.cancel(undefined) };
    },
    targets: () => [node, { ...node, local: false, instanceId: 'peer' }],
    list: async target => {
      if (!target.local) other++;
      return { threads: [{ id: 'main', title: 'Test', status }] };
    },
    activeCodex: async () => ({ activeSessions: [] }), changed: () => { notifications++; },
    peerScope: () => '', peers: async () => [], peerRead: async () => ({}),
    read: async () => ({}), authorize: () => true, peerRequest: () => false
  });
  t.after(owner.start());
  await setTimeout(80);
  for (status of ['running', 'unknown', 'waiting', 'idle']) {
    hub.publish('minimax_session_index_changed', {});
    await setTimeout(80);
    const result = owner.cachedRequest({ action: 'list', agentAdapter: node.provider },
      { allowedWorkspaces: [], defaultWorkspace: '' });
    assert.equal((result?.data.threads as {state: string}[])[0].state, status === 'unknown' ? 'running' : status);
    assert.equal(owner.snapshot().sources[1].threads[0].state, 'idle');
  }
  assert.equal(other, 1);
  assert.ok(notifications >= 4);
});

test('an overrun leaves time for peer requests and merges catalog events without a catch-up scan', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const hub = new ManagerEventHub();
  const drain = () => new Promise<void>(resolve => setImmediate(resolve));
  const target = { instanceId: 'pc', agentId: 'local:codebuddy', provider: 'codebuddy',
    computer: 'PC', label: 'Local', online: true, supported: true, local: true };
  let clock = 0, scans = 0, desktop = 0;
  let finish!: () => void;
  const held = new Promise<void>(resolve => { finish = resolve; });
  const directory = createAgentThreadDirectory({
    events: () => {
      const stream = hub.open()!;
      return { frames: stream.frames as AsyncIterable<{ event?: string; data?: unknown }>, cancel: () => stream.cancel(undefined) };
    },
    targets: () => [target, { ...target, agentId: 'local:codex', provider: 'codex' }],
    async list(source) {
      if (source.provider === 'codex') { desktop++; return { threads: [{ id: 'live', title: 'Live' }] }; }
      scans++;
      if (scans === 1) await held;
      return { threads: [{ id: 'one', title: 'First' }] };
    },
    activeCodex: async () => ({ activeSessions: [] }),
    peerScope: () => '', peers: async () => [], peerRead: async () => ({}),
    read: async () => ({}), authorize: () => true, peerRequest: () => false
  }, { now: () => clock });
  const close = directory.start();
  t.after(close);
  await drain();
  assert.equal(scans, 1);
  hub.publish('plugin_catalog_changed', {});
  hub.publish('route_catalog_startup_changed', {});
  await drain();
  clock = 17_000;
  finish();
  await drain();
  assert.equal(directory.snapshot(true).ready, true);
  assert.equal(directory.snapshot(true).sources.find(row => row.provider === target.provider)?.threads[0]?.id, 'one');
  t.mock.timers.tick(60);
  await drain();
  assert.equal(scans, 1);
  const before = desktop;
  hub.publish('codex_session_activity', { threadId: 'live', active: true });
  hub.publish('plugin_catalog_changed', {});
  await drain();
  assert.equal(directory.snapshot(true).sources.find(row => row.provider === 'codex')?.threads[0]?.state, 'running');
  assert.ok(desktop > before);
  assert.equal(scans, 1);
  t.mock.timers.tick(14_939);
  await drain();
  assert.equal(scans, 1);
  t.mock.timers.tick(1);
  await drain();
  assert.equal(scans, 2);
  hub.publish('route_catalog_startup_changed', {});
  await drain();
  assert.equal(scans, 3);
});

test('slow inventory without events waits after completion and releases its deferred work on close', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const drain = () => new Promise<void>(resolve => setImmediate(resolve));
  let scans = 0, clock = 0;
  const owner = createAgentThreadDirectory({
    targets: () => [{ instanceId: 'pc', agentId: 'local:codebuddy', provider: 'codebuddy', computer: 'PC',
      label: 'Local', online: true, supported: true, local: true }],
    async list() { scans++; clock += 15_000; return { threads: [] }; },
    activeCodex: async () => ({ activeSessions: [] }),
    peerScope: () => '', peers: async () => [], peerRead: async () => ({}),
    read: async () => ({}), authorize: () => true, peerRequest: () => false
  }, { now: () => clock });
  const close = owner.start();
  await drain();
  t.mock.timers.tick(14_999);
  await drain();
  assert.equal(scans, 1);
  t.mock.timers.tick(1);
  await drain();
  assert.equal(scans, 2);
  await close();
  t.mock.timers.tick(60_000);
  await drain();
  assert.equal(scans, 2);
});

test('directory notifications follow visible row changes without serializing the entire list', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let notifications = 0;
  const target = { instanceId: 'pc', agentId: 'local:codebuddy', provider: 'codebuddy',
    computer: 'PC', label: 'Local', local: true, online: true, supported: true };
  const rows: Array<Record<string, unknown>> = Array.from({ length: 800 }, (_, id) => ({
    id: String(id), title: 'Session ' + id, state: 'idle', cwd: 'work', updatedAt: '2026-01-05T00:00:00Z'
  }));
  const owner = createAgentThreadDirectory({
    targets: () => [target], list: async () => ({ threads: rows }),
    activeCodex: async () => ({ activeSessions: [] }),
    peerScope: () => '', peers: async () => [], peerRead: async () => ({}),
    read: async () => ({}), authorize: () => true, peerRequest: () => false,
    changed: () => { notifications++; }
  }, { interval: 200 });
  const drain = async (ms: number) => {
    t.mock.timers.tick(ms);
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(40);
  };
  t.after(owner.start());
  await drain(0);
  assert.equal(notifications, 1);
  const stringify = JSON.stringify;
  let serialized = false;
  const trap = t.mock.method(JSON, 'stringify', (...args: Parameters<typeof stringify>) => {
    if (Array.isArray(args[0]) && args[0].length === rows.length) serialized = true;
    return stringify(...args);
  });
  try { await drain(160); } finally { trap.mock.restore(); }
  assert.equal(serialized, false);
  assert.equal(notifications, 1);
  for (const change of [{ title: 'Renamed' }, { updatedAt: '2026-01-06T00:00:00Z' },
    { state: 'waiting' }, { cwd: 'new' }, { rootSession: true }, { readOnly: true }, { id: 'replaced' }]) {
    const before: number = notifications;
    Object.assign(rows.at(-1)!, change);
    await drain(160);
    assert.equal(notifications, before + 1);
  }
  const before: number = notifications;
  rows.reverse();
  await drain(160);
  assert.equal(notifications, before + 1);
  rows.pop();
  await drain(160);
  assert.equal(notifications, before + 2);
});

test('peer replacement updates the source link even when the display and sessions did not change', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let notifications = 0;
  const row = {
    instanceId: 'original', agentId: 'local:example', provider: 'example', computer: 'Server', label: 'Assistant',
    state: 'ready', observedAt: 0, complete: true, activityComplete: true, host: false,
    threads: [{ id: 'session', title: 'Test' }]
  };
  const directory = createAgentThreadDirectory({
    targets: () => [], list: async () => ({ threads: [] }), activeCodex: async () => ({ activeSessions: [] }),
    peerScope: () => 'scope', peers: async () => [{ deviceId: 'one', name: 'Server', online: true }],
    peerRead: async () => ({ ready: true, sources: [{ ...row }] }),
    read: async () => ({}), authorize: () => true, peerRequest: () => false,
    changed: () => { notifications++; }
  }, { interval: 200 });
  t.after(directory.start());
  const poll = async (delay = 160) => {
    t.mock.timers.tick(delay);
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(40);
  };
  await poll(0);
  assert.equal(notifications, 1);
  const old = directory.snapshot().sources[0].sourceId;
  await poll();
  assert.equal(notifications, 1);
  row.instanceId = 'replacement';
  await poll();
  assert.notEqual(directory.snapshot().sources[0].sourceId, old);
  assert.equal(notifications, 2);
  for (const change of [{ agentId: 'local:other' }, { provider: 'other' }, { host: true }]) {
    const count: number = notifications;
    Object.assign(row, change);
    await poll();
    assert.equal(notifications, count + 1);
  }
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentEndForBinding, agentEndSelectionKey, readAgentEndDirectory } from '../src/agentAdapters/agentEndDirectory';
import { peerManagerPath } from '../src/peerManagerTarget';

const computer = (fields: Record<string, unknown>) => ({ kind: 'host', connected: true, status: 'online', ...fields });
const agent = (agentId: string, provider: string, enabled = true) => ({ agentId, provider, name: agentId, enabled });
const adapter = (type: string, agentThreads: boolean) => ({ type, label: type.toUpperCase(), capabilities: { managedTasks: { agentThreads } } });
const catalog = (adapters: unknown[]) => ({ code: 0, data: { adapters } });
const setup = (...types: string[]) => ({ code: 0, data: { presenceVersion: 1, agents: Object.fromEntries(types.map(type => [type, { installed: true }])) } });
const unavailable = { code: -1, message: 'fixture unavailable' };
function fixture(routes: Record<string, unknown>) {
  return (async input => {
    const result = routes[String(input)];
    assert.ok(result, `unexpected directory request: ${String(input)}`);
    return Response.json(result);
  }) as typeof fetch;
}

test('live node evidence must match a configured ID and provider within the same report, not a host or another node', async () => {
  const agents = [agent('first', 'codex-desktop'), agent('second', 'codex-desktop'), agent('unproven', 'dsh'),
    agent('disabled', 'codex-desktop', false), { ...agent('route', 'codex-desktop'), routeId: 'route' }];
  const verified = ['first', 'second', 'unproven', 'disabled', 'route'].map(agentId => ({ agentId, provider: 'codex-desktop' }));
  const node = computer({ kind: 'node', instanceId: 'runner', agents, agentPresence: { version: 1, verified } });
  const old = { ...node, instanceId: 'legacy', agentPresence: undefined };
  const changed = { ...node, instanceId: 'changed' };
  const data = await readAgentEndDirectory(fixture({
    '/api/lan-agent/instances': { code: 0, instances: [node, changed] },
    '/api/computers': { code: 0, data: { computers: [node, old, { ...node, ownerDeviceId: 'peer', connected: false },
      { ...changed, agents: [agent('first', 'dsh')] }] } },
    '/api/device-agents': { code: 0, data: { ownerInstanceId: 'local', agents: [] } },
    '/api/agent-adapters/catalog': catalog([adapter('dsh', true)]), '/api/agent-adapters/setup': setup('dsh')
  }), {});
  assert.deepEqual(data.instances.map(machine => machine.agents.map(a => agentEndSelectionKey(machine, a))),
    [['remote:runner:first', 'remote:runner:second'], [], [], []]);
  assert.equal(agentEndForBinding(data.instances[0], { instanceId: 'runner', agentId: 'second' }, 'codex')?.agentId, 'second');
});

test('same node ID under different peer owners cannot lend its proof to cached or disabled copies', async () => {
  const endpoint = agent('worker-a', 'codex-desktop');
  const node = computer({ kind: 'node', instanceId: 'runner', agents: [endpoint], enabled: true,
    agentPresence: { version: 1, verified: [{ agentId: endpoint.agentId, provider: endpoint.provider }] } });
  const computers = [
    { ...node, ownerDeviceId: 'live' },
    { ...node, ownerDeviceId: 'unverified', agentPresence: undefined },
    { ...node, ownerDeviceId: 'cached', status: 'unknown' },
    { ...node, ownerDeviceId: 'offline', connected: false, status: 'offline' },
    { ...node, ownerDeviceId: 'disabled', enabled: false }
  ];
  const request = fixture({
    '/api/computers': { code: 0, data: { computers } }, '/api/lan-agent/instances': { code: 0, instances: [] },
    '/api/agent-adapters/catalog': catalog([]), '/api/agent-adapters/setup': setup()
  });
  const calls: string[] = [];
  const result = await readAgentEndDirectory((url, init) => { calls.push(String(url)); return request(url, init); }, {});
  assert.equal(result.instances.length, computers.length);
  assert.deepEqual(result.instances.flatMap(machine => machine.agents.filter(item => item.bindable)
    .map(item => agentEndSelectionKey(machine, item))), ['peer:live:runner:worker-a']);
  const binding = { instanceId: 'runner', ownerDeviceId: 'cached', agentId: 'worker-a' };
  assert.ok(result.instances.every(machine => !agentEndForBinding(machine, binding, 'codex')));
  assert.equal(calls.some(path => path.includes('/peer/http/')), false);
});

test('lists exact node identities and offline computers without duplicating role bindings as host Agent ends', async () => {
  const local = computer({ local: true, instanceId: 'host-local', name: 'Local PC' });
  const peer = computer({ ownerDeviceId: 'peer', instanceId: 'host-peer', agents: [
    { ...agent('role-one:codex', 'codex-desktop'), routeId: 'role-one' },
    { ...agent('role-two:codex', 'codex-desktop'), routeId: 'role-two' },
    { ...agent('unverified:codex', 'codex-desktop'), routeId: 'different-role' }
  ] });
  const node = computer({ kind: 'node', ownerDeviceId: 'peer', instanceId: 'node', connected: false, status: 'offline', agents: [agent('worker', 'codex-desktop')] });
  const empty = computer({ ownerDeviceId: 'offline-host', instanceId: '', connected: false, status: 'offline' });
  const data = await readAgentEndDirectory(fixture({
    '/api/computers': { code: 0, data: { computers: [local, peer, node, empty] } },
    '/api/lan-agent/instances': { code: 0, instances: [{ ...local, agents: [agent('role-one:dsh', 'dsh')] }] },
    '/api/device-agents': { code: 0, data: { ownerInstanceId: 'host-local', agents: [agent('device-one', 'deviceAgent')] } },
    '/api/agent-adapters/catalog': catalog([adapter('codex', true), adapter('dsh', true), adapter('deviceAgent', false), adapter('amp', true)]),
    '/api/agent-adapters/setup': setup('codex', 'dsh', 'orphan'),
    [peerManagerPath('peer', '/api/agent-adapters/setup')]: setup('codex', 'minimaxCode'),
    [peerManagerPath('peer', '/api/agent-adapters/catalog')]: catalog([adapter('codex', true), adapter('minimaxCode', false)])
  }), {});
  assert.deepEqual(data.diagnostics, []);
  const host = data.instances[1];
  const historical = Object.freeze({ ownerDeviceId: 'peer', instanceId: 'host-peer', agentId: 'role-two:codex', sessionId: 'existing-session', workspace: '/unchanged' });
  const resolved = agentEndForBinding(host, historical, 'codex');
  assert.ok(resolved);
  assert.equal(agentEndSelectionKey(host, resolved), 'peer:peer:host-peer:local%3Acodex');
  assert.equal(historical.agentId, 'role-two:codex');
  assert.equal(historical.sessionId, 'existing-session');
  assert.equal(historical.workspace, '/unchanged');
  assert.equal(agentEndForBinding(host, { ...historical, agentId: 'unverified:codex' }, 'codex'), undefined);
  assert.equal(agentEndForBinding(host, { ...historical, ownerDeviceId: 'other-peer' }, 'codex'), undefined);
  assert.equal(agentEndForBinding(data.instances[2], { ...historical, instanceId: 'node' }, 'codex'), undefined);
  assert.equal(agentEndForBinding(host, historical, 'dsh'), undefined);
  assert.deepEqual(data.instances.map(machine => [machine.status, machine.agents.map(row => [agentEndSelectionKey(machine, row), row.bindable])]), [
    ['online', [['local:codex', true], ['local:dsh', true]]],
    ['online', [['peer:peer:host-peer:local%3Acodex', true], ['peer:peer:host-peer:local%3AminimaxCode', false]]],
    ['offline', []],
    ['offline', []]
  ]);
});

test('intersects published plugins with positive installation on the exact PC, including every progressive snapshot', async () => {
  const local = computer({ local: true, instanceId: 'host', agents: [{ ...agent('old:amp', 'amp'), routeId: 'old' }] });
  const peer = computer({ ownerDeviceId: 'other', instanceId: 'host', agents: [agent('old:codex', 'codex')] });
  const adapters = catalog(['aider', 'amp', 'codex', 'dsh'].map(type => adapter(type, true)));
  const paths: string[] = [];
  const fetchFixture = fixture({
    '/api/computers': { code: 0, data: { computers: [local, peer] } },
    '/api/lan-agent/instances': { code: 0, instances: [local] },
    '/api/device-agents': { code: 0, data: { ownerInstanceId: 'host', agents: [agent('orphan', 'deviceAgent')] } },
    '/api/agent-adapters/catalog': adapters,
    '/api/agent-adapters/setup': { code: 0, data: { presenceVersion: 1, agents: {
      aider: { installed: false, hooks: { state: 'ready' } }, amp: { installed: 'true' }, codex: { installed: true, hooks: { state: 'unsupported' } },
      dsh: { installed: true, hooks: { state: 'failed' } }, orphan: { installed: true }
    } } },
    [peerManagerPath('other', '/api/agent-adapters/catalog')]: adapters,
    [peerManagerPath('other', '/api/agent-adapters/setup')]: setup('amp')
  });
  const data = await readAgentEndDirectory((url, init) => { paths.push(String(url)); return fetchFixture(url, init); }, {}, undefined, snapshot => {
    for (const machine of snapshot.instances) assert.deepEqual(machine.agents.map(a => a.provider), machine.local ? ['codex', 'dsh'] : ['amp']);
  });
  assert.deepEqual(data.instances.map(m => m.agents.map(a => a.provider)), [['codex', 'dsh'], ['amp']]);
  assert.equal(paths.filter(p => p.endsWith('/setup')).length, 2);
  assert.ok(!paths.some(p => p.includes('/scan/')));
});

test('device sessions and stored owner entries never become installation evidence or trigger a session lookup', async () => {
  const device = { ...agent('saved', 'deviceAgent'), loaded: true, sessionId: 'current', ownerInstanceId: 'host' };
  const host = computer({ local: true, instanceId: 'host', agents: [device] });
  const paths: string[] = [];
  const request = fixture({
    '/api/lan-agent/instances': { code: 0, instances: [host] },
    '/api/computers': { code: 0, data: { computers: [host] } },
    '/api/agent-adapters/catalog': catalog([adapter('deviceAgent', true)]),
    '/api/agent-adapters/setup': setup('deviceAgent'),
    '/api/device-agents': { code: 0, data: { ownerInstanceId: 'host', agents: [device] } }
  });
  const result = await readAgentEndDirectory((input, init) => { paths.push(String(input)); return request(input, init); }, {}, undefined,
    snapshot => assert.deepEqual(snapshot.instances[0].agents, []));
  assert.deepEqual(result.instances[0].agents, []);
  assert.equal(paths.includes('/api/device-agents'), false);
});

test('one inaccessible peer or malformed row does not hide other machines or invent bindable hosts', async () => {
  const local = computer({ local: true, instanceId: 'host-local' });
  const peer = computer({ ownerDeviceId: 'peer', instanceId: 'host-peer', agents: [null, {}, agent('role:codex', 'codex-desktop')] });
  const data = await readAgentEndDirectory(fixture({
    '/api/computers': { code: 0, data: { computers: [null, local, peer] } },
    '/api/lan-agent/instances': unavailable,
    '/api/device-agents': unavailable,
    '/api/agent-adapters/catalog': catalog([adapter('dsh', true)]),
    '/api/agent-adapters/setup': setup('dsh'),
    [peerManagerPath('peer', '/api/agent-adapters/setup')]: setup('codex'),
    [peerManagerPath('peer', '/api/agent-adapters/catalog')]: unavailable
  }), {});
  assert.equal(data.instances[0].agents[0].bindable, true);
  assert.deepEqual(data.instances[1].agents, []);
  assert.deepEqual(data.diagnostics.map(row => row.source), ['local-instances', 'peer-adapters']);
});

test('an unknown peer retains the computer, never inferring presence from old bindings', async () => {
  const peer = computer({ ownerDeviceId: 'peer', instanceId: 'cached-peer', connected: true, status: 'unknown', agents: [
    { ...agent('old-role:codex', 'codex-desktop'), routeId: 'old-role' }
  ] });
  const paths: string[] = [];
  const fetchFixture = fixture({
    '/api/computers': { code: 0, data: { computers: [peer] } },
    '/api/lan-agent/instances': { code: 0, instances: [] },
    '/api/device-agents': { code: 0, data: { agents: [] } },
    '/api/agent-adapters/setup': setup(),
    '/api/agent-adapters/catalog': catalog([]),
    [peerManagerPath('peer', '/api/agent-adapters/catalog')]: catalog([adapter('codex', true)])
  });
  const directory = await readAgentEndDirectory((input, init) => {
    paths.push(String(input));
    return fetchFixture(input, init);
  }, {});
  assert.equal(directory.instances[0].status, 'unknown');
  assert.equal(directory.instances[0].connected, false);
  assert.equal(paths.some(path => path.includes('/peer/http/')), false);
  const oldBinding = { ownerDeviceId: 'peer', instanceId: 'cached-peer', agentId: 'old-role:codex' };
  assert.equal(agentEndForBinding(directory.instances[0], oldBinding, 'codex'), undefined);
});

test('publishes local Agent ends before the cross-machine directory responds', async () => {
  const local = computer({ local: true, instanceId: 'host-local' });
  const fixtureFetch = fixture({
    '/api/lan-agent/instances': { code: 0, instances: [local] },
    '/api/device-agents': { code: 0, data: { agents: [] } },
    '/api/agent-adapters/setup': setup('codex'),
    '/api/agent-adapters/catalog': catalog([adapter('codex', true)])
  });
  const remote = Promise.withResolvers<Response>();
  const early = Promise.withResolvers<string[]>();
  let finished = false;
  const completed = readAgentEndDirectory((input, init) => String(input) === '/api/computers' ? remote.promise : fixtureFetch(input, init),
    {}, undefined, result => early.resolve(result.instances.flatMap(machine => machine.agents.map(row => agentEndSelectionKey(machine, row)))));
  void completed.then(() => { finished = true; });
  assert.deepEqual(await early.promise, ['local:codex']);
  assert.equal(finished, false);
  remote.resolve(Response.json(unavailable, { status: 503 }));
  const partial = await completed;
  assert.equal(partial.instances[0].agents[0].agentId, 'local:codex');
  assert.equal(partial.diagnostics[0].source, 'peer-directory');
});

test('a ready peer is published before a slow owner without exposing unverified route projections', async () => {
  const local = computer({ local: true, instanceId: 'local' });
  const fast = computer({ ownerDeviceId: 'fast', instanceId: 'fast-host' });
  const slow = computer({ ownerDeviceId: 'slow', instanceId: 'slow-host', agents: [agent('role:codex', 'codex')] });
  const slowResponse = Promise.withResolvers<Response>();
  const fastPublished = Promise.withResolvers<void>();
  const slowUrl = peerManagerPath('slow', '/api/agent-adapters/catalog');
  const request = fixture({
    '/api/computers': { code: 0, data: { computers: [local, slow, fast] } },
    '/api/lan-agent/instances': { code: 0, instances: [local] },
    '/api/device-agents': { code: 0, data: { agents: [] } },
    '/api/agent-adapters/setup': setup(),
    '/api/agent-adapters/catalog': catalog([]),
    [peerManagerPath('fast', '/api/agent-adapters/setup')]: setup('dsh'),
    [peerManagerPath('slow', '/api/agent-adapters/setup')]: setup('codex'),
    [peerManagerPath('fast', '/api/agent-adapters/catalog')]: catalog([adapter('dsh', true)])
  });
  let finished = false;
  const snapshots: string[][] = [];
  const result = readAgentEndDirectory((url, init) => String(url) === slowUrl ? slowResponse.promise : request(url, init), {}, undefined, data => {
    const ids = data.instances.map(row => row.instanceId);
    snapshots.push(ids);
    if (ids.includes('fast-host')) fastPublished.resolve();
  });
  void result.then(() => { finished = true; });
  await fastPublished.promise;
  assert.equal(finished, false);
  assert.ok(snapshots.every(ids => !ids.includes('slow-host')));
  slowResponse.resolve(Response.json(unavailable, { status: 502 }));
  const final = await result;
  assert.equal(final.instances.find(row => row.instanceId === 'fast-host')?.agents[0].bindable, true);
  assert.deepEqual(final.instances.find(row => row.instanceId === 'slow-host')?.agents, []);
  assert.equal(final.diagnostics.at(-1)?.ownerDeviceId, 'slow');
});

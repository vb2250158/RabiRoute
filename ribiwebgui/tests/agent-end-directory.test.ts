import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentEndForBinding, agentEndSelectionKey, readAgentEndDirectory } from '../src/agentAdapters/agentEndDirectory';
import { peerManagerPath } from '../src/peerManagerTarget';

const computer = (fields: Record<string, unknown>) => ({ kind: 'host', connected: true, status: 'online', ...fields });
const agent = (agentId: string, provider: string, enabled = true) => ({ agentId, provider, name: agentId, enabled });
const adapter = (type: string, agentThreads: boolean) => ({ type, label: type.toUpperCase(), capabilities: { managedTasks: { agentThreads } } });
const catalog = (adapters: unknown[]) => ({ code: 0, data: { adapters } });
const unavailable = { code: -1, message: 'fixture unavailable' };
function fixture(routes: Record<string, unknown>) {
  return (async input => {
    const result = routes[String(input)];
    assert.ok(result, `unexpected directory request: ${String(input)}`);
    return Response.json(result);
  }) as typeof fetch;
}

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
    '/api/agent-adapters/catalog': catalog([adapter('codex', true), adapter('dsh', true)]),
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
    ['online', [['local:dsh', true], ['local:codex', true], ['remote:host-local:device-one', true]]],
    ['online', [['peer:peer:host-peer:local%3Acodex', true], ['peer:peer:host-peer:local%3AminimaxCode', false]]],
    ['offline', [['peer:peer:node:worker', true]]],
    ['offline', []]
  ]);
});

test('one inaccessible peer or malformed row does not hide other machines or invent bindable hosts', async () => {
  const local = computer({ local: true, instanceId: 'host-local' });
  const peer = computer({ ownerDeviceId: 'peer', instanceId: 'host-peer', agents: [null, {}, agent('role:codex', 'codex-desktop')] });
  const data = await readAgentEndDirectory(fixture({
    '/api/computers': { code: 0, data: { computers: [null, local, peer] } },
    '/api/lan-agent/instances': unavailable,
    '/api/device-agents': unavailable,
    '/api/agent-adapters/catalog': catalog([adapter('dsh', true)]),
    [peerManagerPath('peer', '/api/agent-adapters/catalog')]: unavailable
  }), {});
  assert.equal(data.instances[0].agents[0].bindable, true);
  assert.equal(data.instances[1].agents[0].bindable, false);
  assert.deepEqual(data.diagnostics.map(row => row.source), ['local-instances', 'device-agents', 'peer-adapters']);
});

test('an unknown peer retains known identities but cannot authorize a new binding or scan', async () => {
  const peer = computer({ ownerDeviceId: 'peer', instanceId: 'cached-peer', connected: true, status: 'unknown', agents: [
    { ...agent('old-role:codex', 'codex-desktop'), routeId: 'old-role' }
  ] });
  const paths: string[] = [];
  const fetchFixture = fixture({
    '/api/computers': { code: 0, data: { computers: [peer] } },
    '/api/lan-agent/instances': { code: 0, instances: [] },
    '/api/device-agents': { code: 0, data: { agents: [] } },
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
  assert.equal(agentEndForBinding(directory.instances[0], oldBinding, 'codex')?.bindable, false);
});

test('publishes local Agent ends before the cross-machine directory responds', async () => {
  const local = computer({ local: true, instanceId: 'host-local' });
  const fixtureFetch = fixture({
    '/api/lan-agent/instances': { code: 0, instances: [local] },
    '/api/device-agents': { code: 0, data: { agents: [] } },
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

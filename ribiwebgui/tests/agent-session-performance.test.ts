import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { createAgentSessionClient, remoteAgentProviders, SESSION_PAGE_SIZE } from '../../src/plugins/io.rabiroute.manager.persona/web/persona/agentSessionClient';
import { createHistoryDeviceRows, type HistoryConversationItem } from '../src/historyConversationPresentation';
import { sessionOverview } from '../../src/plugins/io.rabiroute.manager.persona/web/persona/agentSessionClient';

/** A fetch double that records every URL and body the session client issues. */
function recorder(handler: (url: string, body: any) => { ok?: boolean; payload: unknown }) {
  const calls: Array<{ url: string; body: any }> = [];
  const request = (async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body });
    const result = handler(url, body);
    return Response.json(result.payload, { status: result.ok === false ? 500 : 200 });
  }) as typeof fetch;
  return { request, calls };
}

const directory = (computers: unknown[]) => ({ code: 0, data: { computers } });

test('the listing never asks the owner to scan previews', async () => {
  // `previews=1` used to make a remote PC scan every transcript: 17s for one page.
  const { request, calls } = recorder(() => ({ payload: { code: 0, data: { items: [], nextOffset: null } } }));
  const client = createAgentSessionClient(request, '', { node: () => ({ id: 'peer:x', kind: 'peer', name: 'X', online: true, deviceId: 'x' }) });
  await client.tasks({ id: 'p', key: 'codex', provider: 'codex', routes: [], nodeKind: 'peer' }, '', 0);
  assert.equal(calls.some(call => call.url.includes('previews=1')), false, 'no listing request may carry previews');
  assert.equal(SESSION_PAGE_SIZE < 50, true, 'a first page stays smaller than the old 50-row default');
});

test('provider discovery reads one cached overview without native probes', async () => {
  const { request, calls } = recorder(() => ({ payload: { code: 0, data: { sources: [{ provider: 'codex', agentId: 'local:codex', instanceId: 'host', host: true, state: 'ready', items: [{ id: 'a' }] }] } } }));
  const client = createAgentSessionClient(request, '', { node: () => ({ id: 'local', kind: 'local', name: '本机', online: true }) });
  const agents = await client.agents('role');
  assert.equal(agents[0]?.provider, 'codex');
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /thread-directory\?view=overview/);
});

test('only a directory node with no relay owner reads through an instance binding', async () => {
  const { request, calls } = recorder(() => ({ payload: { code: 0, threads: [{ id: 't', title: 'T' }], nextOffset: null } }));
  const client = createAgentSessionClient(request, '', { node: () => ({ id: 'node:n1', kind: 'instance', name: '测试机1', online: true, status: 'online',
    instanceId: 'n1', agents: [{ agentId: 'agent-1', name: 'Codex', provider: 'codex-desktop' }] }) });
  const agents = await client.agents('role');
  assert.deepEqual(agents[0].binding, { instanceId: 'n1', agentId: 'agent-1' });
  await client.tasks(agents[0], '');
  const list = calls.at(-1)!;
  assert.equal(list.url, '/api/agent/threads');
  assert.equal(list.body.instanceBinding.instanceId, 'n1');
});

test('the local owner supplies the session catalog before the Web adapter catalog is ready', async () => {
  const { request, calls } = recorder(() => ({ payload: { code: 0, data: { items: [{ id: 'native-session' }], nextOffset: 30 } } }));
  const client = createAgentSessionClient(request, '', { node: () => ({ id: 'local', kind: 'local', name: '本机', online: true }), candidates: () => [] });
  const agents = [];
  for await (const agent of client.agentsStream('role')) agents.push(agent);
  assert.deepEqual(agents.map(agent => agent.provider), ['codex', 'dsh', 'grokBot', 'workbuddy', 'antigravity']);
  for (const agent of agents.slice(0, 2)) {
    assert.equal((await client.tasks(agent, '')).items[0].id, 'native-session');
    assert.match(calls.at(-1)!.url, new RegExp(`/api/agent/providers/${agent.provider}/sessions\\?`));
  }
  assert.equal(calls.length, 2);
});

test('Agent session candidates follow the active local and peer service declarations', async () => {
  const capabilities = { agentServices: { listSessions: true, readMessageHistory: true } } as const;
  const manifest = { type: 'doubaoCli', label: '豆包 CLI', maturity: 'experimental', transport: { protocol: 'acp', mode: 'stdio' }, capabilities } as const;
  const { request, calls } = recorder(url => {
    assert.match(url, /\/api\/plugins\/catalog\?host=web$/);
    const pluginId = 'io.rabiroute.agent.doubao-cli', capability = 'agent.adapter.doubao-cli@1';
    return { payload: { code: 0, data: { schemaVersion: 2, host: 'web', revision: { plugins: 1, contributions: 1 },
      plugins: [{ instanceId: 'agent:doubao-cli', pluginId, status: 'active', manifest: { id: pluginId, hosts: ['web'], capabilities: [capability] } }],
      contributions: [{ kind: 'agent-adapter', instanceId: 'agent:doubao-cli', pluginId, type: manifest.type, capability, manifest }] } } };
  });
  for (const kind of ['local', 'peer'] as const) {
    const client = createAgentSessionClient(request, '', { node: () => ({ id: kind, kind, name: kind, online: true, deviceId: kind === 'peer' ? 'owner' : undefined }),
      localManifests: () => kind === 'local' ? [manifest] : [] });
    const found = [];
    for await (const candidate of client.agentsStream('role')) found.push(candidate);
    const doubao = found.find(candidate => candidate.provider === 'doubaoCli');
    assert.deepEqual(doubao?.services, capabilities.agentServices);
    assert.equal(doubao?.nodeKind, kind);
  }
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /owner/);
});

test('a closed device is not read at all until it is opened', async () => {
  const { request, calls } = recorder(url => url === '/api/computers'
    ? { payload: directory([
        { id: 'a', instanceId: 'a', kind: 'host', local: true, name: '本机', status: 'online' },
        { id: 'peer:b', instanceId: '', kind: 'host', ownerDeviceId: 'b', name: '远端', status: 'online' }]) }
    : { payload: { code: 0, threads: [], nextOffset: null } });
  const client = createAgentSessionClient(request);
  const nodes = await client.nodes();
  assert.deepEqual(nodes.map(node => node.id), ['local', 'peer:b']);
  // Reading the directory is one request; no computer is opened on its behalf.
  assert.deepEqual(calls.map(call => call.url), ['/api/computers']);
});

test('the directory keeps offline and unknown computers visible with their own status', async () => {
  const { request } = recorder(url => url === '/api/computers'
    ? { payload: directory([
        { id: 'a', instanceId: 'a', kind: 'host', local: true, name: '本机', status: 'online' },
        { id: 'peer:off', instanceId: '', kind: 'host', ownerDeviceId: 'off', name: '离线机', status: 'offline' },
        { id: 'peer:unk', instanceId: '', kind: 'host', ownerDeviceId: 'unk', name: '未知机', status: 'unknown' }]) }
    : { payload: { code: 0, threads: [], nextOffset: null } });
  const nodes = await createAgentSessionClient(request).nodes();
  assert.deepEqual(nodes.map(node => [node.name, node.status]), [['本机', 'online'], ['离线机', 'offline'], ['未知机', 'unknown']]);
});

test('the provider list stays the single source for probe candidates', () => {
  assert.equal(remoteAgentProviders.includes('codex'), true);
  const source = fs.readFileSync(new URL('../../src/plugins/io.rabiroute.manager.persona/web/persona/agentSessionClient.ts', import.meta.url), 'utf8');
  assert.match(source, /SESSION_PAGE_SIZE = 30/);
  assert.doesNotMatch(source, /providerHasSessions|providers\/codex\/activity/);
});

test('local first paint and preview do not wait for peers, slow adapters or an older selection', () => {
  const source = fs.readFileSync(new URL('../../src/plugins/io.rabiroute.manager.persona/web/components/PersonaAgentSessions.vue', import.meta.url), 'utf8');
  const startup = source.slice(source.indexOf('restoreOverview(loadedRole)'), source.indexOf('}, { immediate: true })'));
  assert.match(startup, /void loadDevice\(localNode\);\s+void loadNodes\(\);/);
  const page = source.slice(source.indexOf('const first = overview?.(item)'), source.indexOf('await Promise.all(pages)'));
  assert.match(page, /entries\.set\(key,[\s\S]*?storeOverview\(\);[\s\S]*?await client\.session\(/);
  assert.match(page, /request\.signal\.aborted \|\| entries\.get\(key\) !== entry/);
  const denial = source.slice(source.indexOf('if (previewAccessDenied'), source.indexOf('nodeError.value = userFacingError'));
  assert.match(denial, /read\.abort\(\)[\s\S]*?entries\.clear\(\)[\s\S]*?writeAgentSessionOverview\(personaSource, loadedRole, undefined\)/);
});

test('one Agent API overview supplies fresh pages only for the exact local or bound owner', async () => {
  const agent = { id:'a', key:'a', provider:'codex', routes:[] };
  const row = { host:true, instanceId:'computer', agentId:'local:codex', provider:'codex', state:'ready',
    items:[{ id:'root', title:'Root', state:'running', readOnly:true }], hasMore:true };
  const { request, calls } = recorder(() => ({ payload:{code:0,data:{ready:true,sources:[
    {...row,provider:'missing',agentId:'local:missing',state:'unavailable',threadCount:0},
    row, {...row,deviceId:'other'}, {...row,provider:'dsh',agentId:'local:dsh',state:'stale'},
    {...row,deviceId:'owner',instanceId:'child',agentId:'endpoint',host:false,items:[{id:'remote',state:'unknown'}]}
  ]}} }));
  const signal = new AbortController().signal;
  const local = await sessionOverview(request, {kind:'local',id:'local',name:'Host',online:true}, signal);
  assert.equal(local(agent)?.items[0]?.active, true);
  assert.equal(local(agent)?.items[0]?.readOnly, true);
  assert.equal(local(agent)?.nextOffset, 1);
  assert.equal(local({...agent,provider:'dsh'}), undefined);
  assert.equal(local({...agent,provider:'missing'}), null);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /thread-directory\?view=overview.*scope=local/);
  const remote = await sessionOverview(request, {kind:'instance',id:'node',deviceId:'owner',name:'Node',online:true}, signal);
  assert.equal(remote({...agent,binding:{instanceId:'child',agentId:'endpoint'}})?.items[0]?.id, 'remote');
  assert.equal(remote({...agent,binding:{instanceId:'other',agentId:'endpoint'}}), undefined);
  assert.equal(remote(agent), undefined);
  const denied = async () => new Response(null,{status:403});
  await assert.rejects(sessionOverview(denied, {kind:'local',id:'local',name:'Host',online:true},signal), {status:403});
});

test('a forced refresh supersedes an in-flight node read instead of joining it', () => {
  const source = fs.readFileSync(new URL('../../src/plugins/io.rabiroute.manager.persona/web/components/PersonaAgentSessions.vue', import.meta.url), 'utf8');
  // Joining an older flight would let pre-clear rows land after the list was emptied.
  assert.match(source, /const running = force \? undefined : deviceFlights\.get\(node\.id\)/);
  assert.match(source, /for \(const request of deviceRequests\.values\(\)\) request\.abort\(\)/);
  assert.match(source, /deviceFlights\.clear\(\)/);
});

test('continuation pages are cancellable and never land in a replaced entry', () => {
  const source = fs.readFileSync(new URL('../../src/plugins/io.rabiroute.manager.persona/web/components/PersonaAgentSessions.vue', import.meta.url), 'utf8');
  assert.match(source, /const moreRequests = new Map<string, AbortController>\(\)/);
  assert.match(source, /entries\.get\(key\) !== entry/);
  assert.match(source, /for \(const request of moreRequests\.values\(\)\) request\.abort\(\)/);
});

test('no dead helper survives the device-directory rework', () => {
  const source = fs.readFileSync(new URL('../../src/plugins/io.rabiroute.manager.persona/web/persona/agentSessionClient.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /nodeReadsInstances/);
});

test('a cancelled read is retried when the tab becomes visible again', () => {
  const source = fs.readFileSync(new URL('../../src/plugins/io.rabiroute.manager.persona/web/components/PersonaAgentSessions.vue', import.meta.url), 'utf8');
  // Leaving the tab aborts; returning must re-enter the read instead of waiting for a user refresh.
  assert.match(source, /if \(!props\.active\) \{ nodeRequest\?\.abort\(\); historyRequest\?\.abort\(\); memberRequest\?\.abort\(\)/);
  assert.match(source, /some\(entry => entry\.error\) \|\| !entries\.size/);
  assert.match(source, /void prefetchDevices\(nodes\.value\)/);
});

test('a session without a title never breaks search or selection', () => {
  const sessions = fs.readFileSync(new URL('../../src/plugins/io.rabiroute.manager.persona/web/components/PersonaAgentSessions.vue', import.meta.url), 'utf8');
  // The owner can return rows with no title; the row keeps its id and search stays total.
  assert.match(sessions, /title: task\.title \|\| task\.id/);
  assert.match(sessions, /\(item\.title \|\| ''\)\.toLowerCase\(\)/);
});

test('running sessions show motion instead of a timestamp', () => {
  const layout = fs.readFileSync(new URL('../../src/plugins/io.rabiroute.manager.persona/web/components/HistoryConversationLayout.vue', import.meta.url), 'utf8');
  assert.match(layout, /v-if="row\.conversation\.running"/);
  assert.match(layout, /v-else :datetime="row\.conversation\.time"/);
});

test('activity promotes running projects and sessions while preserving recency and preview limits', () => {
  let running = true;
  let timeReads = 0, activityReads = 0;
  const device = { key:'local', title:'Local' };
  function item(key:string, project:string, time:string, isRunning = () => false):HistoryConversationItem {
    return { key, title:key, preview:'', device, group:{ key:project, title:project, path:project },
      get time() { timeReads++; return time; },
      get running() { activityReads++; return isRunning(); }
    };
  }
  const rows = createHistoryDeviceRows([
    item('older-active', 'older', '2026-12-01T09:00:00Z', () => running),
    item('unknown', 'older', 'invalid'),
    item('older-newest', 'older', '2026-12-01T11:00:00Z'),
    item('active-newest', 'older', '2026-12-01T10:00:00Z', () => running),
    item('newer-idle', 'newer', '2026-12-01T12:00:00Z')
  ], [device]);
  const options = { limit:2, expanded:new Set<string>() };
  const projectKey = 'project:local:older';
  const visible = (result:ReturnType<typeof rows>) => result.filter(row => row.kind === 'conversation').map(row => row.key);
  const active = rows(undefined, options);
  assert.deepEqual(visible(active), ['active-newest', 'older-active', 'newer-idle']);
  assert.ok(activityReads > 0);
  assert.equal(active.find(row => row.kind === 'group')?.latest, '2026-12-01T11:00:00Z');
  const folded = rows(new Set([projectKey]), options);
  assert.equal(folded.find(row => row.kind === 'group')?.key, projectKey);
  assert.deepEqual(visible(folded), ['newer-idle']);
  assert.deepEqual(visible(rows(undefined, { ...options, expanded:new Set([projectKey]) })),
    ['active-newest', 'older-active', 'older-newest', 'unknown', 'newer-idle']);
  running = false;
  assert.deepEqual(visible(rows(undefined, options)), ['newer-idle', 'older-newest', 'active-newest']);
  assert.equal(timeReads, 5, 'activity updates and fold changes reuse one timestamp read per session');
});

test('overview accepts a slow snapshot and still cancels when the page leaves', async () => {
  const node = {kind:'local' as const, id:'local', name:'Host', online:true};
  const controller = new AbortController();
  let firstSignal: AbortSignal | undefined;
  const read: typeof fetch = async (_url, init) => {
    firstSignal = init!.signal!;
    await new Promise(resolve => setTimeout(resolve, 600));
    firstSignal.throwIfAborted();
    return Response.json({code:0,data:{ready:true,sources:[]}});
  };
  await sessionOverview(read, node, controller.signal);
  assert.equal(firstSignal?.aborted, false);
  const pending = sessionOverview(read, node, controller.signal);
  controller.abort();
  await assert.rejects(pending, {name:'AbortError'});
});

test('direct computers can load independently of the full peer directory', async () => {
  const {request, calls} = recorder(() => ({payload:{code:0,data:{computers:[
    {kind:'host',local:true,instanceId:'this-host',status:'online'},
    {kind:'node',instanceId:'direct',status:'online'}
  ]}}}));
  const nodes = await createAgentSessionClient(request).nodes(undefined, 'local');
  assert.deepEqual(nodes.map(node => node.id), ['local','node:direct']);
  assert.equal(calls[0].url, '/api/computers?scope=local');
});

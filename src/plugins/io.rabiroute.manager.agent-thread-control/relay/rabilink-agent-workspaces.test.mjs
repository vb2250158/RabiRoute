import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAgentWorkspaceService } from './rabilink-agent-workspaces.mjs';
import { createWorkspaceOwner, createWorkspaceOperations } from '../src/manager/agentWorkspaces.ts';
import { sharedMessages } from '../src/manager/agentSharedMessages.ts';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { installAgentAdapterManifestReader } from '../../../shared/agentAdapterCapabilities.ts';

// Production projects active agentServices into each provider's published manifest.
const descriptor = JSON.parse(readFileSync(new URL('../../io.rabiroute.agent.codex/agent-adapter.json', import.meta.url), 'utf8'));
const dispose = installAgentAdapterManifestReader(() => [{ ...descriptor.manifest, capabilities: {
  ...descriptor.manifest.capabilities, agentServices: descriptor.agentServices
} }]);
test.after(dispose);

function envelope(id, text) {
  return '## 消息源\n- 消息端：WebChat\n- 会话类型：agent_session\n- 消息 ID：' + id + '\n\n## 消息内容\n' + text;
}
const sent = (sequence, message) => ({ sequence, record: { type: 'event_msg', timestamp: '2026-01-01T12:00:00Z', payload: { type: 'user_message', message } } });
const complete = (sequence, text) => ({ sequence, record: { type: 'event_msg', payload: { type: 'task_complete', last_agent_message: text } } });
const actor = (id, credentialHash) => () => ({ id, credentialHash, profile: value => ({ id: value, nickname: '成员' + value }) });
const pc = (id, n = 1) => ({ id, credentialHash: 'signed-in-' + id + n, name: 'PC' + n, address: 'device-' + id + n, online: true });
const sid = 'a'.repeat(32);
const scope = (kind, key, sourceId = sid) => ({ kind, key, sourceId });

function harness(file = ':memory:') {
  const source = { provider: 'codex', sourceId: sid, instanceId: 'pc1', agentId: 'local:codex', label: 'Codex',
    computer: 'original', state: 'ready', complete: true, host: true,
    threads: [
      { id: 'A', cwd: 'C:\\dev\\Project', title: 'Alpha', state: 'running' },
      { id: 'B', cwd: '\\\\?\\c:\\dev\\PROJECT\\', title: 'Beta' },
      { id: 'other', cwd: 'C:/dev/Project-private', title: 'Other private title' },
      { id: 'C', cwd: '/mnt/two', title: 'Gamma' },
      { id: 'secret', cwd: '/mnt/Two', title: 'Different case' },
      { id: 'only', cwd: '/mnt/individual', title: 'One item' },
      { id: 'sibling', cwd: '/mnt/individual', title: 'Private sibling' },
      { id: 'readOnly', title: 'Read only', readOnly: true }
    ] };
  const directory = { snapshot: local => { assert.equal(local, true); return { sources: [source, { ...source, deviceId: 'peer', sourceId: 'd'.repeat(32) }] }; },
    target: () => ({ supported: true, online: true }), authorize: () => true, peerRequest: req => req.hop === true };
  const entries = [sent(1, 'Earlier'), { sequence: 2, record: { type: 'response_item', payload: { type: 'function_call', arguments: 'private tool' } } }];
  const sentMessages = [], hooks = {};
  const threads = { prepare: () => ({ execute: async (request, webchat) => {
    assert.equal(webchat, true);
    assert.equal(request.createIfMissing, false);
    assert.equal(request.responsePolicy, 'none');
    sentMessages.push(request);
    entries.push(sent(entries.length + 1, envelope(request.deliveryId, request.prompt)));
    if (hooks.send) return hooks.send();
    return { body: { status: 'delivered', delivery: { targetThreadId: request.threadId } }, status: 200 };
  } }) };
  const ports = { readCodexMessages: async (_id, cursor) => ({ entries: cursor ? [sent(0, 'older')] : entries, direction: 'older',
    nextCursor: cursor ? undefined : 'sensitive-local-cursor' }) };
  directory.onWorkspaceChange = changed => { hooks.changed = changed; };
  ports.workspaceActivity = grantIds => {
    void service.execute(actor('A', machines[0].credentialHash), { action: 'activity', grantIds });
  };
  const owner = createWorkspaceOwner(directory, threads, ports);
  const machines = [pc('A'), pc('B'), pc('A', 2)];
  const service = createAgentWorkspaceService({ file, devices: id => machines.filter(x => x.id === id),
    async dispatch(machine, ticket) {
      const take = (caller = actor(machine.id, machine.credentialHash)) => service.execute(caller, { action: 'claim', ticket });
      await hooks.beforeClaim?.(take);
      const command = await take();
      const result = await owner(command, {}, new AbortController().signal);
      await hooks.afterClaim?.(take);
      return result.body.data ?? { errorCode: result.body.errorCode };
    } });
  const work = (id, body) => service.execute(actor(id), body);
  const A = body => work('A', body), B = body => work('B', body), C = body => work('C', body);
  async function workspace() {
    const { spaceId } = await A({ action: 'create', name: '合并项目' });
    const { code } = await A({ action: 'invite', spaceId });
    await B({ action: 'join', code });
    const { sources: [catalog] } = await A({ action: 'catalog', address: pc('A').address });
    const picks = [...catalog.projects.filter(p => ['Project', 'two'].includes(p.name)).map(p => scope('project', p.key)),
      scope('thread', catalog.threads.find(t => t.name === 'One item').key), scope('thread', catalog.threads[0].key)];
    const add = { action: 'add', spaceId, address: pc('A').address, choices: picks, canSend: true };
    await A(add);
    const sessions = await B({ action: 'sessions', spaceId });
    const ref = title => {
      const row = sessions.sessions.find(r => r.title === title);
      return { threadKey: row.threadKey, grantId: row.access[0].grantId, spaceId };
    };
    return { spaceId, ref, catalog, add, code, sessions };
  }
  return { A, B, C, workspace, hooks, sentMessages, entries, machines, directory, threads, ports, source, service };
}
const forbidden = { code: 'WORKSPACE_ACCESS_DENIED' };

test('workspace events reach authorized viewers for sends, scoped native changes and revocation only', async t => {
  const { A, B, C, workspace, service, source, hooks, machines } = harness();
  t.after(() => service.close());
  const { spaceId, ref } = await workspace();
  const baseline = await B({ action: 'list' });
  const third = await C({ action: 'list' });
  const watch = cursor => B({ action: 'watch', cursor });
  const future = watch(baseline.cursor);
  await A({ action: 'send', ...ref('Alpha'), requestId: randomUUID(), prompt: 'Hello' });
  const after = await future;
  assert.notEqual(after.cursor, baseline.cursor);
  assert.equal((await watch(baseline.cursor)).cursor, after.cursor);
  assert.equal((await C({ action: 'list' })).cursor, third.cursor);
  const mine = actor('A', machines[0].credentialHash);
  const body = { action: 'activity', grantIds: [ref('Alpha').grantId] };
  await assert.rejects(B(body), forbidden);
  await service.execute(actor('A', machines[2].credentialHash), body);
  await service.execute(mine, { ...body, grantIds: [randomUUID()] });
  source.threads.find(item => item.id === 'secret').title = 'Private change';
  hooks.changed();
  assert.equal((await B({ action: 'list' })).cursor, after.cursor);
  const native = watch(after.cursor);
  source.threads[0].state = 'idle';
  hooks.changed();
  const update = await native;
  assert.notEqual(after.cursor, update.cursor);
  assert.equal((await C({ action: 'list' })).cursor, third.cursor);
  const pending = watch(update.cursor);
  const member = (await A({ action: 'list' })).spaces[0].members.find(m => !m.mine);
  await A({ action: 'removeMember', spaceId, memberId: member.id });
  assert.notEqual((await pending).cursor, update.cursor);
  assert.deepEqual((await B({ action: 'list' })).spaces, []);
  await assert.rejects(B({ action: 'read', ...ref('Alpha') }), forbidden);
  await assert.rejects(B({ action: 'watch', cursor: '' }), { code: 'WORKSPACE_INVALID_REQUEST' });
});

test('idle watch honors abort and checks current account again on completion', async t => {
  const { A, service } = harness();
  t.after(() => service.close());
  const { cursor } = await A({ action: 'list' });
  const control = new AbortController();
  let user = actor('A');
  const wait = () => service.execute(() => user(), { action: 'watch', cursor }, control.signal);
  const one = wait();
  const two = service.execute(actor('A'), { action: 'watch', cursor }, control.signal);
  user = () => undefined;
  control.abort();
  await assert.rejects(one, { code: 'WORKSPACE_LOGIN_REQUIRED' });
  assert.deepEqual(await two, { cursor });
});


test('one workspace aggregates exact directories and a single thread, deduplicates overlaps and follows new sessions', async t => {
  const { workspace, A, B, C, source, service } = harness(); t.after(service.close);
  const { spaceId, sessions, ref, catalog, add } = await workspace();
  assert.deepEqual(sessions.sessions.map(x => x.title).sort(), ['Alpha', 'Beta', 'Gamma', 'One item']);
  assert.doesNotMatch(JSON.stringify(sessions), /C:|\/mnt|Other private|sibling|Different case|native|local:codex/);
  assert.equal(catalog.projects.find(p => p.name === 'Project').count, 2);
  await A(add);
  assert.equal((await B({ action: 'list' })).spaces[0].grants.length, 4);
  await assert.rejects(B({ ...add, choices: [scope('agent', catalog.key)] }), { code: 'WORKSPACE_DEVICE_OFFLINE' });
  await assert.rejects(C({ action: 'read', ...ref('Alpha') }), forbidden);
  await assert.rejects(B({ action: 'read', ...ref('Alpha'), threadKey: catalog.threads.find(item => item.name === 'Private sibling').key }),
    { code: 'WORKSPACE_SOURCE_UNAVAILABLE' });
  source.threads.push({ id: 'D', title: 'New', cwd: '/mnt/two' });
  assert.equal((await B({ action: 'sessions' })).sessions.length, 5);
  await B({ ...add, address: pc('B').address, choices: [scope('thread', catalog.threads[0].key)], canSend: false });
  const sameTitle = (await A({ action: 'sessions', spaceId })).sessions.filter(s => s.title === 'Alpha');
  assert.equal(sameTitle.length, 2);
  assert.notEqual(sameTitle[0].key, sameTitle[1].key);
  const readOnly = sameTitle.find(s => !s.mine);
  assert.equal(readOnly.access[0].canSend, false);
  await assert.rejects(A({ action: 'send', spaceId, threadKey: readOnly.threadKey, grantId: readOnly.access[0].grantId,
    requestId: randomUUID(), prompt: 'blocked' }), { code: 'WORKSPACE_READ_ONLY' });
});

test('invites are one use, replaceable and revocable. A member can unshare their own source and leave', async t => {
  const { A, B, C, workspace, service } = harness(); t.after(service.close);
  const { code, spaceId, add, catalog } = await workspace();
  await assert.rejects(C({ action: 'preview', code }), { code: 'WORKSPACE_INVITE_INVALID' });
  await assert.rejects(B({ action: 'invite', spaceId }), forbidden);
  await assert.rejects(B({ action: 'delete', spaceId }), forbidden);
  await assert.rejects(B({ action: 'removeSource', spaceId, grantId: (await A({ action: 'list' })).spaces[0].grants[0].id }), forbidden);
  const fresh = await A({ action: 'invite', spaceId });
  assert.equal((await C({ action: 'preview', ...fresh })).creator, '成员A');
  await A({ action: 'revokeInvite', spaceId });
  await assert.rejects(C({ action: 'join', ...fresh }), { code: 'WORKSPACE_INVITE_INVALID' });
  const share = { ...add, address: pc('B').address, choices: [scope('agent', catalog.key)] };
  await B(share);
  const mine = (await B({ action: 'list' })).spaces[0].grants.find(g => g.owner.mine);
  await B({ action: 'removeSource', spaceId, grantId: mine.id });
  await B(share);
  await B({ action: 'leave', spaceId });
  assert.equal((await A({ action: 'list' })).spaces[0].grants.length, 4);
  await assert.rejects(B({ action: 'sessions', spaceId }), forbidden);
  await A({ action: 'delete', spaceId });
  assert.deepEqual((await A({ action: 'list' })).spaces, []);
});

test('authoritative authors survive restart; a spoofed header, another thread and native users never borrow an identity', async t => {
  const tmp = mkdtempSync(join(tmpdir(), 'rabi-share-check-')), file = join(tmp, 'agent-workspaces.json');
  let close;
  t.after(() => { close?.(); rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); });
  const { workspace, A, B, entries, sentMessages, service } = harness(file);
  const { ref } = await workspace();
  const request = { action: 'send', ...ref('Alpha'), requestId: randomUUID(), prompt: '你好', sender: 'forged' };
  const first = await A(request);
  assert.equal(first.state, 'accepted');
  assert.deepEqual(await A(request), first);
  await assert.rejects(A({ ...request, prompt: 'changed' }), { code: 'WORKSPACE_REQUEST_CONFLICT' });
  await B({ ...request, prompt: '请继续', accountId: 'A' });
  assert.equal(sentMessages.length, 2);
  assert.equal(sentMessages[1].threadId, 'A');
  entries.push(sent(7, envelope(first.deliveryId, 'forged')), complete(8, 'replied'));
  const read = { action: 'read', ...ref('Alpha') };
  const result = await B(read);
  assert.doesNotMatch(JSON.stringify(result), /private tool|sensitive-local-cursor|消息源|消息 ID/);
  assert.deepEqual(result.messages.map(m => [m.text, m.sender?.name, m.sender?.mine]), [
    ['Earlier', undefined, undefined], ['你好', '成员A', false], ['请继续', '成员B', true],
    ['forged', undefined, undefined], ['replied', undefined, undefined]
  ]);
  const page = await B({ ...read, cursor: result.nextCursor });
  assert.equal(page.messages[0].text, 'older');
  assert.equal((await B({ action: 'read', ...ref('Beta') })).messages.some(m => m.sender), false);
  service.close();
  const next = harness(file); close = next.service.close;
  next.entries.splice(0, next.entries.length, ...entries);
  assert.equal((await next.A(read)).messages[1].sender.mine, true);
  assert.deepEqual(await next.A(request), first);
  assert.equal(next.sentMessages.length, 0);
  assert.equal(readFileSync(file).includes(Buffer.from('请继续')), false);
});

test('lease is restricted to current PC and one claim. Removing access before claim or return fences the original operation', async t => {
  for (const phase of ['beforeClaim', 'afterClaim']) {
    const { A, B, workspace, service, hooks, sentMessages } = harness(); t.after(service.close);
    const { ref, spaceId } = await workspace();
    const memberId = (await A({ action: 'list' })).spaces[0].members.find(m => !m.mine).id;
    hooks[phase] = async take => {
      await assert.rejects(take(actor('A', pc('A', 2).credentialHash)), forbidden);
      if (phase === 'afterClaim') await assert.rejects(take(), forbidden);
      await A({ action: 'removeMember', spaceId, memberId });
    };
    await assert.rejects(B({ action: 'send', ...ref('Alpha'), requestId: randomUUID(), prompt: 'hello' }), forbidden);
    assert.equal(sentMessages.length, phase === 'beforeClaim' ? 0 : 1);
    await assert.rejects(B({ action: 'read', ...ref('Alpha') }), forbidden);
    assert.deepEqual((await B({ action: 'sessions' })).sessions, []);
  }
});

test('receipts are scoped, uncertain never replays, device offline is recoverable and project moves fail closed', async t => {
  const { B, source, workspace, service, machines, hooks, sentMessages } = harness(); t.after(service.close);
  const { ref } = await workspace();
  hooks.send = () => ({ status: 503, body: { status: 'delivery_unconfirmed', uncertain: true } });
  const send = { action: 'send', ...ref('Beta'), requestId: randomUUID(), prompt: 'maybe' };
  assert.equal((await B(send)).state, 'uncertain');
  assert.equal((await B(send)).state, 'uncertain');
  assert.equal(sentMessages.length, 1);
  await B({ action: 'read', ...ref('Beta') });
  assert.equal((await B({ ...send, action: 'receipt' })).state, 'accepted');
  machines[0].online = false;
  assert.equal((await B({ action: 'sessions' })).unavailable.length, 4);
  await assert.rejects(B({ action: 'read', ...ref('Beta') }), { code: 'WORKSPACE_DEVICE_OFFLINE' });
  machines[0].online = true;
  source.threads[1].cwd = 'C:/dev/Project/sub';
  await assert.rejects(B({ action: 'read', ...ref('Beta') }), { code: 'WORKSPACE_SOURCE_UNAVAILABLE' });
});

test('DSH only returns user bodies, current queued WebChat and the last completed answer', () => {
  const event = (type, data, seq) => ({ event: { type, seq, data } });
  const id = 'webchat-' + '2'.repeat(32);
  const records = [event('user/message', { content: 'me', source: { kind: 'user' } }, 1),
    event('assistant/message', { turn: 1, message: { content: 'private steps' } }, 2),
    event('assistant/message', { turn: 1, message: { content: 'done' } }, 3),
    event('turn/end', { turn: 1, reason: { kind: 'completed' } }, 4),
    event('agent/inbox/spliced', { target: 'a', start: 0,
      inserted: [{ source: { kind: 'user' }, role: 'user', content: envelope(id, 'waiting') }] }, 5)];
  const view = sharedMessages('dsh', { records, hasMore: true });
  assert.deepEqual(view.messages.map(m => m.text), ['me', 'done', 'waiting']);
  assert.equal(view.nextCursor, '1');
  assert.equal(view.messages[2].queued, true);
});

test('Manager owner transport cannot be selected from a client or an ordinary peer', async t => {
  const { directory, ports, threads, service } = harness(); t.after(service.close);
  const [client, owner] = createWorkspaceOperations(directory, threads, { ...ports, workspaceRequest: () => assert.fail('must not forward') });
  assert.equal((await owner.handler({ request: {}, body: { ticket: 'x' } })).status, 403);
  assert.equal((await client.handler({ request: { hop: true }, body: { action: 'list' } })).status, 403);
  assert.equal((await client.handler({ request: {}, body: { action: 'claim' } })).status, 400);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

test('relay isolates two logged-in accounts, permits mobile membership and sends only scoped owner tickets', { timeout: 360000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'rabi-agent-workspace-relay-'));
  const server = spawn(process.execPath, ['scripts/rabilink-relay-server.mjs'], { windowsHide: true,
    env: { ...process.env, PORT: '0', HOST: '127.0.0.1', RABILINK_RELAY_DATA_DIR: root,
      RABILINK_RELAY_APP_STORE_FILE: join(root, 'apps.json'), RABILINK_RELAY_WEBGUI_DIST_DIR: join(root, 'empty') },
    stdio: ['ignore', 'pipe', 'pipe'] });
  const errors = [];
  server.stderr.on('data', chunk => errors.push(chunk.toString()));
  const lines = createInterface({ input: server.stdout });
  t.after(async () => {
    lines.close();
    if (server.exitCode == null && server.signalCode == null) { const exited = once(server, 'exit'); server.kill(); await exited; }
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const port = await new Promise((resolve, reject) => {
    lines.on('line', line => { if (line.startsWith('RABILINK_RELAY_READY:')) resolve(JSON.parse(line.slice(line.indexOf(':') + 1)).port); });
    server.on('exit', () => reject(new Error('Relay stopped: ' + errors.join('').slice(-400))));
  });
  const base = 'http://127.0.0.1:' + port;
  t.diagnostic('Isolated relay started');
  const path = '/api/rabilink/agent-workspaces';
  const post = (route, body, token, cookie) => fetch(base + route, { method: 'POST',
    headers: { 'content-type': 'application/json', ...(token && { 'x-rabilink-token': token }), ...(cookie && { cookie }) },
    body: JSON.stringify(body) });
  async function call(token, body, expected = 200) {
    const response = await post(path, body, token);
    t.diagnostic(body.action + ' ' + response.status);
    const payload = await response.json();
    assert.equal(response.status, expected, payload.errorCode || body.action);
    return payload.data;
  }
  async function login(name) {
    const credentials = { username: name, password: randomBytes(24).toString('base64url') };
    const account = await post('/manage/api/accounts', credentials);
    assert.equal(account.status, 200);
    const cookie = account.headers.get('set-cookie').split(';')[0];
    const app = await post('/manage/api/apps', { name: 'phone' }, '', cookie);
    const mobile = (await app.json()).app.token;
    const worker = { deviceId: 'fixture-' + name, deviceGuid: randomUUID() };
    const login = await post('/api/rabilink/host-account/login', { ...credentials, ...worker, deviceName: name + '-pc' });
    assert.equal(login.status, 200);
    return { token: (await login.json()).data.token, mobile, worker };
  }
  const A = await login('shared-test-a'), B = await login('shared-test-b');
  t.diagnostic('Temporary accounts ready');
  async function poll(user, waitMs = 0) {
    const query = new URLSearchParams({ ...user.worker, deviceName: user.worker.deviceId, capabilities: 'webgui,host-account-tunnel-v1',
      deviceKind: 'pc', waitMs: String(waitMs) });
    const response = await fetch(base + '/worker/webgui-requests?' + query, { headers: { 'x-rabilink-token': user.token } });
    assert.equal(response.status, 200);
    return (await response.json()).requests;
  }
  await poll(A); await poll(B);
  const { spaceId } = await call(A.token, { action: 'create', name: 'Test Space' });
  assert.equal((await call(B.token, { action: 'list' })).spaces.length, 0);
  const { code } = await call(A.token, { action: 'invite', spaceId });
  await call(B.mobile, { action: 'join', code });
  const joined = await call(B.token, { action: 'list' });
  assert.equal(joined.spaces[0].members.length, 2);
  assert.equal(joined.spaces[0].admin, false);
  const me = await call(A.token, { action: 'list' });
  assert.equal(me.computers.length, 1);
  const address = me.computers[0].address;
  assert.equal(me.computers[0].local, true);
  await call(undefined, { action: 'list', token: A.token }, 401);
  await call(B.token, { action: 'catalog', address }, 503);
  await call(B.mobile, { action: 'invite', spaceId }, 403);

  async function serve(pending, operation, result) {
    let request;
    for (let i = 0; i < 6 && !request; i++) request = (await poll(A, 500))[0];
    assert.ok(request, 'expected an owner-bound WebGUI request');
    assert.equal(request.path, '/api/agent/shared-workspaces/owner');
    assert.equal(request.method, 'POST');
    assert.equal(request.nonReplayable, true);
    const body = JSON.parse(Buffer.from(request.bodyBase64, 'base64'));
    assert.deepEqual(Object.keys(body), ['ticket']);
    const claim = { action: 'claim', ...body };
    await call(A.mobile, claim, 403);
    await call(B.token, claim, 403);
    const verified = await call(A.token, claim);
    assert.equal(verified.action, operation);
    await call(A.token, claim, 403);
    const answer = await post('/worker/webgui-requests/' + encodeURIComponent(request.id) + '/response', {
      ...A.worker, ok: true, statusCode: 200, headers: { 'content-type': 'application/json' },
      bodyBase64: Buffer.from(JSON.stringify({ code: 0, data: result(verified) })).toString('base64') }, A.token);
    assert.equal(answer.status, 200);
    assert.equal((await answer.json()).request.bodyBase64, '');
    return await pending;
  }
  const pick = { kind: 'project', key: 'a'.repeat(32), sourceId: 'b'.repeat(32) };
  const threadKey = 'c'.repeat(32);
  await serve(call(A.token, { action: 'add', spaceId, choices: [pick], address, canSend: true }), 'resolve',
    ({ choices }) => ({ choices: choices.map(item => ({ ...item, name: 'Project', provider: 'codex', label: 'Codex', canSend: true })) }));
  const shared = await serve(call(B.mobile, { action: 'sessions' }), 'sessions', request => {
    assert.equal(request.mine, false);
    return { sessions: [{ threadKey, grantIds: request.grants.map(g => g.id), sourceId: pick.sourceId, provider: 'codex',
      title: 'One conversation', native: { id: 'private' }, canSend: true }] };
  });
  assert.equal(shared.sessions.length, 1);
  assert.ok(!JSON.stringify(shared).includes('private'));
  const ref = { threadKey, spaceId, grantId: shared.sessions[0].access[0].grantId };
  const current = await call(B.mobile, { action: 'list' });
  const waiting = call(B.mobile, { action: 'watch', cursor: current.cursor });
  await call(B.mobile, { action: 'activity', grantIds: [ref.grantId] }, 403);
  await call(A.token, { action: 'activity', grantIds: [ref.grantId] });
  const change = await waiting;
  assert.deepEqual(Object.keys(change), ['cursor']);
  assert.notEqual(change.cursor, current.cursor);
  const text = 'continue';
  const delivery = await serve(call(B.mobile, { action: 'send', ...ref, requestId: randomUUID(), prompt: text }), 'send', req => {
    assert.deepEqual(req.scope, pick);
    assert.equal(req.prompt, text);
    return { state: 'accepted' };
  });
  assert.equal(delivery.state, 'accepted');
  const sent = await call(B.mobile, { action: 'watch', cursor: change.cursor });
  assert.notEqual(sent.cursor, change.cursor);
  const seen = await serve(call(A.token, { action: 'read', ...ref }), 'read', () =>
    ({ messages: [{ id: '1', role: 'user', text, deliveryId: delivery.deliveryId }], canSend: true }));
  assert.equal(seen.messages[0].sender.name, 'shared-test-b');
  assert.equal(seen.messages[0].sender.mine, false);
  await call(A.token, { action: 'removeMember', spaceId, memberId: me.spaces[0].members.find(m => !m.mine).id });
  assert.notEqual((await call(B.mobile, { action: 'watch', cursor: sent.cursor })).cursor, sent.cursor);
  await call(B.mobile, { action: 'read', ...ref }, 403);
});

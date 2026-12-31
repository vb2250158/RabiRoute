import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSubscriptionLogin } from './src/subscription-login.mjs';
import { subscriptionLoginOperations } from './src/subscription-login-operations.mjs';
import { createOwnedWorkBuddyAuthorization } from './src/workbuddy-owned-auth.mjs';
import { scanWorkBuddyDesktop } from './src/workbuddy-desktop-auth.mjs';
import { workBuddyHttpServices } from './src/workbuddy-http-services.mjs';

const grant = id => ({ id, domain: 'workbuddy.cn', username: id, accessToken: 'synthetic-' + id, expiresAt: Date.now() + 60_000 });
const allow = () => {};
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'rabi-independent-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const snapshotFile = join(root, 'sealed.json');
  const open = (source = undefined) => createOwnedWorkBuddyAuthorization({ snapshotFile, source,
    assertWritable: () => true, protect: value => Buffer.from(value).toString('base64'),
    unprotect: value => Buffer.from(value, 'base64').toString() });
  return { root, snapshotFile, open };
}

test('both live desktop regions are detected with no DSH, no login keys or identity in the response', async t => {
  const { root } = await fixture(t);
  const dir = join(root, 'CodeBuddyExtension', 'Data', 'Public', 'auth');
  await mkdir(dir, { recursive: true });
  const save = (name, domain, expiresAt) => writeFile(join(dir, name), JSON.stringify({
    account: { uid: 'not-public' }, auth: { domain, accessToken: { protected: true }, expiresAt },
  }));
  await save('workbuddy-desktop.123.info', 'workbuddy.cn', Date.now() + 50000);
  assert.deepEqual(await scanWorkBuddyDesktop(root), []);
  await save('workbuddy-desktop.info', 'https://www.codebuddy.cn', Date.now() + 50000);
  await save('workbuddy-desktop-ai.info', 'workbuddy.ai', Date.now() + 50000);
  assert.deepEqual(await scanWorkBuddyDesktop(root), [{ region: 'cn', state: 'signed-in' }, { region: 'global', state: 'signed-in' }]);
  await save('workbuddy-desktop.info', 'other.invalid', Date.now() + 50000);
  await save('workbuddy-desktop-ai.info', 'workbuddy.ai', Date.now() - 50000);
  assert.deepEqual(await scanWorkBuddyDesktop(root), [{ region: 'global', state: 'expired' }]);
});

test('WorkBuddy login is independent, survives restart, and selection never revives an account after removal', async t => {
  const { snapshotFile, open } = await fixture(t);
  const owner = open();
  const a = await owner.saveLogin(grant('one'), allow);
  const b = await owner.saveLogin(grant('two'), allow);
  assert.equal((await owner()).id, 'two');
  await assert.rejects(owner.saveLogin(grant('two'), allow, a.id), /MISMATCH/);
  await owner.update('activate', a.id, allow);
  const restored = open(async () => grant('different'));
  assert.equal((await restored()).id, 'one');
  const services = workBuddyHttpServices({ resolveDesktopAuthorization: restored, fetcher: async (url, { headers }) => {
    assert.equal(headers.authorization, 'Bearer synthetic-one');
    return Response.json({ code: 0, data: url.endsWith('/config') ? { models: [{ id: 'example' }] }
      : { Response: { Data: { Accounts: [{ CapacityRemain: 12 }] } } } });
  } });
  assert.equal((await services.list()).length, 1);
  assert.equal((await services.quota()).accounts[0].credits[0].remaining, 12);
  assert.equal((await readFile(snapshotFile, 'utf8')).includes('synthetic'), false);
  await restored.update('remove', a.id, allow);
  assert.equal(await restored(), undefined);
  await restored.update('remove', b.id, allow);
  assert.equal(await open(async () => grant('two'))(), undefined);
});

test('the existing import remains usable until explicitly replaced, blocked changes preserve the snapshot', async t => {
  const { open } = await fixture(t);
  const old = open(async () => grant('existing'));
  await old();
  const owner = open();
  await assert.rejects(owner.saveLogin(grant('blocked'), () => { throw Error('denied'); }), /denied/);
  assert.equal((await owner()).id, 'existing');
  await owner.saveLogin(grant('new'), allow);
  assert.equal((await open().roster()).accounts.length, 2);
});

function attempt(t) {
  const lifecycle = new AbortController();
  t.after(() => lifecycle.abort());
  const ready = Promise.withResolvers();
  let saved = 0, aborted = false;
  const login = createSubscriptionLogin({ signal: lifecycle.signal, drivers: {
    codex: { async start({ signal, mode }) {
      signal.addEventListener('abort', () => { aborted = true; });
      const challenge = mode === 'browser'
        ? { verificationUrl: 'https://auth.openai.com/oauth/authorize' }
        : { verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'SAMPLE' };
      return { ...challenge, completion: ready.promise };
    }, async save(value, guard, expected) {
      guard();
      saved++;
      assert.equal(expected, 'a'.repeat(64));
      return { id: expected, username: value.username, private: value.accessToken };
    } },
    workbuddy: {},
  } });
  return { login, ready, lifecycle, saved: () => saved, aborted: () => aborted };
}
const start = { provider: 'codex', action: 'start', accountId: 'a'.repeat(64) };

test('the login contract defaults Codex to a browser, with device codes only on request', async t => {
  const { login, aborted } = attempt(t);
  const [op] = subscriptionLoginOperations({ subscriptionLogin: login.update }, f => f(),
    { applicationGenerationId: 'g', managerInstanceId: 'm' }, allow);
  const headers = { 'x-rabiroute-expected-application-generation-id': 'g', 'x-rabiroute-expected-manager-instance-id': 'm' };
  const run = body => op.handler({ body, request: { headers } });
  assert.deepEqual(op.contract.request.body.schema.properties.mode.enum, ['browser', 'device', 'apple']);
  for (const body of [start, { ...start, mode: 'browser' }]) {
    const result = await run(body);
    assert.equal(result.status, 200);
    assert.equal(result.body.data.verificationUrl, 'https://auth.openai.com/oauth/authorize');
    assert.ok(!Object.hasOwn(result.body.data, 'userCode'));
  }
  const device = await run({ ...start, mode: 'device' });
  assert.equal(device.status, 200);
  assert.equal(device.body.data.userCode, 'SAMPLE');
  const loginId = device.body.data.loginId;
  for (const body of [
    { ...start, mode: 'unknown' },
    { provider: 'workbuddy', action: 'start', mode: 'browser' },
    { provider: 'codex', action: 'poll', loginId, mode: 'device' },
    { provider: 'codex', action: 'cancel', loginId, mode: 'browser' },
  ]) {
    const result = await run(body);
    assert.equal(result.status, 400);
    assert.equal(result.body.message, 'MODEL_SERVICE_LOGIN_INVALID');
  }
  assert.equal(aborted(), false);
  assert.equal((await run({ provider: 'codex', action: 'cancel', loginId })).body.data.state, 'cancelled');
  assert.equal(aborted(), true);
});

test('poll claims the approved login once, without returning the grant or replaying a save', async t => {
  const { login, ready, saved } = attempt(t);
  const { loginId } = await login.update(start, allow);
  const poll = { action: 'poll', loginId, provider: 'codex' };
  assert.deepEqual(await login.update(poll, allow), { state: 'waiting' });
  await assert.rejects(login.update({ ...poll, provider: 'workbuddy' }, allow), /EXPIRED/);
  ready.resolve(grant('one'));
  await ready.promise;
  assert.equal(saved(), 0);
  const result = await Promise.all([login.update(poll, allow), login.update(poll, allow)]);
  assert.deepEqual(result[0], { state: 'connected', username: 'one', accountId: start.accountId });
  assert.deepEqual(result[1], result[0]);
  assert.deepEqual(await login.update(poll, allow), result[0]);
  assert.equal(saved(), 1);
});

for (const reason of ['cancel', 'shutdown', 'revoked']) test(reason + ' cannot persist a late approval', async t => {
  const { login, ready, lifecycle, saved, aborted } = attempt(t);
  const { loginId } = await login.update(start, allow);
  const body = { loginId, provider: 'codex' };
  if (reason === 'shutdown') lifecycle.abort();
  if (reason === 'cancel') await login.update({ ...body, action: 'cancel' }, allow);
  ready.resolve(grant('one'));
  await ready.promise;
  await assert.rejects(login.update({ ...body, action: 'poll' }, reason === 'revoked' ? () => { throw Error('revoked'); } : allow));
  if (reason !== 'revoked') assert.equal(aborted(), true);
  assert.equal(saved(), 0);
});

test('public login checks access and both identity headers and hides internal errors', async () => {
  let allowed = false;
  const [op] = subscriptionLoginOperations({ subscriptionLogin() { throw Error('private'); } }, f => f(),
    { applicationGenerationId: 'g', managerInstanceId: 'm' }, () => { if (!allowed) throw Error('MODEL_SERVICE_ACCESS_DENIED'); });
  const headers = { 'x-rabiroute-expected-application-generation-id': 'g' };
  const run = () => op.handler({ body: start, request: { headers } });
  assert.equal((await run()).status, 403);
  allowed = true;
  assert.equal((await run()).status, 409);
  headers['x-rabiroute-expected-manager-instance-id'] = 'm';
  const result = await run();
  assert.equal(result.status, 503);
  assert.equal(result.headers['cache-control'], 'no-store');
  assert.ok(!JSON.stringify(result).includes('private'));
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { startWorkBuddyLogin } from './src/workbuddy-account-login.mjs';

const root = 'https://www.codebuddy.cn';
const start = { code: 0, data: { state: 'sample', authUrl: root + '/login?state=sample&platform=workbuddy' } };
const token = { code: 0, data: { accessToken: 'test-only', domain: 'www.codebuddy.cn' } };
const account = { code: 0, data: { uid: 'uid-1', nickname: 'Test user' } };
const errorIs = reason => error => error.message === 'MODEL_SERVICE_WORKBUDDY_LOGIN_' + reason;

function setup(responses, options) {
  const calls = [];
  const request = async (provider, url, account, signal, consume, body, headers, config) => {
    calls.push({ provider, url, account, signal, body, headers, config });
    const value = responses.shift();
    if (value instanceof Error) throw value;
    if (typeof value === 'function') return value(signal);
    if (!value) throw Error('Unexpected request');
    return value;
  };
  return { calls, begin: () => startWorkBuddyLogin({ request, pollMs: 1, ...options }) };
}

test('browser login keeps polling the issued state after a transient failure and yields a profile-bound grant', async () => {
  const issued = { code: 200, data: {
    access_token: 'test-only', refresh_token: 'test-refresh', domain: 'https://codebuddy.cn/',
    expires_in: 3600, refresh_expires_at: 2111111111,
  } };
  const { calls, begin } = setup([
    start, Error('a request URL containing confidential state'), { code: 12151 }, issued,
    { code: 0, data: { uid: 721, nickname: 'Test user', enterpriseId: 'example' } },
  ]);
  const { verificationUrl, completion } = await begin();
  assert.equal(verificationUrl, root + '/login?platform=workbuddy&state=sample');
  const grant = await completion;
  assert.deepEqual(grant, {
    id: '721', username: 'Test user', enterpriseId: 'example', domain: 'codebuddy.cn',
    accessToken: 'test-only', refreshToken: 'test-refresh', updatedAt: grant.updatedAt,
    expiresAt: grant.updatedAt + 3600_000, refreshExpiresAt: 2111111111000,
  });
  assert.deepEqual(calls.map(call => call.url), [
    '/auth/state?platform=workbuddy', ...Array(3).fill('/auth/token?state=sample'), '/account',
  ].map(path => root + '/v2/plugin' + path));
  assert.ok(calls.every(call => call.config.useMachineProxy && call.headers.accept === 'application/json'));
  assert.equal(calls[0].body, '{}');
  assert.ok(calls.slice(1).every(call => call.body === undefined));
  assert.ok(calls.slice(0, -1).every(call => !call.account.accessToken));
  assert.equal(calls.at(-1).account.accessToken, 'test-only');
  assert.equal(calls.at(-1).headers['x-domain'], 'codebuddy.cn');
});

test('only the domestic login page may open and the state cannot be swapped or duplicated', async () => {
  for (const authUrl of [
    'https://www.codebuddy.cn.invalid/login?state=sample',
    'http://www.codebuddy.cn/login?state=sample',
    'https://name@www.codebuddy.cn/login?state=sample',
    root + '/redirect?state=sample', root + '/login?state=other', root + '/login?state=sample&state=sample',
  ]) {
    const { calls, begin } = setup([{ code: 0, data: { state: 'sample', authUrl } }]);
    await assert.rejects(begin(), errorIs('INVALID'));
    assert.equal(calls.length, 1);
  }
  const { begin } = setup([{ code: 0, data: { state: 'x/y&z', authUrl: root + '/login?state=x%2Fy%26z&next=other' } }, token, account]);
  const { verificationUrl, completion } = await begin();
  assert.equal(verificationUrl, root + '/login?platform=workbuddy&state=x%2Fy%26z');
  assert.equal((await completion).id, 'uid-1');
});

test('a missing profile can use the alternate provider profile but never creates an anonymous identity', async () => {
  const missing = { code: 12151, data: {} };
  const { calls, begin } = setup([start, token, missing, account]);
  const grant = await (await begin()).completion;
  assert.equal(grant.id, 'uid-1');
  assert.equal(grant.expiresAt, 0);
  assert.equal(calls.at(-1).url, root + '/v2/plugin/login/account');
  await assert.rejects((await setup([start, token, missing, missing]).begin()).completion, errorIs('IDENTITY_REQUIRED'));
});

test('empty polls remain pending and an unavailable profile route can use the second route', async () => {
  const { calls, begin } = setup([start, { code: 0, data: {} }, token, Error('upstream route missing'), account]);
  const grant = await (await begin()).completion;
  assert.equal(grant.id, 'uid-1');
  assert.equal(calls.length, 5);
});

test('accept an explicit provider identity in a successful token response if both profile replies are empty', async () => {
  const issued = { code: 0, data: { ...token.data, uid: 'uid-2', expiresAt: 2111111111000 } };
  const missing = { code: 12151 };
  const grant = await (await setup([start, issued, missing, missing]).begin()).completion;
  assert.equal(grant.id, 'uid-2');
  assert.equal(grant.expiresAt, 2111111111000);
  assert.equal(grant.username, undefined);
});

test('foreign domains and malformed grants stop before any profile request', async () => {
  for (const data of [{ ...token.data, domain: 'codebuddy.ai' }, { accessToken: 'x\r\ny' }, { accessToken: 123 }]) {
    const { calls, begin } = setup([start, { code: 0, data }]);
    await assert.rejects((await begin()).completion, errorIs('INVALID'));
    assert.equal(calls.length, 2);
  }
});

test('cancellation interrupts a pending login and never exposes the cancellation reason', async () => {
  const controller = new AbortController();
  const { calls, begin } = setup([start], { signal: controller.signal, pollMs: 60_000 });
  const { completion } = await begin();
  controller.abort(Error('private cancellation detail'));
  await assert.rejects(completion, errorIs('CANCELLED'));
  await assert.rejects(begin(), errorIs('CANCELLED'));
  assert.equal(calls.length, 1);
});

test('cancellation wins over a late successful profile response', async () => {
  const controller = new AbortController();
  const { begin } = setup([start, token, () => { controller.abort(); return account; }], { signal: controller.signal });
  await assert.rejects((await begin()).completion, errorIs('CANCELLED'));
});

test('the session deadline stops pending sign-ins and errors never include provider details', async () => {
  const { begin } = setup([start], { pollMs: 60_000, timeoutMs: 20 });
  await assert.rejects((await begin()).completion, errorIs('TIMEOUT'));
  const failure = Error('test-only provider detail');
  await assert.rejects(setup([failure]).begin(), errorIs('UNAVAILABLE'));
  const retry = setup([start, failure, failure, failure]);
  await assert.rejects((await retry.begin()).completion, errorIs('UNAVAILABLE'));
  assert.equal(retry.calls.length, 4);
});

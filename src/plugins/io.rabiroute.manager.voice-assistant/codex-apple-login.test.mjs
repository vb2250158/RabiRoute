import test from 'node:test';
import assert from 'node:assert/strict';
import { createSubscriptionLogin } from './src/subscription-login.mjs';
import { subscriptionLoginOperations } from './src/subscription-login-operations.mjs';
import { appleMailbox, plainMailbox } from './src/codex-apple-login.mjs';

const input = { provider: 'codex', action: 'start', mode: 'apple', email: 'Example+1@example.org' };
const token = claims => 'fixture.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture';
const relay = 'sample@privaterelay.appleid.com';
const grant = email => ({ idToken: token({ email }), username: 'unrelated display name' });
const identity = { applicationGenerationId: 'g', managerInstanceId: 'm' };
const headers = { 'x-rabiroute-expected-application-generation-id': 'g', 'x-rabiroute-expected-manager-instance-id': 'm' };
function setup(t, options = {}) {
  const stop = new AbortController();
  t.after(() => stop.abort());
  const ready = Promise.withResolvers(), consent = Promise.withResolvers();
  const seen = { opens: 0, saves: 0, reviews: 0 };
  const session = createSubscriptionLogin({
    signal: stop.signal,
    drivers: { codex: {
      async start({ mode, signal }) {
        assert.equal(mode, 'browser');
        seen.signal = signal;
        return { verificationUrl: 'private-challenge', completion: ready.promise };
      },
      async save(value, authorize, expectedId, policy) {
        authorize();
        assert.deepEqual(policy, { addOnly: true });
        assert.equal(expectedId, undefined);
        seen.saves++;
        seen.email = value.username;
        if (options.conflict) throw Error('MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_EXISTS');
        return { id: 'a'.repeat(64), username: value.username };
      },
    } },
    async openApple(url) {
      assert.equal(url, 'private-challenge');
      if (options.failed) throw Error('private-launch-failure');
      seen.opens++;
    },
    async confirmRelay(expected, actual) {
      assert.equal(expected, options.email ?? input.email.toLowerCase());
      assert.equal(actual, relay);
      seen.reviews++;
      if (options.timeoutOnce && seen.reviews === 1) return 'timeout';
      return consent.promise;
    },
  });
  const [route] = subscriptionLoginOperations({ subscriptionLogin: session.update }, f => f(), identity, () => {});
  const send = (body, h = headers) => route.handler({ body, request: { headers: h } });
  async function begin(email) {
    const { body, status } = await send(options.email ? { ...input, email: options.email } : input);
    assert.equal(status, 200);
    assert.equal(body.data.step, 'chooseApple');
    assert.equal(JSON.stringify(body).includes('private-challenge'), false);
    assert.equal(JSON.stringify(body).includes(input.email), false);
    if (email) ready.resolve(grant(email));
    return { action: 'poll', provider: 'codex', loginId: body.data.loginId };
  }
  return { send, begin, seen, ready, consent, stop };
}

test('Apple addition accepts only an address and Codex start without a renewal target', async t => {
  const { seen, send } = setup(t);
  for (const email of [undefined, true, 1, '', 'a@b', 'a@b.co----value', 'a@b.co\n', 'a..b@c.com',
    'a@b.co extra', 'a@a.test,b@b.test', 'https://abc@test.example', 'a@' + 'z'.repeat(64) + '.org']) {
    assert.equal(plainMailbox(email), undefined);
    assert.equal((await send({ ...input, email })).status, 400);
  }
  for (const change of [{ mode: 'browser' }, { mode: 'device' }, { provider: 'workbuddy' },
    { action: 'poll' }, { accountId: 'a'.repeat(64) }]) {
    assert.equal((await send({ ...input, ...change })).status, 400);
  }
  assert.equal((await send(input, {})).status, 409);
  assert.equal(seen.opens, 0);
});

test('checked address comes from consistent email claims, not a display name', () => {
  assert.equal(appleMailbox({ username: input.email }), undefined);
  assert.equal(appleMailbox({ idToken: token({ email: input.email, email_verified: false }) }), undefined);
  assert.equal(appleMailbox({ ...grant('first@example.org'), accessToken: token({ email: relay }) }), undefined);
  assert.equal(appleMailbox({ accessToken: token({ 'https://api.openai.com/profile': { email: input.email } }) }), input.email.toLowerCase());
});

test('opens once, refuses overlapping attempts and commits once only after an authorized poll', async t => {
  const { begin, seen, send, ready } = setup(t);
  const poll = await begin();
  assert.equal((await send(input)).body.message, 'MODEL_SERVICE_LOGIN_BUSY');
  assert.equal((await send(poll)).body.data.step, 'chooseApple');
  ready.resolve(grant(input.email.toLowerCase()));
  assert.equal((await send(poll, {})).status, 409);
  assert.equal(seen.saves, 0);
  const [a, b] = await Promise.all([send(poll), send(poll)]);
  assert.deepEqual(a, b);
  assert.deepEqual(a.body.data, { state: 'connected', accountId: 'a'.repeat(64), relayConfirmed: false });
  assert.equal(seen.email, input.email.toLowerCase());
  assert.equal(seen.saves, 1);
  assert.equal(seen.opens, 1);
  assert.equal(seen.reviews, 0);
});

test('wrong browser session or a lookalike relay address never saves', async t => {
  for (const email of ['other@example.org', relay + '.example.org', 'alias@fakeprivaterelay.appleid.com']) {
    const { begin, send, seen } = setup(t);
    assert.equal((await send(await begin(email))).body.message, 'MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_MISMATCH');
    assert.equal(seen.saves + seen.reviews, 0);
    assert.ok(seen.signal.aborted);
  }
});

for (const decision of ['confirm', 'decline', 'cancel', 'shutdown', 'error']) {
  test('Apple relay needs one local review and a fresh poll - ' + decision, async t => {
    const { send, begin, seen, consent, stop } = setup(t);
    const poll = await begin(relay);
    for (const result of await Promise.all([send(poll), send(poll)])) {
      assert.deepEqual(result.body.data, { state: 'waiting', step: 'confirmRelay' });
    }
    assert.equal(seen.reviews, 1);
    if (decision === 'cancel') await send({ ...poll, action: 'cancel' });
    if (decision === 'shutdown') stop.abort();
    if (decision === 'error') consent.reject(Error('private-message'));
    else consent.resolve(decision !== 'decline');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(seen.saves, 0);
    assert.equal((await send(poll, {})).status, 409);
    const result = await send(poll);
    if (decision === 'confirm') {
      assert.equal(result.body.data.relayConfirmed, true);
      assert.equal(seen.email, relay);
      assert.equal(seen.saves, 1);
    } else {
      assert.equal(seen.saves, 0);
      if (decision === 'decline') assert.equal(result.body.data.state, 'cancelled');
      else assert.notEqual(result.status, 200);
    }
    assert.ok(!JSON.stringify(result).includes('private'));
  });
}

test('an expected relay address still needs review and a declined review frees the next login without a poll', async t => {
  const { send, begin, seen, consent } = setup(t, { email: relay });
  const poll = await begin(relay);
  assert.equal((await send(poll)).body.data.step, 'confirmRelay');
  const first = seen.signal;
  consent.resolve(false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(first.aborted, true);
  assert.equal((await send(input)).status, 200);
  assert.equal((await send(poll)).body.data.state, 'cancelled');
  assert.equal(seen.saves, 0);
});

test('missed prompt can be reopened once without reauthentication or an implicit approval', async t => {
  const { begin, send, consent, seen } = setup(t, { timeoutOnce: true });
  const poll = await begin(relay);
  const reopen = { ...poll, reopenConfirmation: true };
  assert.equal((await send(reopen)).status, 400);
  assert.equal((await send(poll)).body.data.step, 'confirmRelay');
  for (let n = 0; n < 3; n++) {
    const { body } = await send(poll);
    assert.equal(body.data.step, 'confirmationTimedOut');
    assert.ok(body.data.expiresAt > Date.now());
  }
  assert.equal(seen.reviews, 1);
  assert.equal((await send(reopen, {})).status, 409);
  for (const response of await Promise.all([send(reopen), send(reopen)])) {
    assert.equal(response.body.data.step, 'confirmRelay');
  }
  assert.equal(seen.opens, 1);
  assert.equal(seen.reviews, 2);
  assert.equal(seen.saves, 0);
  consent.resolve(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await send(poll)).body.data.relayConfirmed, true);
  assert.equal(seen.saves, 1);
});

test('a manual sign-in can proceed after a missed confirmation and cannot reopen it', async t => {
  const { begin, send, seen } = setup(t, { timeoutOnce: true });
  const poll = await begin(relay);
  await send(poll);
  const manual = { action: 'start', mode: 'browser', provider: 'codex' };
  assert.equal((await send({ ...manual, reopenConfirmation: true })).status, 400);
  const next = await send(manual);
  assert.equal(next.status, 200);
  assert.notEqual(next.body.data.loginId, poll.loginId);
  assert.equal((await send({ ...poll, loginId: next.body.data.loginId, reopenConfirmation: true })).status, 400);
  assert.equal((await send({ ...poll, action: 'cancel' })).body.data.state, 'cancelled');
  assert.equal((await send({ ...poll, reopenConfirmation: true })).body.message, 'MODEL_SERVICE_LOGIN_EXPIRED');
  assert.equal(seen.saves, 0);
});

test('duplicate and browser failures are sanitized and close the attempt', async t => {
  const first = setup(t, { conflict: true });
  assert.equal((await first.send(await first.begin(input.email))).body.message, 'MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_EXISTS');
  const second = setup(t, { failed: true });
  assert.equal((await second.send(input)).body.message, 'MODEL_SERVICE_LOGIN_FAILED');
  assert.ok(second.seen.signal.aborted);
});

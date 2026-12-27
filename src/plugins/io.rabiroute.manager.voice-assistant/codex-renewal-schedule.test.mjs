import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { Readable } from 'node:stream';
import { codexRenewalSchedule } from './src/codex-renewal-schedule.mjs';
import { codexDenial, needsCodexLogin } from './src/codex-authorization.mjs';
import { refreshSubscriptionAccount } from './src/subscription-oauth.mjs';

test('the published owner coalesces ticks, retries transient errors and releases its timer on retirement', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  const release = Promise.withResolvers();
  let calls = 0, leases = 0;
  const events = [];
  const schedule = codexRenewalSchedule({
    source: { async renewDue() {
      if (++calls === 1) throw Error('do not publish server response');
      await release.promise;
      return { renewed: 2, failed: 1, ignored: 'private' };
    } },
    signal: controller.signal, readOnly: () => false, publish: (name, data) => events.push([name, data]),
  });
  const run = cb => { leases++; return cb(); };
  schedule.start(run);
  schedule.start(run);
  t.mock.timers.tick(5_000);
  await setImmediate();
  assert.equal(calls, 1);
  t.mock.timers.tick(300_000);
  await setImmediate();
  t.mock.timers.tick(600_000);
  await setImmediate();
  assert.equal(calls, 2);
  controller.abort();
  release.resolve();
  await schedule.stop();
  t.mock.timers.tick(600_000);
  await setImmediate();
  assert.equal(leases, 2);
  assert.deepEqual(events, [
    ['codex_subscription_renewal_failed', { code: 'RENEWAL_UNAVAILABLE' }],
    ['codex_subscription_renewal', { renewed: 2, failed: 1 }],
  ]);
});

test('read-only activations never start a renewal', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let attempts = 0;
  const schedule = codexRenewalSchedule({ source: {}, signal: new AbortController().signal,
    readOnly: () => true, publish() {} });
  schedule.start(() => { attempts++; });
  t.mock.timers.tick(86_400_000);
  await setImmediate();
  assert.equal(attempts, 0);
  await schedule.stop();
});

test('explicit grant rejections are distinct from network, policy and unrecognised upstream errors', async () => {
  for (const [status, body, issue, terminal] of [
    [401, { error: { code: 'refresh_token_expired' } }, 'refresh_expired', true],
    [400, { error: { code: 'refresh_token_reused' } }, 'refresh_reused', true],
    [401, { error: { code: 'refresh_token_invalidated' } }, 'refresh_revoked', true],
    [401, { error: { code: 'token_revoked' } }, 'refresh_revoked', true],
    [400, { error: 'invalid_grant' }, 'refresh_invalid', true],
    [403, { error: { code: 'unsupported_country_region_territory' } }, 'region_restricted', false],
    [403, '<html>not JSON</html>', 'access_denied', false],
    [400, { error: 'invalid_request' }, 'refresh_unavailable', false],
    [401, { error: { code: 'unknown', message: 'private' } }, 'refresh_unavailable', false],
    [401, { error: { code: 'refresh_token_reused', message: 'private'.repeat(3000) } }, 'refresh_unavailable', false],
  ]) {
    const stream = Object.assign(Readable.from([JSON.stringify(body)]), { statusCode: status });
    const error = await codexDenial(stream, true);
    assert.equal(error.quotaIssue, issue);
    assert.equal(needsCodexLogin(issue), terminal);
    assert.doesNotMatch(JSON.stringify(error), /private|unknown|<html>/);
  }
});

test('Codex can use the new access token expiry when a rotation omits expires_in', async () => {
  const exp = Math.floor(Date.now() / 1000) + 300;
  const access_token = 'test.' + Buffer.from(JSON.stringify({ exp })).toString('base64url') + '.test';
  const next = await refreshSubscriptionAccount('codex', { refreshToken: 'fixture' }, undefined,
    async () => ({ access_token, refresh_token: 'fixture-next' }));
  assert.equal(next.expiresAt, exp * 1000);
  assert.equal(next.refreshToken, 'fixture-next');
});

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createQuotaSnapshots } from './src/quota-snapshots.mjs';
import { readSubscriptionQuotas } from './src/subscription-quota.mjs';

const quota = remainingPercent => ({ buckets: [{ id: 'main', name: null,
  windows: [{ remainingPercent, durationMinutes: 300, resetsAt: null }] }] });
const noQuota = { buckets: [] };

test('preview persists normalized values across restarts, while account and connection changes invalidate them', async t => {
  const root = await mkdtemp(join(tmpdir(), 'rabi-model-quota-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'previews.json');
  const data = [
    [['opencode-go', 'connection-1'], 'fixture-key', quota(75)],
    [['workbuddy'], 'fixture-personal', { buckets: [], credits: [{ remaining: 600, resetsAt: null }] }],
    [['codex', 'first'], 'codex-first', quota(60)],
    [['codex', 'second'], 'codex-second', quota(20)],
    [['grok', 'account'], 'grok-account', quota(50)],
  ];
  const store = createQuotaSnapshots({ file });
  for (const [slot, identity, value] of data) {
    assert.deepEqual(await store.resolve(slot, identity, async () => value), value);
  }
  await store.flush();
  const contents = await readFile(file, 'utf8');
  assert.doesNotMatch(contents, /fixture-key|fixture-personal|codex-first|grok-account/);
  const reopened = createQuotaSnapshots({ file });
  const noUpstream = () => assert.fail('preview must not make an upstream usage request');
  for (const [slot, identity, value] of data) {
    assert.deepEqual(await reopened.resolve(slot, identity, noUpstream, { preview: true }), { ...value, stale: true });
  }
  assert.deepEqual(await reopened.resolve(data[0][0], 'replacement-key', noUpstream, { preview: true }), noQuota);
  assert.deepEqual(await reopened.resolve(data[0][0], data[0][1], noUpstream, { preview: true }), noQuota);
  assert.deepEqual(await reopened.resolve(data[1][0], 'fixture-enterprise', noUpstream, { preview: true }), noQuota);
  await reopened.retain('codex', [data[3][0]]);
  assert.deepEqual(await reopened.resolve(data[2][0], data[2][1], noUpstream, { preview: true }), noQuota);
  await reopened.flush();
});

test('transient failure preserves only the failing account preview and denial clears its last success', async () => {
  const snapshots = createQuotaSnapshots();
  const opts = { snapshots, provider: 'codex' };
  const accounts = [{ id: 'a' }, { id: 'b' }];
  await readSubscriptionQuotas(accounts, async () => quota(60).buckets, undefined, undefined, opts);
  const retry = await readSubscriptionQuotas(accounts, async account => {
    if (account.id === 'a') throw Error('timeout');
    return quota(90).buckets;
  }, undefined, undefined, opts);
  assert.deepEqual(retry.accounts, [
    { number: 1, ...quota(60), stale: true },
    { number: 2, ...quota(90) },
  ]);
  const denied = await readSubscriptionQuotas(accounts, async account => {
    if (account.id === 'a') throw Error('MODEL_SERVICE_CODEX_SIGNIN_REQUIRED');
    return quota(90).buckets;
  }, undefined, undefined, opts);
  assert.deepEqual(denied.accounts[0], { number: 1, buckets: [], unavailable: true, authorizationRequired: true });
  const reopened = await readSubscriptionQuotas(accounts, () => assert.fail('preview is a local read'),
    undefined, undefined, { ...opts, preview: true });
  assert.deepEqual(reopened.accounts, [{ number: 1, buckets: [] }, { number: 2, ...quota(90), stale: true }]);
});

test('a snapshot from a completed quota window is excluded even before its cache expires', async () => {
  let clock = Date.parse('2026-12-09T00:00:00Z');
  const snapshots = createQuotaSnapshots({ now: () => clock });
  const slot = ['grok', 'account'];
  const value = quota(50);
  value.buckets[0].windows[0].resetsAt = new Date(clock + 1000).toISOString();
  await snapshots.resolve(slot, 'account', async () => value);
  clock += 1000;
  assert.deepEqual(await snapshots.resolve(slot, 'account', () => assert.fail(), { preview: true }), noQuota);
});

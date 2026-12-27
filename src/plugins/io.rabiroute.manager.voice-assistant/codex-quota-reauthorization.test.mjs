import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDshSubscriptionAccountSource } from './src/dsh-subscription-import.mjs';
import { codexSubscriptionServices } from './src/codex-subscription-services.mjs';
import { createQuotaSnapshots } from './src/quota-snapshots.mjs';

test('renew a rejected owned quota grant once without refreshing forbidden or removed accounts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rabi-codex-quota-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const grants = ['a', 'b', 'c'].map(accountId => ({
    id: accountId.repeat(64), accountId, accessToken: 'test', provider: 'codex', refreshToken: 'test-refresh',
    expiresAt: Date.now() + 300000, models: [],
  }));
  const renewed = [];
  const source = createDshSubscriptionAccountSource({
    provider: 'codex', manage: true, dshHome: dir, snapshotFile: join(dir, 'snapshot.json'),
    protect: value => value, unprotect: value => value, assertWritable: () => true,
    refresh: async (_, account) => {
      renewed.push(account.accountId);
      return { ...account, accessToken: 'renewed' };
    },
  });
  await source.importAccounts(grants, () => {});
  const services = codexSubscriptionServices({
    importedAccounts: source, snapshots: createQuotaSnapshots({}),
    readQuota: async account => {
      if (account.accountId !== 'c' && account.accessToken !== 'renewed') {
        throw Object.assign(Error('MODEL_SERVICE_CODEX_SIGNIN_REQUIRED'), { status: account.accountId === 'a' ? 401 : 403 });
      }
      return [{ id: 'test', windows: [{ remainingPercent: 80 }] }];
    }
  });
  const signal = new AbortController().signal;
  await services.quota(signal, true);
  assert.deepEqual(renewed, []);
  const result = await services.quota(signal);
  assert.deepEqual(result.accounts.map(account => Boolean(account.authorizationRequired)), [false, false, false]);
  assert.equal(result.accounts[1].quotaIssue, 'access_denied');
  assert.equal((await source.renewRejected(grants[0], signal)).accessToken, 'renewed');
  await source.update('remove', grants[1].id, () => {});
  assert.equal(await source.renewRejected(grants[1], signal), undefined);
  assert.deepEqual(renewed, ['a']);
});

async function fixture(t, refresh, readQuota, overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'rabi-renewal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const options = { provider: 'codex', manage: true, dshHome: dir, codexHome: dir, snapshotFile: join(dir, 'vault'),
    protect: value => value, unprotect: value => value, assertWritable: () => true, refresh };
  const source = createDshSubscriptionAccountSource(options);
  const grant = { accountId: 'workspace', username: 'sample@example.invalid', accessToken: 'test-only-old',
    refreshToken: 'test-only-rotate', expiresAt: Date.now() + 300_000, ...overrides };
  const { id } = await source.saveLogin(grant, () => {});
  const snapshots = createQuotaSnapshots();
  const service = codexSubscriptionServices({ importedAccounts: source, snapshots, readQuota });
  const row = async preview => (await service.quota(undefined, preview)).accounts[0];
  return { source, id, grant, row, service, reopen: () => createDshSubscriptionAccountSource(options) };
}

const rejected = () => Object.assign(Error('MODEL_SERVICE_CODEX_SIGNIN_REQUIRED'), { status: 401 });
const ok = [{ id: 'regular', windows: [{ remainingPercent: 70 }] }];

test('an expired grant does not rotate during preview and keeps stale quota on network failure', async t => {
  let attempts = 0;
  const f = await fixture(t, async (_, account) => {
    if (++attempts === 1) throw Error('private network exception');
    return { ...account, accessToken: 'test-only-new', refreshToken: 'test-only-next', expiresAt: Date.now() + 300_000 };
  }, async () => ok);
  await f.row();
  let clock = f.grant.expiresAt;
  t.mock.method(Date, 'now', () => clock);
  assert.equal((await f.row(true)).stale, true);
  assert.equal(attempts, 0);
  const row = await f.row();
  assert.equal(row.stale, true);
  assert.equal(row.quotaIssue, 'refresh_unavailable');
  assert.ok(!row.authorizationRequired);
  assert.equal((await f.source.roster()).accounts[0].authorizationRequired, false);
  assert.equal((await f.row()).quotaIssue, row.quotaIssue);
  assert.equal(attempts, 1);
  clock += 61_000;
  assert.deepEqual((await f.row()).buckets, ok);
  assert.equal(attempts, 2);
  assert.equal((await f.reopen()())[0].refreshToken, 'test-only-next');
});

test('401 with transient renewal failure never turns into a sign-in prompt or leaks response text', async t => {
  let attempts = 0;
  const f = await fixture(t, async () => {
    attempts++;
    throw Object.assign(Error('private-detail'), { status: 403, quotaIssue: 'region_restricted' });
  }, async () => { throw rejected(); });
  for (const row of await Promise.all([f.row(), f.row()])) {
    assert.equal(row.quotaIssue, 'region_restricted');
    assert.equal(row.unavailable, true);
    assert.ok(!row.authorizationRequired);
    assert.doesNotMatch(JSON.stringify(row), /private-detail|test-only-/);
  }
  assert.equal(attempts, 1);
  assert.equal((await f.row()).quotaIssue, 'region_restricted');
  assert.equal(attempts, 1);
});

test('a rejected refresh grant is isolated until the grant changes, including when local expiry is in the future', async t => {
  let attempts = 0;
  const f = await fixture(t, async () => {
    attempts++;
    throw Object.assign(Error('MODEL_SERVICE_CODEX_SIGNIN_REQUIRED'), { quotaIssue: 'refresh_reused' });
  }, async account => { if (account.accessToken === 'test-only-old') throw rejected(); return ok; });
  const first = await f.row();
  assert.equal(first.quotaIssue, 'refresh_reused');
  assert.equal(first.authorizationRequired, true);
  assert.equal((await f.source.roster()).accounts[0].authorizationRequired, true);
  assert.deepEqual(await f.source(), []);
  const later = Date.now() + 90_000;
  t.mock.method(Date, 'now', () => later);
  assert.equal((await f.row()).authorizationRequired, true);
  const reopened = f.reopen();
  assert.equal((await reopened.roster()).accounts[0].authorizationRequired, true);
  const displayed = await codexSubscriptionServices({ importedAccounts: reopened, snapshots: createQuotaSnapshots() }).quota(undefined, true);
  assert.equal(displayed.accounts[0].quotaIssue, 'refresh_reused');
  await reopened.renewDue();
  assert.deepEqual(await reopened(), []);
  assert.equal(attempts, 1);
  await f.source.saveLogin({ ...f.grant, accessToken: 'test-only-replaced', refreshToken: 'test-only-replaced' }, () => {}, f.id);
  assert.deepEqual((await f.row()).buckets, ok);
  assert.equal((await f.source.roster()).accounts[0].authorizationRequired, false);
});

test('catalog, quota and search coalesce rejection of the same login and store the new grant once', async t => {
  let attempts = 0;
  const f = await fixture(t, async (_, account) => {
    attempts++;
    return { ...account, accessToken: 'test-only-new', refreshToken: 'test-only-rotated' };
  }, async account => { if (account.accessToken === 'test-only-old') throw rejected(); return ok; });
  const catalog = codexSubscriptionServices({ importedAccounts: f.source,
    discoverModels: async account => {
      if (account.accessToken === 'test-only-old') throw rejected();
      return [{ id: 'test-only-model', name: 'Model' }];
    },
    searchAccount: async account => ({summary: account.accessToken === 'test-only-new' ? 'updated' : 'outdated'}) });
  const [rows, row] = await Promise.all([catalog.list(), f.row()]);
  assert.equal(rows.length, 1);
  assert.equal((await catalog.search(rows[0].id, 'query')).summary, 'updated');
  assert.deepEqual(row.buckets, ok);
  assert.equal(attempts, 1);
  assert.equal((await f.reopen()())[0].refreshToken, 'test-only-rotated');
});

const day = 24 * 60 * 60 * 1000;

test('retirement completes the accepted rotation but never starts the next account', async t => {
  let now = Date.now(), accepting = true, attempts = 0;
  t.mock.method(Date, 'now', () => now);
  const f = await fixture(t, async (_, account) => {
    attempts++;
    accepting = false;
    return { ...account, accessToken: 'test-only-rotated', refreshToken: 'test-only-next' };
  }, async () => ok, { expiresAt: now + 5 * day });
  await f.source.saveLogin({ ...f.grant, username: 'other@example.invalid', accountId: 'other', refreshToken: 'other' }, () => {});
  now += day;
  assert.deepEqual(await f.source.renewDue(() => accepting), { renewed: 1, failed: 0 });
  assert.equal(attempts, 1);
  assert.equal((await f.reopen()())[0].refreshToken, 'test-only-next');
  let reads = 0;
  const preview = await codexSubscriptionServices({ importedAccounts: f.source, readQuota: async () => { reads++; return ok; } }).quota(undefined, true);
  assert.equal(preview.accounts.length, 2);
  assert.equal(reads, 0);
});

test('a failed daily rotation preserves a working access token but never replays a revoked grant', async t => {
  let now = Date.now(), calls = 0;
  t.mock.method(Date, 'now', () => now);
  const f = await fixture(t, async () => {
    calls++;
    throw Object.assign(Error('private'), { quotaIssue: 'refresh_revoked' });
  }, async () => ok, { expiresAt: now + 3 * day });
  now += day;
  assert.deepEqual(await f.source.renewDue(), { renewed: 0, failed: 1 });
  assert.deepEqual((await f.row()).buckets, ok);
  const reopened = f.reopen();
  await reopened.renewDue();
  assert.equal(calls, 1);
  const service = codexSubscriptionServices({ importedAccounts: reopened, readQuota: async () => { throw rejected(); } });
  assert.equal((await service.quota()).accounts[0].quotaIssue, 'refresh_revoked');
  assert.equal((await f.reopen().roster()).accounts[0].authorizationRequired, true);
  assert.equal(calls, 1);
  await reopened.saveLogin({ ...f.grant, accessToken: 'replacement', refreshToken: 'replacement' }, () => {}, f.id);
  assert.equal((await f.reopen().roster()).accounts[0].authorizationRequired, false);
});

test('an unavailable grant in a cached catalog does not misreport a network failure as a sign-in failure', async t => {
  const f = await fixture(t, async () => { throw Error('offline'); }, async () => { throw rejected(); });
  const service = codexSubscriptionServices({ importedAccounts: f.source, discoverModels: async () => [{ id: 'test-only-model', name: 'Model' }] });
  const [row] = await service.list();
  assert.equal((await f.row()).quotaIssue, 'refresh_unavailable');
  await assert.rejects(service.search(row.id, 'query'), { quotaIssue: 'refresh_unavailable' });
  await assert.rejects(service.generate(row.id, 'prompt', []), { quotaIssue: 'refresh_unavailable' });
  await assert.rejects(service.batchRow(row.id, row.model), { quotaIssue: 'refresh_unavailable' });
});

test('daily maintenance renews idle grants once across restart, catches up after sleep and respects removal', async t => {
  let now = Date.now(), calls = 0;
  t.mock.method(Date, 'now', () => now);
  const f = await fixture(t, async (_, account) => ({
    ...account, accessToken: 'test-only-new-' + (++calls), refreshToken: 'test-only-refresh-' + calls, expiresAt: now + 10 * day,
  }), async () => ok, { expiresAt: now + 10 * day });
  now += day - 1;
  await f.source.renewDue();
  assert.equal(calls, 0);
  now++;
  await Promise.all([f.source.renewDue(), f.source.renewDue(), f.row()]);
  assert.equal(calls, 1);
  const restart = f.reopen();
  await restart.renewDue();
  assert.equal(calls, 1);
  now += 4 * day;
  await restart.renewDue();
  assert.equal(calls, 2);
  assert.equal((await f.reopen()())[0].lastRenewedAt, now);
  await restart.update('remove', f.id, () => {});
  now += day;
  await restart.renewDue();
  assert.equal(calls, 2);
});

test('legacy grants use issuance time, skip missing refresh tokens and isolate failures without losing live quota', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const seen = [];
  const f = await fixture(t, async (_, account) => {
    seen.push(account.accountId);
    if (account.accountId === 'a') throw Error('offline');
    return { ...account, accessToken: 'rotated', expiresAt: now + 10 * day };
  }, async () => ok, { expiresAt: now + 10 * day });
  const token = at => 'fixture.' + Buffer.from(JSON.stringify({ iat: Math.floor(at / 1000) })).toString('base64url') + '.test';
  await f.source.importAccounts(['a','b','c','d'].map(id => ({
    provider: 'codex', id: id.repeat(64), accountId: id, username: id + '@example.invalid',
    accessToken: id === 'd' ? 'legacy' : token(id === 'b' ? now : now - 2 * day),
    ...(id !== 'c' && { refreshToken: 'test-only-' + id }), expiresAt: now + 9 * day,
  })), () => {});
  const result = await f.source.renewDue();
  assert.deepEqual(seen, ['a', 'd']);
  assert.equal(result.renewed, 1);
  assert.equal(result.failed, 1);
  assert.equal((await f.source()).length, 5);
  assert.ok((await f.service.quota()).accounts.every(row => !row.authorizationRequired && row.buckets.length));
  await f.source.renewDue();
  assert.equal(seen.length, 2);
  now += 10 * 60_000;
  await f.source.renewDue();
  assert.deepEqual(seen, ['a', 'd', 'a']);
});

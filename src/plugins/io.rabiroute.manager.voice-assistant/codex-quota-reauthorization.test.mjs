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
  assert.deepEqual(result.accounts.map(account => Boolean(account.authorizationRequired)), [false, true, false]);
  assert.equal((await source.renewRejected(grants[0], signal)).accessToken, 'renewed');
  await source.update('remove', grants[1].id, () => {});
  assert.equal(await source.renewRejected(grants[1], signal), undefined);
  assert.deepEqual(renewed, ['a']);
});

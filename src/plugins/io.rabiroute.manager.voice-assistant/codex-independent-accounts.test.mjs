import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { codexSubscriptionServices } from './src/codex-subscription-services.mjs';
import { createDshSubscriptionAccountSource } from './src/dsh-subscription-import.mjs';

const permit = () => {};
const grant = (name, patch) => ({
  accountId: 'workspace', username: name + '@example.test', expiresAt: Date.now() + 600_000,
  accessToken: 'fake-' + name, refreshToken: 'renew-' + name, ...patch,
});

async function machine(t) {
  const home = await mkdtemp(join(tmpdir(), 'rabi-codex-login-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dshHome = join(home, 'absent-dsh');
  const snapshotFile = join(home, 'private', 'accounts.json');
  const vault = new Map();
  const open = overrides => createDshSubscriptionAccountSource({
    provider: 'codex', manage: true, dshHome, snapshotFile, assertWritable: () => true,
    protect(value) { const ref = 'sealed-' + vault.size; vault.set(ref, value); return ref; },
    unprotect: ref => vault.get(ref),
    refresh: async () => { throw Error('offline'); },
    ...overrides,
  });
  return { open, home, snapshotFile, dsh: join(dshHome, 'plugins', 'subscriptions') };
}

test('sign in without DSH, restart, use selected grants for models, quota and search, and remove', async t => {
  const { open, home, snapshotFile } = await machine(t);
  const read = open();
  assert.deepEqual(await read.roster(), { writable: true, accounts: [], available: [] });
  const [alice, bob, again] = await Promise.all([
    read.saveLogin(grant('alice'), permit),
    read.saveLogin(grant('bob'), permit),
    read.saveLogin(grant('alice', { accessToken: 'fake-alice-new' }), permit),
  ]);
  assert.deepEqual(again, alice);
  assert.notEqual(alice.id, bob.id);
  assert.match(alice.id, /^[a-f0-9]{64}$/);
  assert.deepEqual(alice, { id: alice.id, username: 'alice@example.test' });
  assert.deepEqual(await readdir(home), ['private']);
  assert.doesNotMatch(await readFile(snapshotFile, 'utf8'), /workspace|example\.test|fake-|renew-/);

  const restarted = open();
  assert.deepEqual((await restarted.roster()).accounts,
    [alice, bob].map(account => ({ ...account, authorizationRequired: false })));
  const used = [];
  const services = codexSubscriptionServices({
    importedAccounts: restarted,
    discoverModels: async account => {
      used.push(account.accessToken);
      return [{ id: 'example-model', name: 'Example' }];
    },
    readQuota: async account => [{ id: 'example', windows: [{ remainingPercent: account.id === bob.id ? 25 : 80 }] }],
    searchAccount: async account => { used.push(account.accessToken); return { text: 'ok' }; },
  });
  const rows = await services.list();
  assert.deepEqual(rows.map(row => row.accountUsername), [alice.username, bob.username]);
  assert.deepEqual((await services.quota()).accounts.map(row => row.buckets[0].windows[0].remainingPercent), [80, 25]);
  await services.search(rows[1].id, 'test');
  assert.deepEqual(used, ['fake-alice-new', 'fake-bob', 'fake-bob']);
  await restarted.update('remove', bob.id, permit);
  await assert.rejects(restarted.saveLogin(grant('bob'), permit, bob.id), /ACCOUNT_MISMATCH/);
  assert.deepEqual((await open()()).map(row => row.id), [alice.id]);
});

test('direct login renews the same DSH slot and ignores later DSH credentials, proxies and aliases', async t => {
  const { open, dsh } = await machine(t);
  await mkdir(dsh, { recursive: true });
  const session = { ...grant('old'), emailAddress: 'Alice@example.test', expiresAt: Date.now() + 1_200_000 };
  const write = accounts => writeFile(join(dsh, 'auth.json'), JSON.stringify({ codex: { accounts } }));
  await write({ old: session });
  await writeFile(join(dsh, 'models.json'), JSON.stringify({ accounts: { codex: { old: {
    models: [{ id: 'saved-model', name: 'Saved' }],
  } } } }));
  await writeFile(join(dsh, 'proxy.json'), JSON.stringify({ enabled: true, url: 'http://127.0.0.1:4141' }));
  const read = open();
  const [before] = await read();
  assert.ok(before.proxyUrl);
  const fresh = grant('alice', { refreshToken: undefined });
  const saved = await read.saveLogin(fresh, permit, before.id);
  assert.equal(saved.id, before.id);
  await write({ old: session, alias: session, other: { ...grant('bob'), emailAddress: 'bob@example.test' } });
  const restarted = open();
  const [current] = await restarted();
  assert.equal(current.accessToken, fresh.accessToken);
  assert.equal(current.refreshToken, undefined);
  assert.equal(current.proxyUrl, undefined);
  assert.deepEqual(current.models, before.models);
  assert.deepEqual((await restarted.roster()).available.map(row => row.username), ['bob@example.test']);
  assert.equal((await restarted.saveLogin(fresh, permit)).id, before.id);
  await rm(dsh, { recursive: true });
  assert.deepEqual(await open()(), [current]);
});

test('workspace member and workspace must match on reauthorization, even if display names coincide', async t => {
  const { open, snapshotFile } = await machine(t);
  const read = open();
  const token = user => 'test.' + Buffer.from(JSON.stringify({
    'https://api.openai.com/auth': { chatgpt_user_id: user },
  })).toString('base64url') + '.test';
  const first = grant('alice', { accessToken: token('a') });
  const second = grant('alice', { accessToken: token('b') });
  const saved = await read.saveLogin(first, permit);
  const snapshot = await readFile(snapshotFile, 'utf8');
  for (const other of [second, { ...first, accountId: 'different' }, grant('bob')]) {
    await assert.rejects(read.saveLogin(other, permit, saved.id), /ACCOUNT_MISMATCH/);
  }
  assert.equal(await readFile(snapshotFile, 'utf8'), snapshot);
  assert.notEqual((await read.saveLogin(second, permit)).id, saved.id);
  assert.equal((await read.saveLogin({ ...first, username: 'renamed@example.test' }, permit, saved.id)).id, saved.id);
  assert.equal((await open()()).length, 2);
});

test('optional DSH failure does not block a direct login or re-adding a lost snapshot', async t => {
  const { open, dsh, snapshotFile } = await machine(t);
  await mkdir(dsh, { recursive: true });
  await writeFile(join(dsh, 'auth.json'), JSON.stringify({ schemaVersion: 100 }));
  const read = open();
  assert.equal((await read.roster()).writable, true);
  const session = grant('alice');
  const saved = await read.saveLogin(session, permit);
  await rm(snapshotFile);
  assert.deepEqual(await read.saveLogin(session, permit), saved);
  assert.deepEqual((await open()()).map(row => row.id), [saved.id]);
});

test('expired grants remain manageable and direct login clears failed refresh backoff', async t => {
  const { open } = await machine(t);
  let attempts = 0;
  const read = open({ refresh: async (_, account) => {
    if (++attempts === 1) throw Object.assign(Error('expired'), { quotaIssue: 'refresh_expired' });
    return { ...account, accessToken: 'renewed', expiresAt: Date.now() + 600_000 };
  } });
  const saved = await read.saveLogin(grant('alice'), permit);
  const later = Date.now() + 650_000;
  t.mock.method(Date, 'now', () => later);
  assert.deepEqual(await read(), []);
  assert.equal((await read.roster()).accounts[0].authorizationRequired, true);
  const fresh = grant('alice', { accessToken: 'fresh' });
  await read.saveLogin(fresh, permit, saved.id);
  assert.equal((await read.roster()).accounts[0].authorizationRequired, false);
  const [active] = await read();
  await read.renewRejected(active, new AbortController().signal);
  assert.equal((await open()())[0].accessToken, 'renewed');
});

test('reject malformed, read-only, cancelled and late logins without overwriting private state', async t => {
  const { open, home, snapshotFile } = await machine(t);
  const read = open();
  await read.saveLogin(grant('alice'), permit);
  const original = await readFile(snapshotFile, 'utf8');
  for (const patch of [{ accountId: '' }, { accessToken: '\r' }, { expiresAt: 0 }, { expiresAt: Infinity },
    { refreshToken: 'bad\n' }, { username: {} }]) {
    await assert.rejects(read.saveLogin(grant('new', patch), permit), /SIGNIN_REQUIRED/);
  }
  for (const options of [{ snapshotFile: undefined }, { assertWritable: () => false }, { lifecycleSignal: AbortSignal.abort() }]) {
    await assert.rejects(open(options).saveLogin(grant('bob'), permit), /MANAGEMENT_UNAVAILABLE/);
  }
  let checks = 0;
  await assert.rejects(read.saveLogin(grant('bob'), () => {
    if (++checks === 3) throw Error('revoked');
  }), /revoked/);
  assert.deepEqual(await readdir(join(home, 'private')), ['accounts.json']);
  assert.equal(await readFile(snapshotFile, 'utf8'), original);
  const damaged = JSON.stringify({ version: 2, accounts: ['not-sealed'] });
  await writeFile(snapshotFile, damaged);
  await assert.rejects(read.saveLogin(grant('bob'), permit), /SNAPSHOT_INVALID/);
  assert.equal(await readFile(snapshotFile, 'utf8'), damaged);
});

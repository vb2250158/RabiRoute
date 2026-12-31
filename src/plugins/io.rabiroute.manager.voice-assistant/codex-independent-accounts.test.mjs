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

function memberGrant(member, { issued = -60, remaining = 900, accountId = 'workspace', name = member } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iat: now + issued, exp: now + remaining,
    'https://api.openai.com/auth': { chatgpt_account_id: accountId, chatgpt_user_id: member } };
  return grant(name, { accountId, emailAddress: name + '@example.test',
    accessToken: 'test.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.test',
    refreshToken: 'test-' + member + '-' + issued, expiresAt: claims.exp * 1000 });
}

test('add-only saves serialize duplicate sign-ins and preserve the winning grant', async t => {
  const { open } = await machine(t);
  const source = open();
  const add = value => source.saveLogin(value, permit, undefined, { addOnly: true });
  const first = memberGrant('first');
  const [saved, duplicate, renamed, sameEmail] = await Promise.allSettled([
    add(first),
    add(memberGrant('first', { issued: -10 })),
    add(memberGrant('first', { name: 'renamed' })),
    add(memberGrant('other', { name: 'FIRST', accountId: 'another' })),
  ]);
  assert.equal(saved.status, 'fulfilled');
  for (const conflict of [duplicate, renamed, sameEmail]) {
    assert.equal(conflict.status, 'rejected');
    assert.equal(conflict.reason.message, 'MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_EXISTS');
  }
  const next = await add(memberGrant('other'));
  assert.deepEqual((await open()()).map(row => [row.id, row.refreshToken]), [
    [saved.value.id, first.refreshToken], [next.id, memberGrant('other').refreshToken],
  ]);
});

test('add-only cannot target a saved account or reuse its email under another identity', async t => {
  const { open, snapshotFile } = await machine(t);
  const options = { addOnly: true };
  const { id } = await open().saveLogin(grant('legacy'), permit);
  const before = await readFile(snapshotFile, 'utf8');
  const source = open();
  await assert.rejects(source.saveLogin(grant('legacy'), permit, id, options),
    { message: 'MODEL_SERVICE_LOGIN_INVALID' });
  await assert.rejects(source.saveLogin(grant('new', { username: '  LEGACY@example.test ' }), permit, undefined, options),
    { message: 'MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_EXISTS' });
  assert.equal(await readFile(snapshotFile, 'utf8'), before);
});

async function importedMember(t, first) {
  const { open, dsh, snapshotFile } = await machine(t);
  await mkdir(dsh, { recursive: true });
  const write = accounts => writeFile(join(dsh, 'auth.json'), JSON.stringify({ codex: { accounts } }));
  // Seed an existing encrypted DSH entry under the historical workspace + slot ID.
  const { createHash } = await import('node:crypto');
  const id = createHash('sha256').update(first.accountId + '\0shared').digest('hex');
  const source = open();
  assert.equal(await source.importAccounts([{ ...first, provider: 'codex', id,
    models: [{ id: 'original', name: 'Original' }] }], permit), 1);
  return { open, source, write, id, snapshot: () => readFile(snapshotFile, 'utf8') };
}

test('adding a new member in a reused DSH slot cannot overwrite a direct login with the same display name', async t => {
  const first = memberGrant('first');
  const other = memberGrant('other', { name: 'first' });
  const { open, source, write, id, snapshot } = await importedMember(t, first);
  await source.saveLogin(first, permit, id);
  await write({ shared: other });
  const original = await snapshot();
  await assert.rejects(source.saveLogin(other, permit, id), /ACCOUNT_MISMATCH/);
  assert.equal(await snapshot(), original);
  const added = await source.saveLogin(other, permit);
  assert.notEqual(added.id, id);
  const [a, b] = await open()();
  assert.deepEqual([a.id, a.accessToken, a.refreshToken, a.models[0].id], [id, first.accessToken, first.refreshToken, 'original']);
  assert.deepEqual([b.id, b.accessToken, b.refreshToken, b.models], [added.id, other.accessToken, other.refreshToken, []]);
  assert.equal((await open().saveLogin(other, permit)).id, added.id);
  assert.equal((await open().roster()).available.length, 0);
});

for (const remaining of [300, 1800]) {
  test('DSH slot reuse preserves the imported grant and label until a separate add, lifetime ' + remaining, async t => {
    const first = memberGrant('first'), other = memberGrant('other', { remaining });
    const { source, open, write, id, snapshot } = await importedMember(t, first);
    const original = await snapshot();
    await write({ shared: other });
    const [kept] = await source();
    assert.deepEqual([kept.id, kept.username, kept.accessToken, kept.models[0]?.id],
      [id, first.username, first.accessToken, 'original']);
    assert.equal(await snapshot(), original);
    const { accounts, available } = await source.roster();
    assert.deepEqual(accounts.map(row => row.id), [id]);
    assert.equal(available.length, 1);
    assert.equal(available[0].username, other.username);
    const separate = available[0].id;
    assert.notEqual(separate, id);
    await source.update('add', separate, permit);
    await open().update('add', separate, permit);
    assert.deepEqual((await open()()).map(a => [a.id, a.accessToken]), [[id, first.accessToken], [separate, other.accessToken]]);
    assert.equal((await open().saveLogin(other, permit)).id, separate);
  });
}

test('DSH aliases keep the saved member ID and choose the newest usable login in that workspace', async t => {
  const first = memberGrant('first', { issued: -300, remaining: 1600 });
  const newer = memberGrant('first', { name: 'renamed', issued: -20, remaining: 800 });
  const expired = memberGrant('first', { issued: -10, remaining: -1 });
  const separate = memberGrant('first', { accountId: 'second' });
  const { source, open, write, id } = await importedMember(t, first);
  await write({ alias: newer, laterExpiry: first, expired, separate });
  const [kept] = await source();
  assert.deepEqual([kept.id, kept.username, kept.accessToken], [id, newer.username, newer.accessToken]);
  const { available } = await open().roster();
  assert.equal(available.length, 1);
  assert.notEqual(available[0].id, id);
  await write({ shared: first, anotherAlias: newer });
  assert.equal((await open()())[0].accessToken, newer.accessToken);
  assert.equal((await open().saveLogin(newer, permit)).id, id);
});

test('a display name cannot substitute for a missing stable member or bind a stale DSH add', async t => {
  const first = memberGrant('first'), opaque = grant('first');
  const { source, open, write, id, snapshot } = await importedMember(t, first);
  const original = await snapshot();
  await assert.rejects(source.saveLogin(opaque, permit, id), /ACCOUNT_MISMATCH/);
  await write({ shared: { ...opaque, emailAddress: first.username, expiresAt: first.expiresAt + 60_000 } });
  assert.equal((await source())[0].accessToken, first.accessToken);
  await write({ other: memberGrant('second') });
  const [option] = (await source.roster()).available;
  await write({ other: memberGrant('third') });
  await assert.rejects(open().update('add', option.id, permit), /ACCOUNT_NOT_FOUND/);
  assert.equal(await snapshot(), original);
});

test('first discovery deduplicates aliases and uses the same ID as an independent direct login', async t => {
  const { dsh, open } = await machine(t);
  const { open: direct } = await machine(t);
  await mkdir(dsh, { recursive: true });
  const first = memberGrant('first'), other = memberGrant('other', { name: 'first' });
  const id = (await direct().saveLogin(first, permit)).id;
  await writeFile(join(dsh, 'auth.json'), JSON.stringify({ codex: { accounts: { first, alias: first, other } } }));
  const rows = await open()();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, id);
  assert.notEqual(rows[1].id, id);
  assert.equal((await open().saveLogin(other, permit)).id, rows[1].id);
});

test('a contradictory workspace or opaque DSH replacement cannot change an existing member or its metadata', async t => {
  const first = memberGrant('first', { issued: -200 });
  const { source, write, id, snapshot } = await importedMember(t, first);
  const original = await snapshot();
  const foreign = memberGrant('first', { accountId: 'foreign', issued: -20, remaining: 1800 });
  await write({ shared: { ...foreign, accountId: first.accountId } });
  assert.equal((await source())[0].accessToken, first.accessToken);
  assert.deepEqual((await source.roster()).available, []);
  assert.equal(await snapshot(), original);
  await write({ shared: { ...grant('first'), emailAddress: first.username } });
  assert.equal((await source())[0].id, id);
  assert.equal(await snapshot(), original);
});

test('legacy opaque DSH grants require explicit renewal when only their display names match', async t => {
  const first = grant('legacy');
  const { source, open, write, id, snapshot } = await importedMember(t, first);
  const old = await snapshot();
  const newer = grant('legacy', {
    emailAddress: first.username, accessToken: grant('rotated').accessToken, expiresAt: first.expiresAt + 60_000,
  });
  assert.notEqual(newer.accessToken, first.accessToken);
  assert.equal(newer.refreshToken, first.refreshToken);
  await write({ shared: newer });
  assert.equal((await source())[0].accessToken, first.accessToken);
  assert.equal(await snapshot(), old);
  assert.equal((await source.saveLogin(newer, permit, id)).id, id);
  assert.equal((await open()())[0].accessToken, newer.accessToken);
});

test('untargeted login cannot replace a different opaque login on display name alone', async t => {
  const { open } = await machine(t);
  const source = open();
  const first = grant('legacy');
  const other = grant('new-session', { username: first.username });
  assert.notEqual(other.accessToken, first.accessToken);
  assert.notEqual(other.refreshToken, first.refreshToken);
  const a = await source.saveLogin(first, permit);
  const b = await source.saveLogin(other, permit);
  assert.notEqual(a.id, b.id);
  assert.equal((await open().saveLogin(other, permit)).id, b.id);
  assert.deepEqual((await open()()).map(row => [row.id, row.accessToken]),
    [[a.id, first.accessToken], [b.id, other.accessToken]]);
});

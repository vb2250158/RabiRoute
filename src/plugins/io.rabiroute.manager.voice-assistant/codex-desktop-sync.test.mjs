import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { codexFailure } from './src/codex-authorization.mjs';
import { createDshSubscriptionAccountSource } from './src/dsh-subscription-import.mjs';

const permit = () => {};
const now = Math.floor(Date.now() / 1000);
const access = async () => [{ id: 'codex', windows: [{ remainingPercent: 60 }] }];

function grant(user, offset = -300, workspace = 'workspace') {
  const iat = now + offset, exp = iat + 172800;
  const username = user + '@example.test';
  const token = type => 'fixture.' + Buffer.from(JSON.stringify({
    type, iat, exp, email: username, sub: user,
    'https://api.openai.com/auth': { chatgpt_user_id: user, chatgpt_account_id: workspace },
  })).toString('base64url') + '.fixture';
  return {
    accountId: workspace, username, expiresAt: exp * 1000,
    accessToken: token('access'), idToken: token('id'),
    refreshToken: 'fixture-refresh-' + user + offset, loginOwnerId: 'fixture-owner-' + user + offset,
  };
}

function nativeTokens(account) {
  return {
    account_id: account.accountId, access_token: account.accessToken, id_token: account.idToken,
    refresh_token: account.refreshToken, login_owner_id: account.loginOwnerId,
  };
}

async function machine(t) {
  const home = await mkdtemp(join(tmpdir(), 'rabi-desktop-sync-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const snapshotFile = join(home, 'vault'), path = join(home, 'auth.json');
  const sealed = new Map();
  const calls = { refresh: 0, restart: 0 };
  const open = (options = {}) => createDshSubscriptionAccountSource({
    provider: 'codex', manage: true, dshHome: home, codexHome: home, snapshotFile,
    assertWritable: () => true, syncQuota: access,
    protect(value) { const key = 'sealed-' + sealed.size; sealed.set(key, value); return key; },
    unprotect: key => sealed.get(key),
    refresh: async () => { calls.refresh++; throw codexFailure('refresh_revoked'); },
    codexDesktop: () => ({
      async restartForAccountSwitch(steps) {
        calls.restart++;
        await steps.beforeExit();
        await steps.whileStopped();
      },
    }),
    ...options,
  });
  const source = open();
  const save = async account => (await source.saveLogin(account, permit)).id;
  const snapshot = () => readFile(snapshotFile, 'utf8');
  const desktop = async () => JSON.parse(await readFile(path, 'utf8'));
  return { open, source, save, calls, snapshot, path, desktop };
}

const offer = (source, ...ids) => source.syncAccounts(ids, permit, {}, [], true);
const accept = (source, grants) => source.mergeAccounts(grants, permit, [], true);

async function switchTo(source, id) {
  const state = await source.desktop.status();
  return source.desktop.switchAccount({
    id, confirmRestart: true, expectedCurrentId: state.currentId, expectedCurrentRevision: state.currentRevision,
  }, permit);
}

test('both sides must opt in, including when filling an existing access-only slot with the same token', async t => {
  const from = await machine(t), to = await machine(t);
  const account = grant('member'), id = await from.save(account);
  const ordinary = await from.source.syncAccounts([id], permit);
  assert.equal(ordinary[0].desktop, undefined);
  const full = await offer(from.source, id);
  assert.equal(full[0].desktop.refreshToken, account.refreshToken);
  assert.equal(full[0].desktop.idToken, account.idToken);
  await to.source.mergeAccounts(full, permit);
  assert.equal((await to.source.quotaAccounts(true))[0].desktopLoginRequired, true);
  await assert.rejects(switchTo(to.source, id), /SIGNIN_REQUIRED/);
  assert.equal((await accept(to.source, full)).desktop, 1);
  const snapshot = await to.snapshot();
  assert.ok(!snapshot.includes('fixture'));
  const reopened = to.open();
  assert.equal((await reopened.quotaAccounts(true))[0].desktopLoginRequired, undefined);
  assert.equal((await accept(reopened, full)).desktop, 0);
  assert.equal(await to.snapshot(), snapshot);
  assert.equal((await reopened.transferAccounts())[0]?.refreshToken, undefined);
  assert.equal((await reopened.syncAccounts([id], permit))[0].desktop, undefined);
  await assert.rejects(to.desktop(), { code: 'ENOENT' });
  assert.equal(to.calls.restart, 0);
  assert.equal((await switchTo(reopened, id)).currentId, id);
  assert.deepEqual((await to.desktop()).tokens, nativeTokens(account));
  assert.deepEqual(to.calls, { restart: 1, refresh: 0 });
  const active = to.open();
  const [forwarded] = await offer(active, id);
  assert.equal(forwarded.accessToken, account.accessToken);
  assert.equal(forwarded.desktop, undefined);
  assert.equal((await active.transferAccounts())[0]?.refreshToken, undefined);
  const third = await machine(t);
  assert.equal((await accept(third.source, [forwarded])).desktop, 0);
  assert.equal((await third.source.quotaAccounts(true))[0].desktopLoginRequired, true);
  const afterSwitch = await to.snapshot();
  assert.equal((await accept(active, full)).desktop, 0);
  assert.equal(await to.snapshot(), afterSwitch);
});

test('an independent native desktop login protects its matching slot even if the saved grant was revoked', async t => {
  const from = await machine(t);
  const id = await from.save(grant('same', -90));
  const packet = await offer(from.source, id);
  const native = grant('same', -30);
  for (const revoked of [false, true]) {
    const to = await machine(t);
    if (revoked) {
      await to.save(grant('same', -500));
      const [prior] = await to.source();
      await assert.rejects(to.source.renewRejected(prior, new AbortController().signal), /SIGNIN_REQUIRED/);
    }
    await to.source.mergeAccounts(packet, permit);
    await writeFile(to.path, JSON.stringify({ tokens: nativeTokens(native) }));
    assert.equal((await to.source.desktop.status()).currentId, id);
    const before = await to.snapshot();
    assert.equal((await accept(to.source, packet)).desktop, 0);
    assert.equal(await to.snapshot(), before);
    assert.deepEqual((await to.desktop()).tokens, nativeTokens(native));
    assert.deepEqual(to.calls, { refresh: Number(revoked), restart: 0 });
  }
});

test('no desktop offer for incomplete credentials, mismatched claims, revoked renewals or failed probes', async t => {
  const from = await machine(t);
  const entries = [
    { ...grant('access'), idToken: undefined, refreshToken: undefined },
    { ...grant('no-id'), idToken: undefined },
    { ...grant('wrong-user'), idToken: grant('other').idToken },
    { ...grant('wrong-space'), idToken: grant('wrong-space', -300, 'other').idToken },
  ];
  const ids = await Promise.all(entries.map(from.save));
  const partial = await offer(from.source, ...ids);
  assert.equal(partial.length, entries.length);
  assert.ok(partial.every(row => !row.desktop));
  const revoked = await from.save(grant('revoked'));
  assert.ok((await offer(from.source, revoked))[0].desktop);
  const future = Date.now() + 86_400_001;
  const clock = t.mock.method(Date, 'now', () => future);
  try { assert.ok((await from.source.renewDue()).failed > 0); }
  finally { clock.mock.restore(); }
  const [afterRejection] = await offer(from.open(), revoked);
  assert.equal(afterRejection?.desktop, undefined);
  const good = await from.save(grant('offline'));
  const offline = from.open({ syncQuota: async () => { throw codexFailure('proxy_unavailable'); } });
  assert.deepEqual(await offer(offline, good), []);
});

test('a newer service grant never borrows an independent local desktop login or overwrites the active desktop', async t => {
  const from = await machine(t), to = await machine(t);
  const original = grant('member'), newer = grant('member', -100);
  const id = await to.save(original);
  await from.save(newer);
  const packet = await offer(from.source, id);
  assert.equal((await accept(to.source, packet)).desktop, 0);
  const [outbound] = await offer(to.open(), id);
  if (outbound.desktop) {
    assert.equal(outbound.accessToken, original.accessToken);
    assert.equal(outbound.desktop.refreshToken, original.refreshToken);
  }
  await switchTo(to.open(), id);
  assert.deepEqual((await to.desktop()).tokens, nativeTokens(original));
  const current = await readFile(to.path, 'utf8');
  assert.equal((await accept(to.open(), packet)).desktop, 0);
  assert.equal(await readFile(to.path, 'utf8'), current);
  assert.equal(to.calls.restart, 1);
});

test('the receiver independently verifies desktop member and workspace before enabling a switch', async t => {
  const from = await machine(t), to = await machine(t);
  const id = await from.save(grant('member'));
  await to.source.mergeAccounts(await from.source.syncAccounts([id], permit), permit);
  const [offered] = await offer(from.source, id);
  const before = await to.snapshot();
  for (const other of [grant('other'), grant('member', -300, 'other')]) {
    const desktop = { ...offered.desktop, idToken: other.idToken };
    try {
      const result = await accept(to.source, [{ ...offered, desktop }]);
      assert.equal(result.desktop, 0);
    } catch (error) {
      assert.match(error.message, /TRANSFER_INVALID/);
    }
    assert.equal(await to.snapshot(), before);
    assert.equal((await to.open().quotaAccounts(true))[0].desktopLoginRequired, true);
  }
});

test('a replacement repairs a revoked login, follows newer peer credentials and leaves the other desktop account selected', async t => {
  const from = await machine(t), to = await machine(t);
  const id = await to.save(grant('member'));
  const [rejected] = await to.source();
  await assert.rejects(to.source.renewRejected(rejected, new AbortController().signal), /SIGNIN_REQUIRED/);
  const selected = grant('selected');
  await to.save(selected);
  await writeFile(to.path, JSON.stringify({ tokens: nativeTokens(selected) }));
  await from.save(grant('member', -200));
  const first = await offer(from.source, id);
  assert.equal((await accept(to.source, first)).desktop, 1);
  const fresh = grant('member', -40);
  await from.save(fresh);
  assert.equal((await accept(to.open(), await offer(from.source, id))).desktop, 1);
  assert.equal((await accept(to.open(), first)).desktop, 0);
  assert.deepEqual((await to.desktop()).tokens, nativeTokens(selected));
  assert.equal(to.calls.restart, 0);
  await switchTo(to.open(), id);
  assert.deepEqual((await to.desktop()).tokens, nativeTokens(fresh));
});

test('background renewal never consumes a synced desktop login before the user switches', async t => {
  const from = await machine(t), to = await machine(t);
  const id = await from.save(grant('member'));
  assert.equal((await accept(to.source, await offer(from.source, id))).desktop, 1);
  const future = Date.now() + 86_400_001;
  const clock = t.mock.method(Date, 'now', () => future);
  try {
    const reopened = to.open();
    assert.deepEqual(await reopened.renewDue(), { renewed: 0, failed: 0 });
    await reopened.quotaAccounts();
    assert.deepEqual(to.calls, { restart: 0, refresh: 0 });
  } finally { clock.mock.restore(); }
});

for (const failure of ['UNAVAILABLE', 'ROLLED_BACK']) {
  test('failed desktop handoff preserves service access and the pending grant: ' + failure, async t => {
    const from = await machine(t), to = await machine(t);
    const accessOnly = grant('member', -90), pending = grant('member', -600), signedIn = grant('other');
    const id = await from.save(accessOnly);
    await to.source.mergeAccounts(await from.source.syncAccounts([id], permit), permit);
    await from.save(pending);
    const [full] = await offer(from.source, id);
    assert.equal((await accept(to.source, [{ ...full, depleted: true }])).desktop, 1);
    await to.save(signedIn);
    await writeFile(to.path, JSON.stringify({ tokens: nativeTokens(signedIn) }));

    const check = async () => {
      const source = to.open();
      const service = (await source.catalogAccounts()).find(row => row.id === id);
      const desktop = (await source.quotaAccounts(true, true)).find(row => row.id === id);
      assert.ok(service?.accessToken === accessOnly.accessToken, 'service access changed');
      assert.ok(desktop?.accessToken === pending.accessToken, 'pending desktop login lost');
      assert.deepEqual((await to.desktop()).tokens, nativeTokens(signedIn));
    };
    await check();
    const prior = await to.snapshot();
    const blocked = to.open({ codexDesktop: () => ({
      async restartForAccountSwitch(steps) {
        if (failure === 'ROLLED_BACK') {
          await steps.beforeExit();
          await steps.whileStopped();
          assert.deepEqual((await to.desktop()).tokens, nativeTokens(pending));
          await steps.rollback();
        }
        throw Error('MODEL_SERVICE_CODEX_DESKTOP_' + failure);
      },
    }) });
    await assert.rejects(switchTo(blocked, id), { message: 'MODEL_SERVICE_CODEX_DESKTOP_' + failure });
    await check();
    assert.equal(await to.snapshot(), prior);
    assert.equal((await switchTo(to.open(), id)).currentId, id);
    assert.deepEqual((await to.desktop()).tokens, nativeTokens(pending));
    assert.deepEqual(to.calls, { restart: 1, refresh: 0 });
  });
}

test('a failed final save reports an unconfirmed handoff without replaying the desktop change', async t => {
  const from = await machine(t), to = await machine(t);
  const pending = grant('member');
  const id = await from.save(pending);
  await accept(to.source, await offer(from.source, id));
  const before = await to.snapshot();
  const source = to.open({ protect() { throw Error('fixture storage unavailable'); } });
  await assert.rejects(switchTo(source, id), /DESKTOP_UNCONFIRMED/);
  assert.deepEqual((await to.desktop()).tokens, nativeTokens(pending));
  assert.equal((await to.open().desktop.status()).currentId, id);
  assert.equal(await to.snapshot(), before);
  assert.deepEqual(to.calls, { restart: 1, refresh: 0 });
});

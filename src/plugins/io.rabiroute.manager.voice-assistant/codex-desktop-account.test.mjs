import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { compileApiOperation, readApiOperationInput, validateApiOperationResult } from '../../manager/apiOperationContract.ts';
import { createDshSubscriptionAccountSource } from './src/dsh-subscription-import.mjs';
import { subscriptionLoginOperations } from './src/subscription-login-operations.mjs';
import { refreshSubscriptionAccount } from './src/subscription-oauth.mjs';

const token = claims => 'example.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.test';
function grant(user, suffix = 'initial', seconds = 3600) {
  const exp = Math.floor(Date.now() / 1000) + seconds;
  const claims = { exp, email: user + '@example.invalid', 'https://api.openai.com/auth': {
    chatgpt_user_id: user, chatgpt_account_id: 'team',
  } };
  return { accountId: 'team', username: claims.email, expiresAt: exp * 1000,
    loginOwnerId: user + '-owner', oauthProvenance: { issuer: 'https://auth.openai.com', client_id: 'example' },
    accessToken: token({ ...claims, suffix }), idToken: token(claims), refreshToken: 'fixture-' + user + suffix };
}
function auth(g) {
  return { auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: {
    account_id: g.accountId, id_token: g.idToken, access_token: g.accessToken,
    refresh_token: g.refreshToken, login_owner_id: g.loginOwnerId, oauth_provenance: g.oauthProvenance,
  }, last_refresh: new Date().toISOString() };
}
const permit = () => {};
const identity = { applicationGenerationId: 'generation', managerInstanceId: 'manager' };

async function fixture(t, { old = false, refresh, restart, health } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'rabi-desktop-switch-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = join(home, 'auth.json');
  const config = join(home, 'config.toml');
  const read = async () => JSON.parse(await readFile(path, 'utf8'));
  const snapshotFile = join(home, 'vault');
  const original = auth(grant('one', 'separate-login'));
  await writeFile(path, JSON.stringify(original));
  const steps = [];
  const store = new Map();
  const source = createDshSubscriptionAccountSource({
    provider: 'codex', manage: true, dshHome: home, codexHome: home, snapshotFile, assertWritable: () => true,
    protect(value) {
      assert.ok(Buffer.byteLength(value) < 65_536);
      const ref = 'sealed-' + store.size;
      store.set(ref, value);
      return ref;
    },
    unprotect: ref => store.get(ref), refresh: refresh ?? (async () => { throw Error('offline'); }),
    codexDesktop: () => ({
      readAccountSwitchHealth: health,
      async restartForAccountSwitch(callbacks) {
        if (restart) return restart(callbacks, { path, read, steps });
        await callbacks.beforeExit();
        steps.push('exit');
        assert.deepEqual((await read()).tokens, original.tokens);
        await callbacks.whileStopped();
        steps.push('start');
        assert.equal((await read()).tokens.login_owner_id, 'two-owner');
      },
    }),
  });
  const one = await source.saveLogin(grant('one'), permit);
  const two = await source.saveLogin({ ...grant('two'), ...(old && { idToken: undefined }) }, permit);
  const { currentRevision } = await source.desktop.status();
  const change = { id: two.id, expectedCurrentId: one.id, expectedCurrentRevision: currentRevision, confirmRestart: true };
  const apply = (body = change) => source.desktop.switchAccount(body, permit);
  return { home, config, path, read, steps, original, source, one, two, change, apply, store, snapshotFile };
}

test('quota IDs match the member inside a shared workspace, including separate sign-ins, and only the selected login changes', async t => {
  const f = await fixture(t);
  const other = { ...auth(grant('third')), session: { last_used_at: new Date().toISOString() } };
  await writeFile(f.path, JSON.stringify({ ...f.original, other_sessions: [other] }));
  const config = 'cli_auth_credentials_store = "file"\nforced_chatgpt_workspace_id = "team"\n[other]\nkey = "preserved"\n';
  await writeFile(f.config, config);
  assert.deepEqual(await f.source.desktop.status(), { currentId: f.one.id,
    currentRevision: f.change.expectedCurrentRevision, supported: true, busy: false });
  const result = await f.apply();
  assert.equal(result.currentId, f.two.id);
  assert.deepEqual(await f.source.desktop.status(), result);
  assert.deepEqual(f.steps, ['exit', 'start']);
  const installed = await f.read();
  assert.deepEqual(installed.other_sessions, [other, f.original]);
  assert.equal(installed.tokens.id_token, (await f.source()).find(a => a.id === f.two.id).idToken);
  assert.equal(await readFile(f.config, 'utf8'), config);
  const backup = await readFile(f.snapshotFile + '.desktop-backup', 'utf8');
  assert.doesNotMatch(backup + await readFile(f.snapshotFile, 'utf8'), /fixture-|example\.|owner/);
  assert.deepEqual(JSON.parse(f.store.get(JSON.parse(backup))).tokens, f.original.tokens);
  await assert.rejects(f.apply(), /DESKTOP_CHANGED/);
  await f.apply({ ...f.change, expectedCurrentId: f.two.id, expectedCurrentRevision: result.currentRevision });
  assert.deepEqual(f.steps, ['exit', 'start']);
  assert.ok(!(await readdir(f.home)).some(file => file.endsWith('.tmp')));
});

test('unlisted logins and missing files have distinct revisions, even with a shared workspace', async t => {
  const f = await fixture(t);
  await writeFile(f.path, JSON.stringify(auth(grant('unlisted-a'))));
  const a = await f.source.desktop.status();
  assert.equal(a.currentId, null);
  assert.match(a.currentRevision, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(a), /unlisted|fixture|owner|team/);
  const b = auth(grant('unlisted-b'));
  await writeFile(f.path, JSON.stringify(b));
  const status = await f.source.desktop.status();
  assert.equal(status.currentId, null);
  assert.notEqual(status.currentRevision, a.currentRevision);
  const change = { ...f.change, expectedCurrentId: null, expectedCurrentRevision: a.currentRevision };
  await assert.rejects(f.apply(change), /DESKTOP_CHANGED/);
  await assert.rejects(f.apply({ ...change, expectedCurrentRevision: undefined }), /DESKTOP_CHANGED/);
  assert.deepEqual(await f.read(), b);
  await rm(f.path);
  const missing = await f.source.desktop.status();
  assert.notEqual(missing.currentRevision, status.currentRevision);
  await assert.rejects(f.apply({ ...change, expectedCurrentRevision: status.currentRevision }), /DESKTOP_CHANGED/);
  assert.deepEqual(f.steps, []);
});

test('consecutive switches retain the unlisted login and protected previous snapshot without importing removed accounts', async t => {
  const f = await fixture(t, { restart: async callbacks => {
    await callbacks.beforeExit();
    await callbacks.whileStopped();
  } });
  const native = { ...auth(grant('unlisted')), session: { label: 'original' } };
  const unrelated = auth(grant('another-member'));
  const original = { ...native, other_sessions: [unrelated] };
  const backup = f.snapshotFile + '.desktop-backup';
  f.store.set('legacy', JSON.stringify(auth(grant('removed'))));
  await writeFile(backup, JSON.stringify('legacy'));
  await writeFile(f.path, JSON.stringify(original));
  const before = await f.source.desktop.status();
  const first = await f.apply({ ...f.change, expectedCurrentId: null, expectedCurrentRevision: before.currentRevision });
  const switched = await f.read();
  assert.deepEqual(switched.other_sessions, [unrelated, native]);
  assert.equal(JSON.parse(await readFile(backup + '.previous', 'utf8')), 'legacy');
  const second = await f.apply({ ...f.change, id: f.one.id, expectedCurrentId: first.currentId,
    expectedCurrentRevision: first.currentRevision });
  assert.equal(second.currentId, f.one.id);
  const { other_sessions, ...secondNative } = switched;
  assert.deepEqual((await f.read()).other_sessions, [unrelated, native, secondNative]);
  for (const [file, expected] of [[backup, switched], [backup + '.previous', original]]) {
    const sealed = await readFile(file, 'utf8');
    assert.doesNotMatch(sealed, /fixture|unlisted|owner|tokens/);
    assert.deepEqual(JSON.parse(f.store.get(JSON.parse(sealed))), expected);
  }
});

test('native exchange deduplicates previous and target entries and keeps same-workspace siblings', async t => {
  const f = await fixture(t);
  const saved = { ...auth(grant('two', 'native')), session: { label: 'target' } };
  const unrelated = auth(grant('third'));
  await writeFile(f.path, JSON.stringify({ ...f.original,
    other_sessions: [saved, unrelated, auth(grant('one')), auth(grant('two', 'duplicate'))] }));
  await f.apply();
  const installed = await f.read();
  assert.deepEqual(installed.other_sessions, [f.original, unrelated]);
  assert.equal(installed.session.label, 'target');
});

test('large native account lists survive the Windows secret service size limit and protected backup rotation', async t => {
  const f = await fixture(t, { restart: async callbacks => {
    await callbacks.beforeExit();
    await callbacks.whileStopped();
  } });
  const others = Array.from({ length: 16 }, (_, index) => ({
    ...auth(grant('native-' + index)), session: { label: '原生登录'.repeat(600) },
  }));
  const original = JSON.stringify({ ...f.original, other_sessions: others });
  assert.ok(Buffer.byteLength(original) > 100_000);
  await writeFile(f.path, original);
  const first = await f.apply();
  assert.deepEqual((await f.read()).other_sessions, [...others, f.original]);
  await f.apply({ ...f.change, id: f.one.id, expectedCurrentId: first.currentId,
    expectedCurrentRevision: first.currentRevision });
  const sealed = await readFile(f.snapshotFile + '.desktop-backup.previous', 'utf8');
  assert.doesNotMatch(sealed, /native-|原生登录|fixture|owner|tokens/);
  const backup = JSON.parse(sealed);
  assert.equal(backup.version, 2);
  const bytes = Buffer.concat(backup.parts.map(ref => Buffer.from(f.store.get(ref), backup.encoding)));
  assert.equal(bytes.toString('utf8'), original);
});

test('failure to locate Desktop does not rotate the existing backup or change the login', async t => {
  const f = await fixture(t, { restart: async () => { throw Error('MODEL_SERVICE_CODEX_DESKTOP_UNAVAILABLE'); } });
  const backup = f.snapshotFile + '.desktop-backup';
  await writeFile(backup, JSON.stringify('legacy'));
  await assert.rejects(f.apply(), /DESKTOP_UNAVAILABLE/);
  assert.equal(JSON.parse(await readFile(backup, 'utf8')), 'legacy');
  await assert.rejects(readFile(backup + '.previous'), { code: 'ENOENT' });
  assert.deepEqual(await f.read(), f.original);
});

test('verification only follows the last switched native login, including same-owner token renewal', async t => {
  let health = { transport: 'pending', modelResponded: false };
  const f = await fixture(t, { health: () => {
    if (!health) throw Error('adapter unavailable');
    return { ...health, token: 'never expose', email: 'private' };
  } });
  assert.equal((await f.source.desktop.status()).verification, undefined);
  const switched = await f.apply();
  assert.deepEqual(switched.verification, health);
  health = { transport: 'websocket', modelResponded: true, previousTasks: 4, resumedTasks: 2 };
  const rotated = auth(grant('two', 'rotated'));
  await writeFile(f.path, JSON.stringify(rotated));
  const after = await f.source.desktop.status();
  assert.equal(after.currentRevision, switched.currentRevision);
  assert.deepEqual(after.verification, health);
  health = null;
  assert.equal((await f.source.desktop.status()).verification, undefined);
  health = { transport: 'websocket', modelResponded: true };
  await writeFile(f.path, JSON.stringify(auth({ ...grant('two'), loginOwnerId: 'other-owner' })));
  const different = await f.source.desktop.status();
  assert.equal(different.currentId, after.currentId);
  assert.notEqual(different.currentRevision, after.currentRevision);
  assert.equal(different.verification, undefined);
  await writeFile(f.path, JSON.stringify(rotated));
  assert.equal((await f.source.desktop.status()).verification, undefined);
});

test('a different login owner of the same member cannot claim a completed switch', async t => {
  const f = await fixture(t, { restart: async (callbacks, { path }) => {
    await callbacks.beforeExit();
    await callbacks.whileStopped();
    await writeFile(path, JSON.stringify(auth({ ...grant('two'), loginOwnerId: 'other-owner' })));
  } });
  await assert.rejects(f.apply(), /DESKTOP_UNCONFIRMED/);
  assert.equal((await f.source.desktop.status()).verification, undefined);
});

test('old grants are renewed privately before exit and native saved accounts exchange slots', async t => {
  const refreshed = grant('two', 'fresh', 7200);
  const f = await fixture(t, { old: true, refresh: async (provider, account, signal) =>
    refreshSubscriptionAccount(provider, account, signal, async () => ({
      access_token: refreshed.accessToken, id_token: refreshed.idToken, expires_in: 7199, refresh_token: refreshed.refreshToken,
    })) });
  await writeFile(f.path, JSON.stringify({ ...f.original, other_sessions: [auth(grant('two', 'native'))] }));
  await f.apply();
  const current = await f.read();
  assert.deepEqual(current.other_sessions, [f.original]);
  assert.equal(current.tokens.id_token, refreshed.idToken);
  assert.equal(current.tokens.refresh_token, refreshed.refreshToken);
  const rotated = grant('two', 'rotated', 9000);
  await writeFile(f.path, JSON.stringify(auth(rotated)));
  const owned = (await f.source()).find(a => a.id === f.two.id);
  assert.equal(owned.accessToken, rotated.accessToken);
  await assert.rejects(f.source.renewRejected(owned, AbortSignal.timeout(1000)), { quotaIssue: 'desktop_refresh' });
  assert.doesNotMatch(JSON.stringify(await f.source.roster()), /fixture-|loginOwnerId|idToken|accessToken/);
});

test('legacy shared Desktop grants are protected before first handoff, separate sign-ins still renew', async t => {
  const renewed = [];
  const f = await fixture(t, { refresh: async (_, account) => {
    renewed.push(account.id);
    return { ...account, ...grant('two', 'renewed') };
  } });
  const shared = grant('one');
  await writeFile(f.path, JSON.stringify(auth(shared)));
  const before = (await f.source()).find(a => a.id === f.one.id);
  await assert.rejects(f.source.renewRejected(before, AbortSignal.timeout(5000)), { quotaIssue: 'desktop_refresh' });
  const later = Date.now() + 86_400_000;
  t.mock.method(Date, 'now', () => later);
  await f.source.renewDue();
  assert.deepEqual(renewed, [f.two.id]);
  const updated = grant('one', 'desktop-renewed', 7200);
  await writeFile(f.path, JSON.stringify(auth(updated)));
  assert.equal((await f.source()).find(a => a.id === f.one.id).accessToken, updated.accessToken);
  assert.deepEqual(renewed, [f.two.id]);
});

test('missing identity token, wrong workspace policy and alternate stores keep the running desktop untouched', async t => {
  const f = await fixture(t, { old: true });
  await assert.rejects(f.apply(), /REFRESH_UNAVAILABLE/);
  await assert.rejects(f.apply({ ...f.change, id: 'f'.repeat(64) }), /ACCOUNT_NOT_FOUND/);
  for (const config of ['cli_auth_credentials_store = "keyring"', "cli_auth_credentials_store = 'auto'",
    'forced_chatgpt_workspace_id = "other"', 'forced_login_method = "api"']) {
    await writeFile(f.config, config);
    await assert.rejects(f.apply(), /DESKTOP_UNAVAILABLE/);
  }
  await writeFile(f.config, '');
  await writeFile(f.path, JSON.stringify({ OPENAI_API_KEY: 'example' }));
  await assert.rejects(f.apply(), /DESKTOP_UNAVAILABLE/);
  assert.deepEqual(f.steps, []);
});

test('do not overwrite a concurrent login, and do not allow a queued second restart', async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const other = auth(grant('other'));
  const f = await fixture(t, { restart: async (callbacks, { path }) => {
    await callbacks.beforeExit();
    entered.resolve();
    await release.promise;
    await writeFile(path, JSON.stringify(other));
    await callbacks.whileStopped();
  } });
  const attempt = f.apply();
  await entered.promise;
  assert.equal((await f.source.desktop.status()).busy, true);
  await assert.rejects(f.apply(), /DESKTOP_BUSY/);
  release.resolve();
  await assert.rejects(attempt, /DESKTOP_CHANGED/);
  assert.deepEqual(await f.read(), other);
  assert.equal((await f.source.desktop.status()).busy, false);
});

test('failed launch rolls back exact bytes only while the written login is still current', async t => {
  for (const external of [false, true]) {
    const other = auth(grant('other'));
    const f = await fixture(t, { restart: async (callbacks, { path }) => {
      await callbacks.beforeExit();
      await callbacks.whileStopped();
      if (external) await writeFile(path, JSON.stringify(other));
      await callbacks.rollback();
      throw Error('MODEL_SERVICE_CODEX_DESKTOP_ROLLED_BACK');
    } });
    await assert.rejects(f.apply(), external ? /UNCONFIRMED/ : /ROLLED_BACK/);
    assert.deepEqual(await f.read(), external ? other : f.original);
  }
});

test('HTTP contract requires confirmation, model settings access, correct Manager and opaque IDs', async t => {
  const f = await fixture(t);
  const [get, post] = subscriptionLoginOperations({
    codexDesktopAccount: (change, authorize) => change ? f.source.desktop.switchAccount(change, authorize) : f.source.desktop.status(),
  }, fn => fn(), identity, input => {
    if (input.request.headers.origin) throw Error('MODEL_SERVICE_ACCESS_DENIED');
  }).filter(op => op.contract.operationId.includes('codex-desktop-account.')).map(compileApiOperation);
  async function call(op, body, extra = {}) {
    const request = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    request.socket = { remoteAddress: '127.0.0.1' };
    request.headers = { host: '127.0.0.1', 'x-rabiroute-expected-application-generation-id': 'generation',
      'x-rabiroute-expected-manager-instance-id': 'manager', ...(body && { 'content-type': 'application/json' }), ...extra };
    const input = await readApiOperationInput(op, request, new URL('http://127.0.0.1/api/model-services/codex-desktop-account'), {});
    const response = await op.handler(input);
    validateApiOperationResult(op, response);
    return response;
  }
  const state = (await call(get)).body.data;
  assert.deepEqual(state, { currentId: f.one.id, currentRevision: f.change.expectedCurrentRevision, identity, busy: false, supported: true });
  await assert.rejects(call(post, { ...f.change, expectedCurrentRevision: undefined }), { code: 'API_REQUEST_SCHEMA_INVALID' });
  await assert.rejects(call(post, { ...f.change, expectedCurrentRevision: 'invalid' }), { code: 'API_REQUEST_SCHEMA_INVALID' });
  assert.equal((await call(post, { ...f.change, expectedCurrentRevision: 'f'.repeat(64) })).status, 409);
  await assert.rejects(call(post, { ...f.change, confirmRestart: false }), { code: 'API_REQUEST_SCHEMA_INVALID' });
  await assert.rejects(call(post, { ...f.change, tokens: {} }), { code: 'API_REQUEST_SCHEMA_INVALID' });
  assert.equal((await call(post, f.change, { 'x-rabiroute-expected-manager-instance-id': 'stale' })).status, 409);
  assert.equal((await call(post, f.change, { origin: 'other' })).status, 403);
  assert.deepEqual(f.steps, []);
  const switched = await call(post, f.change);
  assert.equal(switched.body.data.currentId, f.two.id);
  assert.doesNotMatch(JSON.stringify(switched.body), /example|tokens|refresh|owner/);
});

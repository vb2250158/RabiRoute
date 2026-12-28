import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDshSubscriptionAccountSource } from './src/dsh-subscription-import.mjs';
import { codexFailure } from './src/codex-authorization.mjs';
import { codexSubscriptionServices } from './src/codex-subscription-services.mjs';
import { createCodexSyncOwner } from './src/codex-sync-owner.mjs';

const permit = () => {};
const quota = (remainingPercent = 50) => [{ id: 'codex', windows: [{ remainingPercent }] }];
const ok = async () => quota();
const denied = async () => { throw Object.assign(Error('denied'), { status: 401 }); };
const now = Math.floor(Date.now() / 1000);

function login(user, issued = -300, workspace = 'workspace') {
  const fields = { iat: now + issued, exp: now + issued + 3600,
    'https://api.openai.com/auth': { chatgpt_user_id: user, chatgpt_account_id: workspace } };
  const token = 'fixture.' + Buffer.from(JSON.stringify(fields)).toString('base64url') + '.fixture';
  return { accountId: workspace, username: user + '@example.test', accessToken: token, expiresAt: fields.exp * 1000,
    refreshToken: 'refresh-' + user + issued, idToken: 'private-id', loginOwnerId: 'owner', plan: 'test' };
}

async function fixture(t, overrides = {}) {
  const home = await mkdtemp(join(tmpdir(), 'rabi-sync-grants-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const snapshotFile = join(home, 'vault');
  const vault = new Map();
  const open = (options = {}) => createDshSubscriptionAccountSource({
    provider: 'codex', manage: true, dshHome: home, codexHome: home, snapshotFile, assertWritable: () => true,
    protect(value) { const key = 'sealed-' + vault.size; vault.set(key, value); return key; },
    unprotect: key => vault.get(key), refresh: async () => { throw Error('unexpected refresh'); },
    syncQuota: ok, ...overrides, ...options,
  });
  const source = open();
  const save = async grant => (await source.saveLogin(grant, permit)).id;
  const snapshot = () => readFile(snapshotFile, 'utf8');
  const saved = async () => JSON.parse(await snapshot()).accounts.map(key => JSON.parse(vault.get(key)));
  return { home, open, source, save, snapshot, saved };
}

test('export verifies selected live grants, marks depleted quota and never rotates or exports local secrets', async t => {
  const probed = [];
  let renewals = 0;
  const { source, save } = await fixture(t, {
    refresh: async () => { renewals++; },
    syncQuota: async account => {
      probed.push(account.id);
      if (account.username.startsWith('empty')) return { buckets: quota(0) };
      if (account.username.startsWith('bad')) return denied();
      if (account.username.startsWith('network')) throw Error('private details');
      return { buckets: quota() };
    },
  });
  const ids = await Promise.all(['a', 'empty', 'bad', 'network', 'omitted'].map(name => save(login(name))));
  const stats = {};
  const grants = await source.syncAccounts(new Set(ids.slice(0, 4)), permit, stats);
  assert.deepEqual(grants.map(g => g.id), [ids[0],ids[1]]);
  assert.equal(grants[1].depleted,true);
  assert.deepEqual(probed, ids.slice(0, 4));
  assert.deepEqual(stats, { empty: 1, invalid: 1, unavailable: 1 });
  assert.deepEqual(Object.keys(grants[0]).sort(),
    ['accessToken', 'accountId', 'expiresAt', 'id', 'plan', 'provider', 'username']);
  assert.equal(renewals, 0);
});

test('an exhausted but authenticated account joins the roster and repairs a rejected grant', async t => {
  const owner = f => createCodexSyncOwner(f.source, {}, permit, permit, permit);
  const peer = await fixture(t, { syncQuota: async () => quota(0) });
  const prior = login('member');
  const id = await peer.save(prior);
  const packet = await owner(peer).codexSyncSnapshot(permit);
  assert.equal(packet.grants.length,0);
  assert.equal(packet.depleted.length,1);
  assert.equal(packet.stats.empty,1);
  assert.equal(packet.stats.live,0);
  const missing = await fixture(t);
  assert.equal((await owner(missing).codexSyncAccept(packet,permit)).counts.added,1);
  assert.equal((await missing.source.roster()).accounts[0].authorizationRequired,false);
  assert.equal((await missing.saved())[0].refreshToken,undefined);
  const rejected = await fixture(t, {syncQuota:denied});
  const current = login('member',-50);
  await rejected.save(current);
  const result = await owner(rejected).codexSyncAccept(packet,permit);
  assert.deepEqual(result.allowed,[id]);
  assert.equal(result.counts.updated,1);
  assert.equal((await rejected.source())[0].accessToken,prior.accessToken);
  assert.equal((await rejected.saved())[0].refreshToken,current.refreshToken);
  assert.equal((await owner(rejected).codexSyncAccept(packet,permit)).counts.updated,0);
  assert.equal((await owner(rejected).codexSyncAccept({grants:[],keys:packet.keys},permit)).counts.updated,0);
});

test('a roster-only entry persists without authority until the same member returns', async t => {
  const owner = f => createCodexSyncOwner(f.source, {}, permit, permit, permit);
  const peer = await fixture(t, { syncQuota: denied });
  const grant = login('absent');
  const id = await peer.save(grant);
  const packet = await owner(peer).codexSyncSnapshot(permit);
  assert.deepEqual(packet.grants, []);
  assert.deepEqual(packet.profiles, [{ id, accountId: grant.accountId, username: grant.username,
    rosterOnly: true, rosterMember: 'absent', plan: 'test' }]);
  assert.doesNotMatch(JSON.stringify(packet), /fixture\.|refreshToken|idToken|accessToken/);
  const local = await fixture(t);
  const extra = { ...packet.profiles[0], ...grant, directLogin: true, syncedAccess: grant, desktopGrant: true };
  assert.equal((await owner(local).codexSyncAccept({ ...packet, profiles: [extra] }, permit)).counts.added, 1);
  assert.deepEqual(await local.saved(), [{ ...packet.profiles[0], expiresAt: 0, models: [] }]);
  const reopened = local.open();
  assert.deepEqual(await reopened(), []);
  assert.deepEqual(await reopened.transferAccounts(), []);
  assert.deepEqual(await reopened.renewDue(), { renewed: 0, failed: 0 });
  assert.equal((await reopened.quotaAccounts())[0].quotaIssue, 'missing_refresh');
  assert.equal((await owner(local).codexSyncAccept(packet, permit)).counts.added, 0);
  const other = { ...login('different'), username: grant.username };
  await assert.rejects(reopened.saveLogin(other, permit, id), /ACCOUNT_MISMATCH/);
  const conflict = { ...packet.profiles[0], rosterMember: 'different' };
  assert.deepEqual((await owner(local).codexSyncAccept({ ...packet, profiles: [conflict] }, permit)).allowed, []);
  const restored = await reopened.saveLogin(login('absent', -10), permit, id);
  assert.equal(restored.id, id);
  assert.equal((await owner(local).codexSyncAccept(packet, permit)).counts.updated, 0);
  assert.equal((await local.saved())[0].refreshToken, login('absent', -10).refreshToken);
  const replacement = await fixture(t);
  await owner(replacement).codexSyncAccept(packet, permit);
  const live = await owner({ source: peer.open({ syncQuota: ok }) }).codexSyncSnapshot(permit);
  assert.equal((await owner(replacement).codexSyncAccept(live, permit)).counts.updated, 1);
  assert.equal((await replacement.open()())[0].accessToken, grant.accessToken);
  assert.equal((await replacement.saved())[0].refreshToken, undefined);
  assert.equal((await replacement.saved())[0].rosterOnly, undefined);
});

test('ambiguous, duplicate or oversized roster changes never commit a partial list', async t => {
  const local = await fixture(t);
  await local.save(login('saved'));
  const before = await local.snapshot();
  const entry = { rosterOnly: true, id: 'a'.repeat(64), accountId: 'workspace-a', username: 'a@example.test' };
  const merge = entries => local.source.mergeAccounts([], permit, entries);
  await assert.rejects(merge([{ ...entry, username: '' }]), /INVALID/);
  await assert.rejects(merge([entry, entry]), /INVALID/);
  const entries = Array.from({length:128}, (_,i) => ({
    ...entry,id:i.toString(16).padStart(64,'0'),accountId:'workspace-'+i,
  }));
  await assert.rejects(merge(entries), /INVALID/);
  assert.equal(await local.snapshot(), before);
});

test('usable quota wins in both directions, then newer issuance for two exhausted authorizations', async t => {
  const a = await fixture(t), b = await fixture(t,{syncQuota:async () => quota(0)});
  const id = await a.save(login('member',-300));
  await b.save(login('member',-100));
  const usable = await a.source.syncAccounts([id],permit);
  const empty = await b.source.syncAccounts([id],permit);
  assert.equal((await a.source.mergeAccounts(empty,permit)).updated,0);
  assert.equal((await b.source.mergeAccounts(usable,permit)).updated,1);
  assert.equal((await b.source())[0].accessToken,usable[0].accessToken);
  const unreachable = a.open({syncQuota:async()=>{throw codexFailure('proxy_unavailable');}});
  assert.equal((await unreachable.mergeAccounts(empty,permit)).updated,0);
  const alsoEmpty = a.open({syncQuota:async()=>quota(0)});
  assert.equal((await alsoEmpty.mergeAccounts(empty,permit)).updated,1);
});

test('two-way merge chooses newer access, keeps local refresh family separate, and is idempotent after restart', async t => {
  const a = await fixture(t), b = await fixture(t);
  const older = login('member'), fresh = login('member', -100);
  const id = await a.save(older);
  assert.equal(await b.save(fresh), id);
  const one = await a.source.syncAccounts([id], permit);
  const two = await b.source.syncAccounts([id], permit);
  assert.equal((await b.source.mergeAccounts(one, permit)).skipped, 1);
  assert.deepEqual(await a.source.mergeAccounts(two, permit), { added: 0, updated: 1, skipped: 0, ids: { [id]: id } });
  const stored = await a.snapshot();
  assert.ok(!stored.includes('fixture'));
  const reopened = a.open();
  for (const [account] of [await reopened(), await reopened.quotaAccounts(true), await reopened.catalogAccounts()]) {
    assert.equal(account.accessToken, fresh.accessToken);
    assert.equal(account.refreshToken, undefined);
    assert.equal(account.idToken, undefined);
  }
  const [privateGrant] = await a.saved();
  assert.equal(privateGrant.accessToken, older.accessToken);
  assert.equal(privateGrant.refreshToken, older.refreshToken);
  assert.equal(privateGrant.idToken, older.idToken);
  assert.equal((await reopened.mergeAccounts(two, permit)).skipped, 1);
  assert.equal(await a.snapshot(), stored);
  const retry = await reopened.renewRejected((await reopened())[0], new AbortController().signal);
  assert.equal(retry.accessToken, older.accessToken);
  assert.equal((await a.open()())[0].refreshToken, older.refreshToken);
});

test('an older confirmed grant replaces a 401, not a transient proxy error or an active Desktop grant', async t => {
  const peer = await fixture(t);
  const id = await peer.save(login('member'));
  const grants = await peer.source.syncAccounts([id], permit);
  const local = await fixture(t);
  const newer = login('member', -120);
  await local.save(newer);
  const offline = local.open({ syncQuota: async () => { throw codexFailure('proxy_unavailable'); } });
  assert.equal((await offline.mergeAccounts(grants, permit)).updated, 0);
  const blocked = local.open({ syncQuota: denied });
  assert.equal((await blocked.mergeAccounts(grants, permit)).updated, 1);
  assert.equal((await local.source())[0].accessToken, grants[0].accessToken);
  const desktop = await fixture(t, { syncQuota: denied });
  await desktop.save(newer);
  const auth = JSON.stringify({ tokens: { account_id: newer.accountId,
    access_token: newer.accessToken, refresh_token: newer.refreshToken } });
  await writeFile(join(desktop.home, 'auth.json'), auth);
  assert.equal((await desktop.source.mergeAccounts(grants, permit)).skipped, 1);
  assert.equal((await desktop.source())[0].accessToken, newer.accessToken);
  assert.equal(await readFile(join(desktop.home, 'auth.json'), 'utf8'), auth);
});

test('new accounts use access only, rechecking workspace and user while skipping aliases and forged ids', async t => {
  const peer = await fixture(t), local = await fixture(t);
  const id = await peer.save(login('a'));
  const [grant] = await peer.source.syncAccounts([id], permit);
  const extra = { ...grant, proxyUrl: 'http://proxy.invalid', refreshToken: 'untrusted', idToken: 'private',
    models: [{ id: 'remote-only' }], oauthProvenance: { test: true } };
  assert.equal((await local.source.mergeAccounts([extra], permit)).added, 1);
  const [account] = await local.source();
  assert.equal(account.refreshToken, undefined);
  assert.equal(account.proxyUrl, undefined);
  assert.equal(account.idToken, undefined);
  assert.deepEqual(account.models, []);
  const mismatch = other => ({ ...grant, accountId: other.accountId, accessToken: other.accessToken });
  for (const entry of [{ ...grant, id: 'a'.repeat(64) }, mismatch(login('b')), mismatch(login('a', -100, 'other'))]) {
    assert.deepEqual(await local.source.mergeAccounts([entry], permit), { added: 0, updated: 0, skipped: 1, ids: {} });
  }
  await assert.rejects(local.source.mergeAccounts([{ ...grant, accountId: 'wrong' }], permit), /INVALID/);
  assert.equal((await local.source()).length, 1);
});

test('no roster lock across probes, no stale export, resurrection or partial commit after authorization is withdrawn', async t => {
  const peer = await fixture(t), local = await fixture(t);
  const id = await peer.save(login('a'));
  const grants = await peer.source.syncAccounts([id], permit);
  await local.save(login('a', -30));
  const remove = source => async () => { await source.update('remove', id, permit); return quota(); };
  assert.deepEqual(await peer.open({ syncQuota: remove(peer.source) }).syncAccounts([id], permit), []);
  let removing;
  removing = local.open({ syncQuota: async () => remove(removing)() });
  assert.equal((await removing.mergeAccounts(grants, permit)).skipped, 1);
  assert.deepEqual(await local.source(), []);
  let guarded = false;
  const source = local.open({ protect() { guarded = true; return 'temporary'; } });
  await assert.rejects(source.mergeAccounts(grants, () => { if (guarded) throw Error('revoked'); }), /revoked/);
  assert.equal(guarded, true);
  assert.deepEqual(await local.source(), []);
});

test('DSH proxy and local model catalog survive access selection while the source proxy stays private', async t => {
  const local = await fixture(t);
  const path = join(local.home, 'plugins', 'subscriptions');
  await mkdir(path, { recursive: true });
  await writeFile(join(path, 'auth.json'), JSON.stringify({ codex: login('a') }));
  await writeFile(join(path, 'models.json'), JSON.stringify({ codex: { models: [{ id: 'local' }] } }));
  await writeFile(join(path, 'proxy.json'), JSON.stringify({ enabled: true, url: 'http://localhost:1234' }));
  const [before] = await local.source();
  const peer = await fixture(t);
  const remote = await peer.source.syncAccounts([await peer.save(login('a', -30))], permit);
  await local.source.mergeAccounts([{ ...remote[0], id: before.id, proxyUrl: 'http://remote.invalid' }], permit);
  const [after] = await local.open()();
  assert.equal(after.accessToken, remote[0].accessToken);
  assert.equal(after.proxyUrl, 'http://localhost:1234/');
  assert.deepEqual(after.models, [{ id: 'local', name: 'local' }]);
});

test('quota separates model access from Desktop login, including revoked local refresh grants', async t => {
  const peer = await fixture(t);
  const id = await peer.save(login('a', -100));
  const remote = await peer.source.syncAccounts([id], permit);
  for (const kind of ['missing', 'revoked', 'independent']) {
    const local = await fixture(t, { refresh: async () => { throw codexFailure('refresh_revoked'); } });
    if (kind !== 'missing') await local.save(login('a'));
    if (kind === 'revoked') {
      const [account] = await local.source();
      await assert.rejects(local.source.renewRejected(account, new AbortController().signal), /SIGNIN_REQUIRED/);
    }
    await local.source.mergeAccounts(remote, permit);
    const service = codexSubscriptionServices({ importedAccounts: local.source, readQuota: ok });
    const [row] = (await service.quota()).accounts;
    assert.equal(row.desktopLoginRequired, kind === 'independent' ? undefined : true);
    assert.equal(row.authorizationRequired, undefined);
    assert.deepEqual(row.buckets, quota());
    assert.ok(!JSON.stringify(row).includes('fixture'));
  }
});

test('a Desktop handoff supersedes a previously selected peer access token at the next export', async t => {
  const peer = await fixture(t), local = await fixture(t);
  const original = login('a');
  const id = await local.save(original);
  await peer.save(login('a', -120));
  await local.source.mergeAccounts(await peer.source.syncAccounts([id], permit), permit);
  const latest = login('a', -30);
  await writeFile(join(local.home, 'auth.json'), JSON.stringify({ tokens: {
    account_id: original.accountId, access_token: latest.accessToken, id_token: latest.accessToken,
    refresh_token: original.refreshToken, login_owner_id: original.loginOwnerId,
  } }));
  const [grant] = await local.source.syncAccounts([id], permit);
  assert.equal(grant.accessToken, latest.accessToken);
  assert.equal(grant.refreshToken, undefined);
});

test('a normal model request retries a peer 401 once with local access, and Desktop probes use only the local grant', async t => {
  const peer = await fixture(t), local = await fixture(t);
  const old = login('a'), fresh = login('a', -30);
  const id = await local.save(old);
  await peer.save(fresh);
  await local.source.mergeAccounts(await peer.source.syncAccounts([id], permit), permit);
  const reads = [];
  const service = codexSubscriptionServices({
    importedAccounts: local.source,
    readQuota: async account => {
      reads.push(account.accessToken);
      return account.accessToken === fresh.accessToken ? denied() : quota();
    },
  });
  await service.readLiveQuotaForSwitch(id);
  assert.deepEqual(reads, [old.accessToken]);
  assert.deepEqual((await service.quota()).accounts[0].buckets, quota());
  assert.deepEqual(reads, [old.accessToken, fresh.accessToken, old.accessToken]);
  assert.equal((await local.open()())[0].refreshToken, old.refreshToken);
});

test('manual Desktop switch cannot consume a synced access grant or a background-revoked local refresh grant', async t => {
  const peer = await fixture(t);
  const id = await peer.save(login('new', -20));
  const grants = await peer.source.syncAccounts([id], permit);
  for (const revoked of [false, true]) {
    let restarts = 0;
    const f = await fixture(t, {
      codexDesktop: () => ({ restartForAccountSwitch: async () => { restarts++; } }),
      refresh: async () => { throw codexFailure('refresh_revoked'); },
    });
    if (revoked) {
      const original = login('new');
      await f.save({ ...original, idToken: original.accessToken });
      const future = Date.now() + 86_400_001;
      const mock = t.mock.method(Date, 'now', () => future);
      try { assert.equal((await f.source.renewDue()).failed, 1); }
      finally { mock.mock.restore(); }
    }
    await f.source.mergeAccounts(grants, permit);
    const state = await f.source.desktop.status();
    await assert.rejects(f.source.desktop.switchAccount({ id, confirmRestart: true, expectedCurrentId: state.currentId,
      expectedCurrentRevision: state.currentRevision }, permit), /SIGNIN_REQUIRED/);
    assert.equal(restarts, 0);
  }
});

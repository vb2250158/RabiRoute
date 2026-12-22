import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanWorkBuddyDesktop, scanWorkBuddyProfiles, workBuddyAccountKey } from './src/workbuddy-desktop-auth.mjs';
import { createOwnedWorkBuddyAuthorization } from './src/workbuddy-owned-auth.mjs';
import { createSubscriptionLogin } from './src/subscription-login.mjs';
import { workBuddyHttpServices } from './src/workbuddy-http-services.mjs';

const allow = () => {};
const uid = 'synthetic-private-uid';
const target = workBuddyAccountKey({ id: uid });
const grant = (id = uid) => ({
  id, domain: 'workbuddy.cn', username: 'Example A', accessToken: 'synthetic-grant-' + id,
  expiresAt: Date.now() + 600_000, updatedAt: Date.now(),
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'rabi-workbuddy-profiles-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'CodeBuddyExtension', 'Data', 'Public', 'auth');
  await mkdir(directory, { recursive: true });
  const desktop = (account = {}, { second = false, domain = 'workbuddy.cn', expiresAt = Date.now() + 600_000 } = {}) =>
    writeFile(join(directory, second ? 'workbuddy-desktop-ai.info' : 'workbuddy-desktop.info'), JSON.stringify({
      account: { uid, nickname: 'Example A', ...account },
      auth: { domain, expiresAt, accessToken: { protected: 'synthetic-desktop-secret' }, refreshToken: 'synthetic-refresh' },
    }));
  const open = source => createOwnedWorkBuddyAuthorization({
    scan: () => scanWorkBuddyProfiles(root), source, snapshotFile: join(root, 'fixture.json'),
    protect: value => Buffer.from(value).toString('base64'),
    unprotect: value => Buffer.from(value, 'base64').toString(), assertWritable: () => true,
  });
  return { root, desktop, open };
}

function attempt(t, owner) {
  const ready = Promise.withResolvers();
  const lifecycle = new AbortController();
  t.after(() => lifecycle.abort());
  let starts = 0;
  const login = createSubscriptionLogin({ signal: lifecycle.signal, drivers: {
    workbuddy: {
      prepare: owner.prepareLogin, save: owner.saveLogin,
      async start() {
        starts++;
        return { verificationUrl: 'https://www.codebuddy.cn/login', completion: ready.promise };
      },
    },
  } });
  return {
    starts: () => starts,
    start: (accountId = target) => login.update({ action: 'start', provider: 'workbuddy', accountId }, allow),
    async finish(loginId, value = grant()) {
      ready.resolve(value);
      await ready.promise;
      return login.update({ action: 'poll', provider: 'workbuddy', loginId }, allow);
    },
  };
}

test('desktop profiles use the best available name and expose only public metadata without DSH', async t => {
  const { root, desktop, open } = await fixture(t);
  for (const [displayName, enterpriseUserName, username] of [
    [' Example Display ', 'Example Team', 'Example Display'],
    [' ', 'Example Team', 'Example Team'],
    [undefined, undefined, 'Example A'],
  ]) {
    await desktop({ displayName, enterpriseUserName, email: 'synthetic-private@example.invalid' });
    assert.deepEqual(await scanWorkBuddyProfiles(root), [{ id: target, username, region: 'cn', state: 'signed-in' }]);
  }
  assert.deepEqual(await scanWorkBuddyDesktop(root), [{ region: 'cn', state: 'signed-in' }]);
  const owner = open();
  const roster = await owner.roster();
  assert.deepEqual(roster.desktop, await scanWorkBuddyProfiles(root));
  assert.deepEqual(roster.accounts, []);
  assert.doesNotMatch(JSON.stringify(roster), /synthetic-|accessToken|refreshToken|enterpriseId/);
  assert.equal(await owner(), undefined);
});

test('two live files for the same account collapse to the current profile, separate tenants stay separate', async t => {
  const { root, desktop } = await fixture(t);
  await desktop({ nickname: 'Outdated' }, { expiresAt: Date.now() - 1000 });
  await desktop({}, { second: true });
  assert.deepEqual(await scanWorkBuddyProfiles(root), [{ id: target, username: 'Example A', region: 'cn', state: 'signed-in' }]);
  const enterpriseId = 'synthetic-enterprise';
  await desktop({ enterpriseId });
  const profiles = await scanWorkBuddyProfiles(root);
  assert.deepEqual(new Set(profiles.map(p => p.id)), new Set([target, workBuddyAccountKey({ id: uid, enterpriseId })]));
  assert.doesNotMatch(JSON.stringify(profiles), /synthetic-/);
});

test('the same UID on the global site is isolated and cannot start a domestic login', async t => {
  const { desktop, open } = await fixture(t);
  await desktop();
  await desktop({ nickname: 'Example B' }, { second: true, domain: 'https://www.workbuddy.ai' });
  const owner = open();
  const globalId = workBuddyAccountKey({ id: uid }, 'global');
  assert.notEqual(globalId, target);
  const { desktop: profiles } = await owner.roster();
  assert.deepEqual(profiles.find(p => p.region === 'global'), {
    id: globalId, username: 'Example B', region: 'global', state: 'signed-in',
  });
  const login = attempt(t, owner);
  await assert.rejects(login.start(globalId));
  assert.equal(login.starts(), 0);
  assert.deepEqual((await owner.roster()).accounts, []);
});

test('a target-bound approval links exactly the detected account without exposing its grant', async t => {
  const { desktop, open } = await fixture(t);
  await desktop();
  const owner = open();
  const login = attempt(t, owner);
  const { loginId } = await login.start();
  assert.deepEqual((await owner.roster()).accounts, []);
  const connected = await login.finish(loginId);
  assert.deepEqual(connected, { state: 'connected', accountId: target, username: 'Example A' });
  const roster = await owner.roster();
  assert.deepEqual(roster.accounts, [{ id: target, active: true, authorizationRequired: false, username: 'Example A' }]);
  assert.equal(roster.desktop[0].id, target);
  assert.doesNotMatch(JSON.stringify(roster), /synthetic-|accessToken|refreshToken/);
  assert.equal((await open()()).id, uid);
});

test('an incorrect user or tenant cannot claim another desktop profile', async t => {
  const { desktop, open } = await fixture(t);
  await desktop();
  const owner = open();
  for (const wrong of [grant('someone-else'), { ...grant(), enterpriseId: 'other-tenant' }]) {
    const login = attempt(t, owner);
    const { loginId } = await login.start();
    await assert.rejects(login.finish(loginId, wrong), /ACCOUNT_MISMATCH/);
    assert.deepEqual((await owner.roster()).accounts, []);
  }
});

test('switching desktop users while a targeted browser approval is pending invalidates the claim', async t => {
  const { desktop, open } = await fixture(t);
  await desktop();
  const owner = open();
  const login = attempt(t, owner);
  const { loginId } = await login.start();
  await desktop({ uid: 'replacement' });
  await assert.rejects(login.finish(loginId), /ACCOUNT_MISMATCH|ACCOUNT_NOT_FOUND/);
  assert.deepEqual((await open().roster()).accounts, []);
});

test('removing a saved account during sign-in cannot re-add it through a still matching desktop profile', async t => {
  const { desktop, open } = await fixture(t);
  await desktop();
  const owner = open();
  await owner.saveLogin(grant(), allow);
  const login = attempt(t, owner);
  const { loginId } = await login.start();
  await owner.update('remove', target, allow);
  await assert.rejects(login.finish(loginId), /ACCOUNT_MISMATCH|ACCOUNT_NOT_FOUND/);
  assert.deepEqual((await open().roster()).accounts, []);
});

test('desktop switching follows linked identities and does not spend another account on an unknown user', async t => {
  const { desktop, open } = await fixture(t);
  const owner = open();
  await owner.saveLogin(grant('other'), allow);
  await desktop();
  const login = attempt(t, owner);
  await login.finish((await login.start()).loginId);
  const restored = open();
  assert.equal((await restored()).id, uid);
  await desktop({ uid: 'other' });
  assert.equal((await restored()).id, 'other');
  await desktop({ uid: 'unknown' });
  assert.equal(await restored(), undefined);
  assert.equal((await restored.roster()).accounts.some(a => a.active), false);
  await desktop();
  assert.equal((await restored()).id, uid);
});

test('an explicit selection survives restart even when another desktop user is available', async t => {
  const { desktop, open } = await fixture(t);
  const owner = open();
  await owner.saveLogin(grant(), allow);
  await owner.saveLogin(grant('other'), allow);
  await owner.update('activate', target, allow);
  await desktop({ uid: 'other' });
  const restored = open(async () => grant('other'));
  assert.equal((await restored()).id, uid);
  assert.deepEqual((await restored.roster()).accounts.filter(row => row.active).map(row => row.id), [target]);
});

test('HTTP 401 marks only the rejected grant and a new login clears that flag', async t => {
  const { open } = await fixture(t);
  const owner = open();
  await owner.saveLogin(grant('other'), allow);
  await owner.saveLogin(grant(), allow);
  const services = workBuddyHttpServices({
    resolveDesktopAuthorization: owner, fetcher: async () => new Response(null, { status: 401 }),
  });
  assert.deepEqual(await services.list(), []);
  assert.equal(services.catalogIssue(), 'signin');
  assert.deepEqual((await owner.roster()).accounts.filter(row => row.authorizationRequired).map(row => row.id), [target]);
  await owner.saveLogin({ ...grant(), accessToken: 'synthetic-replacement' }, allow);
  assert.equal((await owner.roster()).accounts.some(row => row.authorizationRequired), false);
});

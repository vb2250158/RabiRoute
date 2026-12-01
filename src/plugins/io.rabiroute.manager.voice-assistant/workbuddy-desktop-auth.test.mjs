import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createWorkBuddyDesktopAuth, createWorkBuddyDesktopAuthDiscovery } from './src/workbuddy-desktop-auth.mjs';

test('desktop authorization stays with the bundled launcher and a single domestic account', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'rabi-workbuddy-auth-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = {
    dshHome: join(root, 'dsh'),
    localAppData: join(root, 'local'),
    programFiles: join(root, 'programs'),
  };
  const desktop = join(config.localAppData, 'CodeBuddyExtension', 'Data', 'Public', 'auth', 'workbuddy-desktop.info');
  const vault = join(config.dshHome, 'workbuddy-vault', 'cn');
  const entry = join(config.programFiles, 'WorkBuddy', 'resources', 'app.asar.unpacked', 'cli', 'bin', 'codebuddy');
  await Promise.all([mkdir(dirname(desktop), { recursive: true }), mkdir(vault, { recursive: true }), mkdir(dirname(entry), { recursive: true })]);
  const auth = createWorkBuddyDesktopAuth(config);
  const discover = createWorkBuddyDesktopAuthDiscovery({ platform: 'win32', homeDir: root,
    env: { DSH_HOME: config.dshHome, LOCALAPPDATA: config.localAppData, ProgramFiles: config.programFiles } });
  assert.equal(await discover(), undefined);
  await assert.rejects(auth.resolveLauncher(), /WORKBUDDY_CLI_AUTH_LAUNCHER_INVALID/);
  await writeFile(entry, '');
  const launcher = await auth.resolveLauncher();
  await assert.rejects(auth.desktopAuth({ ...launcher, prefix: [join(root, 'other')] }), /WORKBUDDY_CLI_AUTH_LAUNCHER_INVALID/);
  const identity = { account: { uid: 'synthetic-account' }, auth: { domain: 'workbuddy.cn' } };
  const credential = 'synthetic-authentication-value';
  await writeFile(desktop, JSON.stringify(identity));
  await writeFile(join(vault, 'incomplete.json'), JSON.stringify({ account: identity.account }));
  await writeFile(join(vault, 'foreign.json'), JSON.stringify({ ...identity, auth: { domain: 'https://example.invalid', accessToken: credential } }));
  const authorized = JSON.stringify({ ...identity, auth: { ...identity.auth, accessToken: credential } });
  await writeFile(join(vault, 'approved.json'), authorized);
  assert.equal(await auth.desktopAuth(launcher), credential);
  const discovered = await discover();
  assert.ok(discovered);
  assert.equal(await discover(), discovered);
  await writeFile(join(vault, 'duplicate.json'), authorized);
  assert.equal(await auth.desktopAuth(launcher), undefined);
  assert.equal(await discover(), undefined);
});

import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDshSubscriptionAccountSource } from './src/dsh-subscription-import.mjs';
import { codexSubscriptionServices } from './src/codex-subscription-services.mjs';
import { grokSubscriptionServices } from './src/grok-subscription-services.mjs';

const permit = () => {};
const session = (name, suffix = 'source') => ({
  accountId: name, subject: name, emailAddress: name + '@example.test', account: name + '@example.test',
  expiresAt: Date.now() + 600_000, accessToken: 'fake-access-' + name + '-' + suffix,
  refreshToken: 'fake-renew-' + name + '-' + suffix,
});

async function machine(t, provider, accounts = {}) {
  const home = await mkdtemp(join(tmpdir(), 'rabi-transfer-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dsh = join(home, 'plugins', 'subscriptions');
  const snapshotFile = join(home, 'private', provider + '.json');
  const key = randomBytes(32);
  const setup = {
    provider, manage: provider === 'codex', dshHome: home, snapshotFile, assertWritable: () => true,
    protect(value) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      return Buffer.concat([iv, cipher.update(value), cipher.final(), cipher.getAuthTag()]).toString('base64');
    },
    unprotect(value) {
      const bytes = Buffer.from(value, 'base64');
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString();
    },
    refresh: async () => { throw Error('unexpected refresh'); },
  };
  const write = (file, value) => writeFile(join(dsh, file + '.json'), JSON.stringify(value));
  await mkdir(dsh, { recursive: true });
  await write('auth', { schemaVersion: 2, providers: { [provider]: { accounts } } });
  return {
    home, dsh, snapshotFile, write, open: overrides => createDshSubscriptionAccountSource({ ...setup, ...overrides }),
    snapshot: () => readFile(snapshotFile, 'utf8'),
  };
}

for (const provider of ['codex', 'grok']) {
  test(provider + ' transfers connected grants once and reads the target independently after restart', async t => {
    const source = await machine(t, provider, {
      alpha: session('alpha'), duplicate: session('existing'),
      disabled: { enabled: false, session: session('disabled') },
      expired: { ...session('expired'), expiresAt: 0 },
    });
    const target = await machine(t, provider, { otherSlot: session('existing', 'target') });
    await source.write('proxy', { enabled: true, url: 'http://127.0.0.1:41234' });
    await source.write('models', {
      accounts: { [provider]: { alpha: { models: [{ id: 'fixture-model', name: 'Fixture' }] } } },
    });
    const read = source.open();
    const connected = await read();
    assert.equal(connected.length, 2);
    assert.ok(connected[0].proxyUrl);
    const grants = await read.transferAccounts();
    assert.equal(grants.length, 2);
    assert.ok(grants.every(row => row.provider === provider && !row.proxyUrl));
    const destination = target.open();
    const original = await readFile(join(target.dsh, 'auth.json'), 'utf8');
    assert.deepEqual(await Promise.all([
      destination.importAccounts(grants, permit), destination.importAccounts(grants, permit),
    ]), [1, 0]);
    assert.doesNotMatch(await target.snapshot(), /fake-|example\.test|fixture-model/);
    assert.equal(await readFile(join(target.dsh, 'auth.json'), 'utf8'), original);
    await rm(source.home, { recursive: true });
    const restarted = target.open();
    const accounts = await restarted();
    assert.equal(accounts.length, 2);
    const [existing, imported] = accounts;
    assert.equal(existing.accessToken, session('existing', 'target').accessToken);
    assert.equal(imported.accessToken, session('alpha').accessToken);
    assert.equal(imported.refreshToken, session('alpha').refreshToken);
    assert.equal(imported.proxyUrl, undefined);
    const offline = async () => { throw Error('fixture network unavailable'); };
    const services = provider === 'codex'
      ? codexSubscriptionServices({ importedAccounts: restarted, discoverModels: offline })
      : grokSubscriptionServices({ importedAccounts: restarted, request: offline });
    const rows = await services.list();
    assert.deepEqual(rows.map(row => row.model), ['fixture-model']);
    assert.doesNotMatch(JSON.stringify(rows), /fake-|refreshToken|accessToken/);

    const later = Date.now() + 700_000;
    t.mock.method(Date, 'now', () => later);
    const renewed = target.open({ refresh: async (name, account) => {
      assert.equal(name, provider);
      return { ...account, accessToken: 'fake-renewed', refreshToken: 'fake-rotated', expiresAt: later + 600_000 };
    } });
    assert.equal((await renewed()).find(row => row.id === imported.id).accessToken, 'fake-renewed');
    assert.equal((await target.open()()).find(row => row.id === imported.id).refreshToken, 'fake-rotated');
    assert.doesNotMatch(await target.snapshot(), /fake-|example\.test|fixture-model/);
  });

  test(provider + ' verifies grant shape and destination ownership before atomic persistence', async t => {
    const source = await machine(t, provider, { alpha: session('alpha') });
    const target = await machine(t, provider, { kept: session('kept') });
    const [grant] = await source.open().transferAccounts();
    const destination = target.open();
    await destination();
    const original = await target.snapshot();
    for (const bad of [{ provider: 'other' }, { accessToken: grant.accessToken + '\r\n' }, { expiresAt: 1 }, { id: 'invalid' }]) {
      await assert.rejects(destination.importAccounts([grant, { ...grant, ...bad }], permit), /TRANSFER_INVALID/);
    }
    let checks = 0;
    await assert.rejects(destination.importAccounts([grant], () => {
      if (++checks === 3) throw Error('authorization revoked');
    }), /authorization revoked/);
    assert.equal(await target.snapshot(), original);
    assert.deepEqual(await readdir(join(target.home, 'private')), [provider + '.json']);
    await assert.rejects(target.open({ snapshotFile: undefined }).importAccounts([grant], permit), /MANAGEMENT_UNAVAILABLE/);
    await assert.rejects(target.open({ assertWritable: () => false }).importAccounts([grant], permit), /MANAGEMENT_UNAVAILABLE/);
    const damaged = JSON.stringify({ version: 2, accounts: ['invalid'] });
    await writeFile(target.snapshotFile, damaged);
    await assert.rejects(destination.importAccounts([grant], permit), /SNAPSHOT_INVALID/);
    assert.equal(await target.snapshot(), damaged);
  });
}

test('Codex transfer excludes removed accounts and subsequent DSH discoveries', async t => {
  const machineA = await machine(t, 'codex', { alpha: session('alpha'), beta: session('beta') });
  const read = machineA.open();
  const [alpha, beta] = await read();
  await read.update('remove', alpha.id, permit);
  await machineA.write('auth', { codex: { accounts: { alpha: session('alpha'), gamma: session('gamma') } } });
  assert.deepEqual((await read.transferAccounts()).map(row => row.id), [beta.id]);
  assert.doesNotMatch(JSON.stringify(await read.roster()), /fake-|accessToken|refreshToken/);
});

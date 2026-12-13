import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { copilotMcpOwner } from './copilotMcpOwner.js';
import { copilotMcpTargets } from './copilotMcpInspection.js';

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'rabi-copilot-owner-'));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('rabi-copilot-owner-'));
    await rm(root, { recursive: true, force: true });
  });
  const home = path.join(root, 'profile');
  const file = path.join(home, 'mcp-config.json');
  const { node, script } = copilotMcpTargets(root);
  await mkdir(path.dirname(script), { recursive: true });
  await writeFile(script, 'must not run');
  await writeFile(node, 'must not run', { mode: 0o755 });
  const lifetime = new AbortController();
  const host = { packageRoot: root, readOnly: () => false };
  const owner = copilotMcpOwner(host, lifetime.signal, home);
  const check = () => owner['setup.inspect']({});
  const install = (assertCurrent = () => {}, signal?: AbortSignal, verifyInstalled = async () => true) =>
    owner['setup.install']({ kinds: ['mcp'] }, { assertCurrent, signal, verifyInstalled });
  return { home, file, node, script, lifetime, host, owner, check, install };
}

test('only create an absent file in an existing home; concurrent calls leave one complete registration', async t => {
  const { home, file, node, script, check, install } = await fixture(t);
  assert.deepEqual(await check(), { mcp: { state: 'missing' } });
  await mkdir(home);
  assert.deepEqual(await check(), { mcp: { state: 'missing', canInstall: true } });
  assert.deepEqual(await readdir(home), []);
  await Promise.all([install(), install()]);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { mcpServers: { rabi: { type: 'local', command: node, args: [script], tools: ['*'], _rabiManaged: true } } });
  assert.deepEqual(await check(), { mcp: { state: 'ready' } });
  await assert.rejects(async () => install());
  assert.deepEqual(await readdir(home), ['mcp-config.json']);
});

test('existing personal configuration, malformed or not, is never a safe install target', async t => {
  const { home, file, check, install } = await fixture(t);
  await mkdir(home);
  for (const source of ['{"mcpServers":{"custom":{}}}', 'not json', '{"mcpServers":{"rabi":{"command":"other"}}}']) {
    await writeFile(file, source);
    assert.ok(!JSON.stringify(await check()).includes('canInstall'));
    await assert.rejects(async () => install());
    assert.equal(await readFile(file, 'utf8'), source);
  }
});

test('authority, read-only mode, cancellation and a competing creator are checked before publication', async t => {
  const { home, file, check, install, owner, host, lifetime } = await fixture(t);
  await mkdir(home);
  host.readOnly = () => true;
  assert.deepEqual(await check(), { mcp: { state: 'missing' } });
  await assert.rejects(async () => install());
  host.readOnly = () => false;
  await assert.rejects(async () => owner['setup.install']({ kinds: ['mcp'] }));
  await assert.rejects(async () => owner['setup.install']({ kinds: ['hooks'] }, { assertCurrent() {} }));
  await assert.rejects(async () => install(() => {}, AbortSignal.abort()));
  await assert.rejects(async () => install(() => {}, undefined, async () => false));
  await assert.rejects(async () => owner['setup.install']({ kinds: ['mcp'], path: 'forbidden' }, { assertCurrent() {}, verifyInstalled: async () => true }));
  assert.deepEqual(await readdir(home), []);
  let checks = 0;
  await assert.rejects(async () => install(() => { if (++checks === 3) throw new Error('revoked'); }));
  assert.deepEqual(await readdir(home), []);
  checks = 0;
  await assert.rejects(async () => install(() => { if (++checks === 3) writeFileSync(file, 'user data', { flag: 'wx' }); }));
  assert.equal(await readFile(file, 'utf8'), 'user data');
  assert.deepEqual(await readdir(home), ['mcp-config.json']);
  lifetime.abort();
  await assert.rejects(async () => install(), { name: 'AbortError' });
});

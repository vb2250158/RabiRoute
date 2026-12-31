import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { WEB_RUNTIME_ABI } from '../plugins/contracts/plugin-sdk/web-runtime.mjs';

const run = promisify(execFile);
const hash = data => createHash('sha256').update(data).digest('hex');

test('Web sync publishes a complete plugin on each build and preserves native package bytes', async t => {
  const root = await fs.mkdtemp(fileURLToPath(new URL('../node_modules/.rabi-web-package-', import.meta.url)));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const write = async (name, data) => {
    const file = path.join(root, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, typeof data === 'string' ? data : JSON.stringify(data));
  };
  const read = name => fs.readFile(path.join(root, name), 'utf8');
  const source = 'src/plugins/io.test.feature';
  const output = 'dist/plugins';
  const pkg = 'packages/io.test.feature/1.2.3';
  const native = 'export const original = true;\r\n';
  await write('package.json', { name: 'fixture', type: 'module' });
  await write('package-lock.json', {});
  await write('plugins/source-catalog.json', { plugins: [{ ecosystem: 'rabiroute', sourceId: 'io.test.feature' }] });
  await write(source + '/package.json', { name: 'io.test.feature', rabi: { webSource: 'web/index.mjs' } });
  await write(source + '/rabi.plugin.json', { id: 'io.test.feature', version: '1.2.3' });
  await write('ribiwebgui/dist/assets/web-runtime.json', { schemaVersion: 1, abi: WEB_RUNTIME_ABI, modules: [] });
  for (const name of ['scripts/build-plugin-web-packages.mjs', 'scripts/lib/plugin-web-runtime.mjs',
    'plugins/contracts/plugin-sdk/web-builder.mjs', 'plugins/contracts/plugin-sdk/web-runtime.mjs']) {
    await write(name, await fs.readFile(new URL('../' + name, import.meta.url), 'utf8'));
  }
  await fs.mkdir(path.join(root, output, 'contracts'), { recursive: true });
  await fs.mkdir(path.join(root, output, 'profiles'), { recursive: true });
  await write('native.txt', 'native source');
  await write(output + '/' + pkg + '/manager.mjs', native);
  const inputs = [{ path: 'native.txt', sha256: hash('native source') }];
  const artifacts = [{ path: pkg + '/manager.mjs', sha256: hash(native) }];
  await write(output + '/build-evidence.json', {
    schemaVersion: 1, kind: 'plugin-build', scope: 'profile', copied: ['io.test.feature@1.2.3'],
    inputSelections: ['native.txt'], inputs: { files: inputs, sha256: hash(JSON.stringify(inputs)) },
    artifacts: { files: artifacts, sha256: hash(JSON.stringify(artifacts)) }
  });

  const web = output + '/' + pkg + '/web';
  for (const value of ['first-view', 'second-view']) {
    await write(source + '/web/index.mjs', 'export function activate() { return "' + value + '"; }');
    await write(web + '/stale.mjs', 'stale');
    await run(process.execPath, [fileURLToPath(new URL('./sync-plugin-web-bundles.mjs', import.meta.url))],
      { cwd: root, windowsHide: true });
    assert.equal(await read(output + '/' + pkg + '/manager.mjs'), native);
    await assert.rejects(read(web + '/stale.mjs'), { code: 'ENOENT' });
    const manifest = await read(web + '/module.json');
    const module = JSON.parse(manifest);
    assert.deepEqual(module.backend, { pluginId: 'io.test.feature', version: '1.2.3' });
    assert.equal(module.entry, 'client.mjs');
    const entry = await read(web + '/' + module.entry);
    assert.ok(entry.includes(value));
    assert.doesNotMatch(entry, /from ["']\/assets\//);
    const evidence = JSON.parse(await read(output + '/build-evidence.json'));
    assert.equal(evidence.web.packages.length, 1);
    assert.equal(evidence.web.packages[0].manifestSha256, hash(manifest));
    assert.equal(evidence.artifacts.files.find(v => v.path === pkg + '/web/client.mjs').sha256, hash(entry));
  }
});

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { buildDeveloperWebRelease, buildPackagedWebRelease, verifyPackagedWebRelease } from './build-packaged-web-release.mjs';
import { verifyWebPatch, webPatchBackend } from '../dist/manager/webPatchCatalog.js';

test('the shipped Web manifest binds the final runtime and remains stable outside the source cache', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabi-packaged-web-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const name of ['dist/plugins/packages', 'ribiwebgui/dist/assets', 'docs', 'assets']) await fs.mkdir(path.join(root, name), { recursive: true });
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'release-fixture', version: '1.0.0' }));
  await fs.writeFile(path.join(root, 'dist/runtime.js'), 'export const version = 1;\n');
  await fs.writeFile(path.join(root, 'ribiwebgui/dist/index.html'), '<!doctype html><script type="module" src="/assets/app.js"></script>');
  await fs.writeFile(path.join(root, 'ribiwebgui/dist/assets/app.js'), 'console.log("fixture");');
  await fs.writeFile(path.join(root, 'docs/README.md'), '# Fixture documentation\n');
  const first = await buildPackagedWebRelease(root);
  const raw = await fs.readFile(path.join(root, 'ribiwebgui/web-release.json'));
  assert.equal(createHash('sha256').update(raw).digest('hex'), first.revision);
  const manifest = await verifyWebPatch(first.candidateRoot, first.revision);
  assert.equal(manifest.backend, await webPatchBackend(root));
  assert.ok(manifest.files.some(item => item.path === 'web/assets/app.js'));
  assert.ok(manifest.files.some(item => item.path === 'docs/README.md'));
  assert.equal((await buildPackagedWebRelease(root)).revision, first.revision);
  const info = path.join(root, 'ribiwebgui/web-release-info.json');
  await fs.writeFile(info, JSON.stringify({ backend: first.backend, revision: first.revision }));
  assert.equal((await verifyPackagedWebRelease(root)).revision, first.revision);
  await fs.writeFile(path.join(root, 'dist/plugins/update-runtime.json'), '{"capabilities":[]}');
  await assert.rejects(verifyPackagedWebRelease(root), /backend changed/);
  const rebound = await buildPackagedWebRelease(root);
  await fs.writeFile(info, JSON.stringify({ backend: rebound.backend, revision: rebound.revision }));
  assert.equal((await verifyPackagedWebRelease(root)).backend, rebound.backend);
  await fs.appendFile(path.join(root, 'ribiwebgui/web-release.json'), ' ');
  await assert.rejects(verifyPackagedWebRelease(root), /manifest or backend changed/);
  await fs.writeFile(path.join(root, 'dist/runtime.js'), 'export const version = 2;\n');
  const next = await buildPackagedWebRelease(root);
  assert.notEqual(next.backend, rebound.backend);
  assert.notEqual(next.revision, rebound.revision);
});

test('developer Web archive matches the staged runtime even with stale source revisions', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabi-developer-web-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const web = path.join(root, 'ribiwebgui');
  for (const name of ['dist/plugins/packages', 'ribiwebgui/dist/assets', 'docs', 'assets']) {
    await fs.mkdir(path.join(root, name), { recursive: true });
  }
  await fs.writeFile(path.join(root, 'package.json'), '{"version":"1.0.0"}');
  await fs.writeFile(path.join(root, 'dist/runtime.js'), 'export const version = 1;');
  await fs.writeFile(path.join(web, 'dist/index.html'), '<!doctype html><title>Shell</title>');
  await fs.writeFile(path.join(web, 'dist/assets/app.js'), 'export const app = 1;');
  await fs.writeFile(path.join(root, 'docs/说明.md'), '# Manual');
  const prior = await buildPackagedWebRelease(root);
  await fs.writeFile(path.join(root, 'dist/runtime.js'), 'export const version = 2;');
  const fresh = await buildDeveloperWebRelease(root);
  assert.notEqual(prior.backend, fresh.backend);
  assert.notEqual(prior.revision, fresh.revision);
  assert.equal(fresh.files, 3);
  assert.equal((await verifyPackagedWebRelease(root)).revision, fresh.revision);
  assert.deepEqual(await fs.readdir(path.join(root, 'dist/web-patches')), [prior.revision]);
  assert.ok(!(await fs.readdir(root)).some(name => name.startsWith('.web-snapshot-')));
  assert.equal((await buildPackagedWebRelease(root)).revision, fresh.revision);
  const archive = path.join(web, 'web-release.zip');
  await fs.appendFile(archive, 'tamper');
  await assert.rejects(verifyPackagedWebRelease(root), /Web archive changed/);
});

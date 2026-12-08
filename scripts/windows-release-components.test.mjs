import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import yauzl from 'yauzl';
import { fileURLToPath } from 'node:url';

const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const fixture = fileURLToPath(new URL('./windows-release-components.fixture.ps1', import.meta.url));
test('agent and message components carry their dependencies without requiring Roles', () => {
  const catalog = JSON.parse(fs.readFileSync(new URL('./windows-release-components.json', import.meta.url), 'utf8'));
  const profile = JSON.parse(fs.readFileSync(new URL('../plugins/profiles/desktop.json', import.meta.url), 'utf8'));
  const componentsById = new Map(catalog.components.map(component => [component.id, component]));
  const packageOwners = new Map(), capabilityOwners = new Map(), manifests = new Map();
  for (const component of catalog.components) {
    for (const prefix of component.manifestPrefixes) {
      const match = /^dist\/plugins\/packages\/([^/]+)\/$/.exec(prefix);
      if (match) packageOwners.set(match[1], component.id);
    }
  }
  for (const instance of profile.instances) {
    const manifest = JSON.parse(fs.readFileSync(new URL(`../src/plugins/${instance.package}/rabi.plugin.json`, import.meta.url), 'utf8'));
    manifests.set(instance.package, manifest);
    for (const capability of manifest.provides) capabilityOwners.set(capability, instance.package);
  }
  function dependencySet(id, seen = new Set()) {
    if (seen.has(id)) return seen;
    seen.add(id);
    const component = componentsById.get(id);
    if (component) for (const dependency of [component.parent, ...(component.requires ?? [])].filter(Boolean)) dependencySet(dependency, seen);
    return seen;
  }
  for (const [plugin, manifest] of manifests) {
    const owner = packageOwners.get(plugin) ?? 'core';
    const selected = dependencySet(owner);
    if (/^io\.rabiroute\.(agent|endpoint)\./.test(plugin)) {
      assert.notEqual(owner, 'core', plugin);
      assert.equal(selected.has('roles'), false, plugin);
    }
    for (const capability of manifest.requires) {
      const provider = packageOwners.get(capabilityOwners.get(capability));
      if (provider) assert.ok(selected.has(provider), `${owner} must include ${provider} for ${capability}`);
    }
  }
});
test('trusted component mapping rejects tampering while optional omissions and old portable remain valid', { skip: process.platform !== 'win32' }, () => {
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-File', fixture], { encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, result.stderr);
  const rows = JSON.parse(result.stdout), accepted = Object.fromEntries(rows.map(row => [row.name, row.accepted]));
  assert.equal(accepted['full-old-portable'], true);
  assert.equal(accepted['legitimate-optional-omitted'], true);
  assert.equal(accepted['standalone-cli-may-be-omitted'], true);
  assert.equal(accepted['remote-controller-omitted'], true);
  assert.equal(accepted['uninstall-remote-controller-omitted'], true);
  assert.equal(accepted['remote-controller-selected-but-missing'], false);
  assert.equal(accepted['uninstall-controller-selected-but-missing'], false);
  assert.equal(accepted['remote-controller-does-not-omit-unrelated-dll'], false);
  assert.equal(accepted['uninstall-controller-does-not-omit-unrelated-dll'], false);
  assert.equal(accepted['role-child-with-parent'], true);
  assert.equal(accepted['role-child-without-parent'], false);
  for (const name of ['tampered-prefix-required-plugin-missing', 'tampered-prefix-present-hash-mismatch', 'unknown-selected-component',
    'exact-rule-cannot-omit-sibling', 'core-sdk-library-required', 'missing-required-component-definition', 'required-component-not-selected', 'unselected-existing-file-bad-hash', 'component-release-mismatch']) assert.equal(accepted[name], false, name);
});

test('splitter archives use the same component rules as the install owner', async t => {
  const os = await import('node:os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rabi-components-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dist = path.join(root, 'distribution'), output = path.join(root, 'output'), id = '1.2.3-fixture';
  const sdk = `versions/${id}/apps/rabi-agent`;
  const trusted = JSON.parse(fs.readFileSync(new URL('./windows-release-components.json', import.meta.url), 'utf8'));
  const cliEntry = `${sdk}/rabi-cli.mjs`;
  const petProfile = `versions/${id}/desktop-runtime/rabiroute_tray/desktop-host.profile.json`;
  const planWorker = `versions/${id}/dist/plugins/packages/io.rabiroute.manager.persona/1.0.0/worker/plan-update.mjs`;
  const memoryMarker = `versions/${id}/dist/plugins/packages/io.rabiroute.manager.persona/1.0.0/features/memory.json`;
  const coreSdk = ['rabi-cli.mjs.guard', 'package.json', 'lib/computer-control-contract.mjs', 'terminal/host.ps1',
    'dist/native/RabiAgent.Terminal.exe', 'dist/native/RabiAgent.Tray.exe', 'dist/native/computer-helper.dll'].map(file => `${sdk}/${file}`);
  const remoteSdk = ['desktop/computer-native.cs', 'desktop/computer.ps1', 'dist/native/RabiAgent.Computer.exe',
    `dist/native/computer-${'a'.repeat(64)}.dll`, 'dist/desktop-video/win-x64/ffmpeg.json'].map(file => `${sdk}/${file}`);
  const entries = ['RabiRouteHost.exe', 'current.json', `versions/${id}/release-manifest.json`, `versions/${id}/dist/manager.js`,
    `versions/${id}/desktop-runtime/main.py`, `versions/${id}/node_modules/@openai/codex/file`, cliEntry, petProfile, planWorker, memoryMarker, ...coreSdk, ...remoteSdk];
  for (const component of trusted.components) {
    for (const prefix of component.manifestPrefixes.filter(prefix => /^dist\/plugins\/packages\/[^/]+\/$/.test(prefix))) {
      entries.push(`versions/${id}/${prefix}1.0.0/rabi.plugin.json`);
    }
  }
  for (const relative of entries) { const file = path.join(dist, ...relative.split('/')); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, relative.endsWith('release-manifest.json') ? JSON.stringify({ packageVersion: '1.2.3', payloadSha256: 'example' }) : 'fixture'); }
  const script = fileURLToPath(new URL('./split-windows-release-components.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [script, '--distribution', dist, '--output', output], { encoding: 'utf8', timeout: 30000 });
  assert.equal(run.status, 0, run.stderr);
  const metadata = JSON.parse(fs.readFileSync(path.join(dist, 'components.json'), 'utf8'));
  assert.deepEqual(metadata.components, trusted.components.map(({ id, required, manifestPrefixes }) => ({ id, required, manifestPrefixes })));
  const built = JSON.parse(fs.readFileSync(path.join(output, 'components.json'), 'utf8'));
  assert.deepEqual(built.components.map(row => row.id), trusted.components.map(row => row.id));
  assert.equal(built.components.every(row => row.fileCount > 0 && /^[a-f0-9]{64}$/.test(row.sha256)), true);
  const list = name => new Promise((resolve, reject) => {
    yauzl.open(path.join(output, `component-${name}.zip`), (error, archive) => {
      if (error) return reject(error);
      const files = [];
      archive.on('entry', entry => files.push(entry.fileName));
      archive.on('error', reject);
      archive.on('end', () => resolve(files));
    });
  });
  const core = await list('core');
  for (const file of coreSdk) assert.ok(core.includes(file), file);
  assert.deepEqual((await list('remote-controller')).sort(), remoteSdk.sort());
  assert.ok(remoteSdk.every(file => !core.includes(file)));
  assert.equal(core.includes(cliEntry), false);
  assert.deepEqual(await list('agent-cli'), [cliEntry]);
  assert.ok((await list('role-desktop-pet')).includes(petProfile));
  assert.ok(!(await list('desktop')).includes(petProfile));
  assert.ok((await list('role-plans')).includes(planWorker));
  assert.ok(!(await list('roles')).includes(planWorker));
  assert.ok((await list('role-memory')).includes(memoryMarker));
  assert.ok(!(await list('roles')).includes(memoryMarker));
  for (const component of trusted.components.filter(component => !component.required && component.id !== 'agent-cli')) {
    const files = await list(component.id);
    for (const prefix of component.manifestPrefixes.filter(prefix => /^dist\/plugins\/packages\/[^/]+\/$/.test(prefix))) {
      assert.ok(files.some(file => file.startsWith(`versions/${id}/${prefix}`)), component.id);
      assert.ok(!core.some(file => file.startsWith(`versions/${id}/${prefix}`)), component.id);
    }
  }
  const wizard = fs.readFileSync(path.join(output, 'installer-component-entries.iss'), 'utf8');
  assert.match(wizard, /Name: "roles"; [^\n]+checkablealone/);
  assert.match(wizard, /^Name: "remote_controller"; Description: "远程控制器（\d+ MB）"; Flags: disablenouninstallwarning\r?$/m);
  const initialization = fs.readFileSync(path.join(output, 'installer-component-init.iss'), 'utf8');
  assert.match(initialization, /AddComponent\('remote-controller',[^\n]+RabiAgent\.Computer\.exe', False\);/);
  for (const child of ['role-memory', 'role-plans', 'role-desktop-pet']) {
    assert.ok(wizard.includes(`Name: "roles\\${child.replaceAll('-', '_')}"`), child);
  }
  const iscc = path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Inno Setup 6', 'ISCC.exe');
  if (process.platform === 'win32' && fs.existsSync(iscc)) {
    const installer = fileURLToPath(new URL('../installer/RabiRoute.iss', import.meta.url));
    const compile = spawnSync(iscc, ['/Q', `/DComponentDefinitions=${path.join(output, 'installer-components.iss')}`,
      `/DReleaseId=${id}`, `/DOutputDir=${output}`, installer], { encoding: 'utf8', timeout: 30000 });
    assert.equal(compile.status, 0, `${compile.stdout}\n${compile.stderr}`);
  }
});

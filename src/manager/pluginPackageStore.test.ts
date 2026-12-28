import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import test from "node:test";
import { PluginPackageStore } from "./pluginPackageStore.js";

test('one regular-file root preserves healthy packages and returns per-query diagnostics in either order', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'plugin-partial-root-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const good=path.join(root,'good'),bad=path.join(root,'not-a-directory');await fs.writeFile(bad,'synthetic');
  const dir=path.join(good,'io.test.healthy','0.1.1');await fs.mkdir(dir,{recursive:true});
  await fs.writeFile(path.join(dir,'rabi.plugin.json'),JSON.stringify({schemaVersion:2,id:'io.test.healthy',version:'0.1.1',entries:{manager:{execution:'in_process',module:'./manager.mjs'}},provides:[],requires:[],optional:[],permissions:[]}));
  for(const roots of [[bad,good],[good,bad]]) {
    const store=new PluginPackageStore({roots,managedRoot:good,importRuntimeRoot:path.join(root,'imports')});
    const [a,b]=await Promise.all([store.listResult(),store.listResult()]);
    for(const result of [a,b]){assert.equal(result.packages[0]?.pluginId,'io.test.healthy');assert.equal(result.partial,true);assert.equal(result.diagnostics.length,1);assert.equal(result.diagnostics[0].path,bad);assert.equal(result.diagnostics[0].code,'ENOTDIR');}
    assert.notEqual(a.diagnostics,b.diagnostics);assert.equal((await store.list()).length,1);
  }
  const store=new PluginPackageStore({roots:[bad,good],managedRoot:good,importRuntimeRoot:path.join(root,'imports')});
  const original=fs.readdir;
  let failureCode='EACCES';
  t.mock.method(fs,'readdir',((file:any,...args:any[])=>String(file)===bad?Promise.reject(Object.assign(Error('fixture root unavailable'),{code:failureCode})):(original as any)(file,...args)) as typeof fs.readdir);
  for(const code of ['EACCES','EIO']){failureCode=code;const result=await store.listResult();assert.equal(result.partial,true);assert.equal(result.packages[0]?.pluginId,'io.test.healthy');assert.equal(result.diagnostics[0].code,code);assert.equal(result.diagnostics[0].root,bad);}
});

test("local package import preserves immutable versions and isolates a broken package listing", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "plugin-import-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, "source"), managed = path.join(root, "packages");
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, "rabi.plugin.json"), JSON.stringify({ schemaVersion: 2, id: "io.test.import", version: "0.1.1",
    entries: { manager: { execution: "in_process", module: "./manager.mjs" } }, provides: [], requires: [], optional: [], permissions: [] }));
  await fs.writeFile(path.join(source, "manager.mjs"), "export async function activate() {}\n");
  const owner = new PluginPackageStore({ roots: [managed], managedRoot: managed, importRuntimeRoot: path.join(root, "imports") });
  assert.deepEqual(await owner.list(), []);
  const imported = await owner.importDirectory(source, () => {});
  assert.equal(imported.id, 'io.test.import'); assert.equal(imported.version, '0.1.1'); assert.match(imported.revision, /^[a-f0-9]{64}$/);
  assert.deepEqual(await owner.importDirectory(source, () => {}), imported);
  assert.equal((await owner.list())[0]?.pluginId, "io.test.import");
  assert.equal((await owner.list())[0]?.source, "local");
  await fs.mkdir(path.join(managed, "io.test.broken", "0.1.1"), { recursive: true });
  await fs.writeFile(path.join(managed, "io.test.broken", "0.1.1", "rabi.plugin.json"), "{broken");
  assert.equal((await owner.list()).length, 1);
  await fs.writeFile(path.join(source, "manager.mjs"), "export async function activate() { throw Error('changed'); }\n");
  await assert.rejects(owner.importDirectory(source, () => {}), error => {
    assert.equal((error as { status?: number }).status, 409); assert.equal((error as { code?: string }).code, 'PLUGIN_PACKAGE_VERSION_CONFLICT');
    assert.match((error as Error).message, /different bytes/); return true;
  });
  assert.equal(await fs.readFile(path.join(managed, "io.test.import", "0.1.1", "manager.mjs"), "utf8"), "export async function activate() {}\n");
  assert.deepEqual(await fs.readdir(path.join(root, "imports")), []);
});

test('import identity drift has its original conflict status and does not publish another package', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-import-identity-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, 'source'), managed = path.join(root, 'packages'); await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'rabi.plugin.json'), JSON.stringify({ schemaVersion: 2, id: 'io.test.actual', version: '0.1.1',
    entries: { manager: { execution: 'in_process', module: './manager.mjs' } }, provides: [], requires: [], optional: [], permissions: [] }));
  await fs.writeFile(path.join(source, 'manager.mjs'), 'export function activate() {}');
  const owner = new PluginPackageStore({ roots: [managed], managedRoot: managed, importRuntimeRoot: path.join(root, 'imports') });
  await assert.rejects(owner.importDirectory(source, () => {}, { id: 'io.test.original', version: '0.1.1' }), error => {
    assert.equal((error as { status?: number }).status, 409); assert.equal((error as { code?: string }).code, 'PLUGIN_PACKAGE_IDENTITY_CHANGED'); return true;
  });
  assert.deepEqual(await owner.list(), []); assert.deepEqual(await fs.readdir(path.join(root, 'imports')), []);
});


test("all package roots are checked before an existing managed package is accepted", async t => {
  for (const mode of ["bundle-conflict", "additional-conflict", "all-equal", "managed-absent"] as const) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "plugin-root-conflict-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const managed = path.join(root, "managed"), bundle = path.join(root, "bundle"), additional = path.join(root, "additional"), source = path.join(root, "source");
    const id = "io.test.immutable", version = "1.0.0";
    const writePackage = async (directory: string, content: string) => {
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(path.join(directory, "rabi.plugin.json"), JSON.stringify({ schemaVersion: 2, id, version,
        entries: { manager: { execution: "in_process", module: "./manager.mjs" } }, provides: [], requires: [], optional: [], permissions: [] }));
      await fs.writeFile(path.join(directory, "manager.mjs"), content);
    };
    const same = "export function activate() {}\n", different = "export function activate() { return 1; }\n";
    await writePackage(source, same);
    if (mode !== "managed-absent") await writePackage(path.join(managed, id, version), same);
    await writePackage(path.join(bundle, id, version), mode === "bundle-conflict" ? different : same);
    await writePackage(path.join(additional, id, version), mode === "additional-conflict" ? different : same);
    const store = new PluginPackageStore({ roots: [managed, bundle, additional], managedRoot: managed, bundledRoot: bundle, importRuntimeRoot: path.join(root, "imports") });
    let checks = 0; const run = () => store.importDirectory(source, () => { checks++; });
    if (mode.endsWith("conflict")) {
      await assert.rejects(run(), error => (error as { status?: number; code?: string }).status === 409 && (error as { code?: string }).code === "PLUGIN_PACKAGE_VERSION_CONFLICT");
    } else {
      const result = await run(); assert.equal(result.id, id); assert.ok(checks >= 2);
      if (mode === "all-equal") {
        let calls = 0;
        await assert.rejects(store.importDirectory(source, () => { if (++calls === 2) throw new Error("fixture authority revoked"); }), /fixture authority revoked/);
      }
    }
    assert.equal(await fs.readFile(path.join(managed, id, version, "manager.mjs"), "utf8"), same);
    assert.deepEqual(await fs.readdir(path.join(root, "imports")), []);
  }
});

function packageJson(id: string, version: string, module = "./manager.mjs") {
  return JSON.stringify({ schemaVersion: 2, id, version,
    entries: { manager: { execution: "in_process", module } }, provides: [], requires: [], optional: [], permissions: [] });
}

test("package scans bound aggregate reads, preserve root precedence and keep diagnostics in directory order", async t => {
  const managed = path.resolve("fixture-managed"), bundled = path.resolve("fixture-bundled");
  const parents = [managed, bundled];
  const first = "io.test.first", second = "io.test.second", broken = "io.test.broken";
  const versions = Array.from({ length: 12 }, (_, index) => `1.0.${index}`);
  const directories = (names: string[]) => names.map(name => ({ name, isDirectory: () => true }));
  let active = 0, peak = 0, readCount = 0, generation = "old";
  const inspect = async <T>(file: string, operation: () => T) => {
    peak = Math.max(peak, ++active);
    try {
      // Reverse completion order for two failures within the same identity.
      await new Promise(resolve => setTimeout(resolve, file.includes("1.0.1" + path.sep) ? 12 : 1));
      return operation();
    } finally { active--; }
  };
  t.mock.method(fs, "readdir", async (file: string) => inspect(file, () => {
    if (parents.includes(file)) return directories([first, ".staging", broken, second]);
    if (path.basename(file) === broken) throw Object.assign(new Error("unavailable"), { code: "EIO" });
    assert.notEqual(path.basename(file), ".staging");
    return directories(path.basename(file) === first ? versions : ["1.0.0"]);
  }));
  t.mock.method(fs, "readFile", async (file: string) => inspect(file, () => {
    readCount++;
    const [id, version] = path.relative(file.startsWith(managed) ? managed : bundled, file).split(path.sep);
    if (version === "1.0.1") return "{bad";
    if (version === "1.0.2") return packageJson("io.test.mismatch", version);
    return packageJson(id, version, `./${generation}.mjs`);
  }));
  const store = new PluginPackageStore({ roots: parents, managedRoot: managed, bundledRoot: bundled, importRuntimeRoot: path.resolve("fixture-imports") });
  const [a, b] = await Promise.all([store.listResult(), store.listResult()]);
  assert.deepEqual(a, b);
  assert.notEqual(a.diagnostics, b.diagnostics);
  assert.equal(a.partial, true);
  assert.equal(a.packages.length, 11);
  assert.ok(a.packages.every(item => item.source === "local"));
  assert.deepEqual(a.diagnostics.map(row => row.path), parents.flatMap(root => [
    path.join(root, first, "1.0.1"), path.join(root, first, "1.0.2"), path.join(root, broken)
  ]));
  assert.equal(readCount, 52);
  assert.ok(peak <= 4, `aggregate package reads reached ${peak}`);
  assert.equal(active, 0);
  peak = 0;
  generation = "new";
  const updated = await store.listResult();
  const manager = updated.packages[0].manifest.entries.manager;
  assert.ok(manager && "module" in manager && manager.module === "./new.mjs");
  assert.ok(peak > 1 && peak <= 4, `single package scan reached ${peak}`);
  const reversed = new PluginPackageStore({ ...store.options, roots: [bundled, managed] });
  assert.ok((await reversed.list()).every(item => item.source === "bundled"));
});

test("a cancelled package scan stops issuing reads without cancelling another caller", async t => {
  const root = path.resolve("fixture-cancel");
  const store = new PluginPackageStore({ roots: [root], managedRoot: root, importRuntimeRoot: path.resolve("fixture-imports") });
  const versions = Array.from({ length: 16 }, (_, index) => `1.0.${index}`);
  const controller = new AbortController();
  const id = "io.test.cancel";
  let active = 0, reads = 0;
  let started!: () => void, release!: () => void;
  const firstRead = new Promise<void>(resolve => { started = resolve; });
  const hold = new Promise<void>(resolve => { release = resolve; });
  t.mock.method(fs, "readdir", async (file: string) => (file === root ? [id] : versions).map(name => ({ name, isDirectory: () => true })));
  t.mock.method(fs, "readFile", async (file: string) => {
    reads++;
    active++;
    started();
    try { await hold; return packageJson(id, path.basename(path.dirname(file))); }
    finally { active--; }
  });
  const first = store.listResult(controller.signal);
  await firstRead;
  const second = store.listResult();
  controller.abort(new Error("fixture cancelled"));
  release();
  const [cancelled, fresh] = await Promise.allSettled([first, second]);
  assert.equal(cancelled.status, "rejected");
  assert.match(String(cancelled.reason), /fixture cancelled/);
  assert.ok(fresh.status === "fulfilled" && !fresh.value.partial);
  assert.equal(fresh.value.packages.length, versions.length);
  assert.ok(reads > versions.length && reads <= versions.length + 4);
  assert.equal(active, 0);
  await assert.rejects(store.listResult(controller.signal), /fixture cancelled/);
});

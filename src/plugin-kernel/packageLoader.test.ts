import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { hashPluginPackage, loadPluginPackage } from "./packageLoader.js";

async function packageFixture(): Promise<{ root: string; runtime: string }> {
  // Compare like paths in the read probes, including a Windows TEMP using an 8.3 alias.
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "rabi-plugin-package-")));
  const source = path.join(root, "source");
  const runtime = path.join(root, "runtime");
  await fs.mkdir(source, { recursive: true });
  await fs.writeFile(path.join(source, "rabi.plugin.json"), JSON.stringify({
    schemaVersion: 2,
    id: "io.test.tree-out",
    version: "1.0.0",
    entries: { manager: { execution: "in_process", module: "./manager.mjs" } },
    provides: [], requires: [], optional: [], permissions: []
  }));
  await fs.writeFile(path.join(source, "manager.mjs"), "export function activate(context) { context.contributions.register({ kind: 'test', id: 'tree-out', value: true }); }\n");
  return { root: source, runtime };
}

test('revision-only resource cache preserves full identity, rebuilds missing cache, and rejects corruption',async t=>{
 const fixture=await packageFixture();t.after(()=>fs.rm(path.dirname(fixture.root),{recursive:true,force:true}));
 const first=await loadPluginPackage(fixture.root,fixture.runtime,'manager',{layout:'revision'});
 assert.equal(path.relative(fixture.runtime,first.runtimeRoot),first.revision);assert.match(first.revision,/^[a-f0-9]{64}$/);
 assert.equal(path.dirname(first.runtimeRoot),path.resolve(fixture.runtime));
 await fs.rm(first.runtimeRoot,{recursive:true,force:true});const rebuilt=await loadPluginPackage(fixture.root,fixture.runtime,'manager',{layout:'revision'});assert.equal(rebuilt.revision,first.revision);
 await fs.writeFile(path.join(rebuilt.runtimeRoot,'manager.mjs'),'corrupt cached resource');await assert.rejects(loadPluginPackage(fixture.root,fixture.runtime,'manager',{layout:'revision'}),/integrity/);
});

test("loadPluginPackage resolves an immutable revision copy without importing plugin code", async t => {
  const fixture = await packageFixture();
  t.after(() => fs.rm(path.dirname(fixture.root), { recursive: true, force: true }));
  const first = await loadPluginPackage(fixture.root, fixture.runtime, "manager");
  assert.match(first.runtimeRoot, new RegExp(first.revision));
  assert.equal(first.execution, "in_process");
  assert.match(first.entryPath, /manager[.]mjs$/);
  assert.equal(await hashPluginPackage(first.runtimeRoot), first.revision);
  await fs.appendFile(path.join(fixture.root, "manager.mjs"), "// changed\n");
  const second = await loadPluginPackage(fixture.root, fixture.runtime, "manager");
  assert.notEqual(second.revision, first.revision);
  assert.notEqual(second.runtimeRoot, first.runtimeRoot);
});

test("loadPluginPackage rejects symlinked package content", async t => {
  const fixture = await packageFixture();
  t.after(() => fs.rm(path.dirname(fixture.root), { recursive: true, force: true }));
  const outside = path.join(path.dirname(fixture.root), "outside.mjs");
  await fs.writeFile(outside, "export function activate() {}\n");
  try {
    await fs.symlink(outside, path.join(fixture.root, "linked.mjs"));
  } catch (error) {
    if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    // Directory junctions exercise the same package traversal check without
    // requesting the Windows file symlink privilege.
    const external = path.join(path.dirname(fixture.root), "outside");
    await fs.mkdir(external);
    await fs.writeFile(path.join(external, "linked.mjs"), "export function activate() {}\n");
    await fs.symlink(external, path.join(fixture.root, "linked"), "junction");
  }
  await assert.rejects(loadPluginPackage(fixture.root, fixture.runtime, "manager"), /symlink or reparse point/);
});

test("loadPluginPackage never trusts a corrupted existing revision", async t => {
  const fixture = await packageFixture();
  t.after(() => fs.rm(path.dirname(fixture.root), { recursive: true, force: true }));
  const first = await loadPluginPackage(fixture.root, fixture.runtime, "manager");
  await fs.appendFile(first.entryPath, "// corrupted after publication\n");
  await assert.rejects(loadPluginPackage(fixture.root, fixture.runtime, "manager"), /failed integrity verification/);
});

test("loadPluginPackage never imports isolated entry top-level code", async t => {
  const fixture = await packageFixture();
  t.after(() => fs.rm(path.dirname(fixture.root), { recursive: true, force: true }));
  const marker = path.join(path.dirname(fixture.root), "imported.txt");
  await fs.writeFile(path.join(fixture.root, "rabi.plugin.json"), JSON.stringify({
    schemaVersion: 2, id: "io.test.tree-out", version: "1.0.0",
    entries: { manager: { execution: "isolated", module: "./manager.mjs" } },
    provides: [], requires: [], optional: [], permissions: []
  }));
  await fs.writeFile(path.join(fixture.root, "manager.mjs"), `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)}, 'bad'); export function activate() {}\n`);
  const loaded = await loadPluginPackage(fixture.root, fixture.runtime, "manager");
  assert.equal(loaded.execution, "isolated");
  await assert.rejects(fs.access(marker));
});

test("loadPluginPackage does not parse the removed hosts/entry manifest", async t => {
  const fixture = await packageFixture();
  t.after(() => fs.rm(path.dirname(fixture.root), { recursive: true, force: true }));
  await fs.writeFile(path.join(fixture.root, "rabi.plugin.json"), JSON.stringify({
    schemaVersion: 1, id: "io.test.old", version: "1.0.0", hosts: ["manager"], entry: "./manager.mjs"
  }));
  await assert.rejects(loadPluginPackage(fixture.root, fixture.runtime, "manager"), /unsupported fields/);
});

for (const layout of [undefined, "revision"] as const) {
  test("cached packages verify the source and published bytes once without copying (" + (layout ?? "version") + ")", async t => {
    const fixture = await packageFixture();
    t.after(() => fs.rm(path.dirname(fixture.root), { recursive: true, force: true }));
    const first = await loadPluginPackage(fixture.root, fixture.runtime, "manager", { layout });
    const reads = t.mock.method(fs, "readFile"), copies = t.mock.method(fs, "copyFile"), renames = t.mock.method(fs, "rename");
    const mkdir = t.mock.method(fs, "mkdir"), rmdir = t.mock.method(fs, "rmdir"), remove = t.mock.method(fs, "rm");
    const current = await loadPluginPackage(fixture.root, fixture.runtime, "manager", { layout });
    assert.deepEqual(current, first);
    const paths = reads.mock.calls.map(call => path.resolve(String(call.arguments[0])));
    assert.equal(paths.filter(file => file === path.join(fixture.root, "manager.mjs")).length, 1);
    assert.equal(paths.filter(file => file === first.entryPath).length, 1);
    assert.equal(copies.mock.callCount(), 0);
    assert.equal(renames.mock.callCount(), 0);
    assert.equal(mkdir.mock.callCount(), 0);
    assert.equal(rmdir.mock.callCount(), 0);
    assert.equal(remove.mock.callCount(), 0);
    await assert.rejects(loadPluginPackage(fixture.root, fixture.runtime, "gateway", { layout }), /does not support host/);
    assert.deepEqual(await fs.readdir(path.join(fixture.runtime, ".staging")), []);
  });
}

test("a cached package validates the staging identity without taking a directory lease", async t => {
  const fixture = await packageFixture();
  t.after(() => fs.rm(path.dirname(fixture.root), { recursive: true, force: true }));
  const first = await loadPluginPackage(fixture.root, fixture.runtime, "manager");
  await fs.rmdir(path.join(fixture.runtime, ".staging"));
  await assert.rejects(loadPluginPackage(fixture.root, fixture.runtime, "manager", { stagingId: "../other" }), /staging identity/);
  assert.deepEqual(await loadPluginPackage(fixture.root, fixture.runtime, "manager"), first);
  await assert.rejects(fs.stat(path.join(fixture.runtime, ".staging")), { code: "ENOENT" });
});

test("a missed cache cannot select the revision after source mutation, even when another publisher wins", async t => {
  const fixture = await packageFixture();
  t.after(() => fs.rm(path.dirname(fixture.root), { recursive: true, force: true }));
  const first = await loadPluginPackage(fixture.root, fixture.runtime, "manager");
  const entry = path.join(fixture.root, "manager.mjs");
  await fs.appendFile(entry, "// changed\n");
  const probe = await hashPluginPackage(fixture.root);
  const copy = fs.copyFile;
  t.mock.method(fs, "copyFile", async (from: string, to: string) => {
    if (from === entry) await fs.appendFile(entry, "// changed during preparation\n");
    await copy(from, to);
  });
  t.mock.method(fs, "rename", async (staging: string, target: string) => {
    await fs.cp(staging, target, { recursive: true, force: false, errorOnExist: true });
    throw Object.assign(new Error("already published"), { code: "EEXIST" });
  });
  const reads = t.mock.method(fs, "readFile");
  const next = await loadPluginPackage(fixture.root, fixture.runtime, "manager");
  assert.notEqual(next.revision, first.revision);
  assert.notEqual(next.revision, probe);
  assert.equal(reads.mock.calls.filter(call => call.arguments[0] === next.entryPath).length, 1);
  assert.equal(next.revision, await hashPluginPackage(fixture.root));
  assert.equal(next.revision, await hashPluginPackage(next.runtimeRoot));
  assert.deepEqual(await fs.readdir(path.join(fixture.runtime, ".staging")), []);
});

test("a cached version below a redirected identity directory is rejected", async t => {
  const fixture = await packageFixture();
  t.after(() => fs.rm(path.dirname(fixture.root), { recursive: true, force: true }));
  const first = await loadPluginPackage(fixture.root, fixture.runtime, "manager");
  const identity = path.dirname(path.dirname(first.runtimeRoot)), redirected = path.join(path.dirname(fixture.root), "redirected");
  await fs.rename(identity, redirected);
  await fs.symlink(redirected, identity, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(loadPluginPackage(fixture.root, fixture.runtime, "manager"), /plain directory|symlink|reparse/);
});
test("a source or target read error cannot turn into a successful cache hit", async t => {
  const fixture = await packageFixture();
  t.after(() => fs.rm(path.dirname(fixture.root), { recursive: true, force: true }));
  const first = await loadPluginPackage(fixture.root, fixture.runtime, "manager");
  const read = fs.readFile;
  for (const failed of [path.join(fixture.root, "manager.mjs"), first.entryPath]) {
    const failure = Object.assign(new Error("controlled read failure"), { code: "EIO" });
    const reads = t.mock.method(fs, "readFile", async (...args: Parameters<typeof fs.readFile>) => {
      if (args[0] === failed) throw failure;
      return read(...args);
    });
    await assert.rejects(loadPluginPackage(fixture.root, fixture.runtime, "manager"), error => error === failure);
    reads.mock.restore();
    assert.deepEqual(await fs.readdir(path.join(fixture.runtime, ".staging")), []);
  }
});

test("package checks retain the established digest order with bounded concurrent file reads", async t => {
  const { root } = await packageFixture();
  t.after(() => fs.rm(path.dirname(root), { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "assets"));
  for (let n = 0; n < 10; n++) await fs.writeFile(path.join(root, "assets", n + ".txt"), "line " + n);
  await fs.writeFile(path.join(root, "large"), Buffer.alloc(2 * 1024 * 1024 + 1));
  const files = ["manager.mjs", "rabi.plugin.json", "large", ...Array.from({ length: 10 }, (_, i) => "assets/" + i + ".txt")];
  const hash = createHash("sha256");
  for (const file of files.sort((a, b) => a.localeCompare(b))) {
    hash.update(file, "utf8").update("\0").update(await fs.readFile(path.join(root, file))).update("\0");
  }
  const read = fs.readFile;
  let concurrent = 0, peak = 0, large = false;
  t.mock.method(fs, "readFile", async (...args: Parameters<typeof fs.readFile>) => {
    const name = path.basename(String(args[0]));
    assert(!large);
    if (name === "large") {
      assert.equal(concurrent, 0);
      large = true;
    }
    peak = Math.max(++concurrent, peak);
    try {
      if (name === "0.txt") await new Promise<void>(resolve => setImmediate(resolve));
      return await read(...args);
    } finally {
      if (name === "large") large = false;
      concurrent--;
    }
  });
  assert.equal(await hashPluginPackage(root), hash.digest("hex"));
  assert.equal(peak, 4);
  assert.equal(concurrent, 0);
});

test("a staging failure joins outstanding copies before cleanup", async t => {
  const fixture = await packageFixture();
  t.after(() => fs.rm(path.dirname(fixture.root), { recursive: true, force: true }));
  const copy = fs.copyFile, remove = fs.rm;
  let copying = 0, copied = 0, pendingAtCleanup: number | undefined;
  t.mock.method(fs, "copyFile", async (source: string, target: string) => {
    if (path.basename(source) === "manager.mjs") throw new Error("controlled copy failure");
    copying++;
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      await copy(source, target);
      copied++;
    } finally { copying--; }
  });
  t.mock.method(fs, "rm", async (...args: Parameters<typeof fs.rm>) => {
    pendingAtCleanup = copying;
    return remove(...args);
  });
  await assert.rejects(loadPluginPackage(fixture.root, fixture.runtime, "manager"), /controlled copy failure/);
  assert.equal(copied, 1);
  assert.equal(pendingAtCleanup, 0);
  assert.deepEqual(await fs.readdir(path.join(fixture.runtime, ".staging")), []);
});

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { hashPluginPackage, loadPluginPackage } from "../plugin-kernel/packageLoader.js";
import { parsePluginProfile } from "../plugin-kernel/profile.js";
import { GatewayPackageChanges, matchesPublishedFile, packagePaths } from "./gatewayPackageWatch.js";

async function fixture(t: TestContext) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-package-watch-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const source = await fs.realpath(dir);
  const root = path.join(source, "source"), runtime = path.join(source, "runtime");
  const file = path.join(root, "nested", "marker");
  const entry = { execution: "in_process", module: "./gateway.mjs" };
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(path.join(root, "rabi.plugin.json"), JSON.stringify({
    schemaVersion: 2, id: "io.test.watch", version: "1.0.0", entries: { gateway: entry, manager: entry },
    provides: [], requires: [], optional: [], permissions: []
  }));
  await fs.writeFile(path.join(root, "gateway.mjs"), "export function activate() {}");
  await fs.writeFile(file, "alpha");
  return { root, file, runtime };
}

test("Gateway change hints use the verified read on cold and cached loads, leaving other hosts and revisions alone", async t => {
  const { root, file, runtime } = await fixture(t);
  const empty = path.join(root, "empty");
  await fs.writeFile(empty, "");
  const cold = await loadPluginPackage(root, runtime, "gateway");
  const cached = await loadPluginPackage(root, runtime, "gateway");
  const other = await loadPluginPackage(root, runtime, "manager");
  assert.equal(other.watchFiles, undefined);
  assert.equal(cold.revision, await hashPluginPackage(root));
  assert.equal(other.revision, cold.revision);
  assert.deepEqual(cached, cold);
  assert.ok(Object.isFrozen(cached.watchFiles));
  const proof = cached.watchFiles?.find(item => item.relative === "nested/marker");
  assert.ok(proof && Object.isFrozen(proof));
  assert.equal(proof.sha256, createHash("sha256").update("alpha").digest("hex"));
  assert.ok(await matchesPublishedFile(cached, empty, await fs.lstat(empty, { bigint: true })));
  await fs.utimes(file, new Date(0), new Date(2000));
  assert.ok(await matchesPublishedFile(cached, file, await fs.lstat(file, { bigint: true })));
  await fs.writeFile(file, "bravo");
  await fs.utimes(file, new Date(0), new Date(2000));
  assert.equal(await matchesPublishedFile(cached, file, await fs.lstat(file, { bigint: true })), false);
  await fs.writeFile(file, "alpha");
  await fs.writeFile(cached.entryPath, "changed runtime");
  await assert.rejects(loadPluginPackage(root, runtime, "gateway"), /failed integrity verification/);
});

test("missing, replaced, untracked and oversized files fall back to preparation", async t => {
  const { root, file, runtime } = await fixture(t);
  const large = path.join(root, "large");
  await fs.writeFile(large, Buffer.alloc(2 * 1024 * 1024 + 1));
  const pkg = await loadPluginPackage(root, runtime, "gateway");
  assert.equal(pkg.watchFiles?.some(item => item.relative === "large"), false);
  const stat = (file: string) => fs.lstat(file, { bigint: true });
  const before = await stat(file);
  assert.equal(await matchesPublishedFile({ ...pkg, watchFiles: undefined }, file, before), false);
  await fs.rename(file, file + ".old");
  assert.equal(await matchesPublishedFile(pkg, file, before), false);
  assert.equal(await matchesPublishedFile(pkg, file + ".old", await stat(file + ".old")), false);
  await fs.writeFile(file, "alpha");
  assert.equal(await matchesPublishedFile(pkg, file, before), false);
  assert.equal(await matchesPublishedFile(pkg, large, await stat(large)), false);
  const outside = path.join(runtime, "nested", "marker");
  await fs.mkdir(path.dirname(outside));
  await fs.writeFile(outside, "alpha");
  assert.equal(await matchesPublishedFile(pkg, outside, await stat(outside)), false);
});

test("an edit during a matching read invalidates the observation", async t => {
  const { root, file, runtime } = await fixture(t);
  const pkg = await loadPluginPackage(root, runtime, "gateway");
  const before = await fs.lstat(file, { bigint: true });
  const actual = fs.lstat;
  let edited = false;
  t.mock.method(fs, "lstat", async (...args: Parameters<typeof actual>) => {
    if (args[0] === file) {
      edited = true;
      await fs.writeFile(file, "new content");
    }
    return actual(...args);
  });
  assert.equal(await matchesPublishedFile(pkg, file, before), false);
  assert.ok(edited);
});

async function watchedPackage(t: TestContext) {
  const { root, runtime } = await fixture(t);
  const pkg = await loadPluginPackage(root, runtime, "gateway");
  const { id, version } = pkg.manifest;
  const instance = parsePluginProfile({ schemaVersion: 2, readyRequires: [],
    instances: [{ id: "test:watch", package: id, version, enabled: true, config: {}, grants: [] }] }).instances[0]!;
  const loaded = { packages: [{ instance, package: pkg }], loadFailures: [] };
  return { root, pkg, loaded, key: packagePaths(id, version)[1] };
}

test("lost paths and burst overflow recheck whole packages, keeping known replacements dirty", async t => {
  const { root, pkg, loaded, key } = await watchedPackage(t);
  const requests: unknown[] = [];
  const checked = { async checkPublishedPackages(packages: readonly unknown[]) {
    requests.push(packages);
    return new Set([pkg]);
  } };
  const current = { records: [] };
  const lost = new GatewayPackageChanges();
  for (let i = 0; i < 35; i++) lost.add(root, "change", null);
  assert.deepEqual(await lost.resolve(loaded, current, checked, () => false), new Set());
  assert.deepEqual(requests, [[pkg]]);

  const overflow = new GatewayPackageChanges();
  for (let i = 0; i < 300; i++) overflow.add(root, "change", path.join(key, "item" + i));
  assert.deepEqual(await overflow.resolve(loaded, current, checked, () => false), new Set());
  assert.deepEqual(requests, [[pkg], [pkg]]);

  const replaced = new GatewayPackageChanges();
  replaced.add(root, "change", null);
  replaced.add(root, "rename", path.join(key, "gateway.mjs"));
  assert.deepEqual(await replaced.resolve(loaded, current, checked, () => false), new Set([key]));
  assert.equal(requests.length, 2);
});

test("failed verification cannot hide a lost change or outlive the Gateway", async t => {
  const { root, loaded, key } = await watchedPackage(t);
  const offline = { async checkPublishedPackages(): Promise<never> { throw new Error("controlled metadata worker failure"); } };
  const selected = new Set([key]);
  const changes = new GatewayPackageChanges();
  assert.equal(changes.add(root, "change", path.join("unrelated", "1.0.0", "entry"), selected), false);
  assert.equal(await changes.resolve(loaded, { records: [] }, offline, () => false), undefined);
  changes.add(root, "change", null, selected);
  assert.deepEqual(await changes.resolve(loaded, { records: [] }, offline, () => false), new Set([key]));
  const shutdown = new GatewayPackageChanges();
  shutdown.add(root, "change", null);
  assert.equal(await shutdown.resolve(loaded, { records: [] }, offline, () => true), undefined);
});

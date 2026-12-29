import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { test } from "node:test";
import { PluginProfileSettings } from "../../plugin-runtime-host/profileSettings.js";
import { loadPluginProfile, PluginPackageCatalog } from "../../plugin-kernel/profile.js";
import { hashPluginPackage } from "../../plugin-kernel/packageLoader.js";

import { createHash } from "node:crypto";
import { pluginCatalogFixture } from "../pluginCatalogOperations.fixture.js";
import { createPluginManagement, readPluginManagementManifest } from "../pluginManagement.js";
import { createPluginManagementOperations } from "../pluginManagementOperations.js";
import { PluginPackageStore } from "../pluginPackageStore.js";
import { PluginProfilePublication } from "../pluginProfilePublication.js";
import { InstalledRuntime } from "./runtime.js";
import { UpdateService } from "./service.js";
import { UpdateStore } from "./store.js";
import type { InstalledSourceChoice } from "./installedSource.js";
import type { LoadedPluginProfile } from "../../plugin-kernel/profile.js";

test("a committed source change reloads only the affected package and restores its original bytes", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rr-load-selection-"));
  const release = path.join(root, "versions", "0.1.9-000000000000"), packaged = path.join(release, "dist", "plugins", "packages");
  const managed = path.join(root, "data", "plugins", "packages");
  const profilePath = path.join(release, "dist", "plugins", "profiles", "desktop.json");
  const settings = new PluginProfileSettings({ profilePath, settingsRoot: path.join(root, "data", "plugins", "settings"),
    migrationsPath: path.join(path.dirname(profilePath), "package-migrations.json") });
  await fs.mkdir(path.dirname(profilePath), { recursive: true });
  const names = ["source", "other"], version = "1.0.0", id = "io.test.source", key = id + "@" + version;
  await fs.writeFile(profilePath, JSON.stringify({ schemaVersion: 2, readyRequires: [], instances: names.map(n => ({
    id: "test:" + n, package: "io.test." + n, version, enabled: true, config: {}, grants: [] })) }));
  for (const n of names) for (const prefix of [managed, packaged]) {
    const folder = path.join(prefix, "io.test." + n, version);
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, "rabi.plugin.json"), JSON.stringify({ schemaVersion: 2,
      id: "io.test." + n, version, entries: { manager: { execution: "in_process", module: "./manager.mjs" } },
      provides: [], requires: [], optional: [], permissions: [] }));
    await fs.writeFile(path.join(folder, "manager.mjs"), "export const build = " + JSON.stringify(prefix === managed ? "old" : "new"));
  }
  const catalog = new PluginPackageCatalog([managed, packaged], { release: { root: packaged } });
  const input = { profilePath, packageCatalog: catalog, runtimeRoot: path.join(root, "runtime"), host: "manager" as const };
  try {
    const before = await settings.snapshotForCatalog(catalog), prior = await settings.selections();
    const loaded = await loadPluginProfile({ ...input, profile: before.profile });
    const oldHash = await hashPluginPackage(path.join(managed, id, version));
    const nextHash = await hashPluginPackage(path.join(packaged, id, version));
    assert.notEqual(oldHash, nextHash);
    assert.equal(loaded.packages.length, 2, JSON.stringify(loaded.loadFailures));
    assert.equal(loaded.packages[0]!.package.revision, oldHash);
    await settings.selectVersions({ ...prior, bundled: [key] }, before.revision, () => {});
    const selected = await settings.snapshotForCatalog(catalog);
    assert.deepEqual((await settings.catalogRelease())!.bundled, [key]);
    assert.notEqual(before.revision, selected.revision);
    const next = await loadPluginProfile({ ...input, profile: selected.profile,
      previous: loaded, reuseUnchangedPackages: true });
    assert.equal(next.packages[0]!.package.revision, nextHash, "same manager must actually select bundled bytes");
    assert.equal(next.packages[1]!.package, loaded.packages[1]!.package);
    catalog.selectBundled([key], { [key]: "0".repeat(64) });
    await assert.rejects(catalog.loadPackage(id, version, input.runtimeRoot, "manager"), /hash changed/);
    const cold = await catalog.prepareManagerPackages(selected.profile.instances, input.runtimeRoot);
    assert.deepEqual(cold[0], { error: "Approved plugin package hash changed." });
    assert.ok("value" in cold[1]!);
    await settings.selectVersions(prior, selected.revision, () => {});
    const reset = await settings.snapshotForCatalog(catalog);
    const restored = await loadPluginProfile({ ...input, profile: reset.profile,
      previous: next, reuseUnchangedPackages: true });
    assert.equal(restored.packages[0]!.package.revision, oldHash);
    assert.equal(restored.packages[1]!.package, loaded.packages[1]!.package);
  } finally {
    await catalog.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
});

const windows = process.platform === "win32" && process.arch === "x64";
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const id = "manager:catalog", plugin = "io.test.catalog", version = "1.0.0", key = plugin + "@" + version;
const route = "/api/plugins/instances/manager%3Acatalog";

async function fixture(t: import("node:test").TestContext, options: { existing?: boolean; denial?: boolean; gateway?: boolean } = {}) {
  const f = await pluginCatalogFixture(t, { ingress: "webgui", deadlineMs: 90000 });
  if (options.gateway) {
    const file = path.join(f.packageDirectory, "rabi.plugin.json");
    const manifest = JSON.parse(await fs.readFile(file, "utf8"));
    manifest.entries.gateway = manifest.entries.manager;
    await fs.writeFile(file, JSON.stringify(manifest));
    await f.reconcile();
  }
  const root = f.root, managedRoot = path.join(root, "data", "plugins", "packages");
  const managed = path.join(managedRoot, plugin, version);
  await fs.cp(f.packageDirectory, managed, { recursive: true });
  const staging = path.join(root, "staging"), relative = "dist/plugins/packages/" + plugin + "/" + version;
  await fs.cp(managed, path.join(staging, relative), { recursive: true });
  const code = 'export const source = "bundled";';
  await fs.writeFile(path.join(staging, relative, "web/nested/client.mjs"), code);
  const prefix = "dist/plugins/profiles";
  await fs.mkdir(path.join(staging, prefix), { recursive: true });
  await fs.copyFile(f.profilePath, path.join(staging, prefix, "desktop.json"));
  await fs.writeFile(path.join(staging, prefix, "package-migrations.json"), '{"schemaVersion":1,"packages":[]}');
  const host = "1.2.3", appId = "io.rabiroute.windows";
  await fs.writeFile(path.join(staging, "package.json"), JSON.stringify({ version: host }));
  const files = [];
  for (const name of await fs.readdir(staging, { recursive: true })) {
    if (!(await fs.stat(path.join(staging, name))).isFile()) continue;
    const bytes = await fs.readFile(path.join(staging, name));
    files.push({ path: name.split(path.sep).join("/"), size: bytes.length, sha256: hash(bytes) });
  }
  files.sort((a, b) => a.path.localeCompare(b.path, "en"));
  const payloadSha256 = hash(files.map(x => [x.path, x.size, x.sha256].join("\0") + "\n").join(""));
  const releaseId = host + "-" + payloadSha256.slice(0, 12), versionPath = "versions/" + releaseId;
  const packageRoot = path.join(root, versionPath);
  await fs.mkdir(path.dirname(packageRoot)); await fs.rename(staging, packageRoot);
  const manifest = { schemaVersion: 1, appId, releaseId, packageVersion: host, payloadSha256, files };
  await fs.writeFile(path.join(packageRoot, "release-manifest.json"), JSON.stringify(manifest));
  const pointer = { appId, releaseId, payloadSha256, versionPath };
  await fs.writeFile(path.join(root, "current.json"), JSON.stringify(pointer));
  const profilePath = path.join(packageRoot, prefix, "desktop.json");
  const settings = new PluginProfileSettings({ profilePath, settingsRoot: path.join(root, "data", "plugins", "settings"),
    migrationsPath: path.join(packageRoot, prefix, "package-migrations.json"), bundledComponentRoot: packageRoot });
  const original = await settings.snapshot();
  const configured = await settings.update(id, { expectedRevision: original.revision, config: { note: "keep" } });
  if (options.existing) await settings.selectVersions({ schemaVersion: 1, excluded: ["old"], bundled: ["io.test.other@0.1.0"],
    instances: [{ id, package: plugin, version, enabled: true, grants: [] }] }, configured.revision, () => {});
  const before = await settings.selections();
  const bundledRoot = path.join(packageRoot, "dist/plugins/packages"), bundled = path.join(packageRoot, relative);
  const roots = [managedRoot, bundledRoot];
  const packages = new PluginPackageCatalog(roots, { release: settings.catalogRoots });
  const store = new PluginPackageStore({ roots, managedRoot, bundledRoot, importRuntimeRoot: path.join(root, "imports") });
  const source = async (name: string, v: string) => (await packages.resolve(name, v)).sourceRoot;
  let previous: LoadedPluginProfile | undefined;
  const publication = new PluginProfilePublication();
  let failOnce = false, busy: string | undefined;
  const reconcile = async () => {
    const snapshot = await settings.snapshotForCatalog(packages);
    const loaded = await loadPluginProfile({ profilePath, packageCatalog: packages, runtimeRoot: path.join(root, "runtime"), host: "manager",
      profile: snapshot.profile, previous, reuseUnchangedPackages: true });
    const result = await f.runtime.switch(loaded.candidates, { readyRequires: loaded.profile.readyRequires });
    previous = publication.capture(loaded, result.generation).profile;
    f.modules.update(previous!, result.generation);
    if (failOnce) { failOnce = false; throw new Error("injected failure after activation"); }
  };
  const management = createPluginManagement({
    runtime: f.runtime, settings, packages: store, manifest: (name, v) => readPluginManagementManifest(packages, name, v),
    packageSource: source, reconcile,
    selectSource: (name, revision, selection, check) => service.selectSource(name, revision, selection, check)
  });
  f.context.management = management;
  const runtime = new InstalledRuntime({ root, packageRoot, profile: settings, management, store, source,
    hosted: true, configuredProfile: false, trustManaged: true, trustBundled: !options.denial, capabilities: [],
    reconcile, modules: () => f.modules.list(), readModule: (name, rev, entry) => f.modules.read(name, rev, entry),
    busy: () => busy });
  const service: UpdateService = new UpdateService(new UpdateStore(root, async () => assert.fail("no download"), undefined, packageRoot), runtime);
  const registration = f.registry.registerOperations("host:management", createPluginManagementOperations(f.context));
  t.after(async () => { await service.close(); await registration.dispose(); await packages.dispose(); });
  const read = async () => (await (await f.fetch("/api/plugins/instances")).json()).data;
  const patch = (expectedRevision: string, installedSource: InstalledSourceChoice, extra = {}, headers = {}) =>
    f.fetch(route, { method: "PATCH", headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ expectedRevision, installedSource, ...extra }) });
  const choice: InstalledSourceChoice = { target: "bundled", expectedPinned: false, expectedVersion: version, releaseId, payloadSha256,
    runningPackageHash: await hashPluginPackage(managed), targetPackageHash: await hashPluginPackage(bundled) };
  const restore: InstalledSourceChoice = { ...choice, target: "restore", runningPackageHash: choice.targetPackageHash,
    targetPackageHash: choice.runningPackageHash };
  return { f, packages, read, patch, settings, before, choice, restore, bundled, managed, code, pointer, runtime, service,
    setBusy(value?: string) { busy = value; }, fail() { failOnce = true; } };
}

for (const existing of [false, true]) test("manual installed-source PATCH preserves policy and rolls back, overlay=" + existing, { skip: !windows }, async t => {
  const { f, patch, read, choice, restore, before, settings, code, bundled, managed, service } = await fixture(t, { existing });
  const old = await read(), initial = old.instances[0];
  const accepted = await patch(old.revision, choice);
  assert.equal(accepted.status, 200, await accepted.clone().text());
  const updated = await read(), entry = updated.instances[0];
  assert.equal(updated.applicationGenerationId, old.applicationGenerationId);
  assert.equal(updated.managerInstanceId, old.managerInstanceId);
  assert.equal(entry.runningPackageHash, choice.targetPackageHash);
  assert.notEqual(entry.runningActivationId, initial.runningActivationId);
  assert.equal(entry.packagePreference, "bundled");
  assert.equal(entry.approvedPackageHash, entry.runningPackageHash);
  assert.equal(entry.status, "active");
  assert.equal(entry.version, version);
  assert.equal(entry.runningVersion, version);
  assert.equal((await settings.snapshot()).pinnedInstances?.length, 0);
  assert.deepEqual((await settings.snapshot()).profile.instances[0]!.config, { note: "keep" });
  const applied = await settings.catalogRelease();
  assert.equal(applied?.approvedPackages?.[key], choice.targetPackageHash);
  const mod = f.modules.list()[0]!;
  assert.equal(mod.rev, choice.targetPackageHash);
  assert.equal(await (await f.fetch("/api/plugins/modules/" + mod.id + "/" + mod.rev + "/" + mod.entryPath)).text(), code);
  assert.equal((await patch(old.revision, choice)).status, 409);
  assert.equal((await patch(updated.revision, { ...restore, targetPackageHash: "0".repeat(64) })).status, 409);
  const owner = (await settings.selections()).managedRecovery?.[key]?.owner;
  const original = await service.store.job(owner!);
  assert.equal(original?.phase, "done");
  const regular = { ...original!, id: "54f55947-d65f-4968-94d6-3c325a185cb8", installedSource: undefined };
  service.store.record(regular, true);
  assert.equal((await patch(updated.revision, restore)).status, 200);
  assert.equal((await service.store.current())?.id, regular.id, "preserve the prior normal installer receipt");
  const back = await read();
  assert.equal(back.instances[0].packagePreference, "managed");
  assert.equal(back.instances[0].approvedPackageHash, choice.runningPackageHash);
  assert.notEqual(back.revision, old.revision);
  assert.equal((await patch(old.revision, choice)).status, 409);
  assert.equal(back.instances[0].runningPackageHash, choice.runningPackageHash);
  const { managedRecovery, ...fields } = await settings.selections();
  assert.deepEqual(fields, before);
  assert.equal(managedRecovery?.[key]?.instanceId, id);
  assert.equal(managedRecovery?.[key]?.managed, choice.runningPackageHash);
  assert.equal(await hashPluginPackage(managed), choice.runningPackageHash);
  assert.equal(await hashPluginPackage(bundled), choice.targetPackageHash);
  assert.equal((await f.fetch("/api/plugins/packages", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ sourceDirectory: bundled }) })).status, 409);
});

test("source approval remains local, revision-bound, immutable and idle", { skip: !windows }, async t => {
  const { f, read, patch, choice, before, settings, bundled, setBusy, fail } = await fixture(t);
  const { revision } = await read();
  assert.equal((await patch(revision, choice, { enabled: false })).status, 400);
  assert.equal((await patch(revision, choice, { installedSource: { ...choice, expectedPinned: undefined } })).status, 400);
  assert.equal((await patch(revision, choice, { installedSource: { ...choice, untrusted: "new-root" } })).status, 400);
  assert.equal((await patch(revision, choice, { version })).status, 400);
  assert.equal((await patch(revision, choice, { followPackageMigrations: true })).status, 400);
  assert.equal((await patch(revision, choice, {}, { "x-rabiroute-peer-proxy": "1" })).status, 403);
  assert.equal((await patch(revision, choice, {}, { "x-forwarded-for": "127.0.0.1" })).status, 403);
  assert.equal((await patch(revision, choice, {}, { origin: "http://example.invalid" })).status, 403);
  for (const edit of [{ expectedVersion: "1.0.1" }, { releaseId: "1.2.4-000000000000" }, { runningPackageHash: "0".repeat(64) },
    { targetPackageHash: "c".repeat(64) }, { payloadSha256: "1".repeat(64) }]) {
    assert.equal((await patch(revision, { ...choice, ...edit })).status, 409);
  }
  setBusy("active task");
  const blocked = await patch(revision, choice);
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).errorCode, "PLUGIN_INSTALLED_SOURCE_CONFLICT");
  setBusy();
  assert.deepEqual(await settings.selections(), before);
  fail();
  const failure = await patch(revision, choice);
  assert.equal(failure.status, 409);
  assert.equal((await read()).instances[0].runningPackageHash, choice.runningPackageHash);
  const recovered = await settings.selections();
  assert.equal((await settings.snapshot()).approvedPackages?.[key], choice.runningPackageHash);
  const files = path.join(bundled, "web", "theme.css");
  await fs.writeFile(files, "body{color:black}");
  assert.equal((await patch((await read()).revision, { ...choice, targetPackageHash: await hashPluginPackage(bundled) })).status, 409);
  assert.deepEqual(await settings.selections(), recovered);
  assert.equal(f.runtime.current().records[0]?.identity.revision, choice.runningPackageHash);
});

test("the current in-process root policy is authoritative", { skip: !windows }, async t => {
  const { read, patch, choice, settings, before } = await fixture(t, { denial: true });
  assert.equal((await patch((await read()).revision, choice)).status, 409);
  assert.deepEqual(await settings.selections(), before);
});

test("same-version source changes preserve pins, disabled instances and duplicate peers", { skip: !windows }, async t => {
  const { choice, patch, read, restore, settings, f, runtime, service } = await fixture(t);
  const user = await settings.snapshot();
  const fixed = await settings.update(id, { expectedRevision: user.revision, version });
  assert.ok(fixed.pinnedInstances?.includes(id));
  assert.equal((await patch(fixed.revision, choice)).status, 409);
  const file = path.join(settings.options.settingsRoot, hash(id) + ".json");
  const bytes = await fs.readFile(file);
  const accepted = await patch(fixed.revision, { ...choice, expectedPinned: true });
  assert.equal(accepted.status, 200, await accepted.clone().text());
  const view = await read();
  assert.equal(view.instances[0].pinned, true);
  assert.equal(view.instances[0].runningVersion, version);
  assert.equal(view.instances[0].runningPackageHash, choice.targetPackageHash);
  assert.ok((await settings.snapshot()).pinnedInstances?.includes(id));
  assert.deepEqual(await fs.readFile(file), bytes);
  assert.equal((await patch(view.revision, { ...restore, expectedPinned: true })).status, 200);
  const restored = await settings.snapshot(), trusted = await settings.selections();
  assert.notEqual(restored.revision, fixed.revision);
  assert.ok(restored.pinnedInstances?.includes(id));
  assert.equal(restored.approvedPackages?.[key], choice.runningPackageHash);
  assert.deepEqual(await fs.readFile(file), bytes);
  const unpinned = await settings.update(id, { expectedRevision: restored.revision, followPackageMigrations: true, enabled: false });
  await runtime.ctx.reconcile();
  const disabled = (await read()).instances[0];
  assert.equal(disabled.status, "disabled");
  assert.equal(disabled.runningPackageHash, undefined);
  assert.equal((await patch(unpinned.revision, choice)).status, 409);
  assert.equal((await settings.snapshot()).profile.instances[0]?.enabled, false);
  const back = await settings.update(id, { expectedRevision: unpinned.revision, enabled: true });
  await runtime.ctx.reconcile();
  const multiple = await settings.selectVersions({ ...trusted,
    instances: [{ id: "duplicate", package: plugin, version, enabled: false, grants: [] }] }, back.revision, () => {});
  assert.equal((await patch(multiple.revision, choice)).status, 409);
  const single = await settings.selectVersions(trusted, multiple.revision, () => {});
  const feed = await service.store.feed("stable");
  const signed = { ...feed.catalog, hosts: [{ releaseId: choice.releaseId, payloadSha256: choice.payloadSha256,
    bundled: [{ pluginId: plugin, instanceId: id, version, enabled: true, revision: "1".repeat(64) }], archives: [],
    version: "1.2.3", capabilities: [], components: {}, commit: "a".repeat(40), asset: { url: "", bytes: 0, sha256: "2".repeat(64) } }] };
  const mock = t.mock.method(service.store, "feed", async () => ({ valid: true, catalog: signed }));
  assert.equal((await patch(single.revision, choice)).status, 409);
  mock.mock.restore();
  const expired = t.mock.method(service.store, "feed", async () => ({ valid: false, error: "stale", catalog: { ...feed.catalog, sequence: 2 } }));
  assert.equal((await patch(single.revision, choice)).status, 409);
  expired.mock.restore();
  let reads = 0;
  const busy = t.mock.method(runtime.ctx, "busy", () => ++reads > 2 ? "in flight" : undefined);
  assert.equal((await patch(single.revision, choice)).status, 409);
  assert.ok(reads > 2);
  busy.mock.restore();
  let count = 0;
  await assert.rejects(service.selectSource(id, single.revision, choice, () => {
    if (++count > 1) throw Error("original request revoked");
  }), /revoked/);
  assert.ok(count > 1);
  assert.deepEqual(await settings.selections(), trusted);
  assert.equal((await runtime.actual()).instances[0]?.runningPackageHash, choice.runningPackageHash);
  assert.deepEqual((await settings.snapshot()).profile.instances[0]?.config, { note: "keep" });
  assert.equal(f.runtime.current().records[0]?.identity.revision, choice.runningPackageHash);
});

test("selection has a durable recovery before a failing post-write snapshot", { skip: !windows }, async t => {
  const { read, patch, settings, service, choice, before } = await fixture(t, { existing: true });
  const original = settings.snapshot.bind(settings);
  let failed = false;
  t.mock.method(settings, "snapshot", async () => {
    const view = await original();
    if (!failed && view.approvedPackages?.[key] === choice.targetPackageHash) {
      const pending = await service.store.pendingSource();
      assert.equal(pending?.phase, "applying");
      assert.equal(pending?.id, (await settings.selections()).managedRecovery?.[key]?.owner);
      failed = true;
      throw new Error("post-write read-back failed");
    }
    return view;
  });
  assert.equal((await patch((await read()).revision, choice)).status, 409);
  assert.ok(failed);
  const result = await read();
  assert.equal(result.instances[0].packagePreference, "managed");
  assert.equal(result.instances[0].approvedPackageHash, choice.runningPackageHash);
  assert.equal(result.instances[0].runningPackageHash, choice.runningPackageHash);
  assert.deepEqual((await settings.selections()).instances, before.instances);
  assert.equal(await service.store.pendingSource(), undefined);
  const [job] = await service.store.history();
  assert.equal(job?.phase, "restored");
  assert.ok(job && !("installedSource" in job));
});

test("verification interrupted by shutdown is recovered by the next owner, before boot", { skip: !windows }, async t => {
  const { read, patch, settings, service, choice, f, runtime } = await fixture(t);
  let release!: () => void;
  const entered = new Promise<void>(resolve => { release = resolve; });
  const hold = t.mock.method(runtime, "verify", async (_entries: unknown, signal: AbortSignal) => {
    release();
    await new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  const request = patch((await read()).revision, choice);
  await Promise.race([entered, request.then(r => assert.fail("verification not reached: " + r.status))]);
  await service.close();
  assert.equal((await request).status, 409);
  hold.mock.restore();
  const pending = await service.store.pendingSource();
  assert.equal(pending?.phase, "checking");
  const other = new UpdateStore(f.root, undefined, undefined, path.join(f.root, "versions", "other"));
  assert.equal(await other.pendingSource(), undefined);
  assert.equal((await settings.snapshot()).approvedPackages?.[key], choice.targetPackageHash);
  const edited = await settings.selectVersions({ ...await settings.selections(), excluded: ["independent"] },
    (await settings.snapshot()).revision, () => {});
  await settings.update(id, { expectedRevision: edited.revision, config: { note: "independent" } });
  await f.runtime.switch([], { readyRequires: [] });
  const next = new UpdateService(new UpdateStore(f.root, async () => assert.fail("no download"), undefined, runtime.ctx.packageRoot), runtime);
  t.after(() => next.close());
  await next.prepareSourceRecovery();
  assert.equal(f.runtime.current().records.length, 0, "startup recovery only selects the trusted source");
  assert.equal((await settings.snapshot()).approvedPackages?.[key], choice.runningPackageHash);
  assert.equal((await next.store.pendingSource())?.phase, "restoring");
  assert.deepEqual((await settings.selections()).excluded, ["independent"]);
  assert.deepEqual((await settings.snapshot()).profile.instances[0]!.config, { note: "independent" });
  await runtime.ctx.reconcile();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  next.start();
  t.mock.timers.tick(20_000);
  t.mock.timers.reset();
  await next.request("status", {}, () => {});
  assert.equal((await next.store.job(pending!.id))?.phase, "restored");
  assert.equal(await next.store.pendingSource(), undefined);
  assert.equal((await read()).instances[0].runningPackageHash, choice.runningPackageHash);
});

test("a previously confirmed bundled owner can restore after a cold inactive start", { skip: !windows }, async t => {
  const { read, patch, settings, service, choice, restore, f } = await fixture(t);
  assert.equal((await patch((await read()).revision, choice)).status, 200);
  await f.runtime.switch([], { readyRequires: [] });
  const cold = await read();
  assert.equal(cold.instances[0].status, "inactive");
  assert.equal(cold.instances[0].runningPackageHash, undefined);
  assert.equal(cold.instances[0].approvedPackageHash, restore.runningPackageHash);
  const selected = await settings.selections();
  const owner = selected.managedRecovery![key]!.owner;
  const original = service.store.job.bind(service.store);
  const unknown = t.mock.method(service.store, "job", async (jobId: string) => {
    const job = await original(jobId);
    return jobId === owner && job ? { ...job, plan: { ...job.plan, target: "wrong" } } : job;
  });
  assert.equal((await patch(cold.revision, restore)).status, 409);
  unknown.mock.restore();
  assert.equal((await patch(cold.revision, restore)).status, 200);
  const back = (await read()).instances[0];
  assert.equal(back.status, "active");
  assert.equal(back.packagePreference, "managed");
  assert.equal(back.approvedPackageHash, back.runningPackageHash);
  assert.equal(back.runningPackageHash, choice.runningPackageHash);
});

test("a custom profile can neither grant a package root nor use the installed-source endpoint", { skip: !windows }, async t => {
  const { read, patch, settings, runtime, choice, before, f } = await fixture(t);
  const arbitrary = path.join(f.root, "unrelated", "elsewhere.json");
  const custom = new PluginProfileSettings({ ...settings.options, profilePath: arbitrary, bundledComponentRoot: undefined });
  assert.deepEqual(custom.catalogRoots, settings.catalogRoots);
  assert.notEqual(custom.catalogRoots.root, path.resolve(path.dirname(arbitrary), "../packages"));
  runtime.ctx.configuredProfile = true;
  const result = await patch((await read()).revision, choice);
  assert.equal(result.status, 409);
  assert.match((await result.json()).message, /自定义/);
  assert.deepEqual(await settings.selections(), before);
});

for (const automatic of [false, true]) test("restore cannot activate changed or missing managed bytes, automatic=" + automatic,
  { skip: !windows }, async t => {
    const { read, patch, settings, runtime, service, choice, restore, fail, packages, managed, f } = await fixture(t);
    if (automatic) fail();
    else assert.equal((await patch((await read()).revision, choice)).status, 200);
    const reconcile = runtime.ctx.reconcile;
    let attempted = false, checked = false;
    const hook = t.mock.method(runtime.ctx, "reconcile", async () => {
      const snapshot = await settings.snapshot();
      if (!attempted && snapshot.approvedPackages?.[key] === choice.runningPackageHash) {
        attempted = true;
        const moved = managed + ".held";
        const file = path.join(managed, "web/theme.css");
        const original = await fs.readFile(file);
        if (automatic) await fs.rename(managed, moved);
        else await fs.writeFile(file, "tampered");
        try {
          await reconcile();
          if (automatic) await assert.rejects(packages.resolve(plugin, version), /not installed/);
          else await assert.rejects(packages.loadPackage(plugin, version, path.join(f.root, "runtime"), "manager"), /hash changed/);
          assert.equal((await read()).instances[0].runningPackageHash, choice.targetPackageHash);
          checked = true;
        } finally {
          if (automatic) await fs.rename(moved, managed); else await fs.writeFile(file, original);
        }
        throw new Error("interrupted restore");
      }
      await reconcile();
    });
    assert.equal((await patch((await read()).revision, automatic ? choice : restore)).status, 409);
    assert.equal(attempted, true);
    assert.equal(checked, true);
    hook.mock.restore();
    if (automatic) {
      const pending = await service.store.pendingSource();
      assert.equal(pending?.phase, "restoring");
      await service["recover"](pending!);
      assert.equal((await read()).instances[0].runningPackageHash, choice.runningPackageHash);
    } else {
      assert.equal((await read()).instances[0].runningPackageHash, choice.targetPackageHash);
    }
    assert.equal(await service.store.pendingSource(), undefined);
  });

test("missing publication for a live gateway blocks a source change", { skip: !windows }, async t => {
  const { read, patch, settings, runtime, choice, before } = await fixture(t, { gateway: true });
  runtime.ctx.unobservedGateway = () => true;
  assert.equal((await patch((await read()).revision, choice)).status, 409);
  assert.deepEqual(await settings.selections(), before);
});

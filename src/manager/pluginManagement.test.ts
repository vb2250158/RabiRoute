import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { PluginProfileSettings } from "../plugin-runtime-host/profileSettings.js";
import { GenerationRuntime } from "../plugin-kernel/generationRuntime.js";
import { markAuthenticatedConnectionRequest } from "./connectionRequestAccess.js";
import { PluginPackageCatalog, loadPluginProfile, parsePluginProfile } from "../plugin-kernel/profile.js";
import { deferred, pluginCatalogFixture } from "./pluginCatalogOperations.fixture.js";
import { createPluginManagement, readPluginManagementManifest } from "./pluginManagement.js";
import { createPluginManagementOperations } from "./pluginManagementOperations.js";
import { PluginPackageStore } from "./pluginPackageStore.js";
import { createPluginCatalogOwner } from "./pluginCatalogOwner.js";
import { PluginProfilePublication } from "./pluginProfilePublication.js";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";

async function fixture(t: test.TestContext, readOnly = false, background = false, trackWeb = false) {
  const f = await pluginCatalogFixture(t);
  const settings = new PluginProfileSettings({ profilePath: f.profilePath, settingsRoot: path.join(f.root, "settings"),
    migrationsPath: path.join(f.root, "package-migrations.json") });
  const packageRoot = path.join(f.root, "packages"), runtimeRoot = path.join(f.root, "management-runtime");
  const bundledRoot = path.join(f.root, "bundled");
  const roots = [packageRoot, bundledRoot];
  const packages = new PluginPackageCatalog(roots, { trustedInProcessRoots: roots });
  const publication = trackWeb ? new PluginProfilePublication() : undefined;
  f.context.management = createPluginManagement({ runtime: f.runtime, settings,
    packages: new PluginPackageStore({ roots, managedRoot: packageRoot, bundledRoot, importRuntimeRoot: path.join(f.root, "imports") }),
    manifest: (id, version) => readPluginManagementManifest(packages, id, version),
    packageSource: async (id, version) => (await packages.resolve(id, version)).sourceRoot,
    reconcile: async () => {
      const loaded = await loadPluginProfile({ profilePath: f.profilePath, profile: (await settings.snapshot()).profile,
        packageCatalog: packages, runtimeRoot, host: "manager" });
      const result = await f.runtime.switch(loaded.candidates, { readyRequires: loaded.profile.readyRequires, initialization: background ? "background" : "await" });
      if (publication) f.modules.update(publication.capture(loaded, result.generation).profile!, result.generation);
    }
  });
  const registration = f.registry.registerOperations("host:management", createPluginManagementOperations(f.context, readOnly));
  t.after(() => registration.dispose());
  return { ...f, settings, bundledRoot, list: async () => (await (await f.fetch("/api/plugins/instances")).json()).data };
}

test('package HTTP returns a partial diagnostic from the same enumeration while healthy packages remain selectable',async t=>{
 const f=await fixture(t),good=path.join(f.root,'packages'),bad=path.join(f.root,'extra-root-file');await fs.writeFile(bad,'fixture');
 const store=new PluginPackageStore({roots:[bad,good],managedRoot:good,importRuntimeRoot:path.join(f.root,'imports')});let enumerations=0;const original=store.listResult.bind(store);store.listResult=async()=>{enumerations++;return original();};
 f.context.management=createPluginManagement({runtime:f.runtime,settings:f.settings,manifest:async()=>{throw Error('not used by package listing');},packages:store,reconcile:async()=>{}});
 const response=await f.fetch('/api/plugins/packages'),body=await response.json();assert.equal(response.status,200);assert.equal(body.code,0);assert.equal(body.data.partial,true);assert.equal(body.data.diagnostics[0].path,bad);assert.equal(body.data.diagnostics[0].code,'ENOTDIR');assert.ok(body.data.packages.some((p:any)=>p.pluginId==='io.test.catalog'));assert.equal(enumerations,1);
 await assert.rejects(f.context.management!.packages!({assertCurrent(){throw Error('original caller revoked');}}),/caller revoked/);assert.equal(enumerations,1,'caller authority remains enforced before reading roots');
});

test("actual management HTTP uninstalls and reinstalls the original plugin instance with its stored config", async t => {
  const f = await fixture(t), original = await fs.readFile(f.profilePath);
  let value = await f.list();
  let response = await f.fetch("/api/plugins/instances/manager%3Acatalog", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: value.revision }) });
  assert.equal(response.status, 200, await response.clone().text());
  value = await f.list();
  assert.equal(value.instances.length, 0);
  assert.deepEqual(value.removedInstances, [{ instanceId: "manager:catalog", pluginId: "io.test.catalog", version: "1.0.0" }]);
  assert.equal(f.runtime.current().records.length, 0);
  response = await f.fetch("/api/plugins/instances", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ expectedRevision: value.revision, pluginId: "io.test.catalog", version: "1.0.0", instanceId: value.removedInstances[0].instanceId }) });
  assert.equal(response.status, 200, await response.clone().text());
  value = await f.list();
  assert.equal(value.instances[0]?.instanceId, "manager:catalog");
  assert.equal(value.instances[0]?.status, "active");
  assert.deepEqual(value.removedInstances, []);
  assert.deepEqual(await fs.readFile(f.profilePath), original);
});

test("HTTP selects and rolls back an immutable plugin in the same Manager with its Web revision and settings", async t => {
  const f = await fixture(t, false, false, true);
  const instanceId = "manager:catalog";
  const old = await f.list();
  const original = old.instances[0];
  const installedManifest = JSON.parse(await fs.readFile(path.join(f.packageDirectory, "rabi.plugin.json"), "utf8"));
  const bundledVersion = path.join(f.bundledRoot, installedManifest.id, original.runningVersion);
  await fs.cp(f.packageDirectory, bundledVersion, { recursive: true });
  await fs.writeFile(path.join(bundledVersion, "web", "nested", "client.mjs"), 'export const version = "bundled";');
  for (const version of ["2.0.0", "3.0.0"]) {
    const directory = path.join(path.dirname(f.packageDirectory), version);
    await fs.cp(f.packageDirectory, directory, { recursive: true });
    await fs.writeFile(path.join(directory, "rabi.plugin.json"), JSON.stringify({ ...installedManifest, version }));
    await fs.writeFile(path.join(directory, "web", "nested", "client.mjs"), `export const version = ${JSON.stringify(version)};`);
    if (version === "3.0.0") await fs.writeFile(path.join(directory, "manager.mjs"), 'export function activate() { throw Error("candidate failed"); }');
  }
  const configured = await f.settings.update(instanceId, { expectedRevision: old.revision, config: { account: "original" } });
  const select = (expectedRevision: string, change: { version?: string; enabled?: boolean; followPackageMigrations?: true }) => f.fetch("/api/plugins/instances/manager%3Acatalog", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision, ...change })
  });
  assert.equal((await select(old.revision, { version: "2.0.0" })).status, 409);
  assert.equal((await select(configured.revision, { version: "2.0.0" })).status, 200);
  const updated = await f.list();
  const active = updated.instances[0];
  assert.equal(active.instanceId, instanceId);
  assert.equal(active.runningVersion, "2.0.0");
  assert.notEqual(active.runningActivationId, original.runningActivationId);
  assert.equal(updated.applicationGenerationId, old.applicationGenerationId);
  assert.equal(updated.managerInstanceId, old.managerInstanceId);
  const browserModule = f.modules.list()[0]!;
  assert.equal(browserModule.rev, active.runningPackageHash);
  const asset = await f.fetch(`/api/plugins/modules/${browserModule.id}/${browserModule.rev}/${browserModule.entryPath}`);
  assert.equal(await asset.text(), 'export const version = "2.0.0";');

  assert.equal((await select(updated.revision, { version: "3.0.0" })).status, 200);
  const rejected = await f.list();
  assert.equal(rejected.instances[0].version, "3.0.0");
  assert.equal(rejected.instances[0].runningActivationId, active.runningActivationId);
  assert.match(rejected.instances[0].error, /candidate failed/);
  assert.equal(f.modules.list()[0]?.rev, browserModule.rev);

  assert.equal((await select(rejected.revision, { version: "1.0.0" })).status, 200);
  const restored = await f.list();
  assert.equal(restored.instances[0].runningPackageHash, original.runningPackageHash);
  const overwrite = await f.fetch("/api/plugins/packages", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ sourceDirectory: bundledVersion }) });
  assert.equal(overwrite.status, 409);
  assert.equal((await f.list()).instances[0].runningPackageHash, original.runningPackageHash);
  await fs.writeFile(f.settings.options.migrationsPath!, JSON.stringify({
    schemaVersion: 1, packages: [{ packageId: installedManifest.id, fromVersions: ["1.0.0"], toVersion: "2.0.0" }]
  }));
  const pinned = await f.list();
  assert.equal(pinned.instances[0].version, "1.0.0");
  assert.equal((await select(pinned.revision, { version: "1.0.0", followPackageMigrations: true })).status, 400);
  assert.equal((await f.list()).revision, pinned.revision);
  assert.equal((await select(pinned.revision, { followPackageMigrations: true })).status, 200);
  const following = await f.list();
  assert.equal(following.instances[0].runningVersion, "2.0.0");
  assert.equal(following.instances[0].instanceId, instanceId);
  assert.equal(following.managerInstanceId, old.managerInstanceId);
  assert.equal(f.modules.list()[0]?.rev, browserModule.rev);
  assert.equal((await select(following.revision, { enabled: false })).status, 200);
  const disabled = await f.list();
  assert.equal((await select(disabled.revision, { version: "2.0.0" })).status, 200);
  const saved = await f.list();
  assert.equal(saved.instances[0].version, "2.0.0");
  assert.equal(saved.instances[0].status, "disabled");
  assert.equal(saved.instances[0].runningVersion, undefined);
  assert.deepEqual((await f.settings.snapshot()).profile.instances[0]?.config, { account: "original" });
});

test("actual HTTP package import and available package listing use the original immutable package owner", async t => {
  const f = await fixture(t);
  const response = await f.fetch("/api/plugins/packages", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ sourceDirectory: path.join(f.root, "packages", "io.test.catalog", "1.0.0") }) });
  assert.equal(response.status, 200, await response.clone().text());
  const imported = await response.json();
  assert.equal(imported.data.importedPackage.id, 'io.test.catalog');
  assert.equal(imported.data.importedPackage.version, '1.0.0');
  assert.match(imported.data.importedPackage.revision, /^[a-f0-9]{64}$/);
  const available = await (await f.fetch("/api/plugins/packages")).json();
  assert.equal(available.data.packages[0]?.pluginId, "io.test.catalog");
  assert.deepEqual(available.data.packages[0]?.instanceIds, ["manager:catalog"]);
});

test('new package actions provide exact discovery while preserving conflict status and unknown mutation outcomes', async t => {
  const f = await fixture(t), initial = await f.list();
  const owner = createPluginCatalogOwner(f.context);
  const stale = await owner.prepare(new IncomingMessage(new Socket()), 'instances.install').execute({ pluginId: 'io.test.catalog', version: '1.0.0', expectedRevision: 'a'.repeat(64) });
  assert.equal(stale.status, 409); assert.equal(stale.mutationOutcome, 'unknown');
  const body = stale.body as any; assert.equal(body.errorCode, 'PLUGIN_SETTINGS_REVISION_CONFLICT'); assert.equal(body.field, 'body.expectedRevision');
  assert.equal(body.help.path, '/api/agent/help?operationId=manager.plugins.instances.install'); assert.match(body.repair, /GET \/api\/plugins\/instances/);
  const missing = await f.fetch('/api/plugins/instances/missing-instance', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expectedRevision: initial.revision }) });
  assert.equal(missing.status, 404); const absent = await missing.json(); assert.equal(absent.errorCode, 'PLUGIN_INSTANCE_NOT_FOUND'); assert.equal(absent.field, 'path.id');
  assert.match(absent.repair, /Fully retired instances may be absent/);
  const source = path.join(f.root, 'local-source');
  await fs.cp(path.join(f.root, 'packages', 'io.test.catalog', '1.0.0'), source, { recursive: true });
  await f.context.management!.importPackage!(source, { assertCurrent() {} });
  await fs.writeFile(path.join(source, 'manager.mjs'), 'export function activate(){ /* distinct immutable version bytes */ }');
  const conflict = await f.fetch('/api/plugins/packages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sourceDirectory: source }) });
  assert.equal(conflict.status, 409); const detail = await conflict.json(); assert.equal(detail.errorCode, 'PLUGIN_PACKAGE_VERSION_CONFLICT'); assert.equal(detail.field, 'body.sourceDirectory');
  assert.equal(detail.help.path, '/api/agent/help?operationId=manager.plugins.packages.import'); assert.match(detail.repair, /GET \/api\/plugins\/packages/);
  assert.equal((await f.settings.snapshot()).revision, initial.revision);
});

test("uninstalled HTTP instance remains visibly stopping until its actual asynchronous disposer finishes", async t => {
  const f = await fixture(t, false, true);
  const key = `__rabi_plugin_stop_${Date.now()}`;
  let release!: () => void;
  const stopped = new Promise<void>(resolve => { release = resolve; });
  (globalThis as unknown as Record<string, unknown>)[key] = stopped;
  try {
    const filename = path.join(f.root, "packages", "io.test.catalog", "1.0.0", "manager.mjs");
    const source = await fs.readFile(filename, "utf8");
    await fs.writeFile(filename, source.replace('context.services.provide', `context.effects.add(() => async () => { await globalThis[${JSON.stringify(key)}]; });\ncontext.services.provide`));
    const saved = await f.list();
    await f.context.management!.update("manager:catalog", { expectedRevision: saved.revision, enabled: true }, { assertCurrent() {} });
    await f.runtime.settle();
    const current = await f.list();
    const response = await f.fetch("/api/plugins/instances/manager%3Acatalog", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: current.revision }) });
    assert.equal(response.status, 200, await response.clone().text());
    const retiring = await f.list();
    assert.equal(retiring.instances[0]?.installed, false);
    assert.equal(retiring.instances[0]?.status, "stopping");
    assert.equal(retiring.instances[0]?.retiringActivations.length, 1);
    release();
    await f.runtime.settle("manager:catalog");
    assert.equal((await f.list()).instances.length, 0);
  } finally { release(); delete (globalThis as unknown as Record<string, unknown>)[key]; }
});

test("new install APIs keep the original read-only and revision contracts", async t => {
  const f = await fixture(t, true), snapshot = await f.list();
  const response = await f.fetch("/api/plugins/instances/manager%3Acatalog", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedRevision: snapshot.revision }) });
  assert.equal(response.status, 403);
  assert.equal((await f.list()).revision, snapshot.revision);
});

test("host management can disable a real package and remains reachable to reenable it", async t => {
  const f = await fixture(t), initial = await f.list();
  assert.equal(initial.applicationGenerationId, f.runtime.current().applicationGenerationId);
  assert.equal(initial.managerInstanceId, f.runtime.current().managerInstanceId);
  assert.equal(initial.instances[0].status, "active");
  const update = await f.fetch("/api/plugins/instances/manager%3Acatalog", { method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ expectedRevision: initial.revision, enabled: false }) });
  assert.equal(update.status, 200, await update.clone().text());
  const disabled = await f.list();
  assert.equal(disabled.applicationGenerationId, initial.applicationGenerationId);
  assert.equal(disabled.managerInstanceId, initial.managerInstanceId);
  assert.equal(disabled.instances[0].enabled, false);
  assert.equal(disabled.instances[0].status, "disabled");
  assert.equal(f.runtime.current().records.filter(row => row.status === "active").length, 0);
  assert.equal("config" in disabled.instances[0], false, "raw configuration is never disclosed");
  const restored = await f.fetch("/api/plugins/instances/manager%3Acatalog", { method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ expectedRevision: disabled.revision, enabled: true }) });
  assert.equal(restored.status, 200, await restored.clone().text());
  assert.equal((await f.list()).instances[0].status, "active");
});

test("native management rejects stale revisions and invalid booleans without changing settings", async t => {
  const f = await fixture(t), snapshot = await f.list();
  const update = (body: unknown) => f.fetch("/api/plugins/instances/manager%3Acatalog", { method: "PATCH",
    headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const stale = await update({ expectedRevision: "a".repeat(64), enabled: false });
  assert.equal(stale.status, 409); const detail = await stale.json();
  assert.equal(detail.errorCode, 'PLUGIN_SETTINGS_REVISION_CONFLICT'); assert.equal(detail.field, 'body.expectedRevision');
  assert.match(detail.repair, /GET \/api\/plugins\/instances/); assert.equal(detail.retryable, false);
  assert.equal((await update({ expectedRevision: snapshot.revision, enabled: "false" })).status, 400);
  assert.equal((await f.list()).instances[0].enabled, true);
  const missing = await f.fetch('/api/plugins/instances/missing-instance', { method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expectedRevision: snapshot.revision, enabled: false }) });
  assert.equal(missing.status, 404); const absent = await missing.json(); assert.equal(absent.field, 'path.id');
  assert.equal(absent.errorCode, 'PLUGIN_INSTANCE_NOT_FOUND'); assert.match(absent.repair, /complete instance ID/);
  assert.equal((await f.settings.snapshot()).revision, snapshot.revision);
});

test("inactive plugin metadata stays readable without copying or executing its unavailable entry", async t => {
  const f = await fixture(t), initial = await f.list();
  const response = await f.fetch("/api/plugins/instances/manager%3Acatalog", { method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ expectedRevision: initial.revision, enabled: false }) });
  assert.equal(response.status, 200);
  const packages = new PluginPackageCatalog([path.join(f.root, "packages")]);
  const source = await packages.resolve("io.test.catalog", "1.0.0");
  const filename = path.join(source.sourceRoot, "rabi.plugin.json");
  const manifest = JSON.parse(await fs.readFile(filename, "utf8"));
  manifest.entries.manager.module = "./missing-entry.mjs";
  await fs.writeFile(filename, JSON.stringify(manifest));
  assert.equal((await readPluginManagementManifest(packages, "io.test.catalog", "1.0.0")).id, "io.test.catalog");
  const listed = await f.list();
  assert.equal(listed.instances[0].status, "disabled");
  assert.equal(listed.instances[0].manifest.id, "io.test.catalog");
  manifest.id = "io.test.other";
  await fs.writeFile(filename, JSON.stringify(manifest));
  await assert.rejects(readPluginManagementManifest(packages, "io.test.catalog", "1.0.0"), /identity/);
  await fs.writeFile(filename, "private-manifest-sentinel-17fa");
  await assert.rejects(readPluginManagementManifest(packages, "io.test.catalog", "1.0.0"), { message: "Installed plugin manifest is invalid JSON." });
  await packages.dispose();
});

test("read-only acceptance permits plugin listing while refusing all enable writes", async t => {
  const f = await fixture(t, true), snapshot = await f.list();
  const response = await f.fetch("/api/plugins/instances/manager%3Acatalog", { method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ expectedRevision: snapshot.revision, enabled: false }) });
  assert.equal(response.status, 403);
  assert.equal((await f.settings.snapshot()).revision, snapshot.revision);
});

function listingFixture(size: number) {
  const runtime = new GenerationRuntime({ host: "manager", activationTimeoutMs: 1_000 });
  const generation = runtime.current();
  const settings = new PluginProfileSettings({ profilePath: "unused", settingsRoot: "unused" });
  const profile = parsePluginProfile({ schemaVersion: 2, readyRequires: [], instances: Array.from({ length: size }, (_, i) =>
    ({ id: "manager:test-" + i, package: "io.test.plugin-" + i, version: "1.0.0", enabled: true, config: {}, grants: [] })) });
  settings.snapshot = async () => ({ revision: "a".repeat(64), profile, removedInstances: [], diagnostics: [] });
  const { applicationGenerationId, managerInstanceId, host } = generation;
  const records = profile.instances.map((row): (typeof generation.records)[number] => ({
    identity: { applicationGenerationId, managerInstanceId, host, instanceId: row.id, pluginId: row.package, version: row.version, revision: "a".repeat(64), activationId: row.id },
    manifest: { schemaVersion: 2, id: row.package, version: row.version, displayName: "published", entries: {},
      provides: [], requires: [], optional: [], permissions: [] },
    status: "active", missingCapabilities: []
  }));
  const management = (manifest: Parameters<typeof createPluginManagement>[0]["manifest"]) =>
    createPluginManagement({ runtime, settings, manifest, reconcile: async () => { throw new Error("Unexpected activation"); } });
  return { runtime, generation, records, settings, profile, management };
}

for (const reason of ["cancelled", "revoked"] as const) {
  test("instance listing stops admitting reads but waits for both owners when " + reason, async () => {
    const f = listingFixture(8), gates = [deferred(), deferred()], controller = new AbortController();
    const request = new IncomingMessage(new Socket());
    let reads = 0, revoked = false, settled = false;
    markAuthenticatedConnectionRequest(request, () => { if (revoked) throw new Error("Original connection is gone"); });
    const management = f.management(async () => {
      const index = reads++;
      await gates[index]?.promise;
      return f.records[index]!.manifest;
    });
    const owner = createPluginCatalogOwner({ runtime: f.runtime, management,
      renderCatalog: async () => ({ revision: 0, contract: {}, value: {} }) }, true);
    const operation = owner.prepare(request, "instances.read", controller.signal).execute({});
    const result = assert.rejects(operation, reason === "revoked"
      ? { status: 403, code: "API_REQUEST_AUTHORITY_REVOKED" } : { status: 408, code: "API_REQUEST_CANCELLED" });
    void operation.then(() => { settled = true; }, () => { settled = true; });
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(reads, 2);
      if (reason === "revoked") revoked = true;
      else controller.abort();
      gates[0]!.resolve();
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal(settled, false, "the second read still owns the operation");
      assert.equal(reads, 2, "no extra lookup after cancellation or revocation");
    } finally {
      for (const gate of gates) gate.resolve();
      await result;
      request.destroy();
    }
    assert.equal(reads, 2);
  });
}

test("instance listing adopts matching records published mid-read without changing the generation", async () => {
  const f = listingFixture(100), gate = deferred();
  let reads = 0, checks = 0;
  const management = f.management(async () => {
    const index = reads++;
    await gate.promise;
    if (index === 0) throw new Error("Obsolete disk failure");
    return { ...f.records[index]!.manifest, displayName: "stale" };
  });
  const invocation = { assertCurrent() { checks++; } };
  const pending = management.list(invocation);
  try {
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(reads, 2);
    f.runtime.current = () => ({ ...f.generation, records: f.records });
  } finally { gate.resolve(); }
  const result = await pending as { instances: { instanceId: string; status: string; manifest?: { displayName?: string }; error?: string }[] };
  assert.equal(result.instances.length, 100);
  for (const [index, row] of result.instances.entries()) {
    assert.equal(row.instanceId, f.records[index]!.identity.instanceId);
    assert.equal(row.status, "active");
    assert.equal(row.error, undefined);
    assert.equal(row.manifest?.displayName, "published");
  }
  assert.equal(reads, 2);
  assert.ok(checks <= 5, "published rows do not require per-row authority reads");
  checks = 0;
  await management.list(invocation);
  assert.equal(reads, 2);
  assert.ok(checks <= 3, "a warm listing checks only the request and snapshot boundaries");
});

test("instance listing keeps configured identity, real manifest errors and unconfirmed retirements", async () => {
  const f = listingFixture(5), [old, other, twin, failed, retired] = f.records;
  const stale = { ...old, identity: { ...old.identity, version: "0.9.0" }, manifest: { ...old.manifest, version: "0.9.0" } };
  const foreign = { ...other, identity: { ...other.identity, pluginId: "io.test.other" }, manifest: { ...other.manifest, id: "io.test.other" } };
  const sibling = { ...twin, identity: { ...twin.identity, instanceId: "manager:sibling" } };
  f.runtime.current = () => ({ ...f.generation, records: [stale, foreign, sibling, { ...failed, status: "failed",
    error: { code: "activation_failed", message: "Activation failed" } }],
    cleanupDiagnostics: [{ instanceId: retired.identity.instanceId, activationId: retired.identity.activationId,
      phase: "superseded", message: "Retirement pending" }] });
  f.runtime.pendingRetirements = () => [{ identity: retired.identity, status: "retirement_unconfirmed" }];
  f.settings.snapshot = async () => ({ revision: "a".repeat(64), profile: { ...f.profile, instances: f.profile.instances.slice(0, 4) },
    removedInstances: f.profile.instances.slice(4), diagnostics: [] });
  const reads: string[] = [];
  const result = await f.management(async (id, version) => {
    reads.push(id);
    if (id === twin.manifest.id) throw new Error("Manifest unreadable");
    return { ...old.manifest, id, version, displayName: "configured" };
  }).list({ assertCurrent() {} }) as { instances: { runningVersion?: string; manifest?: { id: string; version: string }; error?: string; status: string; installed: boolean }[] };
  const rows = result.instances;
  assert.equal(rows[0]?.runningVersion, "0.9.0");
  assert.equal(rows[0]?.manifest?.version, "1.0.0");
  assert.equal(rows[1]?.manifest?.id, other.manifest.id);
  assert.equal(rows[2]?.manifest, undefined);
  assert.equal(rows[2]?.error, "Manifest unreadable");
  assert.equal(rows[3]?.error, "Activation failed");
  assert.equal(rows[4]?.installed, false);
  assert.equal(rows[4]?.status, "retirement_unconfirmed");
  assert.equal(rows[4]?.error, "Retirement pending");
  assert.equal(reads.length, 4);
});

test("each catalog checkpoint validates the connection once and observes revocation immediately", async () => {
  const f = listingFixture(1);
  const request = new IncomingMessage(new Socket());
  let checks = 0, revoked = false;
  markAuthenticatedConnectionRequest(request, () => {
    checks += 1;
    if (revoked) throw new Error("Connection revoked");
  });
  const owner = createPluginCatalogOwner({ runtime: f.runtime,
    renderCatalog: async () => ({ revision: 0, contract: {}, value: {} }) }, true);
  try {
    const { invocation } = owner.prepare(request, "instances.read");
    checks = 0;
    invocation.assertCurrent();
    assert.equal(checks, 1);
    await Promise.resolve();
    invocation.assertCurrent();
    assert.equal(checks, 2);
    revoked = true;
    assert.throws(() => invocation.assertCurrent(), { status: 403, code: "API_REQUEST_AUTHORITY_REVOKED" });
    assert.equal(checks, 3);
  } finally {
    request.destroy();
  }
});

test("listing reuses active manifests and distinguishes saved settings from actual execution", async t => {
  const f = await fixture(t);
  let metadataReads = 0;
  const management = createPluginManagement({ runtime: f.runtime, settings: f.settings,
    manifest: async () => { metadataReads++; throw new Error("must reuse published metadata"); }, reconcile: async () => {} });
  const invocation = { assertCurrent() {} };
  const initial = await f.settings.snapshot();
  await f.settings.update("manager:catalog", { expectedRevision: initial.revision, enabled: false });
  const result = await management.list(invocation) as { instances: { enabled: boolean; status: string }[] };
  assert.equal(result.instances[0]?.enabled, false);
  assert.equal(result.instances[0]?.status, "active", "an accepted setting is not proof of retirement");
  assert.equal(metadataReads, 0);
});

test("committed settings reconcile even if the HTTP caller leaves before publication", async t => {
  const f = await fixture(t);
  let revoked = false;
  const snapshot = await f.settings.snapshot(), original = f.settings.update.bind(f.settings);
  f.settings.update = async (...args) => { const saved = await original(...args); revoked = true; return saved; };
  await assert.rejects(f.context.management!.update("manager:catalog", { expectedRevision: snapshot.revision, enabled: false }, {
    assertCurrent() { if (revoked) throw new Error("caller left"); }
  }), /caller left/);
  assert.equal((await f.settings.snapshot()).profile.instances[0]?.enabled, false);
  assert.equal(f.runtime.current().records.filter(row => row.status === "active").length, 0);
});

test("an unconfirmed native retirement is never reported as a stopped plugin", async t => {
  const f = await fixture(t), initial = await f.settings.snapshot();
  const identity = f.runtime.current().records[0]!.identity;
  await f.context.management!.update("manager:catalog", { expectedRevision: initial.revision, enabled: false }, { assertCurrent() {} });
  const stopped = f.runtime.current();
  f.runtime.current = () => ({ ...stopped, cleanupDiagnostics: [{ instanceId: "manager:catalog", activationId: "prior-owner", phase: "superseded", message: "Controlled owner exit remains unconfirmed." }] });
  f.runtime.pendingRetirements = () => [{ identity, status: "retirement_unconfirmed" }];
  const result = await f.list();
  assert.equal(result.instances[0].enabled, false);
  assert.equal(result.instances[0].status, "retirement_unconfirmed");
  assert.match(result.instances[0].error, /unconfirmed/);
});

test("malformed private instance settings never echo their credential bytes in management responses", async t => {
  const f = await fixture(t);
  const raw = "rabi-private-credential-sentinel-82bb";
  await fs.mkdir(f.settings.options.settingsRoot, { recursive: true });
  const filename = path.join(f.settings.options.settingsRoot, createHash("sha256").update("manager:catalog").digest("hex") + ".json");
  await fs.writeFile(filename, raw);
  const snapshot = await f.list();
  assert.equal(snapshot.instances[0].enabled, false);
  assert.equal(snapshot.instances[0].error, "Invalid JSON in this instance settings file.");
  assert.equal(JSON.stringify(snapshot).includes(raw), false);
  assert.equal(await fs.readFile(filename, "utf8"), raw);
});

test("an invalid base profile reports its syntax failure without echoing source bytes or rewriting it", async t => {
  const f = await fixture(t), raw = "private-base-profile-sentinel-21fa";
  await fs.writeFile(f.profilePath, raw);
  const response = await f.fetch("/api/plugins/instances");
  const body = await response.text();
  assert.equal(response.status, 500);
  assert.match(body, /Plugin profile is invalid JSON/);
  assert.equal(body.includes(raw), false);
  assert.equal(await fs.readFile(f.profilePath, "utf8"), raw);
});


test("configured package upgrade reports the original running version until native replacement", async t => {
  const f = await fixture(t);
  const original = f.runtime.current().records[0]!;
  const profile = JSON.parse(await fs.readFile(f.profilePath, "utf8"));
  profile.instances[0].version = "2.0.0";
  await fs.writeFile(f.profilePath, JSON.stringify(profile));
  const management = createPluginManagement({ runtime: f.runtime, settings: f.settings,
    manifest: async () => ({ ...original.manifest, version: "2.0.0" }), reconcile: async () => {} });
  const result = await management.list({ assertCurrent() {} }) as {
    instances: { version: string; runningVersion?: string; runningPackageHash?: string; runningActivationId?: string; status: string }[]
  };
  assert.equal(result.instances[0]?.version, "2.0.0");
  assert.equal(result.instances[0]?.runningVersion, original.identity.version);
  assert.equal(result.instances[0]?.runningVersion, "1.0.0");
  assert.equal(result.instances[0]?.runningPackageHash, original.identity.revision);
  assert.equal(result.instances[0]?.runningActivationId, original.identity.activationId);
  assert.equal(result.instances[0]?.status, "active");
  assert.equal(f.runtime.current().records[0]?.identity.activationId, original.identity.activationId);
});

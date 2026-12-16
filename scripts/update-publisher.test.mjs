import test from "node:test";
import { EventEmitter } from "node:events";
import { createWindowsUpgradeOwner } from "./rabilink-host-upgrade.mjs";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { pathToFileURL } from "node:url";
import { hostFile, stageHost, trimHostDownloads } from "../src/manager/updates/host.ts";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { buildCatalog } from "./build-update-catalog.mjs";
import { declaredServices } from "./build-update-runtime.mjs";
import { checkReleaseAssets, selectChannel } from "./publish-update-channel.mjs";
import { signCatalog } from "./sign-update-catalog.mjs";
import { verifyCatalog } from "../src/manager/updates/catalog.ts";
import { repository } from "../src/manager/updates/contract.ts";
import { UpdateStore } from "../src/manager/updates/store.ts";
import { UpdateService } from "../src/manager/updates/service.ts";
import { expected as expectedInstances } from "../src/manager/updates/runner.ts";
import { InstalledRuntime } from "../src/manager/updates/runtime.ts";
import { PluginProfileSettings } from "../src/plugin-runtime-host/profileSettings.ts";
import { parsePluginManifest } from "../src/plugin-kernel/manifest.ts";
import { hashPluginPackage } from "../src/plugin-kernel/packageLoader.ts";
import { PluginPackageCatalog } from "../src/plugin-kernel/profile.ts";
import { planUpdates } from "../src/manager/updates/planner.ts";
import { createPluginManagement } from "../src/manager/pluginManagement.ts";
import { PluginPackageStore } from "../src/manager/pluginPackageStore.ts";
import { compileApiOperation } from "../src/manager/apiOperationContract.ts";
import { createUpdateOperations } from "../src/manager/updates/operations.ts";

const host = "1.0.0";
const releaseId = host + "-" + "a".repeat(12);
const v1 = "2.0.0", v2 = "2.1.0";
const asset = name => ({ url: `https://github.com/${repository}/releases/download/v${host}/${name}`, sha256: "f".repeat(64), bytes: 4 });
const json = async (file, value) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value));
};

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-update-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }));
  const { privateKey } = generateKeyPairSync("ed25519");
  const sign = data => signCatalog(JSON.stringify(data), privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"), "test");
  const dist = path.join(root, "distribution");
  const packageRoot = path.join(dist, "versions", releaseId);
  const payloadSha256 = "a".repeat(64);
  await json(path.join(dist, "current.json"), { appId: "io.rabiroute.windows", versionPath: "versions/" + releaseId, releaseId, payloadSha256 });
  await json(path.join(packageRoot, "release-manifest.json"), { packageVersion: host, releaseId, payloadSha256 });
  await json(path.join(packageRoot, "scripts/windows-release-components.json"), {
    groups: [{ id: "tools" }], components: [{ id: "core", required: true }, { id: "extra-plugin", parent: "tools", required: false, requires: ["core"] }]
  });
  await json(path.join(packageRoot, "dist/plugins/update-runtime.json"), { schemaVersion: 1, nodeVersion: "22.17.1", capabilities: ["host.manager.operations@1"] });
  const packages = ["example.calendar", "example.weather"];
  const profileFile = base => path.join(base, "dist/plugins/profiles/desktop.json");
  const manifest = (id, version) => ({ schemaVersion: 2, id, version, displayName: id,
    entries: { manager: { execution: "in_process", module: "./manager.mjs" } }, provides: [id + "@1"], optional: ["example.speech@1"] });
  async function writeVersion(base, version) {
    await json(path.join(base, "package.json"), { version: host });
    await json(profileFile(base), { schemaVersion: 2, readyRequires: [], instances: packages.map(id =>
      ({ id, package: id, version, enabled: true, config: { preferences: "keep" }, grants: [] })) });
    for (const id of packages) {
      const dir = path.join(base, "dist/plugins/packages", id, version);
      await json(path.join(dir, "rabi.plugin.json"), manifest(id, version));
      await fs.writeFile(path.join(dir, "manager.mjs"), "export const activate = () => {}; // " + version);
      await json(path.join(base, "plugins/updates", id, "update.json"), {
        schemaVersion: 1, pluginId: id, version, host: ">=1.0.0 <2.0.0", components: [{ id: "node", range: ">=22.0.0" }],
        features: { "example.speech@1": "Read an event aloud" }
      });
    }
  }
  const nextRoot = path.join(root, "next");
  await writeVersion(packageRoot, v1);
  await writeVersion(nextRoot, v2);
  const names = ["component-core.zip", "component-extra-plugin.zip", "RabiRoute-1.0.0-windows-x64-setup.exe"];
  const inputs = { channel: "stable", distribution: dist, source: packageRoot, output: path.join(root, "first"),
    commit: "d".repeat(40), assets: new Map(names.map(n => [n, asset(n)])) };
  const first = await buildCatalog(inputs);
  const { raw: previous, publicKey } = sign(first.catalog), keys = { test: publicKey };
  const preview = { previous, keys, packageRoot: nextRoot, source: nextRoot, only: packages, channel: "stable",
    output: path.join(root, "second"), commit: "e".repeat(40) };
  const second = await buildCatalog(preview);
  const { raw } = sign(second.catalog);
  return { root, packageRoot, profilePath: profileFile(packageRoot), first, second, inputs, keys, raw, previous, preview, nextRoot, sign };
}

test("declarations, published checksums and every public API contract are valid", async () => {
  const [manager, patch] = await Promise.all(["controlPlaneRoutes", "sourcePatchService"].map(name =>
    fs.readFile(new URL("../src/manager/" + name + ".ts", import.meta.url), "utf8")));
  const caps = declaredServices(manager, patch);
  for (const cap of ["host.message-endpoints@4", "host.manager.operations@1", "host.manager.source-patches@1"]) assert.ok(caps.includes(cap));
  const items = ["RabiRoute-1.0.0-windows-x64-portable.zip", "RabiRoute-1.0.0-windows-x64-setup.exe", "component-core.zip"];
  const sums = items.map(n => "f".repeat(64) + "  " + n).join("\r\n");
  const map = new Map(items.map(n => [n, asset(n)]));
  checkReleaseAssets(map, sums, host);
  assert.equal(selectChannel("v1.0.0", []), "stable");
  assert.equal(selectChannel("plugins-preview", ["example.calendar"]), "main");
  assert.equal(selectChannel("plugins-stable", ["example.calendar"]), "stable");
  assert.throws(() => selectChannel("v1.0.0", ["example.calendar"]));
  assert.throws(() => selectChannel("plugins-stable", []));
  assert.throws(() => checkReleaseAssets(map, sums.replace("ff", "ab"), host));
  assert.throws(() => checkReleaseAssets(map, sums.split("\r\n").slice(1).join("\n"), host));
  const operations = createUpdateOperations({}, {}, () => false);
  assert.equal(operations.length, 13);
  for (const op of operations) assert.deepEqual(compileApiOperation(op).discoveryIssues, undefined, op.contract.operationId);
});

test("signed history, deterministic archives, immutable versions and channel separation", async t => {
  const fx = await fixture(t);
  const data = verifyCatalog(fx.raw, "stable", { keys: fx.keys });
  assert.equal(data.plugins.length, 4);
  const damaged = new UpdateStore(fx.root, async (_, init) => {
    assert.equal(new Headers(init.headers).has("if-none-match"), false);
    return new Response(fx.raw);
  }, fx.keys);
  await json(damaged.feedPath("stable"), { raw: "invalid", etag: "outdated" });
  assert.equal((await damaged.feed("stable")).valid, false);
  assert.equal((await damaged.feed("stable", true)).valid, true);
  assert.equal(data.hosts[0].archives[1].wizard, "tools\\extra_plugin");
  assert.throws(() => verifyCatalog(fx.raw, "main", { keys: fx.keys }));
  const repeated = await buildCatalog({ ...fx.inputs, output: path.join(fx.root, "repeat") });
  assert.deepEqual(repeated.catalog.plugins, fx.first.catalog.plugins);
  const noChange = await buildCatalog({ ...fx.inputs, previous: fx.previous, keys: fx.keys });
  assert.equal(noChange.files.length, 0);
  const preview = await buildCatalog({ ...fx.preview, previous: undefined, seed: fx.previous,
    output: path.join(fx.root, "preview"), channel: "main" });
  assert.equal(preview.catalog.channel, "main");
  assert.deepEqual(preview.catalog.hosts, data.hosts);
  await fs.appendFile(path.join(fx.packageRoot, "dist/plugins/packages/example.calendar", v1, "manager.mjs"), "\n// different");
  await assert.rejects(buildCatalog({ ...fx.inputs, previous: fx.previous, keys: fx.keys }), /Bump/);
});

test("a changed shared SDK is bound to the new Host, never to a previously published standalone asset", async t => {
  const fx = await fixture(t);
  const base = structuredClone(fx.first.catalog);
  const sourceTrees = new Map();
  for (const p of base.plugins) {
    p.sourceTree = "c".repeat(40);
    sourceTrees.set(p.manifest.id, p.sourceTree);
  }
  const version = "1.0.1", payloadSha256 = "b".repeat(64), releaseId = version + "-" + payloadSha256.slice(0, 12);
  const dir = path.join(fx.inputs.distribution, "versions", releaseId);
  await fs.cp(fx.packageRoot, dir, { recursive: true });
  await json(path.join(fx.inputs.distribution, "current.json"), { appId: "io.rabiroute.windows", versionPath: "versions/" + releaseId, releaseId, payloadSha256 });
  await json(path.join(dir, "package.json"), { version });
  await json(path.join(dir, "release-manifest.json"), { packageVersion: version, releaseId, payloadSha256 });
  const pkg = path.join(dir, "dist/plugins/packages/example.calendar", v1);
  await json(path.join(pkg, ".rabi-deps/tooling/package.json"), { version: "2.0.0" });
  const setup = "RabiRoute-" + version + "-windows-x64-setup.exe";
  const options = { ...fx.inputs, keys: fx.keys, sourceTrees, previous: fx.sign(base).raw, commit: "a".repeat(40),
    assets: new Map([...fx.inputs.assets, [setup, asset(setup)]]), output: path.join(fx.root, "rebuilt") };
  const built = await buildCatalog(options);
  assert.deepEqual(built.catalog.plugins, base.plugins);
  assert.equal(built.files.length, 0);
  const next = built.catalog.hosts.find(h => h.version === version);
  assert.equal(next.bundled[0].revision, await hashPluginPackage(pkg));
  assert.notEqual(next.bundled[0].revision, base.plugins[0].revision);
  const input = { host: base.hosts[0], releaseId: base.hosts[0].releaseId, removed: [], generation: "a", revision: "r",
    instances: base.plugins.map(p => ({ ...p, enabled: true })) };
  const plan = planUpdates(input, built.catalog, "host");
  assert.equal(plan.host, version);
  assert.equal(plan.changes.length, 0);
  assert.equal(plan.attention.length, 0);
  assert.ok(plan.bundled.some(b => b.revision === next.bundled[0].revision));
  const repeat = await buildCatalog({ ...options, previous: fx.sign(built.catalog).raw });
  assert.equal(repeat.files.length, 0);
  sourceTrees.set("example.calendar", "b".repeat(40));
  await assert.rejects(buildCatalog(options), /Bump/);
  // A plugin-only release cannot reuse the identity with different bytes.
  await assert.rejects(buildCatalog({ ...options, distribution: undefined, packageRoot: dir, only: ["example.calendar"] }), /Bump/);
});

async function installed(t) {
  const fx = await fixture(t);
  const root = fx.inputs.distribution, managedRoot = path.join(root, "data/managed");
  const bundledRoot = path.join(fx.packageRoot, "dist/plugins/packages");
  const profile = new PluginProfileSettings({ profilePath: fx.profilePath, settingsRoot: path.join(root, "data/settings"),
    migrationsPath: path.join(root, "migrations.json") });
  const packages = new PluginPackageStore({ roots: [managedRoot, bundledRoot], managedRoot, bundledRoot, importRuntimeRoot: path.join(root, "data/imports") });
  const state = { busy: false, broken: "", corrupt: false, reads: 0, generation: "generation1", records: [] };
  const source = async (id, version) => path.join(version === v1 ? bundledRoot : managedRoot, id, version);
  const manifest = async (id, version) => parsePluginManifest(JSON.parse(await fs.readFile(path.join(await source(id, version), "rabi.plugin.json"), "utf8")));
  const reconcile = async () => {
    const snapshot = await profile.snapshot();
    state.records = await Promise.all(snapshot.profile.instances.map(async p => ({
      status: state.broken === p.package && p.version === v2 ? "failed" : "active", manifest: await manifest(p.package, p.version),
      identity: { version: p.version, instanceId: p.id, pluginId: p.package, revision: await hashPluginPackage(await source(p.package, p.version)) }
    })));
  };
  await reconcile();
  const kernel = { pendingRetirements: () => [], current: () => ({ records: state.records, cleanupDiagnostics: [],
    applicationGenerationId: state.generation, managerInstanceId: "test-manager" }) };
  const management = createPluginManagement({ settings: profile, manifest, runtime: kernel, packages, packageSource: source, reconcile });
  const runtime = new InstalledRuntime({ root, packageRoot: fx.packageRoot, profile, store: packages, management, source,
    reconcile, busy: () => state.busy ? "文件传输" : undefined, capabilities: ["host.manager.operations@1"], hosted: true, trustManaged: true });
  const store = new UpdateStore(root, async url => {
    if (url.pathname.endsWith(".json")) return new Response(fx.raw);
    state.reads++;
    const file = fx.second.files.find(p => path.basename(p) === path.basename(url.pathname));
    const bytes = await fs.readFile(file);
    if (state.corrupt) bytes[0] ^= 1;
    return new Response(bytes);
  }, fx.keys);
  const service = new UpdateService(store, runtime);
  t.after(() => service.close());
  const request = (op, args = {}) => service.request(op, args, () => {});
  const view = await request("check");
  assert.equal(view.valid, true, view.error);
  assert.equal(view.plans.plugins.changes.length, 2);
  return { fx, profile, service, state, store, request, management, kernel, runtime, view,
    apply: { scope: "plugins", planId: view.plans.plugins.id } };
}

test("local same-version builds need consent, preserve the original files and stay isolated by release", async t => {
  const { fx, runtime, profile } = await installed(t);
  const clean = fx.first.catalog;
  const target = { ...clean.hosts[0], version: "1.0.1", releaseId: "1.0.1-" + "b".repeat(12), payloadSha256: "b".repeat(64) };
  const catalog = { ...clean, hosts: [target, ...clean.hosts] };
  const env = await runtime.inventory(catalog);
  const before = env.instances[0];
  before.localBuild = true;
  before.signedBuild = false;
  before.revision = "0".repeat(64);
  before.rules = { ...before.rules, host };
  const plan = planUpdates(env, catalog, "all");
  assert.equal(plan.releaseId, target.releaseId);
  assert.deepEqual(plan.localBuilds, ["example.calendar"]);
  assert.match(plan.attention.join(" "), /本地包/);
  before.pinned = true;
  assert.equal(planUpdates(env, catalog, "host").releaseId, undefined);
  await runtime.commit(env.revision, [], () => {}, target, plan.bundled);
  assert.deepEqual((await profile.selections()).instances, []);
  const selected = await profile.selections(target.releaseId);
  const { bundledRoot, managedRoot } = runtime.ctx.store.options;
  const id = "example.calendar";
  const old = path.join(managedRoot, id, v1);
  await fs.cp(path.join(bundledRoot, id, v1), old, { recursive: true });
  await fs.appendFile(path.join(old, "manager.mjs"), "\n// local build");
  const previous = new PluginPackageCatalog([managedRoot, bundledRoot]);
  const nextSettings = new PluginProfileSettings({ ...profile.options,
    profilePath: path.join(fx.inputs.distribution, "versions", target.releaseId, "dist/plugins/profiles/desktop.json") });
  const release = await nextSettings.catalogRelease();
  assert.deepEqual(release.bundled, selected.bundled);
  assert.equal(await profile.catalogRelease(), undefined);
  const [selection] = await fs.readdir(path.join(profile.options.settingsRoot, "selections"));
  const change = path.join("selections", selection);
  assert.equal(nextSettings.affectsProfile(change), true);
  assert.equal(profile.affectsProfile(change), false);
  assert.equal(nextSettings.affectsProfile(change + ".tmp"), false);
  assert.equal(nextSettings.affectsProfile("settings.json"), true);
  const next = new PluginPackageCatalog([managedRoot, bundledRoot], {
    release: { ...release, root: bundledRoot }, trustedInProcessRoots: [managedRoot]
  });
  t.after(async () => { await previous.dispose(); await next.dispose(); });
  const original = await hashPluginPackage(old);
  assert.notEqual(original, target.bundled[0].revision);
  assert.equal(await hashPluginPackage((await previous.resolve(id, v1)).sourceRoot), original);
  assert.equal(await hashPluginPackage((await next.resolve(id, v1)).sourceRoot), target.bundled[0].revision);
  assert.equal((await next.resolve(id, v1)).inProcessTrusted, false);
  assert.equal(await hashPluginPackage(old), original);
});

test("manual provider removal is blocked but missing optional links stay optional through the management API", async t => {
  const { fx, profile, service, runtime, store, view, kernel } = await installed(t);
  const draft = structuredClone(fx.second.catalog);
  const calendar = draft.plugins.find(p => p.manifest.id === "example.calendar" && p.manifest.version === v1);
  calendar.rules.plugins = [{ id: "example.weather", range: ">=2.0.0" }];
  draft.sequence++;
  const raw = fx.sign(draft).raw;
  store.request = async () => new Response(raw);
  const feed = await store.feed("stable", true);
  assert.equal(feed.valid, true, feed.error);
  const { source, store: packages, reconcile } = runtime.ctx;
  const guarded = createPluginManagement({ settings: profile, manifest: async (id, version) =>
    parsePluginManifest(JSON.parse(await fs.readFile(path.join(await source(id, version), "rabi.plugin.json"), "utf8"))),
    runtime: kernel,
    packages, packageSource: source, reconcile, guard: change => service.guard(change) });
  const context = { assertCurrent() {} };
  await assert.rejects(guarded.uninstall("example.weather", view.revision, context), { code: "PLUGIN_DEPENDENCY_CONFLICT" });
  await assert.rejects(guarded.update("example.weather", { expectedRevision: view.revision, enabled: false }, context), /example.calendar/);
  assert.equal((await profile.snapshot()).revision, view.revision);
});

test("each previously active Gateway must publish the exact selected package before success", async t => {
  const { runtime, fx } = await installed(t);
  const state = await runtime.actual();
  const row = state.instances[0];
  const publication = { instanceId: row.instanceId, packageId: row.pluginId, state: "active",
    version: row.version, packageHash: row.runningPackageHash };
  const live = new Map([["second", [publication]], ["first", [{ ...publication }]]]);
  runtime.ctx.gateways = () => live;
  const wanted = expectedInstances(await runtime.inventory(fx.first.catalog, state));
  assert.deepEqual(wanted[0].gateways, ["first", "second"]);
  const check = () => runtime.readiness(wanted, state, new AbortController().signal);
  assert.equal(await check(), undefined);
  publication.packageHash = "0".repeat(64);
  assert.match(await check(), /网关/);
  publication.packageHash = row.runningPackageHash;
  publication.state = "initializing";
  assert.match(await check(), /网关/);
  live.delete("second");
  assert.match(await check(), /网关/);
  live.set("second", [{ ...publication, state: "active" }]);
  assert.equal(await check(), undefined);
});

test("a ready Host with a late plugin or an unavailable Web module cannot confirm an update", async t => {
  const { runtime, request, store, view } = await installed(t);
  const state = await runtime.actual();
  const [first, last] = state.instances;
  const expected = state.instances.map(p => ({ id: p.instanceId, version: p.version, enabled: true, revision: p.runningPackageHash }));
  first.manifest = { ...first.manifest, entries: { ...first.manifest.entries, web: { module: "entry.js" } } };
  const module = { id: "web", rev: "test", entryPath: "entry.js", pluginId: first.pluginId,
    version: first.version, instances: [{ instanceId: first.instanceId }] };
  let scans = 0, reads = 0, available = false;
  runtime.actual = async () => { scans++; return state; };
  runtime.ctx.modules = () => [module];
  runtime.ctx.readModule = async () => { reads++; return { source: Buffer.from(available ? "ready" : "") }; };
  const job = { id: "a".repeat(36), channel: "stable", phase: "checking", worker: { pid: process.pid, started: Date.now() },
    generation: "old", plan: { releaseId }, expected };
  const inventory = runtime.inventory.bind(runtime);
  runtime.inventory = async (...args) => ({ ...await inventory(...args), releaseId });
  store.record(job, true);
  const ready = async () => {
    const before = scans;
    const data = await request("verify");
    assert.equal(scans - before, 1);
    assert.equal(data.revision, view.revision);
    assert.equal(data.generation, state.applicationGenerationId);
    return data.ready;
  };
  last.status = "failed";
  assert.equal(await ready(), false);
  last.status = "active";
  last.initialization = { state: "initializing" };
  assert.equal(await ready(), false);
  delete last.initialization;
  last.retiringActivations = [{}];
  assert.equal(await ready(), false);
  delete last.retiringActivations;
  assert.equal(reads, 0);
  assert.equal(await ready(), false);
  assert.equal(reads, 1);
  available = true;
  assert.equal(await ready(), true);
  last.runningPackageHash = "0".repeat(64);
  assert.equal(await ready(), false);
  assert.equal(reads, 2);
});

test("the Windows installer owns its lifetime until a confirmed exit, even on a slow machine", async () => {
  const root = path.join(os.tmpdir(), "Rabi Setup QA");
  const file = path.join(root, "verified", "setup.exe");
  const handles = [];
  const owner = createWindowsUpgradeOwner(root, (exe, args, options) => {
    assert.equal(exe, file);
    assert.ok(args.includes("/DIR=" + root) && args.includes("/RABIUPDATE=1"));
    assert.equal(options.cwd, path.dirname(file));
    assert.equal(options.timeout, undefined);
    assert.equal(options.signal, undefined);
    assert.equal(options.windowsHide, true);
    assert.equal(options.stdio, "ignore");
    const handle = new EventEmitter();
    handles.push(handle);
    return handle;
  });
  let done = false;
  const first = owner.install(file, ["/RABIUPDATE=1"]).then(() => { done = true; });
  handles[0].emit("exit", 0);
  await delay(5);
  assert.equal(done, false);
  handles[0].emit("close", 0);
  await first;
  assert.equal(done, true);
  for (const code of [1, null]) {
    const failed = owner.install(file, ["/RABIUPDATE=1"]);
    handles.at(-1).emit("close", code);
    await assert.rejects(failed, /UPGRADE_INSTALL_FAILED/);
  }
  const absent = owner.install(file, ["/RABIUPDATE=1"]);
  handles.at(-1).emit("error", new Error("unavailable"));
  await assert.rejects(absent, /unavailable/);
});

test("the outside worker checks both installers, switches once and restores the original components on failure", async t => {
  const fx = await fixture(t);
  // Give the worker the same entry points as the installed runtime. The CI
  // source test runs before packaging and deliberately ignores any stale dist.
  const scripts = path.join(fx.root, "scripts"), modules = path.join(fx.root, "dist/manager/updates");
  await fs.mkdir(scripts);
  await fs.mkdir(modules, { recursive: true });
  await json(path.join(fx.root, "package.json"), { type: "module" });
  for (const name of ["rabilink-host-upgrade.mjs", "rabiroute-update-worker.mjs"]) {
    await fs.copyFile(new URL("./" + name, import.meta.url), path.join(scripts, name));
  }
  for (const name of ["store", "catalog", "download", "host"]) {
    const url = new URL("../src/manager/updates/" + name + ".ts", import.meta.url);
    await fs.writeFile(path.join(modules, name + ".js"), "export * from " + JSON.stringify(url.href));
  }
  const { runUpdateWorker } = await import(pathToFileURL(path.join(scripts, "rabiroute-update-worker.mjs")).href);
  const draft = structuredClone(fx.first.catalog);
  const original = draft.hosts[0];
  const next = { ...structuredClone(original), version: "1.0.1", payloadSha256: "b".repeat(64), releaseId: "1.0.1-" + "b".repeat(12) };
  draft.hosts.push(next);
  const bytes = new Map();
  for (const h of draft.hosts) for (const a of [h.asset, ...h.archives.flatMap(c => c.asset ? [c.asset] : [])]) {
    a.url = a.url.replaceAll(host, h.version);
    const payload = Buffer.from(h.version + path.basename(a.url));
    bytes.set(a.url, payload);
    a.bytes = payload.length;
    a.sha256 = createHash("sha256").update(payload).digest("hex");
  }
  const store = new UpdateStore(fx.root, async url => new Response(bytes.get(url.href)), fx.keys);
  await json(store.feedPath("stable"), { raw: fx.sign(draft).raw, checked: Date.now() });
  const template = { id: "1".repeat(36), channel: "stable", sequence: draft.sequence, previousRelease: original.releaseId,
    previousComponents: ["core"], generation: "initial", plan: { components: ["core", "extra-plugin"], changes: [], releaseId: next.releaseId } };
  await stageHost(store, draft, template, new AbortController().signal, () => {});
  let current, fail, busy;
  const installs = [];
  const owner = {
    current: async () => current, pointer: async () => current,
    install: async (file, flags) => {
      const h = file.includes(next.releaseId) ? next : original;
      installs.push([h.version, ...flags]);
      current = { ...h, generation: "new-" + installs.length };
    },
    ready: async h => {
      if (fail && h.version === next.version) throw new Error("STARTUP_FAILED");
      return current;
    }
  };
  const check = async (_, id, op) => op === "preflight" ? !busy : { revision: "new-revision" };
  const run = async () => {
    current = { ...original, generation: template.generation };
    installs.length = 0;
    return runUpdateWorker(store, structuredClone(template), owner, check);
  };
  assert.equal(await run(), "completed");
  assert.deepEqual(installs, [[next.version, "/RABIUPDATE=1", "/COMPONENTS=core,tools\\extra_plugin"]]);
  assert.equal((await store.job(template.id)).afterRevision, "new-revision");
  fail = true;
  assert.equal(await run(), "rolled_back");
  assert.equal((await store.job(template.id)).phase, "restored");
  assert.deepEqual(installs[1], [host, "/RABIUPDATE=1", "/COMPONENTS=core"]);
  busy = true;
  await assert.rejects(run(), /PLAN_CHANGED/);
  assert.equal(installs.length, 0);
  busy = false;
  await fs.appendFile(hostFile(store, original, original.asset), "corrupt");
  await assert.rejects(run(), /DIGEST_MISMATCH/);
  assert.equal(installs.length, 0);
  await stageHost(store, draft, template, new AbortController().signal, () => {});
  fail = false;
  assert.equal(await run(), "completed");
  const oldFile = hostFile(store, original, original.asset);
  const extra = path.join(path.dirname(oldFile), "unrelated.txt");
  await fs.writeFile(extra, "keep");
  await trimHostDownloads(store, draft, { previousRelease: next.releaseId, plan: { releaseId: "future" } });
  await assert.rejects(fs.stat(oldFile), { code: "ENOENT" });
  assert.ok((await fs.stat(hostFile(store, next, next.asset))).size > 0);
  assert.equal(await fs.readFile(extra, "utf8"), "keep");
});

test("automatic policies wait for idle, respect pins, refresh the badge and do not undo a rollback", async t => {
  const { store, service, state, request, view } = await installed(t);
  const save = strategy => request("settings", { strategy, channel: "stable" });
  for (const strategy of ["manual", "notify"]) {
    await save(strategy);
    await service.background();
    assert.equal(await store.current(), undefined);
  }
  await request("pin", { instanceId: view.rows[0].id, fixed: true, revision: view.revision });
  state.busy = true;
  await save("plugins");
  await service.background();
  for (let n = 0; n < 200 && (await store.current())?.phase !== "waiting"; n++) await delay(100);
  const queued = await store.current();
  assert.equal(queued.phase, "waiting");
  assert.equal(queued.automatic, true);
  assert.equal(queued.plan.changes.length, 1);
  assert.equal(queued.plan.changes[0].instanceId, view.rows[1].id);
  assert.equal(state.records[1].identity.version, v1);
  state.busy = false;
  await service.runner.idle();
  assert.equal((await request("status")).job.phase, "done");
  assert.equal((await request("summary")).count, 0);
  await request("rollback", { jobId: queued.id });
  await service.runner.idle();
  await save("all");
  await service.background();
  assert.equal((await store.current()).rollbackOf, queued.id);
  assert.ok(state.records.every(p => p.identity.version === v1));
});

test("real package download, manifest verification, hot selection, pinning and restore preserve preferences", async t => {
  const { request, profile, service, state, apply, view } = await installed(t);
  const target = await request("preview", { instanceId: view.rows[0].id });
  assert.equal(target.changes.length, 1);
  const job = await request("apply", apply);
  assert.equal((await request("apply", apply)).id, job.id);
  await service.runner.idle();
  assert.equal(state.reads, 2);
  const updated = await request("status");
  assert.equal(updated.job.phase, "done", updated.job.message);
  assert.ok(updated.rows.every(p => p.running === v2));
  assert.equal(updated.rollback, job.id);
  await request("rollback", { jobId: job.id });
  await service.runner.idle();
  const restored = await request("status");
  assert.ok(restored.rows.every(p => p.running === v1));
  const args = { instanceId: restored.rows[0].id, fixed: true, revision: restored.revision };
  const pin = await request("pin", args);
  assert.equal(pin.plans.plugins.changes.length, 1);
  await assert.rejects(request("apply", apply), /重新检查/);
  const unpin = await request("pin", { ...args, fixed: false, revision: pin.revision });
  assert.equal(unpin.plans.plugins.changes.length, 2);
  assert.equal((await profile.snapshot()).profile.instances[0].config.preferences, "keep");
});

test("a failed activation restores only its dependency group", async t => {
  const { service, request, state, apply } = await installed(t);
  state.broken = "example.calendar";
  await request("apply", apply);
  await service.runner.idle();
  const result = await request("status");
  assert.equal(result.job.phase, "partial", result.job.message);
  assert.deepEqual(result.job.reverted, ["example.calendar"]);
  assert.deepEqual(result.job.applied, ["example.weather"]);
  assert.equal(result.rows[0].current, v1);
  assert.equal(result.rows[1].current, v2);
});

test("digest failure and cancellation change no version, explicit retry is idempotent", async t => {
  const { service, request, state, apply, store } = await installed(t);
  state.corrupt = true;
  const bad = await request("apply", apply);
  await service.runner.idle();
  assert.equal((await store.current()).phase, "failed");
  state.corrupt = false;
  assert.equal((await request("apply", apply)).id, bad.id);
  state.busy = true;
  const waiting = await request("apply", { ...apply, retryOf: bad.id });
  assert.notEqual(waiting.id, bad.id);
  for (let i = 0; i < 300 && (await store.current()).phase === "downloading"; i++) await delay(100);
  assert.equal((await store.current()).phase, "waiting");
  await request("cancel", { jobId: waiting.id });
  await service.runner.idle();
  assert.equal((await store.current()).phase, "cancelled");
  assert.ok((await request("status")).rows.every(row => row.running === v1));
  state.busy = false;
  const retry = await request("apply", { ...apply, retryOf: waiting.id });
  assert.equal((await request("apply", { ...apply, retryOf: waiting.id })).id, retry.id);
  await service.runner.idle();
  assert.equal((await store.current()).phase, "done");
});

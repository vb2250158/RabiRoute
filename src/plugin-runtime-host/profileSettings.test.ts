import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { PluginProfileSettings, PluginSettingsConflict } from "./profileSettings.js";
import { parsePluginProfile } from "../plugin-kernel/profile.js";

async function fixture(t: test.TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "plugin-settings-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const profilePath = path.join(root, "profile.json"), settingsRoot = path.join(root, "settings");
  const profile = { schemaVersion: 2, readyRequires: [], instances: ["a", "b"].map(id => ({
    id: `manager:${id}`, package: `io.test.${id}`, version: "1.0.0", enabled: true, config: { original: id }, grants: []
  })) };
  await fs.writeFile(profilePath, JSON.stringify(profile));
  return { root, profilePath, settingsRoot, profile, owner: new PluginProfileSettings({ profilePath, settingsRoot }) };
}

test("a snapshot opens only listed defaults and observes new overrides without a cross-call cache", async t => {
  const f = await fixture(t);
  const file = path.join(f.settingsRoot, createHash("sha256").update("manager:a").digest("hex") + ".json");
  const read = t.mock.method(fs, "readFile");
  const opens = () => read.mock.calls.map(call => String(call.arguments[0]))
    .filter(name => path.dirname(name) === f.settingsRoot && name.endsWith(".json"));
  await fs.mkdir(f.settingsRoot);
  const empty = await f.owner.snapshot();
  assert.deepEqual(opens(), []);
  await fs.writeFile(file, JSON.stringify({ schemaVersion: 1, instanceId: "manager:a", enabled: false }));
  const changed = await f.owner.snapshot();
  assert.deepEqual(opens(), [file]);
  assert.notEqual(changed.revision, empty.revision);
  assert.deepEqual(changed.profile.instances.map(row => row.enabled), [false, true]);
  await assert.rejects(f.owner.update("manager:b", { expectedRevision: empty.revision, enabled: false }), PluginSettingsConflict);
  await fs.unlink(file);
  assert.equal((await f.owner.snapshot()).revision, empty.revision);
});

test("listed settings use the canonical path for case aliases and keep read failures local", async t => {
  const f = await fixture(t);
  const name = createHash("sha256").update("manager:a").digest("hex") + ".json";
  const file = path.join(f.settingsRoot, name);
  await fs.mkdir(f.settingsRoot);
  await fs.writeFile(path.join(f.settingsRoot, name.toUpperCase()), "{}");
  const read = fs.readFile.bind(fs);
  let attempted = false;
  t.mock.method(fs, "readFile", async (...args: Parameters<typeof fs.readFile>) => {
    if (args[0] === file) {
      attempted = true;
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    }
    return read(...args);
  });
  const snapshot = await f.owner.snapshot();
  assert.equal(attempted, true);
  assert.deepEqual(snapshot.profile.instances.map(row => row.enabled), [false, true]);
  assert.deepEqual(snapshot.diagnostics.map(row => [row.instanceId, row.message]), [["manager:a", "Cannot read settings: EACCES"]]);
});

test("a default disabled while reading an additional plugin is included in the same snapshot", async t => {
  const f = await fixture(t);
  const file = (id: string) => path.join(f.settingsRoot, createHash("sha256").update(id).digest("hex") + ".json");
  const extra = file("manager:extra");
  await fs.mkdir(f.settingsRoot);
  await fs.writeFile(extra, JSON.stringify({ schemaVersion: 1, instanceId: "manager:extra",
    definition: { ...f.profile.instances[0], id: "manager:extra", package: "io.test.extra" } }));
  const read = fs.readFile.bind(fs);
  let additions = 0;
  t.mock.method(fs, "readFile", async (...args: Parameters<typeof fs.readFile>) => {
    const value = await read(...args);
    if (args[0] === extra) {
      await fs.writeFile(file("manager:a"), JSON.stringify({ schemaVersion: 1, instanceId: "manager:a", enabled: false }));
      additions++;
    }
    return value;
  });
  const snapshot = await f.owner.snapshot();
  assert.equal(additions, 1);
  assert.deepEqual(snapshot.profile.instances.map(row => row.enabled), [false, true, true]);
  assert.deepEqual(snapshot.diagnostics, []);
});

test("an in-progress settings writer keeps direct lookups for overrides published after listing", async t => {
  const f = await fixture(t);
  const file = path.join(f.settingsRoot, createHash("sha256").update("manager:a").digest("hex") + ".json");
  await fs.mkdir(f.settingsRoot);
  await fs.writeFile(path.join(f.settingsRoot, "profile-settings.lock"), "fixture");
  const list = fs.readdir.bind(fs);
  t.mock.method(fs, "readdir", async (...args: Parameters<typeof fs.readdir>) => {
    const names = await list(...args);
    if (args[0] === f.settingsRoot) {
      await fs.writeFile(file, JSON.stringify({ schemaVersion: 1, instanceId: "manager:a", enabled: false }));
    }
    return names;
  });
  assert.deepEqual((await f.owner.snapshot()).profile.instances.map(row => row.enabled), [false, true]);
});

test("install and uninstall persist membership without rewriting defaults or losing stored configuration", async t => {
  const f = await fixture(t), original = await fs.readFile(f.profilePath);
  let snapshot = await f.owner.snapshot();
  snapshot = await f.owner.update("manager:a", { expectedRevision: snapshot.revision, config: { retained: "original-value" } });
  snapshot = await f.owner.uninstall("manager:a", snapshot.revision);
  const removedSettings = JSON.parse(await fs.readFile(path.join(f.settingsRoot, createHash("sha256").update("manager:a").digest("hex") + ".json"), "utf8"));
  assert.equal(removedSettings.enabled, false, "older readers of the enabled override retain the user's disabled intent");
  assert.deepEqual(snapshot.profile.instances.map(row => row.id), ["manager:b"]);
  assert.deepEqual(snapshot.removedInstances[0]?.config, { retained: "original-value" });
  const reloaded = new PluginProfileSettings(f.owner.options);
  snapshot = await reloaded.snapshot();
  snapshot = await reloaded.install({ ...snapshot.removedInstances[0]!, version: "2.0.0" }, snapshot.revision);
  assert.equal(snapshot.profile.instances[0]?.version, "2.0.0");
  assert.deepEqual(snapshot.profile.instances[0]?.config, { retained: "original-value" });
  assert.deepEqual(await fs.readFile(f.profilePath), original);
  assert.deepEqual(snapshot.profile.instances[1]?.config, { original: "b" });
});

test("new plugin membership survives reload and malformed neighbors remain local", async t => {
  const f = await fixture(t);
  const definition = parsePluginProfile({ schemaVersion: 2, readyRequires: [], instances: [{
    id: "plugin:new", package: "io.test.new", version: "0.1.1", enabled: true, config: { custom: 17 }, grants: []
  }] }).instances[0]!;
  let snapshot = await f.owner.install(definition, (await f.owner.snapshot()).revision);
  assert.equal(snapshot.profile.instances.length, 3);
  const filename = path.join(f.settingsRoot, createHash("sha256").update("plugin:bad").digest("hex") + ".json");
  await fs.writeFile(filename, "{bad-json");
  snapshot = await new PluginProfileSettings(f.owner.options).snapshot();
  assert.equal(snapshot.profile.instances.find(row => row.id === "plugin:new")?.version, "0.1.1");
  assert.equal(snapshot.diagnostics.length, 1);
  snapshot = await f.owner.uninstall("plugin:new", snapshot.revision);
  assert.equal(snapshot.profile.instances.length, 2);
  assert.equal(await fs.readFile(filename, "utf8"), "{bad-json");
  assert.equal((await new PluginProfileSettings(f.owner.options).snapshot()).removedInstances[0]?.id, "plugin:new");
});

test("a component omitted by Setup keeps its settings for a later explicit install", async t => {
  const f = await fixture(t);
  const catalogRoot = path.join(f.root, "scripts");
  const packageRoot = path.join(f.root, "dist", "plugins", "packages");
  await fs.mkdir(catalogRoot);
  await fs.mkdir(path.join(packageRoot, "io.test.b"), { recursive: true });
  await fs.writeFile(path.join(catalogRoot, "windows-release-components.json"), JSON.stringify({
    components: [{ required: false, manifestPrefixes: ["dist/plugins/packages/io.test.a/"] }]
  }));
  await f.owner.update("manager:a", { expectedRevision: (await f.owner.snapshot()).revision, config: { retained: true } });
  const setup = new PluginProfileSettings({ ...f.owner.options, bundledComponentRoot: f.root });
  const minimal = await setup.snapshot();
  assert.deepEqual(minimal.profile.instances.map(instance => instance.id), ["manager:b"]);
  assert.deepEqual(minimal.diagnostics, []);
  const installed = await setup.install(parsePluginProfile(f.profile).instances[0]!, minimal.revision);
  assert.deepEqual(installed.profile.instances.find(instance => instance.id === "manager:a")?.config, { retained: true });
});

test("install preserves a malformed or foreign target file while healthy neighbors remain editable", async t => {
  const f = await fixture(t);
  await fs.mkdir(f.settingsRoot, { recursive: true });
  const filename = path.join(f.settingsRoot, createHash("sha256").update("plugin:target").digest("hex") + ".json");
  const foreign = JSON.stringify({ schemaVersion: 1, instanceId: "plugin:foreign", config: { privateSentinel: "other-owner" }, definition: {
    id: "plugin:foreign", package: "io.test.foreign", version: "0.1.1", enabled: true, config: {}, grants: []
  } });
  await fs.writeFile(filename, foreign);
  const definition = parsePluginProfile({ schemaVersion: 2, readyRequires: [], instances: [{
    id: "plugin:target", package: "io.test.target", version: "0.1.1", enabled: true, config: {}, grants: []
  }] }).instances[0]!;
  let snapshot = await f.owner.snapshot();
  await assert.rejects(f.owner.install(definition, snapshot.revision), (error: unknown) => (error as { status?: number }).status === 409);
  assert.equal(await fs.readFile(filename, "utf8"), foreign);
  snapshot = await f.owner.update("manager:b", { expectedRevision: snapshot.revision, enabled: false });
  assert.equal(snapshot.profile.instances.find(row => row.id === "manager:b")?.enabled, false);
  await fs.writeFile(filename, "{broken");
  await assert.rejects(f.owner.install(definition, (await f.owner.snapshot()).revision), /Repair this plugin/);
  assert.equal(await fs.readFile(filename, "utf8"), "{broken");
});

test('membership diagnostics retain native conflict/object codes and original settings', async t => {
  const f = await fixture(t), before = await f.owner.snapshot();
  await assert.rejects(f.owner.uninstall('missing-instance', before.revision), error => {
    assert.equal((error as { status?: number }).status, 404); assert.equal((error as { code?: string }).code, 'PLUGIN_INSTANCE_NOT_FOUND'); return true;
  });
  const foreign = parsePluginProfile({ schemaVersion: 2, readyRequires: [], instances: [{ id: 'manager:a', package: 'io.test.other', version: '1.0.0', enabled: true, config: {}, grants: [] }] }).instances[0]!;
  await assert.rejects(f.owner.install(foreign, before.revision), error => {
    assert.equal((error as { status?: number }).status, 409); assert.equal((error as { code?: string }).code, 'PLUGIN_INSTANCE_ID_CONFLICT'); return true;
  });
  assert.equal((await f.owner.snapshot()).revision, before.revision);
});

test("plugin enable settings persist without rewriting defaults or a neighboring instance", async t => {
  const f = await fixture(t), original = await fs.readFile(f.profilePath);
  const snapshot = await f.owner.snapshot();
  await f.owner.update("manager:a", { expectedRevision: snapshot.revision, enabled: false });
  const reloaded = await new PluginProfileSettings(f.owner.options).snapshot();
  assert.deepEqual(reloaded.profile.instances.map(row => row.enabled), [false, true]);
  assert.deepEqual(await fs.readFile(f.profilePath), original);
  await assert.rejects(fs.stat(path.join(f.settingsRoot, createHash("sha256").update("manager:b").digest("hex") + ".json")), { code: "ENOENT" });
});

test("host defaults migrate custom profiles from the active package while explicit remote mappings remain authoritative", async t => {
  const f = await fixture(t), previousRoot = process.env.RABIROUTE_PACKAGE_ROOT;
  process.env.RABIROUTE_PACKAGE_ROOT = f.root;
  t.after(() => { if (previousRoot === undefined) delete process.env.RABIROUTE_PACKAGE_ROOT; else process.env.RABIROUTE_PACKAGE_ROOT = previousRoot; });
  const hostMigrations = path.join(f.root, "dist", "plugins", "profiles", "package-migrations.json");
  await fs.mkdir(path.dirname(hostMigrations), { recursive: true });
  const mapping = (toVersion: string) => JSON.stringify({ schemaVersion: 1, packages: [{ packageId: "io.test.a", fromVersions: ["1.0.0"], toVersion }] });
  await fs.writeFile(hostMigrations, mapping("0.1.1"));
  await fs.writeFile(path.join(f.root, "package-migrations.json"), mapping("9.0.0"));
  assert.equal((await f.owner.snapshot()).profile.instances[0]?.version, "0.1.1", "The host owns its mapping even for a custom profile path.");
  const remoteMigrations = path.join(f.root, "remote-package-migrations.json");
  await fs.writeFile(remoteMigrations, mapping("2.0.0"));
  const remote = new PluginProfileSettings({ ...f.owner.options, migrationsPath: remoteMigrations });
  assert.equal((await remote.snapshot()).profile.instances[0]?.version, "2.0.0");
  assert.equal(JSON.parse(await fs.readFile(f.profilePath, "utf8")).instances[0].version, "1.0.0");
});

test("stale plugin edits conflict and revoked writes do not change the accepted setting", async t => {
  const f = await fixture(t), old = await f.owner.snapshot();
  const current = await f.owner.update("manager:a", { expectedRevision: old.revision, enabled: false });
  await assert.rejects(f.owner.update("manager:a", { expectedRevision: old.revision, enabled: true }), PluginSettingsConflict);
  await assert.rejects(f.owner.update("manager:b", { expectedRevision: current.revision, enabled: false }, () => { throw new Error("revoked"); }), /revoked/);
  assert.deepEqual((await f.owner.snapshot()).profile.instances.map(row => row.enabled), [false, true]);
});

test("a settings replacement lets a Windows reader close its handle before retrying", { skip: process.platform !== "win32" }, async t => {
  const f = await fixture(t);
  const saved = await f.owner.update("manager:a", { expectedRevision: (await f.owner.snapshot()).revision, enabled: false });
  const file = path.join(f.settingsRoot, createHash("sha256").update("manager:a").digest("hex") + ".json");
  const reader = await fs.open(file, "r");
  let finished = false;
  // Release from this same event loop only once the replacement is in progress.
  // A synchronous retry loop prevents the reader from ever getting this turn.
  const release = (async () => {
    while (!finished && !(await fs.readdir(f.settingsRoot)).some(name => name.endsWith(".tmp"))) await delay(5);
    await reader.close();
  })();
  try {
    const next = await f.owner.update("manager:a", { expectedRevision: saved.revision, enabled: true });
    assert.equal(next.profile.instances[0]?.enabled, true);
    assert.notEqual(next.revision, saved.revision);
  } finally {
    finished = true;
    await release;
  }
  assert.deepEqual(await fs.readdir(f.settingsRoot), [path.basename(file)]);
});

test("settings retries keep the writer lock and recheck ownership before publication", async t => {
  const f = await fixture(t);
  const saved = await f.owner.update("manager:a", { expectedRevision: (await f.owner.snapshot()).revision, enabled: false });
  const include = { expectedRevision: saved.revision, enabled: true };
  const revoked = Object.assign(new Error("settings owner revoked"), { code: "EPERM" });
  const selection = { schemaVersion: 1 as const, instances: [], excluded: ["manager:a"] };
  for (const write of [
    (check: () => void) => f.owner.update("manager:a", include, check),
    (check: () => void) => f.owner.uninstall("manager:a", saved.revision, check),
    (check: () => void) => f.owner.selectVersions(selection, saved.revision, check, "test-release")
  ]) {
    let attempts = 0;
    const rename = t.mock.method(fs, "rename", async () => {
      attempts++;
      await assert.rejects(f.owner.update("manager:b", include), /Timed out waiting for file lock/);
      assert.equal((await f.owner.snapshot()).revision, saved.revision);
      throw Object.assign(new Error("transient sharing violation"), { code: "EPERM" });
    });
    await assert.rejects(write(() => { if (attempts) throw revoked; }), error => error === revoked);
    rename.mock.restore();
    assert.equal(attempts, 1);
    assert.equal((await f.owner.snapshot()).revision, saved.revision);
    assert.equal((await fs.readdir(f.settingsRoot, { recursive: true })).filter(name => name !== "selections").length, 1);
  }
  await f.owner.selectVersions(selection, saved.revision, () => {}, "test-release");
  assert.deepEqual(await f.owner.selections("test-release"), selection);
  assert.equal((await f.owner.update("manager:a", include)).profile.instances[0]?.enabled, true);
});

test("a malformed instance keeps its raw data and only disables that instance", async t => {
  const f = await fixture(t);
  await fs.mkdir(f.settingsRoot);
  const badPath = path.join(f.settingsRoot, createHash("sha256").update("manager:a").digest("hex") + ".json");
  await fs.writeFile(badPath, "{broken");
  const snapshot = await f.owner.snapshot();
  assert.deepEqual(snapshot.profile.instances.map(row => row.enabled), [false, true]);
  assert.equal(snapshot.diagnostics[0]?.instanceId, "manager:a");
  await f.owner.update("manager:b", { expectedRevision: snapshot.revision, config: { changed: true } });
  assert.equal(await fs.readFile(badPath, "utf8"), "{broken");
  assert.deepEqual((await f.owner.snapshot()).profile.instances[1]?.config, { changed: true });
});

test("new packaged plugins remain available after earlier user overrides", async t => {
  const f = await fixture(t);
  await f.owner.update("manager:a", { expectedRevision: (await f.owner.snapshot()).revision, enabled: false });
  f.profile.instances.push({ ...f.profile.instances[1]!, id: "manager:c", package: "io.test.c" });
  await fs.writeFile(f.profilePath, JSON.stringify(f.profile));
  assert.deepEqual((await f.owner.snapshot()).profile.instances.map(row => row.enabled), [false, true, true]);
});

test("wrong instance identity and invalid values stay local and cannot escape the settings root", async t => {
  const f = await fixture(t);
  await fs.mkdir(f.settingsRoot);
  await fs.writeFile(path.join(f.settingsRoot, createHash("sha256").update("manager:a").digest("hex") + ".json"), JSON.stringify({ schemaVersion: 1, instanceId: "manager:b", enabled: false }));
  const snapshot = await f.owner.snapshot();
  assert.equal(snapshot.diagnostics.length, 1);
  assert.equal(snapshot.profile.instances[1]?.enabled, true);
  await assert.rejects(f.owner.update("../elsewhere", { expectedRevision: snapshot.revision, enabled: false }), /not found/);
  await assert.rejects(f.owner.update("manager:b", { expectedRevision: snapshot.revision, enabled: "false" as never }), /boolean/);
});

test("settings IDs that differ only by case stay distinct on Windows", async t => {
  const f = await fixture(t);
  f.profile.instances[1]!.id = "manager:A";
  await fs.writeFile(f.profilePath, JSON.stringify(f.profile));
  await f.owner.update("manager:a", { expectedRevision: (await f.owner.snapshot()).revision, enabled: false });
  assert.deepEqual((await f.owner.snapshot()).profile.instances.map(row => row.enabled), [false, true]);
});

test("enable changes never overwrite broken or foreign instance settings", async t => {
  const f = await fixture(t);
  await fs.mkdir(f.settingsRoot);
  const file = path.join(f.settingsRoot, createHash("sha256").update("manager:a").digest("hex") + ".json");
  for (const raw of ["{broken", JSON.stringify({ schemaVersion: 1, instanceId: "manager:b", config: { account: "foreign" } })]) {
    await fs.writeFile(file, raw);
    await assert.rejects(f.owner.update("manager:a", { expectedRevision: (await f.owner.snapshot()).revision, enabled: true }), /Repair/);
    assert.equal(await fs.readFile(file, "utf8"), raw);
    assert.deepEqual((await f.owner.snapshot()).profile.instances[1]?.config, { original: "b" });
  }
});

test("a bad profile row remains diagnostic while a healthy instance can save its own settings", async t => {
  const f = await fixture(t);
  const brokenProfile = JSON.stringify({ ...f.profile, instances: [null, f.profile.instances[0],
    { ...f.profile.instances[1], enabled: "invalid" }] });
  await fs.writeFile(f.profilePath, brokenProfile);
  const snapshot = await f.owner.snapshot();
  assert.deepEqual(snapshot.profile.instances.map(row => row.id), ["manager:a"]);
  assert.deepEqual(snapshot.diagnostics.map(row => [row.rowIndex, row.instanceId]), [[0, undefined], [2, "manager:b"]]);
  await f.owner.update("manager:a", { expectedRevision: snapshot.revision, enabled: false });
  assert.equal((await f.owner.snapshot()).profile.instances[0]?.enabled, false);
  assert.equal(await fs.readFile(f.profilePath, "utf8"), brokenProfile);
  await assert.rejects(f.owner.update("manager:b", { expectedRevision: (await f.owner.snapshot()).revision, enabled: true }), /Repair/);
});

test("package migration and old version fields preserve stable instance settings and business files on reopening", async t => {
  const f = await fixture(t);
  const migrationsPath = path.join(f.root, "package-migrations.json");
  await fs.writeFile(migrationsPath, JSON.stringify({ schemaVersion: 1, packages: [
    { packageId: "io.test.a", fromVersions: ["1.0.0"], toVersion: "0.1.1" }
  ] }));
  await fs.mkdir(f.settingsRoot);
  const settingsPath = path.join(f.settingsRoot, createHash("sha256").update("manager:a").digest("hex") + ".json");
  const oldOverlay = JSON.stringify({ schemaVersion: 1, instanceId: "manager:a", package: "io.test.a", version: "1.0.0",
    enabled: false, config: { account: "kept", customPath: "unchanged" } });
  await fs.writeFile(settingsPath, oldOverlay);
  const ledgerPath = path.join(f.root, "business-ledger.jsonl"), ledger = '{"deliveryId":"original","status":"uncertain"}\n';
  await fs.writeFile(ledgerPath, ledger);
  const owner = new PluginProfileSettings({ ...f.owner.options, migrationsPath });
  const first = await owner.snapshot();
  assert.equal(first.profile.instances[0]?.version, "0.1.1");
  assert.equal(first.profile.instances[0]?.enabled, false);
  assert.deepEqual(first.profile.instances[0]?.config, { account: "kept", customPath: "unchanged" });
  assert.deepEqual(first.profile.migrations, [{ instanceId: "manager:a", packageId: "io.test.a", fromVersion: "1.0.0", toVersion: "0.1.1" }]);
  assert.deepEqual(await new PluginProfileSettings(owner.options).snapshot(), first);
  assert.equal(await fs.readFile(settingsPath, "utf8"), oldOverlay);
  await owner.update("manager:b", { expectedRevision: first.revision, enabled: false });
  assert.equal(await fs.readFile(settingsPath, "utf8"), oldOverlay);
  assert.equal(await fs.readFile(ledgerPath, "utf8"), ledger);
  assert.equal((JSON.parse(await fs.readFile(f.profilePath, "utf8"))).instances[0].version, "1.0.0");
});

test("an explicit version choice survives the packaged migration, reload and reinstall", async t => {
  const f = await fixture(t);
  const migrationsPath = path.join(f.root, "package-migrations.json");
  await fs.writeFile(migrationsPath, JSON.stringify({ schemaVersion: 1, packages: [
    { packageId: "io.test.a", fromVersions: ["1.0.0"], toVersion: "2.0.0" }
  ] }));
  const owner = new PluginProfileSettings({ ...f.owner.options, migrationsPath });
  const migrated = await owner.snapshot();
  assert.equal(migrated.profile.instances[0]?.version, "2.0.0");
  const selected = await owner.update("manager:a", { expectedRevision: migrated.revision, version: "1.0.0", config: { kept: true } });
  const removed = await owner.uninstall("manager:a", selected.revision);
  await owner.install(removed.removedInstances[0]!, removed.revision);
  const reloaded = await new PluginProfileSettings(owner.options).snapshot();
  assert.equal(reloaded.profile.instances[0]?.version, "1.0.0");
  assert.deepEqual(reloaded.profile.instances[0]?.config, { kept: true });
  await fs.writeFile(migrationsPath, JSON.stringify({ schemaVersion: 1, packages: [
    { packageId: "io.test.a", fromVersions: ["1.0.0"], toVersion: "2.0.0" },
    { packageId: "io.test.a", fromVersions: ["1.0.0"], toVersion: "3.0.0" }
  ] }));
  await assert.rejects(owner.update("manager:a", { expectedRevision: reloaded.revision, followPackageMigrations: true }),
    { status: 409, message: /conflicting targets/ });
  assert.equal((await owner.snapshot()).profile.instances[0]?.version, "1.0.0");
});


test("voice assistant saved definitions migrate after overlay without rewriting instance settings", async t => {
  const f = await fixture(t);
  const id = "manager:voice-assistant", packageId = "io.rabiroute.manager.voice-assistant";
  const manifest = JSON.parse(await fs.readFile(new URL(`../plugins/${packageId}/rabi.plugin.json`, import.meta.url), "utf8"));
  const pkg = JSON.parse(await fs.readFile(new URL(`../plugins/${packageId}/package.json`, import.meta.url), "utf8"));
  assert.equal(manifest.version, pkg.version);
  const targetVersion = manifest.version as string;
  const migrationsPath = fileURLToPath(new URL("../../plugins/profiles/package-migrations.json", import.meta.url));
  const base = { schemaVersion: 2, readyRequires: [], instances: [{ id, package: packageId, version: targetVersion, enabled: true, config: {}, grants: [] }] };
  const baseRaw = JSON.stringify(base); await fs.writeFile(f.profilePath, baseRaw); await fs.mkdir(f.settingsRoot);
  const settingsPath = path.join(f.settingsRoot, createHash("sha256").update(id).digest("hex") + ".json");
  for (const version of ["1.1.8", "1.1.11", "1.1.12", "1.1.13"]) {
    for (const enabled of [true, false]) {
      const definition = { id, package: packageId, version, enabled: true, config: { selected: "fixture" }, grants: ["network.local"] };
      const saved = { schemaVersion: 1, instanceId: id, definition, installed: true, enabled, config: { selected: "preserved" } };
      const raw = JSON.stringify(saved); await fs.writeFile(settingsPath, raw);
      const snapshot = await new PluginProfileSettings({ profilePath: f.profilePath, settingsRoot: f.settingsRoot, migrationsPath }).snapshot();
      assert.equal(snapshot.diagnostics.length, 0); assert.equal(snapshot.profile.instances.length, 1);
      const actual = snapshot.profile.instances[0]!;
      assert.equal(actual.id, id); assert.equal(actual.package, packageId); assert.equal(actual.version, targetVersion);
      assert.equal(actual.enabled, enabled); assert.deepEqual(actual.config, { selected: "preserved" });
      assert.deepEqual(actual.grants, definition.grants);
      assert.deepEqual(snapshot.profile.migrations, [{ instanceId: id, packageId, fromVersion: version, toVersion: targetVersion }]);
      assert.equal(await fs.readFile(settingsPath, "utf8"), raw); assert.equal(await fs.readFile(f.profilePath, "utf8"), baseRaw);
    }
  }
});

test("snapshot diagnostic follows the pending settings readdir without exposing private data", async t => {
  const f = await fixture(t);
  const rows: import("../shared/fsAwaitDiagnostics.js").SlowFsDiagnostic[] = [];
  let release!: (files: string[]) => void, entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const read = new Promise<string[]>(resolve => { release = resolve; });
  const original = fs.readdir.bind(fs);
  t.mock.method(fs, "readdir", (...args: Parameters<typeof fs.readdir>) => {
    if (args[0] === f.settingsRoot) { entered(); return read; }
    return original(...args);
  });
  const owner = new PluginProfileSettings({ ...f.owner.options, onSlowFs: row => rows.push(row) });
  const result = owner.snapshot(); await waiting;
  await new Promise(resolve => setTimeout(resolve, 2100));
  assert.equal(rows.length, 1); assert.equal(rows[0]!.phase, "settings.readdir");
  assert.ok(rows[0]!.operationElapsedMs >= 1900); assert.ok(rows[0]!.phaseElapsedMs >= 1800);
  assert.equal(JSON.stringify(rows).includes(f.root), false);
  release([]); const snapshot = await result; assert.equal(snapshot.profile.instances.length, 2);
  assert.equal(rows.length, 1);
});


test("Codex 0.1.10 migrates without changing saved settings or grants", async t => {
  const f = await fixture(t);
  const id = "agent:codex", packageId = "io.rabiroute.agent.codex";
  const manifest = JSON.parse(await fs.readFile(new URL(`../plugins/${packageId}/rabi.plugin.json`, import.meta.url), "utf8"));
  const pkg = JSON.parse(await fs.readFile(new URL(`../plugins/${packageId}/package.json`, import.meta.url), "utf8"));
  assert.equal(manifest.version, pkg.version);
  const targetVersion = manifest.version as string;
  const migrationsPath = fileURLToPath(new URL("../../plugins/profiles/package-migrations.json", import.meta.url));
  const base = { schemaVersion: 2, readyRequires: [], instances: [{ id, package: packageId, version: targetVersion, enabled: true, config: {}, grants: [] }] };
  const baseRaw = JSON.stringify(base); await fs.writeFile(f.profilePath, baseRaw); await fs.mkdir(f.settingsRoot);
  const settingsPath = path.join(f.settingsRoot, createHash("sha256").update(id).digest("hex") + ".json");
  const definition = { id, package: packageId, version: "0.1.10", enabled: true, config: { selected: "fixture" }, grants: ["network.local"] };
  const saved = { schemaVersion: 1, instanceId: id, definition, installed: true, enabled: false, config: { selected: "preserved" } };
  const raw = JSON.stringify(saved); await fs.writeFile(settingsPath, raw);
  const snapshot = await new PluginProfileSettings({ profilePath: f.profilePath, settingsRoot: f.settingsRoot, migrationsPath }).snapshot();
  assert.equal(snapshot.diagnostics.length, 0); assert.equal(snapshot.profile.instances.length, 1);
  const actual = snapshot.profile.instances[0]!;
  assert.equal(actual.version, targetVersion); assert.equal(actual.enabled, false);
  assert.deepEqual(actual.config, { selected: "preserved" }); assert.deepEqual(actual.grants, definition.grants);
  assert.deepEqual(snapshot.profile.migrations, [{ instanceId: id, packageId, fromVersion: "0.1.10", toVersion: targetVersion }]);
  assert.equal(await fs.readFile(settingsPath, "utf8"), raw); assert.equal(await fs.readFile(f.profilePath, "utf8"), baseRaw);
});

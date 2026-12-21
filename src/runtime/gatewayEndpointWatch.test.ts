import assert from "node:assert/strict";
import nativeFs from "node:fs";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { hashPluginPackage, loadPluginPackage } from "../plugin-kernel/packageLoader.js";
import { PluginPackageCatalog } from "../plugin-kernel/profile.js";
import { PluginProfileSettings } from "../plugin-runtime-host/profileSettings.js";
import { RabiCordisHost } from "./cordisHost.js";
import { mountGatewayEndpointPlugins } from "./gatewayEndpointPlugins.js";

type Notify = (event: "change" | "rename", filename: string | null) => void;

async function fixture(t: TestContext, native = false) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "gateway-watch-"));
  const packages = path.join(root, "packages"), profilePath = path.join(root, "profile.json");
  const migrationsPath = path.join(root, "package-migrations.json");
  const host = new RabiCordisHost(), settingsRoot = path.join(root, "settings");
  const listeners = new Map<string, Notify>();
  // Deliver directory metadata changes, null filenames and ordered rename events
  // consistently across platforms. The end-to-end Gateway suite uses native watch.
  const mocked = native ? undefined : t.mock.method(nativeFs, "watch", (name: string, ...args: unknown[]) => {
    listeners.set(name, args.at(-1) as Notify);
    return { close() { listeners.delete(name); } };
  });
  if (mocked) syncBuiltinESMExports();
  t.after(async () => {
    if (mocked) {
      mocked.mock.restore();
      syncBuiltinESMExports();
    }
    await host.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  const instances = ["one", "two"].map(type => ({
    id: type, package: "io.test." + type, version: "1.0.0", enabled: true, config: {}, grants: []
  }));
  for (const instance of instances) {
    const dir = path.join(packages, instance.package, instance.version);
    await fs.mkdir(path.join(dir, "src"), { recursive: true });
    const capability = "endpoint." + instance.id + "@1";
    await fs.writeFile(path.join(dir, "rabi.plugin.json"), JSON.stringify({
      schemaVersion: 2, id: instance.package, version: instance.version,
      entries: { gateway: { execution: "in_process", module: "./src/entry.mjs" } },
      provides: [capability], requires: [], optional: [], permissions: []
    }));
    await fs.writeFile(path.join(dir, "src/entry.mjs"),
      "export function activate(ctx) { ctx.services.provide('" + capability + "', {}); }\n");
  }
  await fs.writeFile(profilePath, JSON.stringify({ schemaVersion: 2, readyRequires: [], instances }));
  const loads: string[] = [];
  let afterStaging: ((id: string) => Promise<void>) | undefined;
  // Count actual package preparations at the process boundary, staging the same
  // immutable bytes locally to permit pausing before the reply.
  const prepare = PluginPackageCatalog.prototype.loadPackage;
  t.mock.method(PluginPackageCatalog.prototype, "loadPackage", async function(this: PluginPackageCatalog, ...args: Parameters<typeof prepare>) {
    const [id, version, runtime] = args;
    loads.push(id);
    if (native) return prepare.apply(this, args);
    const plugin = await loadPluginPackage(path.join(packages, id, version), runtime, "gateway");
    await afterStaging?.(id);
    return plugin;
  });
  let publications = 0;
  const runtime = await mountGatewayEndpointPlugins(host, {
    stateRoot: root, profilePath, migrationsPath, settingsRoot, packageRoots: [packages], runtimeRoot: path.join(root, "runtime"),
    adapterTypes: ["one", "two"], watch: true, publishEndpointPlugins: () => { publications++; }
  });
  const activation = (id: string) => runtime.current().records.find(r => r.identity.instanceId === id)?.identity.activationId;
  const revision = () => runtime.current().records.find(r => r.identity.instanceId === "one")?.identity.revision;
  assert.ok(activation("one") && activation("two"), JSON.stringify(runtime.current().records));
  assert.deepEqual(loads.splice(0).sort(), ["io.test.one", "io.test.two"]);
  const notify = listeners.get(packages)!;
  const source = path.join("io.test.one", "1.0.0", "src", "entry.mjs");
  const edit = async (n: number) => {
    await fs.appendFile(path.join(packages, source), "// change " + n + "\n");
    if (!native) notify("change", source);
  };
  const settings = new PluginProfileSettings({ profilePath, migrationsPath, settingsRoot });
  const toggle = async (enabled: boolean) => {
    await settings.update("one", { enabled, expectedRevision: (await settings.snapshot()).revision });
    listeners.get(settingsRoot)!("rename", "changed.json");
  };
  const select = async (version: string) => {
    await settings.update("one", { version, expectedRevision: (await settings.snapshot()).revision });
    listeners.get(settingsRoot)!("rename", "changed.json");
  };
  const installNext = async () => {
    const dir = path.join(packages, "io.test.one", "2.0.0");
    await fs.cp(path.join(packages, "io.test.one", "1.0.0"), dir, { recursive: true });
    const manifest = path.join(dir, "rabi.plugin.json");
    await fs.writeFile(manifest, JSON.stringify({ ...JSON.parse(await fs.readFile(manifest, "utf8")), version: "2.0.0" }));
    return dir;
  };
  const migrate = async () => {
    await fs.writeFile(migrationsPath, JSON.stringify({ schemaVersion: 1, packages: [
      { packageId: "io.test.one", fromVersions: ["1.0.0"], toVersion: "2.0.0" }
    ] }));
    listeners.get(root)!("rename", path.basename(migrationsPath));
  };
  return { runtime, loads, notify, activation, revision, edit, toggle, select, source, packages, installNext, migrate,
    publications: () => publications,
    pause(fn: typeof afterStaging) { afterStaging = fn; } };
}

async function waitFor(check: () => boolean, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  while (!check()) {
    assert.ok(Date.now() < deadline, "Gateway watch update did not finish.");
    await delay(20);
  }
}

test("a native Gateway watch and package worker publish nested source edits without a manual refresh", async t => {
  const f = await fixture(t, true);
  const sibling = f.activation("two");
  await f.edit(1);
  const latest = await hashPluginPackage(path.join(f.packages, "io.test.one", "1.0.0"));
  await waitFor(() => f.revision() === latest, 60_000);
  assert.deepEqual([...new Set(f.loads)], ["io.test.one"]);
  assert.equal(f.activation("two"), sibling);
});

test("directory metadata, unrelated packages and old versions cannot reload active Gateway packages", async t => {
  const f = await fixture(t);
  f.notify("change", "io.test.one");
  f.notify("change", path.dirname(f.source));
  f.notify("rename", "io.test.unselected");
  f.notify("change", path.join("io.test.one", "0.9.0", "entry.mjs"));
  await delay(120);
  // A settings event fences earlier notifications without retaining an old configuration.
  await f.toggle(false);
  await waitFor(() => !f.activation("one"));
  assert.deepEqual(f.loads, []);
  await f.toggle(true);
  await waitFor(() => !!f.activation("one"));
  assert.deepEqual(f.loads.splice(0), ["io.test.one"]);
  const old = f.activation("one"), sibling = f.activation("two");
  await f.edit(1);
  await waitFor(() => f.activation("one") !== old);
  assert.deepEqual(f.loads.splice(0), ["io.test.one"]);
  assert.equal(f.activation("two"), sibling);
  const versionPath = path.dirname(path.dirname(f.source));
  const dir = path.join(f.packages, versionPath), replacement = path.join(f.packages, "replacement");
  await fs.cp(dir, replacement, { recursive: true });
  await fs.appendFile(path.join(replacement, "src/entry.mjs"), "// replacement\n");
  await fs.rename(dir, dir + ".old");
  await fs.rename(replacement, dir);
  const prior = f.activation("one");
  f.notify("rename", versionPath);
  await waitFor(() => f.activation("one") !== prior);
  assert.deepEqual(f.loads.splice(0), ["io.test.one"]);
  f.notify("change", null);
  await waitFor(() => f.loads.length >= 2);
  assert.deepEqual(f.loads.sort(), ["io.test.one", "io.test.two"]);
});

test("a slow Gateway preparation merges later bursts and applies the newest same-version source", async t => {
  const f = await fixture(t);
  let entered = false, release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  f.pause(async id => { if (id === "io.test.one") { entered = true; await ready; } });
  const before = f.activation("one");
  await f.edit(1);
  try {
    await waitFor(() => entered);
    for (let i = 2; i <= 6; i++) {
      await f.edit(i);
      await delay(60);
    }
  } finally { release(); }
  const latest = await hashPluginPackage(path.join(f.packages, "io.test.one", "1.0.0"));
  await waitFor(() => f.revision() === latest);
  assert.notEqual(f.activation("one"), before);
  assert.deepEqual(f.loads.splice(0), ["io.test.one", "io.test.one"]);
  // A manual reconciliation must still fully validate both packages. It joins the
  // same queue, so its completion also proves the automatic backlog was drained.
  await f.runtime.reconcile();
  assert.deepEqual(f.loads.sort(), ["io.test.one", "io.test.two"]);
});

test("the Gateway watches a newly pinned version throughout its first preparation", async t => {
  const f = await fixture(t);
  const dir = await f.installNext();
  let latest: string | undefined;
  f.pause(async id => {
    if (id !== "io.test.one" || latest) return;
    await fs.appendFile(path.join(dir, "src/entry.mjs"), "// updated during staging\n");
    latest = await hashPluginPackage(dir);
    f.notify("change", path.join("io.test.one", "2.0.0", "src", "entry.mjs"));
  });
  await f.select("2.0.0");
  await waitFor(() => !!latest && f.revision() === latest);
  assert.deepEqual(f.loads, ["io.test.one", "io.test.one"]);
});

test("a changed migration file selects a new package without displacing a pinned version", async t => {
  const f = await fixture(t);
  const prior = f.revision(), next = await hashPluginPackage(await f.installNext());
  await f.migrate();
  await waitFor(() => f.revision() === next);
  assert.deepEqual(f.loads.splice(0), ["io.test.one"]);
  await f.select("1.0.0");
  await waitFor(() => f.revision() === prior);
  assert.deepEqual(f.loads.splice(0), ["io.test.one"]);
  const before = f.publications();
  await f.migrate();
  await waitFor(() => f.publications() > before);
  assert.equal(f.revision(), prior);
  assert.deepEqual(f.loads, []);
});

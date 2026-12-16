import test from "node:test";
import assert from "node:assert/strict";
import { parseCompatibility, satisfies, testedOn, type Catalog, type HostRelease, type PublishedPackage } from "./contract.js";
import { planUpdates, type Inventory } from "./planner.js";
import { relations } from "./relations.js";
import { requiredConflict } from "./changeGuard.js";
import type { PluginManifest } from "../../plugin-kernel/types.js";

const asset = { url: "https://example.invalid/package.zip", sha256: "a".repeat(64), bytes: 10 };
const manifest = (id: string, version: string, overrides: Partial<PluginManifest> = {}): PluginManifest => ({
  schemaVersion: 2, id, version, entries: { manager: { execution: "in_process", module: "./manager.mjs" } },
  provides: [id + "@1"], requires: [], optional: [], permissions: [], ...overrides
});
const pack = (m: PluginManifest, host = ">=0.15.0 <0.17.0"): PublishedPackage => ({
  manifest: m, instanceId: m.id, revision: "b".repeat(64), commit: "c".repeat(40), asset: { ...asset, sha256: m.id.padEnd(64, "a") },
  rules: testedOn(m, host)
});
const instance = (m: PluginManifest) => ({ ...pack(m), instanceId: m.id, enabled: true });
function setup() {
  const pet = (version: string) => manifest("pet", version, { requires: ["desktop@1"], optional: ["speech@1"] });
  const desktop = (version: string) => manifest("desktop", version);
  const current = { version: "0.15.249", components: { node: "22.17.1" }, capabilities: ["host@1"] };
  const host: HostRelease = { ...current, version: "0.16.0", releaseId: "0.16.0-abcdef012345", asset, commit: "e".repeat(40),
    archives: [], bundled: [], payloadSha256: "f".repeat(64) };
  const env: Inventory = { generation: "gen-1", revision: "r1", host: current, removed: [],
    instances: [instance(pet("0.1.14")), instance(desktop("0.1.17")), { ...instance(manifest("locked", "1.0.0")), pinned: true }] };
  const catalog: Catalog = { schemaVersion: 1, sequence: 1, repository: "test", issuedAt: "", expiresAt: "", platform: "win32-x64", channel: "stable",
    hosts: [host], plugins: [pack(pet("0.2.0"), ">=0.16.0 <0.17.0"), pack(pet("0.1.16")), pack(desktop("0.1.22")),
      pack(manifest("locked", "1.1.0")), pack(manifest("speech", "1.0.0"))] };
  return { env, catalog, pet, desktop };
}
test("three scopes select actual compatible history and never install optional integrations", () => {
  const { env, catalog } = setup();
  const plugins = planUpdates(env, catalog, "plugins");
  assert.equal(plugins.host, env.host.version);
  assert.deepEqual(plugins.changes.map(v => v.to).sort(), ["0.1.16", "0.1.22"]);
  assert.match(plugins.reasons.pet, /0\.16\.0/);
  assert.equal(new Set(plugins.changes.map(c => c.group)).size, 1);
  const all = planUpdates(env, catalog, "all");
  assert.equal(all.host, "0.16.0");
  assert.deepEqual(all.changes.map(v => v.to).sort(), ["0.1.22", "0.2.0"]);
  assert.equal(all.bytes, 30);
  const host = planUpdates(env, catalog, "host");
  assert.equal(host.host, "0.16.0");
  assert.equal(host.changes.length, 0);
  assert.equal(relations(env.instances[0], env.host, env.instances).find(x => x.optional)?.state, "missing");
  env.instances[0].rules.host = "<0.16.0";
  assert.match(planUpdates(env, catalog, "host").blocked!, /pet/);
  assert.equal(planUpdates(env, catalog, "all").host, "0.16.0");
  env.instances[0].pinned = true;
  assert.equal(planUpdates(env, catalog, "all").host, env.host.version);
});
test("manual changes protect required providers without forcing optional integrations", () => {
  const { env, catalog, pet, desktop } = setup();
  const change = { expectedRevision: env.revision, instanceId: "desktop" };
  assert.match(requiredConflict(env, catalog, { ...change, enabled: false })!, /pet.*desktop/);
  assert.match(requiredConflict(env, catalog, { ...change, remove: true })!, /pet.*desktop/);
  assert.match(requiredConflict(env, catalog, { ...change, expectedRevision: "old" })!, /已改变/);
  env.instances[0].rules.providers = { "desktop@1": { id: "desktop", range: "<0.1.22" } };
  assert.match(requiredConflict(env, catalog, { ...change, manifest: desktop("0.1.22") })!, /0.1.22/);
  assert.match(requiredConflict(env, catalog, { ...change, instanceId: "pet", manifest: pet("0.2.0") }, catalog.plugins[0].revision)!, /0.16.0/);
  env.instances.push(instance(manifest("speech", "1.0.0")));
  assert.equal(requiredConflict(env, catalog, { ...change, instanceId: "speech", remove: true }), undefined);
  env.instances[0].enabled = false;
  assert.equal(requiredConflict(env, catalog, { ...change, enabled: false }), undefined);
  env.instances[1].enabled = false;
  assert.match(requiredConflict(env, catalog, { ...change, instanceId: "pet", enabled: true })!, /desktop.*停用/);
});

test("shared components, reverse constraints and independent groups", () => {
  const { env, catalog } = setup();
  const constrained = instance(manifest("viewer", "1.0.0"));
  constrained.rules.plugins = [{ id: "desktop", range: "<0.1.22" }];
  env.instances.push(constrained);
  catalog.plugins[1].rules.providers = { "desktop@1": { range: ">=0.1.22", id: "desktop" } };
  env.instances.push(instance(manifest("other", "1.0.0")));
  catalog.plugins.push(pack(manifest("other", "1.1.0")));
  assert.deepEqual(planUpdates(env, catalog, "plugins").changes.map(x => x.instanceId), ["other"]);
  constrained.rules.plugins[0].optional = true;
  constrained.rules.plugins[0].feature = "preview";
  assert.equal(planUpdates(env, catalog, "plugins").changes.length, 3);
  assert.equal(planUpdates(env, catalog, "plugins", "pet").changes.length, 2);
  catalog.plugins[1].rules.components = [{ id: "node", range: ">=24.0.0" }];
  assert(!planUpdates(env, catalog, "plugins").changes.some(x => x.instanceId === "pet"));
});
test("new provider requires consent, disabled or removed providers stay that way", () => {
  const { env, catalog } = setup();
  catalog.plugins[1].rules.plugins = [{ id: "speech", range: ">=1.0.0" }];
  const plan = planUpdates(env, catalog, "plugins");
  assert(plan.attention.length === 1 && plan.changes.some(x => x.install && x.pluginId === "speech"));
  env.removed.push("speech");
  assert(!planUpdates(env, catalog, "plugins").changes.some(x => x.instanceId === "pet"));
  env.removed = [];
  env.instances.push({ ...instance(manifest("speech", "1.0.0")), enabled: false });
  assert(!planUpdates(env, catalog, "plugins").changes.some(x => x.instanceId === "pet"));
});
test("strongest shared solution matches exhaustive enumeration", () => {
  for (let cap = 0; cap < 4; cap++) for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
    const { env, catalog, desktop } = setup();
    env.instances = [instance(desktop("0.0.0")), instance(manifest("a", "0.0.0")), instance(manifest("b", "0.0.0"))];
    catalog.plugins = [];
    for (let n = 1; n <= cap; n++) catalog.plugins.push(pack(desktop("0.0." + n)));
    for (const [id, max] of [["a", a], ["b", b]] as const) {
      const p = pack(manifest(id, "1.0.0"));
      p.rules.plugins = [{ id: "desktop", range: "<=0.0." + max }];
      catalog.plugins.push(p);
    }
    const result = planUpdates(env, catalog, "plugins");
    const count = Math.max(...Array.from({ length: cap + 1 }, (_, n) => Number(n > 0) + Number(n <= a) + Number(n <= b)));
    assert.equal(result.changes.length, count, [a, b, cap].join("/"));
  }
});
test("reject malformed author metadata and impossible ranges", () => {
  const { env } = setup();
  const { rules, manifest: m } = env.instances[0];
  assert.equal(satisfies("0.16.0", ">=0.16.0 <0.17.0"), true);
  assert.equal(satisfies("0.17.0", ">=0.16.0 <0.17.0"), false);
  for (const host of ["", "latest", ">=1.1", ">=1.0.0 <1.0.0", ">1.2.3 <1.2.4", "1.0.0-beta", ">=01.2.3"]) {
    assert.throws(() => parseCompatibility({ ...rules, host }, m));
  }
  assert.throws(() => parseCompatibility({ ...rules, features: { "desktop@1": "feature" } }, m));
  assert.throws(() => parseCompatibility({ ...rules, providers: { "wrong@1": { range: "1.0.0" } } }, m));
});

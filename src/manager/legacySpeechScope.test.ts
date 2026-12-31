import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { migrateLegacyConfigs } from "./configMigration.js";
import { upgradePersonaMessageConfig } from "./personaConfigUpgrade.js";

function shared(t: test.TestContext, persona: Record<string, unknown> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-shared-keywords-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const options = { root, rolesRoot: path.join(root, "roles"), routeRoot: path.join(root, "route") };
  const config = path.join(options.rolesRoot, "Example", "personaConfig.json");
  const files = new Set<string>();
  function write(file: string, data: unknown) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data));
    files.add(file);
  }
  write(config, { automationRules: [], ...persona });
  function add(id: string, words: string[], extra = {}) {
    const file = path.join(options.routeRoot, id, "adapterConfig.json");
    write(file, { gatewayPort: 23_000 + files.size, agentRoleId: "Example", messageAdapters: ["speech"],
      speechPushMode: "keyword", speechTriggerKeywords: words, ...extra });
  }
  return { options, add, bytes: () => [...files].map(file => fs.readFileSync(file)),
    words: () => JSON.parse(fs.readFileSync(config, "utf8")).speechTriggerKeywords };
}

test("different live keyword gates on one role are reported before any file is changed", t => {
  const f = shared(t);
  f.add("one", ["first"]);
  f.add("two", ["second"]);
  const initial = f.bytes();
  assert.throws(() => migrateLegacyConfigs(f.options), /conflicting speech keyword lists/i);
  assert.deepEqual(f.bytes(), initial);
  assert.throws(() => upgradePersonaMessageConfig({ ...f.options, mode: "full", apply: true, offline: true }),
    /conflicting speech keyword lists/i);
  assert.deepEqual(f.bytes(), initial);
});

test("equal keyword sets need no review and inactive connectors cannot contribute aliases", t => {
  const f = shared(t);
  f.add("a", ["disabled"], { enabled: false });
  f.add("b", ["inactive"], { messageAdaptersDisabled: ["speech"] });
  f.add("c", ["alias"], { speechPushMode: "hot" });
  f.add("one", ["first", "Second"]);
  f.add("two", ["second", "First", "FIRST"]);
  migrateLegacyConfigs(f.options);
  assert.deepEqual(f.words(), ["first", "Second"]);
  const initial = f.bytes();
  migrateLegacyConfigs(f.options);
  assert.deepEqual(f.bytes(), initial);
});

test("an explicit role list, even empty, resolves previous connector disagreement", t => {
  for (const words of [[], ["current"]]) {
    const f = shared(t, { speechTriggerKeywords: words });
    f.add("one", ["first"]);
    f.add("two", ["second"]);
    migrateLegacyConfigs(f.options);
    assert.deepEqual(f.words(), words);
  }
});

test("a live silent connector cannot inherit the dormant wake words of a hot connector", t => {
  const f = shared(t);
  f.add("hot", ["retired"], { speechPushMode: "hot" });
  f.add("quiet", [], { speechTriggerKeywords: undefined });
  migrateLegacyConfigs(f.options);
  assert.deepEqual(f.words(), []);
});

test("a hot profile's saved words cannot override the keyword profile on the same connector", t => {
  const f = shared(t);
  f.add("main", [], {
    speechPushMode: undefined, speechTriggerKeywords: undefined,
    routeProfiles: [
      { id: "main", agentRoleId: "Example", speechPushMode: "hot", speechTriggerKeywords: ["old"] },
      { id: "Example__main", agentRoleId: "Example", speechPushMode: "keyword", speechTriggerKeywords: ["current"] }
    ]
  });
  migrateLegacyConfigs(f.options);
  assert.deepEqual(f.words(), ["current"]);
});

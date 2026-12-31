import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ManagerConfigRepository } from "./configRepository.js";
import { migrateLegacyConfigs } from "./configMigration.js";
import { decideSpeechPush } from "../routing/speechPushPolicy.js";

const speech = {
  id: "voice",
  routeKinds: ["voice_transcript"],
  agentTarget: { kind: "recipient", recipientId: "primary" },
  template: ""
};
const active = { id: "Example__main", agentRoleId: "Example", speechPushMode: "keyword",
  speechTriggerKeywords: [" Wake ", "wake"], notificationRules: [speech] };

function fixture(t: test.TestContext, source = "main") {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-speech-migration-"));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const options = { routeRoot: repo.routeRoot, rolesRoot: repo.rolesRoot };
  const persona = repo.personaConfigPath("Example");
  const file = repo.adapterConfigPath(source);
  function write(target: string, value: unknown) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(value));
  }
  function connector(fields: Record<string, unknown>, id = source) {
    write(repo.adapterConfigPath(id), {
      gatewayPort: 23_001, agentRoleId: "Example", messageAdapters: ["speech"], ...fields
    });
  }
  const bytes = () => [fs.readFileSync(file), fs.readFileSync(persona)];
  function migrate() {
    migrateLegacyConfigs(options);
    const before = bytes();
    migrateLegacyConfigs(options);
    assert.deepEqual(bytes(), before);
    const route = repo.readLegacyConnection(source)!;
    return { route, decide: (text: string) => decideSpeechPush(text, route.speechPushMode, route.speechTriggerKeywords) };
  }
  return { connector, migrate, persona, write };
}

test("a disabled hot profile cannot override the active connector's keyword gate", t => {
  const f = fixture(t);
  f.write(f.persona, { automationRules: [] });
  f.connector({ routeProfiles: [
    { id: "stale", agentRoleId: "Example", enabled: false, speechPushMode: "hot", speechTriggerKeywords: ["stale"] },
    active
  ] });
  const { route, decide } = f.migrate();
  assert.equal(route.routeProfiles?.[0].speechPushMode, "keyword");
  assert.deepEqual(route.routeProfiles?.[0].speechTriggerKeywords, ["Wake"]);
  assert.equal(decide("routine update").shouldNotifyAgent, false);
  assert.equal(decide("stale").shouldNotifyAgent, false);
  assert.equal(decide("WAKE up").reason, "keyword_matched");
});

test("an omitted root keyword list does not shadow an active profile, even on the default connector", t => {
  const f = fixture(t, "default");
  f.connector({ routeProfiles: [{ ...active, id: "Example__default" }] });
  const { route, decide } = f.migrate();
  assert.deepEqual(route.speechTriggerKeywords, ["Wake"]);
  assert.equal(decide("Wake").shouldNotifyAgent, true);
});

test("current switches and explicit empty keyword lists take precedence over legacy copies", t => {
  for (const source of ["role", "connector"]) {
    const f = fixture(t);
    f.write(f.persona, { automationRules: [], ...(source === "role" ? { speechTriggerKeywords: [] } : {}) });
    f.connector({ speechPushMode: "keyword", speechTriggerKeywords: source === "role" ? ["stale"] : [],
      routeProfiles: [{ ...active, speechPushMode: "hot" }] });
    const { route, decide } = f.migrate();
    assert.deepEqual(route.speechTriggerKeywords, []);
    assert.equal(decide("Wake stale").reason, "keyword_not_configured");
  }
  const f = fixture(t);
  f.write(f.persona, { automationRules: [], speechTriggerKeywords: ["current"] });
  f.connector({ speechPushMode: "hot", routeProfiles: [active] });
  const { route, decide } = f.migrate();
  assert.deepEqual(route.speechTriggerKeywords, ["current"]);
  assert.equal(decide("routine update").reason, "hot");
});

test("unresolved, disabled and foreign profiles cannot opt a local connector in to hot delivery", t => {
  for (const ref of [{ id: "other" }, { id: "main", agentRoleId: "Guest" },
    { id: "main", agentRoleDeviceId: "other-pc" }, { id: "main", enabled: false }, { id: "" }]) {
    const f = fixture(t);
    f.connector({ notificationRules: [speech], routeProfiles: [
      { agentRoleId: "Example", speechPushMode: "hot", speechTriggerKeywords: ["stale"], ...ref }
    ] });
    const { route, decide } = f.migrate();
    assert.deepEqual(route.speechTriggerKeywords, [], JSON.stringify(ref));
    assert.equal(decide("stale").shouldNotifyAgent, false, JSON.stringify(ref));
  }
});

test("an explicitly enabled hot profile belonging to this connector still works", t => {
  const f = fixture(t);
  f.connector({ routeProfiles: [{ ...active, id: "main", speechPushMode: "hot" }] });
  assert.equal(f.migrate().decide("routine update").reason, "hot");
});

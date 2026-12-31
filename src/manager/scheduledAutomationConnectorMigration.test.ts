import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { migrateLegacyConfigs, migrateScheduledAutomationConnector } from "./configMigration.js";
import { gatewayMessageAdapterTypes, gatewayRuntimeAdapterTypes, normalizePersonaAutomationRules, type GatewayDefinition } from "../shared/gatewayConfigModel.js";

function rule(id = "scheduled", sourceRouteIds?: string[]) {
  return { id, sourceRouteIds, trigger: { type: "schedule", schedule: { id: "original-time", type: "interval", intervalSeconds: 37 } }, action: { type: "deliver_agent", target: { kind: "recipient", recipientId: "primary" }, message: "original content" } };
}
function fixture(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-schedule-migration-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const options = { routeRoot: path.join(root, "route"), rolesRoot: path.join(root, "roles") };
  function write(file: string, value: unknown) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); }
  const persona = path.join(options.rolesRoot, "Example", "personaConfig.json");
  function route(id: string, extra = {}) { const file = path.join(options.routeRoot, id, "adapterConfig.json"); write(file, { agentRoleId: "Example", gatewayPort: 21000 + id.length, messageAdapters: ["heartbeat"], ...extra }); return file; }
  return { options, write, route, persona, read: (file: string) => JSON.parse(fs.readFileSync(file, "utf8")) };
}

test("schedule worker requires no message connector and respects rule/source/profile scope", () => {
  const gateway = { id: "main", automationScheduleSchemaVersion: 1, messageAdapters: [], automationRules: [rule()] } as unknown as GatewayDefinition;
  assert.deepEqual(gatewayRuntimeAdapterTypes(gateway), ["heartbeat"]);
  assert.deepEqual(gatewayRuntimeAdapterTypes({ ...gateway, automationScheduleSchemaVersion: undefined }), []);
  assert.deepEqual(gatewayRuntimeAdapterTypes({ ...gateway, automationScheduleSchemaVersion: undefined, messageAdapters: ["heartbeat"] }), ["heartbeat"]);
  assert.deepEqual(gatewayMessageAdapterTypes(gateway, new Set(["heartbeat"])), ["heartbeat"]);
  assert.deepEqual(gatewayMessageAdapterTypes(gateway, new Set()), []);
  assert.deepEqual(gatewayRuntimeAdapterTypes({ ...gateway, automationRules: [{ ...gateway.automationRules![0], enabled: false }] }), []);
  assert.deepEqual(gatewayRuntimeAdapterTypes({ ...gateway, automationRules: [rule("scoped", ["other"])] as any }), []);
  assert.deepEqual(gatewayRuntimeAdapterTypes({ ...gateway, routeProfiles: [{ id: "remote", agentRoleDeviceId: "remote-pc", automationRules: gateway.automationRules }] }), []);
  assert.deepEqual(gatewayRuntimeAdapterTypes({ id: "main", messageAdapters: ["heartbeat"] } as GatewayDefinition), []);
});

test("migration retains original active scope, ID, schedule, message, explicit off and busy inheritance", t => {
  const f = fixture(t);
  f.write(f.persona, { custom: "keep", automationRules: [rule(), rule("restricted", ["off", "absent"]), { ...rule("already-off"), enabled: false }] });
  const one = f.route("one", { enabled: false, heartbeatSkipWhenAgentBusy: true });
  f.route("two", { heartbeatSkipWhenAgentBusy: false });
  f.route("off", { messageAdaptersDisabled: ["heartbeat"] });
  migrateScheduledAutomationConnector(f.options);
  const value = f.read(f.persona);
  assert.equal(value.custom, "keep");
  assert.equal(value.automationScheduleSchemaVersion, 1);
  const [shared, restricted, off] = value.automationRules;
  assert.deepEqual(shared.sourceRouteIds, ["one", "two"]);
  assert.equal(shared.id, "scheduled");
  assert.equal(shared.trigger.schedule.intervalSeconds, 37);
  assert.equal(shared.trigger.schedule.skipWhenAgentBusy, undefined);
  assert.equal(shared.action.message, "original content");
  assert.equal(restricted.enabled, true);
  assert.deepEqual(restricted.sourceRouteIds, ["absent"]);
  assert.equal(off.enabled, false);
  assert.equal(f.read(one).heartbeatSkipWhenAgentBusy, true);
  assert.deepEqual(f.read(one).messageAdapters, []);
  const before = fs.readFileSync(f.persona);
  migrateScheduledAutomationConnector(f.options);
  assert.deepEqual(fs.readFileSync(f.persona), before);
  // A later explicit Automation edit is never disabled by retired connector state.
  value.automationRules.push(rule("new-rule")); f.write(f.persona, value);
  migrateScheduledAutomationConnector(f.options);
  assert.notEqual(f.read(f.persona).automationRules.at(-1).enabled, false);
});

test("disabled connector cannot awaken old schedules; uniform busy value becomes editable rule parameter", t => {
  const f = fixture(t);
  f.write(f.persona, { automationRules: [rule()] });
  f.route("main", { messageInputsDisabled: true });
  migrateScheduledAutomationConnector(f.options);
  assert.equal(f.read(f.persona).automationRules[0].enabled, false);
});

test("schedule normalization preserves explicit false, true and legacy inheritance", () => {
  const normalized = normalizePersonaAutomationRules([undefined, false, true].map((skipWhenAgentBusy, i) => ({ ...rule(String(i)), trigger: { type: "schedule", schedule: { ...rule().trigger.schedule, skipWhenAgentBusy } } })));
  assert.deepEqual(normalized.map(item => item.trigger.type === "schedule" ? item.trigger.schedule.skipWhenAgentBusy : null), [undefined, false, true]);
});


test("explicit maintenance preview is read-only, apply snapshots and restart preserves migrated route scope", async t => {
  const f = fixture(t);
  f.write(f.persona, { customExtension: "preserved", automationRules: [rule()] });
  f.route("one", { heartbeatSkipWhenAgentBusy: true, codexThreadId: "original-task", privateExtension: "preserved" });
  f.route("off", { messageAdaptersDisabled: ["heartbeat"] });
  const original = fs.readFileSync(f.persona);
  const { upgradePersonaMessageConfig, restorePersonaMessageConfig } = await import("./personaConfigUpgrade.js");
  const root = path.dirname(f.options.routeRoot);
  const preview = upgradePersonaMessageConfig({ mode: "scheduled_automation", root, routeRoot: f.options.routeRoot, rolesRoot: f.options.rolesRoot });
  assert.ok(preview.changedFiles > 0);
  assert.deepEqual(fs.readFileSync(f.persona), original);
  const applied = upgradePersonaMessageConfig({ mode: "scheduled_automation", root, routeRoot: f.options.routeRoot, rolesRoot: f.options.rolesRoot, apply: true, offline: true });
  assert.equal(applied.applied, true);
  assert.ok(applied.snapshot);
  const { ManagerConfigRepository } = await import("./configRepository.js");
  const repo = new ManagerConfigRepository({ rootDir: root, ...f.options, managerPort: 0 });
  const loaded = repo.readConfig().gateways;
  assert.equal(loaded.find(route => route.id === "one")?.automationScheduleSchemaVersion, 1);
  assert.deepEqual(gatewayRuntimeAdapterTypes(loaded.find(route => route.id === "one")!), ["heartbeat"]);
  assert.deepEqual(gatewayRuntimeAdapterTypes(loaded.find(route => route.id === "off")!), []);
  const migratedSchedule = f.read(f.persona).automationRules.find((item: any) => item.trigger.type === "schedule");
  assert.ok(migratedSchedule, JSON.stringify(f.read(f.persona).automationRules));
  assert.equal(migratedSchedule.id, "scheduled");
  assert.deepEqual(migratedSchedule.action.target, { kind: "recipient", recipientId: "primary" });
  assert.equal(f.read(f.persona).agentDeliveryConfigurationVersion, undefined, "Dedicated mode does not run Agent delivery migration");
  assert.equal(f.read(f.persona).automationRules.length, 1, "Dedicated mode does not backfill unrelated built-in automations");
  assert.equal(f.read(f.persona).customExtension, "preserved");
  const routeOne = f.read(path.join(f.options.routeRoot, "one", "adapterConfig.json"));
  assert.equal(routeOne.codexThreadId, "original-task");
  assert.equal(routeOne.privateExtension, "preserved");
  assert.equal(migratedSchedule.trigger.schedule.skipWhenAgentBusy, true);
  const again = upgradePersonaMessageConfig({ mode: "scheduled_automation", root, routeRoot: f.options.routeRoot, rolesRoot: f.options.rolesRoot });
  assert.equal(again.changedFiles, 0);
  restorePersonaMessageConfig(applied.snapshot!, true);
  assert.deepEqual(fs.readFileSync(f.persona), original);
});


test("full upgrade respects explicit empty Route automations and disabled profile rules over stale projections", async t => {
  const f = fixture(t);
  const stale = (id: string) => [{ id, enabled: true, routeKinds: ["private", "heartbeat"],
    agentTarget: { kind: "recipient", recipientId: "primary" }, template: "retired" }];
  f.write(f.persona, { automationRules: [], agentDeliveryConfigurationVersion: 1 });
  const adapter = f.route("main", {
    messageAdapters: ["napcat", "heartbeat"],
    automationRules: [], notificationRules: stale("retired-route"),
    routeProfiles: [{ id: "main", agentRoleId: "Example",
      automationRules: [{ ...rule("disabled"), enabled: false }], notificationRules: stale("retired-profile") }]
  });
  const before = [fs.readFileSync(f.persona), fs.readFileSync(adapter)];
  const { upgradePersonaMessageConfig, restorePersonaMessageConfig } = await import("./personaConfigUpgrade.js");
  const options = { root: path.dirname(f.options.routeRoot), ...f.options, mode: "full" as const };
  assert.ok(upgradePersonaMessageConfig(options).changedFiles > 0);
  assert.deepEqual([fs.readFileSync(f.persona), fs.readFileSync(adapter)], before);
  const applied = upgradePersonaMessageConfig({ ...options, apply: true, offline: true });
  assert.ok(applied.snapshot);
  const rules = normalizePersonaAutomationRules(f.read(f.persona).automationRules);
  assert.deepEqual(rules.map(item => [item.id, item.enabled]), [["disabled", false]]);
  const { ManagerConfigRepository } = await import("./configRepository.js");
  const repo = new ManagerConfigRepository({ rootDir: options.root, ...f.options, managerPort: 0 });
  const [gateway] = repo.readConfig({ createDirectories: false }).gateways;
  assert.deepEqual(gatewayRuntimeAdapterTypes(gateway), ["napcat"]);
  assert.deepEqual(gateway.notificationRules, []);
  assert.equal(upgradePersonaMessageConfig(options).changedFiles, 0);
  restorePersonaMessageConfig(applied.snapshot, true);
  assert.deepEqual([fs.readFileSync(f.persona), fs.readFileSync(adapter)], before);
});

test("an explicit Route rule list does not discard legacy-only rules from a separate profile", t => {
  const f = fixture(t);
  f.write(f.persona, { automationRules: [] });
  f.route("main", { automationRules: [], heartbeatIntervalSeconds: 75,
    notificationRules: [{ id: "retired", routeKinds: ["heartbeat"] }],
    routeProfiles: [{ id: "legacy", agentRoleId: "Example",
      notificationRules: [{ id: "keep", routeKinds: ["heartbeat"], template: "original" }] }]
  });
  migrateLegacyConfigs(f.options);
  const rules = normalizePersonaAutomationRules(f.read(f.persona).automationRules);
  assert.deepEqual(rules.map(item => item.id), ["keep", "scheduled-keep-legacy-interval"]);
  const scheduled = rules[1];
  assert.equal(scheduled.trigger.type === "schedule" && scheduled.trigger.schedule.intervalSeconds, 75);
  assert.deepEqual(scheduled.sourceRouteIds, ["main"]);
});

test("whole legacy migration keeps raw interval and the actual scheduled body rather than unused card text", t => {
  const f = fixture(t);
  f.write(f.persona, { agentDeliveryConfigurationVersion: 1, notificationRules: [{ id: "巡检", name: "旧巡检", routeKinds: ["heartbeat"], enabled: true, template: "旧模板" }] });
  f.route("main", { heartbeatIntervalSeconds: 60, heartbeatMessage: "旧卡片正文" });
  migrateLegacyConfigs(f.options);
  const scheduled = f.read(f.persona).automationRules.filter((item: any) => item.trigger.type === "schedule");
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].id, "scheduled-巡检-legacy-interval");
  assert.equal(scheduled[0].trigger.schedule.intervalSeconds, 60);
  assert.equal(scheduled[0].action.message, "定时计划触发：旧巡检 / 旧巡检");
  assert.equal(scheduled[0].action.template, "旧模板");
  assert.deepEqual(scheduled[0].sourceRouteIds, ["main"]);
  const before = fs.readFileSync(f.persona); migrateLegacyConfigs(f.options);
  assert.deepEqual(fs.readFileSync(f.persona), before);
});

test("different legacy Route intervals become scoped stable rules without overwriting an explicit automation", t => {
  const f = fixture(t);
  f.write(f.persona, { notificationRules: [{ id: "timer", routeKinds: ["heartbeat"], template: "legacy" }] });
  f.route("one", { heartbeatIntervalSeconds: 60 }); f.route("two", { heartbeatIntervalSeconds: 120 });
  migrateLegacyConfigs(f.options);
  const rules = f.read(f.persona).automationRules.filter((item: any) => item.trigger.type === "schedule");
  assert.equal(rules.length, 2);
  assert.deepEqual(rules.map((item: any) => [item.sourceRouteIds, item.trigger.schedule.intervalSeconds]), [[["one"], 60], [["two"], 120]]);
  assert.equal(rules[0].id, "scheduled-timer-legacy-interval"); assert.match(rules[1].id, /^scheduled-timer-legacy-interval-schedule-[0-9a-f]{10}$/);
});


test("nested profile legacy schedules preserve per-Route intervals, disabled tasks and original source restrictions", t => {
  const f = fixture(t); f.write(f.persona, { automationRules: [] });
  const notificationRules = [{ id: "nested", routeKinds: ["heartbeat"], sourceRouteIds: ["one", "two", "unavailable"], template: "nested original" }];
  for (const [id, interval] of [["one", 60], ["two", 120]] as const) f.route(id, { heartbeatIntervalSeconds: interval,
    routeProfiles: [{ id: `original-task-${id}`, agentRoleId: "Example", notificationRules },
      { id: "disabled-task", agentRoleId: "Example", enabled: false, notificationRules: [{ id: "off-profile", routeKinds: ["heartbeat"] }] }] });
  f.route("foreign", { heartbeatIntervalSeconds: 240, routeProfiles: [{ id: "original-foreign-task", agentRoleId: "Example", notificationRules }] });
  migrateLegacyConfigs(f.options);
  const rules = f.read(f.persona).automationRules.filter((item: any) => item.trigger.type === "schedule");
  const active = rules.filter((item: any) => item.id.startsWith("scheduled-nested"));
  assert.equal(active.length, 2);
  assert.deepEqual(active.map((item: any) => [item.sourceRouteIds, item.trigger.schedule.intervalSeconds]), [[["one"], 60], [["two"], 120]]);
  assert.ok(rules.filter((item: any) => item.id.startsWith("scheduled-off-profile")).every((item: any) => item.enabled === false));
  assert.ok(active.every((item: any) => item.action.template === "nested original"));
  assert.ok(active.every((item: any) => !item.sourceRouteIds.includes("foreign")));
  const before = fs.readFileSync(f.persona); migrateLegacyConfigs(f.options); assert.deepEqual(fs.readFileSync(f.persona), before);
});


test("dedicated mode requires modern structured rules and restores every file after partial failure", async t => {
  const f = fixture(t); f.write(f.persona, { automationRules: [rule()] }); const route = f.route("main");
  const { upgradePersonaMessageConfig } = await import("./personaConfigUpgrade.js");
  const options = { root: path.dirname(f.options.routeRoot), ...f.options, mode: "scheduled_automation" as const };
  const beforePersona = fs.readFileSync(f.persona); const beforeRoute = fs.readFileSync(route);
  assert.throws(() => upgradePersonaMessageConfig({ ...options, apply: true, offline: true,
    beforeWrite(index) { if (index === 1) throw new Error("injected schedule migration write failure"); } }), /restored/);
  assert.deepEqual(fs.readFileSync(f.persona), beforePersona); assert.deepEqual(fs.readFileSync(route), beforeRoute);
  f.write(f.persona, { notificationRules: [{ id: "legacy", routeKinds: ["heartbeat"] }] });
  const legacy = fs.readFileSync(f.persona);
  assert.throws(() => upgradePersonaMessageConfig(options), /Legacy persona rules require --mode full/);
  assert.deepEqual(fs.readFileSync(f.persona), legacy);
});


test("dedicated schedule migration preserves unrelated message rule contents and user extensions", t => {
  const f = fixture(t);
  const messageRule = { id: "message-original", customExtension: { keep: true }, enabled: false,
    trigger: { type: "message", routeKinds: ["private"], regex: "original" },
    action: { type: "deliver_agent", target: { kind: "recipient", recipientId: "primary" }, template: "original template" } };
  f.write(f.persona, { automationRules: [messageRule, { ...rule(), customExtension: "schedule-keep" }] }); f.route("main");
  migrateScheduledAutomationConnector(f.options);
  const rules = f.read(f.persona).automationRules;
  assert.deepEqual(rules[0], messageRule);
  assert.equal(rules[1].customExtension, "schedule-keep");
});


test("v2 preserves unavailable original scopes, removes known disabled sources and never creates an all-Route scope", t => {
  const f = fixture(t);
  const inputs = [rule("mixed", ["one", "off", "unknown-original-route"]), rule("only-off", ["off"]),
    rule("only-unknown", ["unknown-original-route"]), { ...rule("explicitly-disabled", ["one", "unknown-original-route"]), enabled: false }];
  f.write(f.persona, { automationRules: inputs });
  f.route("one", { heartbeatSkipWhenAgentBusy: true }); f.route("off", { messageAdaptersDisabled: ["heartbeat"] });
  migrateScheduledAutomationConnector(f.options);
  const [mixed, off, unknown, disabled] = f.read(f.persona).automationRules;
  assert.deepEqual(mixed.sourceRouteIds, ["one", "unknown-original-route"]); assert.equal(mixed.enabled, true);
  assert.equal(mixed.trigger.schedule.skipWhenAgentBusy, undefined, "An unknown original source keeps per-Route busy inheritance");
  assert.deepEqual(off.sourceRouteIds, ["off"]); assert.equal(off.enabled, false);
  assert.deepEqual(unknown.sourceRouteIds, ["unknown-original-route"]); assert.equal(unknown.enabled, true);
  assert.deepEqual(disabled.sourceRouteIds, ["one", "unknown-original-route"]); assert.equal(disabled.enabled, false);
  const bytes = fs.readFileSync(f.persona); migrateScheduledAutomationConnector(f.options); assert.deepEqual(fs.readFileSync(f.persona), bytes);
});

test("v2 preserves a nonempty unknown-only scope when no Route configuration is available", t => {
  const f = fixture(t); f.write(f.persona, { automationRules: [rule("recover-original", ["unknown-original-route"])] });
  migrateScheduledAutomationConnector(f.options);
  const value = f.read(f.persona).automationRules[0];
  assert.deepEqual(value.sourceRouteIds, ["unknown-original-route"]); assert.equal(value.enabled, true);
});

test("v2 dedicated mode changes only schedule controls and preserves nested action and target extensions", async t => {
  const f = fixture(t);
  const action = { type: "deliver_agent", message: "unchanged", template: "original template", customActionExtension: { keep: true, nested: [1, { x: "original" }] },
    target: { kind: "recipient", recipientId: "primary", customTargetExtension: { keep: "target-original" } } };
  const original = { ...rule("original-rule", ["main", "unknown-original-route"]), action,
    customRuleExtension: { original: true }, trigger: { type: "schedule", customTriggerExtension: "original-trigger",
      schedule: { ...rule().trigger.schedule, customScheduleExtension: { original: ["original"] } } } };
  f.write(f.persona, { automationRules: [original] }); f.route("main");
  const { upgradePersonaMessageConfig, restorePersonaMessageConfig } = await import("./personaConfigUpgrade.js");
  const options = { root: path.dirname(f.options.routeRoot), ...f.options, mode: "scheduled_automation" as const };
  const before = fs.readFileSync(f.persona); const preview = upgradePersonaMessageConfig(options);
  assert.ok(preview.changedFiles > 0); assert.deepEqual(fs.readFileSync(f.persona), before);
  const applied = upgradePersonaMessageConfig({ ...options, apply: true, offline: true });
  const migrated = f.read(f.persona).automationRules[0];
  assert.equal(migrated.id, "original-rule"); assert.deepEqual(migrated.action, action);
  assert.deepEqual(migrated.sourceRouteIds, ["main", "unknown-original-route"]);
  assert.deepEqual(migrated.customRuleExtension, original.customRuleExtension);
  assert.equal(migrated.trigger.customTriggerExtension, "original-trigger");
  assert.deepEqual(migrated.trigger.schedule.customScheduleExtension, original.trigger.schedule.customScheduleExtension);
  restorePersonaMessageConfig(applied.snapshot!, true); assert.deepEqual(fs.readFileSync(f.persona), before);
});

for (const mode of ["full", "scheduled_automation"] as const) {
  test(`${mode} accepts saved standalone accounts without binding a role or silencing defaults`, async t => {
    const f = fixture(t), root = path.dirname(f.options.routeRoot);
    const { ManagerConfigRepository } = await import("./configRepository.js");
    const { upgradePersonaMessageConfig, restorePersonaMessageConfig } = await import("./personaConfigUpgrade.js");
    const { readStartupRoute } = await import("./routeCatalogConnection.js");
    const opts = { ...f.options, root, mode };
    const repo = new ManagerConfigRepository({ ...f.options, rootDir: root, managerPort: 0 });
    repo.writeConfig({ gateways: [{ id: "Team__inbox", messageServiceConnection: true, gatewayPort: 23001, messageAdapters: ["wecom"] }] });
    const fresh = repo.adapterConfigPath("Team__inbox");
    const muted = repo.adapterConfigPath("inbox");
    f.write(muted, { messageServiceConnection: true, gatewayPort: 23002, messageAdapters: ["wecom"], routeProfiles: [{ id: "inbox", agentRoleId: "", automationRules: [] }], roleNotificationRules: {},
      automationScheduleSchemaVersion: 1, automationRules: [], notificationRules: [{ id: "stale", routeKinds: ["wecom_message"], template: "unused" }] });
    const active = repo.adapterConfigPath("timer");
    f.write(active, { messageServiceConnection: true, gatewayPort: 23003, messageAdapters: [],
      automationScheduleSchemaVersion: 1, automationRules: [rule("own", ["timer"])] });
    f.write(f.persona, { automationRules: [rule()], agentDeliveryConfigurationVersion: 1 });
    const legacy = f.route("main");
    const stable = [fresh, muted, active], before = stable.map(file => fs.readFileSync(file));
    const input = { ...f.options, rootDir: root, managerPort: 0, readOnly: true, requestId: "r", operationId: "r", attemptToken: "a", operation: { kind: "capture" as const } };
    const read = async () => {
      const rows = await Promise.all(["Team__inbox", "inbox", "timer"].map(id => readStartupRoute(input, id)));
      return rows.map(row => [row!.id, row!.agentRoleId, row!.notificationRules?.map(r => r.id), gatewayRuntimeAdapterTypes(row!)]);
    };
    const expected = [["Team__inbox", "", ["default-wecom"], ["wecom"]], ["inbox", "", [], ["wecom"]], ["timer", "", [], ["heartbeat"]]];
    assert.deepEqual(await read(), expected);
    assert.ok(upgradePersonaMessageConfig(opts).changedFiles >= 2);
    assert.deepEqual(stable.map(file => fs.readFileSync(file)), before);
    const done = upgradePersonaMessageConfig({ ...opts, apply: true, offline: true });
    assert.deepEqual(await read(), expected);
    assert.deepEqual(stable.map(file => fs.readFileSync(file)), before);
    assert.deepEqual(f.read(legacy).messageAdapters, []);
    assert.equal(fs.existsSync(path.join(f.options.rolesRoot, "Team")), false);
    assert.equal(upgradePersonaMessageConfig(opts).changedFiles, 0);
    restorePersonaMessageConfig(done.snapshot!, true);
    assert.deepEqual(stable.map(file => fs.readFileSync(file)), before);
  });

  test(`${mode} keeps the original live schedule after the connector moved into its role`, async t => {
    const f = fixture(t), root = path.dirname(f.options.routeRoot);
    const { discoverRoleConnectionUpgrades, prepareRoleConnectionMove } = await import("./roleConnectionUpgrade.js");
    const { upgradePersonaMessageConfig, restorePersonaMessageConfig } = await import("./personaConfigUpgrade.js");
    const { readStartupRoleConnection } = await import("./routeCatalogConnection.js");
    const opts = { ...f.options, root, rootDir: root, mode };
    f.write(f.persona, { agentDeliveryConfigurationVersion: 1, automationRules: [rule("moved")] });
    fs.writeFileSync(path.join(path.dirname(f.persona), "persona.md"), "# Fixture");
    const legacy = f.route("main", { messageAdapters: ["wecom", "heartbeat"], heartbeatSkipWhenAgentBusy: true, extension: { keep: true } });
    const [source] = discoverRoleConnectionUpgrades(opts);
    assert.ok(source?.inputFingerprint);
    prepareRoleConnectionMove(opts, "Example", source.inputFingerprint).move();
    const file = path.join(path.dirname(f.persona), "connections.json");
    const original = [file, f.persona].map(n => fs.readFileSync(n));
    const read = async () => (await readStartupRoleConnection({
      ...opts, managerPort: 0, readOnly: true, requestId: "r", operationId: "r", attemptToken: "a", operation: { kind: "capture" }
    }, "Example"))!;
    assert.deepEqual(gatewayRuntimeAdapterTypes(await read()), ["wecom", "heartbeat"]);
    const preview = upgradePersonaMessageConfig(opts);
    assert.deepEqual([file, f.persona].map(n => fs.readFileSync(n)), original);
    const applied = upgradePersonaMessageConfig({ ...opts, apply: true, offline: true });
    assert.equal(applied.changedFiles, preview.changedFiles);
    const gateway = await read();
    assert.deepEqual(gatewayRuntimeAdapterTypes(gateway), ["wecom", "heartbeat"]);
    assert.deepEqual(gateway.automationRules?.find(r => r.id === "moved")?.sourceRouteIds, ["main"]);
    assert.equal(f.read(f.persona).automationRules.find((r: { id: string }) => r.id === "moved").trigger.schedule.skipWhenAgentBusy, true);
    const next = f.read(file);
    assert.equal(next.runtimeId, "main");
    assert.deepEqual(next.messageAdapters, ["wecom"]);
    assert.deepEqual(next.extension, { keep: true });
    for (const key of ["id", "configName", "agentRoleId", "roleConnection"]) assert.equal(Object.hasOwn(next, key), false, key);
    assert.equal(fs.existsSync(legacy), false);
    assert.equal(upgradePersonaMessageConfig(opts).changedFiles, 0);
    restorePersonaMessageConfig(applied.snapshot!, true);
    assert.deepEqual([file, f.persona].map(n => fs.readFileSync(n)), original);
    assert.equal(fs.existsSync(legacy), false);
  });
}

test("full upgrade preserves a standalone account's own notification, schedule and other message defaults", async t => {
  const f = fixture(t), root = path.dirname(f.options.routeRoot);
  const { ManagerConfigRepository } = await import("./configRepository.js");
  const { upgradePersonaMessageConfig, restorePersonaMessageConfig } = await import("./personaConfigUpgrade.js");
  const opts = { root, ...f.options, mode: "full" as const };
  const repo = new ManagerConfigRepository({ ...f.options, rootDir: root, managerPort: 0 });
  const account = "Team__inbox", file = repo.adapterConfigPath(account);
  const custom = [{ id: "custom", enabled: true, routeKinds: ["heartbeat"], template: "original", agentTarget: { kind: "recipient", recipientId: "primary" } }];
  f.write(file, { messageServiceConnection: true, gatewayPort: 23004, messageAdapters: ["wecom", "heartbeat"],
    heartbeatIntervalSeconds: 67, routeProfiles: [{ id: account }], notificationRules: custom });
  const before = fs.readFileSync(file);
  const prior = repo.readLegacyConnection(account)!;
  assert.deepEqual(gatewayRuntimeAdapterTypes(prior), ["wecom", "heartbeat"]);
  const migrated = upgradePersonaMessageConfig({ ...opts, apply: true, offline: true });
  const active = repo.readLegacyConnection(account)!;
  assert.deepEqual(gatewayRuntimeAdapterTypes(active), ["wecom", "heartbeat"]);
  assert.deepEqual(active.notificationRules?.map(rule => rule.id), ["custom", "default-wecom"]);
  assert.deepEqual(f.read(file).notificationRules, custom);
  const timer = active.automationRules?.find(rule => rule.trigger.type === "schedule");
  assert.equal(timer?.trigger.type === "schedule" && timer.trigger.schedule.intervalSeconds, 67);
  assert.deepEqual(timer?.sourceRouteIds, [account]);
  assert.equal(timer?.action.type === "deliver_agent" && timer.action.template, "original");
  assert.equal(upgradePersonaMessageConfig(opts).changedFiles, 0);
  restorePersonaMessageConfig(migrated.snapshot!, true);
  assert.deepEqual(fs.readFileSync(file), before);
});

test("an existing role's empty automation list wins over dormant copies stored by a connection move", async t => {
  const f = fixture(t), root = path.dirname(f.options.routeRoot);
  const { ManagerConfigRepository } = await import("./configRepository.js");
  const { upgradePersonaMessageConfig, restorePersonaMessageConfig } = await import("./personaConfigUpgrade.js");
  const file = path.join(path.dirname(f.persona), "connections.json");
  f.write(f.persona, { agentDeliveryConfigurationVersion: 1, automationRules: [] });
  const settings = { gatewayPort: 23001, messageAdapters: ["wecom", "heartbeat"], automationRules: [rule("retired")],
    notificationRules: [{ id: "retired-message", routeKinds: ["heartbeat"] }],
    routeProfiles: [{ id: "old", agentRoleId: "Example", automationRules: [rule("retired-profile")] }] };
  f.write(file, settings);
  const persisted = f.read(file);
  const opts = { root, ...f.options, mode: "full" as const };
  const repo = new ManagerConfigRepository({ rootDir: root, ...f.options, managerPort: 0 });
  assert.deepEqual(repo.readRoleConnection("Example")!.automationRules, []);
  const initial = fs.readFileSync(file);
  const applied = upgradePersonaMessageConfig({ ...opts, apply: true, offline: true });
  const live = repo.readRoleConnection("Example")!;
  assert.deepEqual(live.automationRules, []);
  assert.deepEqual(gatewayRuntimeAdapterTypes(live), ["wecom"]);
  const stored = f.read(file);
  assert.deepEqual(stored.automationRules, persisted.automationRules);
  assert.deepEqual(stored.routeProfiles, persisted.routeProfiles);
  assert.equal(stored.runtimeId, undefined);
  assert.equal(upgradePersonaMessageConfig(opts).changedFiles, 0);
  restorePersonaMessageConfig(applied.snapshot!, true);
  assert.deepEqual(fs.readFileSync(file), initial);
});

test("a moved connector with an embedded schedule and no role config requires whole migration before retiring heartbeat", async t => {
  const f = fixture(t), root = path.dirname(f.options.routeRoot);
  const { ManagerConfigRepository } = await import("./configRepository.js");
  const { upgradePersonaMessageConfig, restorePersonaMessageConfig } = await import("./personaConfigUpgrade.js");
  const file = path.join(path.dirname(f.persona), "connections.json");
  f.write(file, { runtimeId: "original", gatewayPort: 23001, messageAdapters: ["heartbeat"], automationRules: [rule("live")] });
  const repo = new ManagerConfigRepository({ rootDir: root, ...f.options, managerPort: 0 });
  const opts = { root, ...f.options, apply: true, offline: true };
  const initial = fs.readFileSync(file);
  assert.deepEqual(gatewayRuntimeAdapterTypes(repo.readRoleConnection("Example")!), ["heartbeat"]);
  assert.throws(() => upgradePersonaMessageConfig({ ...opts, mode: "scheduled_automation" }), /--mode full/);
  assert.deepEqual(fs.readFileSync(file), initial);
  const done = upgradePersonaMessageConfig({ ...opts, mode: "full" });
  assert.deepEqual(gatewayRuntimeAdapterTypes(repo.readRoleConnection("Example")!), ["heartbeat"]);
  assert.deepEqual(f.read(f.persona).automationRules.find((r: { id: string }) => r.id === "live").sourceRouteIds, ["original"]);
  restorePersonaMessageConfig(done.snapshot!, true);
  assert.deepEqual(fs.readFileSync(file), initial);
  assert.equal(fs.existsSync(f.persona), false);
});

test("a moved connection keeps its saved session, explicit primary and implicit pool selection separate", async t => {
  const f = fixture(t), root = path.dirname(f.options.routeRoot);
  const { upgradePersonaMessageConfig, restorePersonaMessageConfig } = await import("./personaConfigUpgrade.js");
  const { ManagerConfigRepository } = await import("./configRepository.js");
  const file = path.join(path.dirname(f.persona), "connections.json");
  const target = { kind: "session", agentTargetId: "local:codex", agentAdapter: "codex",
    sessionId: "saved-task", sessionName: "Inbox review", workspace: "/fixture", sendTiming: "queue" };
  f.write(file, { runtimeId: "original", gatewayPort: 23001, messageAdapters: ["heartbeat"],
    agentAdapters: ["codex"], primaryAgentAdapter: "codex", messageProcessingAgents: { codex: { enabled: true } },
    automationRules: [
      { ...rule("fixed"), action: { ...rule().action, target } },
      { ...rule("paused"), enabled: false },
      { ...rule("implicit"), action: { type: "deliver_agent", message: "legacy" } }
    ] });
  const before = fs.readFileSync(file);
  const opts = { root, ...f.options, mode: "full" as const };
  const repo = new ManagerConfigRepository({ rootDir: root, ...f.options, managerPort: 0 });
  const liveTarget = () => {
    const action = repo.readRoleConnection("Example")!.automationRules!.find(item => item.id === "fixed")!.action;
    return action.type === "deliver_agent" && action.target;
  };
  assert.deepEqual(liveTarget(), target);
  assert.ok(upgradePersonaMessageConfig(opts).changedFiles > 0);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(fs.existsSync(f.persona), false);
  const result = upgradePersonaMessageConfig({ ...opts, apply: true, offline: true });
  const saved = normalizePersonaAutomationRules(f.read(f.persona).automationRules).filter(item => item.trigger.type === "schedule");
  assert.deepEqual(saved.map(item => [item.id, item.enabled, item.sourceRouteIds,
    item.action.type === "deliver_agent" && item.action.target]), [
    ["fixed", true, ["original"], target],
    ["paused", false, ["original"], { kind: "recipient", recipientId: "primary" }],
    ["implicit", true, ["original"], { kind: "recipient", recipientId: "message-processing" }]
  ]);
  assert.deepEqual(liveTarget(), target);
  assert.equal(upgradePersonaMessageConfig(opts).changedFiles, 0);
  restorePersonaMessageConfig(result.snapshot!, true);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(fs.existsSync(f.persona), false);
});

test("a moved target follows its scoped variant when a second connection uses the same rule ID", async t => {
  const f = fixture(t), root = path.dirname(f.options.routeRoot);
  const { upgradePersonaMessageConfig } = await import("./personaConfigUpgrade.js");
  f.route("first", { messageServiceConnection: true, automationRules: [
    { ...rule("shared"), action: { type: "deliver_agent", message: "implicit" } }
  ] });
  const target = { kind: "session", agentAdapter: "codex", agentTargetId: "local:codex",
    sessionId: "second-task", sessionName: "Second", workspace: "/second" };
  f.write(path.join(path.dirname(f.persona), "connections.json"), { runtimeId: "second", gatewayPort: 23001,
    messageAdapters: ["heartbeat"], automationRules: [{ ...rule("shared"), action: { ...rule().action, target } }] });
  upgradePersonaMessageConfig({ root, ...f.options, mode: "full", apply: true, offline: true });
  const saved = normalizePersonaAutomationRules(f.read(f.persona).automationRules).filter(item => item.trigger.type === "schedule");
  assert.equal(saved.length, 2);
  const destination = (source: string) => {
    const item = saved.find(entry => entry.sourceRouteIds?.length === 1 && entry.sourceRouteIds[0] === source);
    return item?.action.type === "deliver_agent" && item.action.target;
  };
  assert.deepEqual(destination("first"), { kind: "recipient", recipientId: "primary" });
  assert.deepEqual(destination("second"), target);
});

test("duplicate, malformed and ambiguous connector ownership fail before a write", async t => {
  const f = fixture(t), root = path.dirname(f.options.routeRoot);
  const { upgradePersonaMessageConfig } = await import("./personaConfigUpgrade.js");
  const opts = { root, ...f.options, mode: "full" as const, apply: true, offline: true };
  const file = path.join(path.dirname(f.persona), "connections.json");
  const legacy = f.route("main");
  const before = fs.readFileSync(legacy);
  f.write(file, { runtimeId: "main", gatewayPort: 23001 });
  assert.throws(() => upgradePersonaMessageConfig(opts), /Duplicate connection/);
  f.write(file, { runtimeId: "../main", gatewayPort: 23001 });
  assert.throws(() => upgradePersonaMessageConfig(opts), /Invalid role connection/);
  f.write(file, { runtimeId: "other", agentRoleDeviceId: "peer", gatewayPort: 23001 });
  assert.throws(() => upgradePersonaMessageConfig(opts), /Invalid role connection/);
  assert.deepEqual(fs.readFileSync(legacy), before);
  fs.unlinkSync(file);
  f.write(legacy, { messageServiceConnection: true, gatewayPort: 23001, automationRules: [],
    routeProfiles: [{ id: "old", agentRoleId: "Other", notificationRules: [] }] });
  assert.throws(() => upgradePersonaMessageConfig(opts), /Unbound Route/);
  assert.equal(fs.existsSync(path.join(f.options.rolesRoot, "Other")), false);
});

test("a moved connection's migrated marker keeps its existing role schedule active without the old adapter", async t => {
  const f = fixture(t), root = path.dirname(f.options.routeRoot);
  const { ManagerConfigRepository } = await import("./configRepository.js");
  const { upgradePersonaMessageConfig } = await import("./personaConfigUpgrade.js");
  const file = path.join(path.dirname(f.persona), "connections.json");
  f.write(f.persona, { agentDeliveryConfigurationVersion: 1, automationRules: [rule("running")] });
  f.write(file, { runtimeId: "active", gatewayPort: 23001, messageAdapters: [], automationScheduleSchemaVersion: 1 });
  const repo = new ManagerConfigRepository({ rootDir: root, ...f.options, managerPort: 0 });
  assert.deepEqual(gatewayRuntimeAdapterTypes(repo.readRoleConnection("Example")!), ["heartbeat"]);
  const before = repo.readConfig();
  before.gateways[0]!.gatewayPort = 23002;
  repo.writeConfig(before);
  assert.equal(f.read(file).automationScheduleSchemaVersion, 1);
  assert.deepEqual(gatewayRuntimeAdapterTypes(repo.readRoleConnection("Example")!), ["heartbeat"]);
  upgradePersonaMessageConfig({ root, ...f.options, mode: "scheduled_automation", apply: true, offline: true });
  const current = repo.readRoleConnection("Example")!;
  assert.deepEqual(gatewayRuntimeAdapterTypes(current), ["heartbeat"]);
  assert.deepEqual(current.automationRules?.find(r => r.id === "running")?.sourceRouteIds, ["active"]);
});

function projectedMessage(id: string, routeKinds = ["wecom_message"]) {
  return { id, enabled: true, routeKinds,
    agentTarget: { kind: "recipient", recipientId: "primary" }, template: "" };
}
function messageAutomation(id: string) {
  return { id, enabled: true, trigger: { type: "message", routeKinds: ["wecom_message"] },
    action: { type: "deliver_agent", target: { kind: "recipient", recipientId: "primary" }, template: "" } };
}
test("full upgrades reject malformed account and profile rules before consuming old notifications", async t => {
  const { upgradePersonaMessageConfig } = await import("./personaConfigUpgrade.js");
  const invalid = { automationRules: { broken: true }, notificationRules: [projectedMessage("retired")] };
  for (const layout of ["adapter", "profile", "moved"]) {
    const f = fixture(t), root = path.dirname(f.options.routeRoot);
    const file = layout === "moved" ? path.join(path.dirname(f.persona), "connections.json")
      : f.route("main", { messageAdapters: ["wecom"], ...(layout === "profile"
        ? { routeProfiles: [{ id: "main", agentRoleId: "Example", ...invalid }] } : invalid) });
    if (layout === "moved") f.write(file, { runtimeId: "main", gatewayPort: 23001, messageAdapters: ["wecom"], ...invalid });
    else f.write(f.persona, { agentDeliveryConfigurationVersion: 1, automationRules: [] });
    const snapshot = () => [fs.readFileSync(file), fs.existsSync(f.persona) ? fs.readFileSync(f.persona) : null];
    const before = snapshot();
    for (const apply of [false, true]) {
      assert.throws(() => upgradePersonaMessageConfig({ root, ...f.options, apply, offline: true }), /Invalid automationRules/, layout);
      assert.deepEqual(snapshot(), before);
    }
  }
});

test("heartbeat retirement cannot normalize a malformed independent list into an empty one", async t => {
  const { upgradePersonaMessageConfig } = await import("./personaConfigUpgrade.js");
  const f = fixture(t), root = path.dirname(f.options.routeRoot);
  const opts = { root, ...f.options, apply: true, offline: true };
  const account = { messageServiceConnection: true, gatewayPort: 23001, automationRules: null };
  const file = f.route("inbox");
  for (const mode of ["full", "scheduled_automation"] as const) {
    f.write(file, { ...account, messageAdapters: ["wecom", "heartbeat"],
      ...(mode === "full" ? { notificationRules: [projectedMessage("retired", ["heartbeat"])] } : {}) });
    const before = fs.readFileSync(file);
    assert.throws(() => upgradePersonaMessageConfig({ ...opts, mode }), /Invalid automationRules/);
    assert.deepEqual(fs.readFileSync(file), before);
  }
  f.write(file, { ...account, messageAdapters: ["wecom"] });
  const before = fs.readFileSync(file);
  assert.equal(upgradePersonaMessageConfig(opts).changedFiles, 0);
  assert.deepEqual(fs.readFileSync(file), before);
});

test("a role's own rules keep a malformed dormant connection copy out of migration", async t => {
  const { upgradePersonaMessageConfig } = await import("./personaConfigUpgrade.js");
  const f = fixture(t), root = path.dirname(f.options.routeRoot);
  const file = path.join(path.dirname(f.persona), "connections.json");
  f.write(f.persona, { agentDeliveryConfigurationVersion: 1, automationRules: [] });
  f.write(file, { gatewayPort: 23001, messageAdapters: ["wecom", "heartbeat"],
    automationRules: "broken", notificationRules: [projectedMessage("retired")] });
  assert.ok(upgradePersonaMessageConfig({ root, ...f.options, apply: true, offline: true }).applied);
  assert.deepEqual(f.read(f.persona).automationRules, []);
  assert.equal(f.read(file).automationRules, "broken");
  assert.deepEqual(f.read(file).messageAdapters, ["wecom"]);
});

test("the compatibility role map cannot repopulate an explicitly empty automation list", t => {
  const f = fixture(t);
  f.write(f.persona, { automationRules: [], agentDeliveryConfigurationVersion: 1 });
  f.route("main", { messageAdapters: ["wecom"], automationRules: [],
    roleNotificationRules: { main: [projectedMessage("stale")], Example__main: [projectedMessage("stale-alias")] } });
  migrateLegacyConfigs(f.options);
  assert.deepEqual(f.read(f.persona).automationRules, []);
  migrateLegacyConfigs(f.options);
  assert.deepEqual(f.read(f.persona).automationRules, []);
});

test("a disabled profile cannot become an active rule of every connector in a role", t => {
  const f = fixture(t);
  f.write(f.persona, { automationRules: [messageAutomation("other")], agentDeliveryConfigurationVersion: 1 });
  f.route("first", { messageAdapters: ["wecom"], routeProfiles: [
    { id: "first", agentRoleId: "Example", enabled: false, automationRules: [messageAutomation("paused")] }
  ] });
  f.route("another", { messageAdapters: ["wecom"] });
  migrateLegacyConfigs(f.options);
  const rules = normalizePersonaAutomationRules(f.read(f.persona).automationRules);
  assert.equal(rules.find(rule => rule.id === "other")?.enabled, true);
  assert.equal(rules.find(rule => rule.id === "paused")?.enabled, false);
  assert.deepEqual(rules.find(rule => rule.id === "paused")?.sourceRouteIds, ["first"]);
});

test("the profile's own list wins over its obsolete role projection, even when empty", t => {
  const f = fixture(t);
  f.write(f.persona, { automationRules: [], agentDeliveryConfigurationVersion: 1 });
  f.route("main", { messageAdapters: ["wecom"], routeProfiles: [{ id: "main", agentRoleId: "Example", automationRules: [] }],
    roleNotificationRules: { main: [projectedMessage("obsolete")] } });
  migrateLegacyConfigs(f.options);
  assert.deepEqual(f.read(f.persona).automationRules, []);
});

test("a role with an explicit rule list cannot inherit removed local legacy messages", t => {
  const f = fixture(t);
  f.write(f.persona, { automationRules: [], agentDeliveryConfigurationVersion: 1 });
  f.write(path.join(path.dirname(f.persona), "roleMessageConfig.json"), {
    notificationRules: [projectedMessage("local-stale", ["wecom_message", "heartbeat"])]
  });
  f.route("main", { messageAdapters: ["wecom", "heartbeat"] });
  migrateLegacyConfigs(f.options);
  assert.deepEqual(f.read(f.persona).automationRules, []);
});

test("a legacy profile with its own local owner keeps its rule and is scoped to that source", t => {
  const f = fixture(t);
  f.write(f.persona, { automationRules: [] });
  f.route("first", { messageAdapters: ["wecom"], routeProfiles: [
    { id: "first", agentRoleId: "Guest", notificationRules: [projectedMessage("guest")] }
  ], automationRules: [] });
  migrateLegacyConfigs(f.options);
  assert.deepEqual(f.read(f.persona).automationRules, []);
  const other = path.join(f.options.rolesRoot, "Guest", "personaConfig.json");
  const rules = normalizePersonaAutomationRules(f.read(other).automationRules);
  const kept = rules.find(rule => rule.id === "guest");
  assert.equal(kept?.enabled, true);
  assert.deepEqual(kept?.sourceRouteIds, ["first"]);
});

test("shared profile IDs retain active sources without promoting a paused connector", t => {
  const f = fixture(t);
  f.write(f.persona, { automationRules: [messageAutomation("owned")] });
  for (const id of ["first", "second", "third"]) {
    f.route(id, { messageAdapters: ["wecom"], routeProfiles: [{
      id, enabled: id !== "second", agentRoleId: "Example",
      automationRules: [messageAutomation("shared"), { ...messageAutomation("owned"), enabled: false }]
    }] });
  }
  migrateLegacyConfigs(f.options);
  const before = fs.readFileSync(f.persona);
  const rules = normalizePersonaAutomationRules(f.read(f.persona).automationRules);
  assert.equal(rules.find(rule => rule.id === "owned")?.enabled, true);
  const scoped = rules.filter(rule => rule.id.startsWith("shared"));
  assert.deepEqual(scoped.map(rule => [rule.enabled, rule.sourceRouteIds]), [[true, ["first", "third"]], [false, ["second"]]]);
  migrateLegacyConfigs(f.options);
  assert.deepEqual(fs.readFileSync(f.persona), before);
});

test("an independent account's obsolete role profile cannot create a local rule on capture", t => {
  const f = fixture(t);
  f.write(f.persona, { automationRules: [] });
  f.route("solo", { agentRoleId: "", messageServiceConnection: true, messageAdapters: ["wecom"],
    routeProfiles: [{ id: "solo", agentRoleId: "Example", automationRules: [messageAutomation("orphan"), rule("orphan-time")] }] });
  migrateLegacyConfigs(f.options);
  assert.deepEqual(f.read(f.persona).automationRules, []);
});

test("an explicit connector rule list suppresses its matching profile and qualified projections", t => {
  const f = fixture(t);
  f.write(f.persona, { automationRules: [], agentDeliveryConfigurationVersion: 1 });
  f.route("main", { messageAdapters: ["wecom"], automationRules: [],
    routeProfiles: [{ id: "Example__main", agentRoleId: "Example", notificationRules: [projectedMessage("obsolete")] }] });
  f.route("inbox", { messageAdapters: ["wecom"], automationRules: [{ ...messageAutomation("paused"), enabled: false }],
    routeProfiles: [{ id: "inbox", agentRoleId: "Example", automationRules: [messageAutomation("paused")] }] });
  migrateLegacyConfigs(f.options);
  const rules = normalizePersonaAutomationRules(f.read(f.persona).automationRules);
  assert.deepEqual(rules.map(r => [r.id, r.enabled]), [["paused", false]]);
});

test("a profile-owned key never falls through to the previous local role", t => {
  const f = fixture(t);
  f.write(f.persona, { automationRules: [] });
  const guest = path.join(f.options.rolesRoot, "Guest", "personaConfig.json");
  f.write(guest, { automationRules: [] });
  f.route("first", { messageAdapters: ["wecom"],
    routeProfiles: [{ id: "first", agentRoleId: "Guest", enabled: false, automationRules: [] }],
    roleNotificationRules: { first: [projectedMessage("stale")] } });
  f.route("second", { messageAdapters: ["wecom"],
    routeProfiles: [{ id: "Guest__second", agentRoleId: "Guest", automationRules: [] }],
    roleNotificationRules: { Guest__second: [projectedMessage("other-stale")] } });
  migrateLegacyConfigs(f.options);
  assert.deepEqual(f.read(f.persona).automationRules, []);
  assert.deepEqual(f.read(guest).automationRules, []);
});

test("old ownerless connection maps cannot create or refill a local role on startup", t => {
  const f = fixture(t);
  f.write(f.persona, { automationRules: [] });
  f.route("orphan", { agentRoleId: "", messageAdapters: ["wecom"],
    roleNotificationRules: { Example__orphan: [projectedMessage("orphan-map")] } });
  migrateLegacyConfigs(f.options);
  f.write(f.persona, { automationRules: [], automationScheduleSchemaVersion: 1 });
  migrateLegacyConfigs(f.options);
  assert.deepEqual(f.read(f.persona).automationRules, []);
});

test("a standalone profile cannot override a same-ID rule scoped to a different connector", t => {
  const f = fixture(t);
  f.write(f.persona, { automationRules: [] });
  f.route("first", { messageAdapters: ["wecom"],
    automationRules: [{ ...messageAutomation("shared"), sourceRouteIds: ["first"] }] });
  f.route("second", { messageAdapters: ["wecom"], routeProfiles: [{
    id: "other-profile", agentRoleId: "Example", enabled: false, automationRules: [messageAutomation("shared")]
  }] });
  migrateLegacyConfigs(f.options);
  const rules = normalizePersonaAutomationRules(f.read(f.persona).automationRules);
  assert.deepEqual(rules.map(r => [r.enabled, r.sourceRouteIds]), [[true, ["first"]], [false, ["second"]]]);
  const one = fs.readFileSync(f.persona);
  migrateLegacyConfigs(f.options);
  assert.deepEqual(fs.readFileSync(f.persona), one);
});

test("source-specific rules with different templates survive a full preview, upgrade and restore", async t => {
  const f = fixture(t);
  f.write(f.persona, { automationRules: [], agentDeliveryConfigurationVersion: 1 });
  const routes = ["one", "two"].map(id => f.route(id, { messageAdapters: ["wecom"],
    notificationRules: [{ ...projectedMessage("custom"), template: id }] }));
  const files = [f.persona, ...routes];
  const read = () => files.map(file => fs.readFileSync(file));
  const before = read();
  const { upgradePersonaMessageConfig, restorePersonaMessageConfig } = await import("./personaConfigUpgrade.js");
  const options = { root: path.dirname(f.options.routeRoot), ...f.options, mode: "full" as const };
  assert.ok(upgradePersonaMessageConfig(options).changedFiles > 0);
  assert.deepEqual(read(), before);
  const applied = upgradePersonaMessageConfig({ ...options, apply: true, offline: true });
  assert.ok(applied.snapshot);
  const rules = normalizePersonaAutomationRules(f.read(f.persona).automationRules);
  assert.deepEqual(rules.map(r => [r.action.type === "deliver_agent" && r.action.template, r.sourceRouteIds]), [["one", ["one"]], ["two", ["two"]]]);
  assert.equal(upgradePersonaMessageConfig(options).changedFiles, 0);
  restorePersonaMessageConfig(applied.snapshot, true);
  assert.deepEqual(read(), before);
});

test("a legacy timer entering an already upgraded role cannot bypass connector opt-in", t => {
  const f = fixture(t);
  f.write(f.persona, { automationRules: [rule("current")], automationScheduleSchemaVersion: 1 });
  f.route("first", { messageAdapters: ["wecom"], routeProfiles: [
    { id: "legacy-first", agentRoleId: "Example", automationRules: [rule("retired")] }
  ] });
  f.route("other", { messageAdapters: ["wecom"] });
  f.route("third", { messageAdapters: ["heartbeat"], routeProfiles: [
    { id: "legacy-third", agentRoleId: "Example", automationRules: [rule("third-only")] }
  ] });
  migrateLegacyConfigs(f.options);
  const rules = normalizePersonaAutomationRules(f.read(f.persona).automationRules);
  const found = (id: string) => rules.find(r => r.id === id);
  assert.equal(found("current")?.enabled, true);
  assert.equal(found("retired")?.enabled, false);
  assert.equal(found("third-only")?.enabled, true);
  assert.deepEqual(found("third-only")?.sourceRouteIds, ["third"]);
});

test("a projected legacy rule with an explicit source never spreads to other connections", t => {
  const f = fixture(t);
  f.write(f.persona, { automationRules: [] });
  f.route("one", { messageAdapters: ["wecom"], roleNotificationRules: { Example__one: [projectedMessage("local")] } });
  f.route("two", { messageAdapters: ["wecom"] });
  migrateLegacyConfigs(f.options);
  const rules = normalizePersonaAutomationRules(f.read(f.persona).automationRules);
  assert.deepEqual(rules.map(rule => [rule.id, rule.sourceRouteIds]), [["local", ["one"]]]);
});

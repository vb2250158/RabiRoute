import {normalizeComputerSettings as normalizeSettingsForAssertion} from "../../apps/rabi-agent/lib/computer-control-contract.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { connectorWriteDefinition, ManagerConfigRepository } from "./configRepository.js";
import { localPersonaRuntimeForDelivery } from "./localPersonaOwner.js";
import {
  DEFAULT_RECENT_MESSAGE_LIMIT,
  gatewayRuntimeAdapterTypes,
  normalizeCodexHookSettings,
  type GatewayDefinition
} from "../shared/gatewayConfigModel.js";

function makeTempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-manager-repo-"));
}

function writeJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), "utf8");
}

test("a saved message endpoint can link to an existing role without replacing its primary connection", () => {
  const rootDir = makeTempRoot();
  try {
    const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
    writeJson(repo.adapterConfigPath("primary"), { id: "primary", configName: "primary", gatewayPort: 23001,
      agentRoleId: "LocalRole", roleConnection: true, messageAdapters: ["rolePanel"] });
    const initial = repo.readConfig();
    initial.gateways.push({ id: "wecom-endpoint", configName: "wecom-endpoint", gatewayPort: 23002,
      messageServiceConnection: true, messageAdapters: ["wecom"], wecomBotId: "fixture-bot", wecomBotSecret: "fixture-secret" });
    repo.writeConfig(initial, { configName: "wecom-endpoint", previousId: "wecom-endpoint" });
    const saved = repo.readConfig();
    const standalone = saved.gateways.find(route => route.id === "wecom-endpoint")!;
    assert.equal(Boolean(standalone.agentRoleId), false);
    assert.throws(() => localPersonaRuntimeForDelivery([{ definition: standalone }], "Rabi", standalone.id, () => "Rabi"), /not bound/);
    standalone.agentRoleId = "LocalRole";
    standalone.agentRoleFile = "persona.md";
    repo.writeConfig(saved, { configName: "wecom-endpoint", previousId: "wecom-endpoint" });
    const entries = repo.readConfig().gateways.map(definition => ({ definition }));
    const roleOf = (definition: GatewayDefinition) => definition.agentRoleId || '';
    assert.equal(localPersonaRuntimeForDelivery(entries, "LocalRole", "", roleOf).definition.id, "primary");
    const linked = localPersonaRuntimeForDelivery(entries, "LocalRole", "wecom-endpoint", roleOf).definition;
    assert.deepEqual([linked.id, linked.messageAdapters, linked.wecomBotId, linked.wecomBotSecret, linked.messageServiceConnection],
      ["wecom-endpoint", ["wecom"], "fixture-bot", "fixture-secret", true]);
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test("scoped Route saves preserve unrelated legacy delivery rules without validating or rewriting them", () => {
  const rootDir = makeTempRoot();
  try {
    const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
    const current = { id: "current", configName: "current", gatewayPort: 23001, agentRoleId: "Current" };
    const legacyRule = { id: "legacy", trigger: { type: "message", routeKinds: ["private"] }, action: { type: "deliver_agent", template: "keep" } };
    const otherPath = repo.adapterConfigPath("other");
    const personaPath = repo.personaConfigPath("Other");
    writeJson(repo.adapterConfigPath("current"), current);
    writeJson(otherPath, { gatewayPort: 23002, agentRoleId: "Other" });
    writeJson(personaPath, { automationRules: [legacyRule] });
    const otherBefore = fs.readFileSync(otherPath);
    const personaBefore = fs.readFileSync(personaPath);
    const config = repo.readConfig();
    const selected = config.gateways.find(route => route.id === "current")!;
    selected.agentAdapters = ["codex", "grokBot"];
    repo.writeConfig(config, { configName: "current", previousId: "current" });
    assert.deepEqual(JSON.parse(fs.readFileSync(repo.adapterConfigPath("current"), "utf8")).agentAdapters, ["codex", "grokBot"]);
    assert.deepEqual(fs.readFileSync(otherPath), otherBefore);
    assert.deepEqual(fs.readFileSync(personaPath), personaBefore);
    assert.throws(() => repo.writeConfig(config), /Agent delivery target is required/);
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test("remote persona references save and reload without reading or overwriting same-name local configuration", async () => {
  const rootDir = makeTempRoot();
  try {
    const personaPath = path.join(rootDir, "data", "roles", "Shared", "personaConfig.json");
    writeJson(personaPath, { notificationRules: [{ id: "local-only", routeKinds: ["private"], template: "local persona" }], unrelatedSetting: { keep: true } });
    const localBefore = fs.readFileSync(personaPath, "utf8");
    const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
    repo.writeConfig({ gateways: [{
      id: "remote-route", gatewayPort: 23_001, agentRoleId: "Shared", agentRoleDeviceId: "pc-target",
      messageAdapters: ["heartbeat"], remoteAgentDefaultCwd: "projects/example",
      notificationRules: [{ id: "remote-copy", routeKinds: ["private"], template: "must not persist" }],
      codexHooks: normalizeCodexHookSettings({ sessionContextEnabled: false }), languageStyle: { styleSkillUrl: "https://example.com/style/SKILL.md" }, recentMessageLimit: 41
    }] });
    const loaded = repo.readConfig().gateways[0];
    assert.equal(loaded.agentRoleId, "Shared");
    assert.equal(loaded.agentRoleDeviceId, "pc-target");
    assert.equal(loaded.remoteAgentDefaultCwd, "projects/example");
    assert.equal(loaded.notificationRules?.some(rule => rule.id === "local-only" || rule.id === "remote-copy"), false);
    assert.deepEqual(repo.readRoleMessageConfig("Shared", "pc-target"), {});
    assert.deepEqual(await repo.readRoleMessageConfigAsync("Shared", "pc-target"), {});
    const adapter = JSON.parse(fs.readFileSync(repo.adapterConfigPath("remote-route"), "utf8"));
    for (const field of ["notificationRules", "automationRules", "routeProfiles", "recentMessageLimit", "recentMessageLimits", "languageStyle", "codexHooks"]) {
      assert.equal(adapter[field], undefined, `${field} is owned by the remote persona`);
    }
    assert.equal(fs.readFileSync(personaPath, "utf8"), localBefore);
    repo.writeConfig({ gateways: [{ ...loaded, agentRoleId: "RemoteOnly" }] });
    assert.equal(fs.existsSync(path.join(rootDir, "data", "roles", "RemoteOnly")), false);
    assert.equal(fs.readFileSync(personaPath, "utf8"), localBefore);
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test("invalid remote persona references fail before repository writes any route", () => {
  const rootDir = makeTempRoot();
  try {
    const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
    assert.throws(() => repo.writeConfig({ gateways: [{ id: "invalid", gatewayPort: 23_001, agentRoleDeviceId: "pc-target" }] }), /valid role ID/);
    assert.throws(() => repo.writeConfig({ gateways: [{ id: "invalid", gatewayPort: 23_001, agentRoleId: "Shared", agentRoleDeviceId: "../target" }] }), /device ID/);
    assert.equal(fs.existsSync(repo.adapterConfigPath("invalid")), false);
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test("persona Hook migration preserves settings across Agent changes and removes adapter copies", () => {
  const rootDir = makeTempRoot();
  try {
    const adapterPath = path.join(rootDir, "data", "route", "main", "adapterConfig.json");
    const personaPath = path.join(rootDir, "data", "roles", "Rabi", "personaConfig.json");
    writeJson(adapterPath, { gatewayPort: 8789, agentRoleId: "Rabi", agentAdapters: ["codex"], codexHooks: { sessionContextEnabled: false, onlyPrimaryPersonaCanSendMessages: true } });
    const repo = new ManagerConfigRepository({ rootDir, managerPort: 8790 });
    repo.migrateLegacyConfigs();
    assert.equal(JSON.parse(fs.readFileSync(adapterPath, "utf8")).codexHooks, undefined);
    assert.equal(JSON.parse(fs.readFileSync(personaPath, "utf8")).codexHooks.sessionContextEnabled, false);
    const config = repo.readConfig();
    const completionRule = { id: "completion-test", enabled: true, event: "task_completed",
      conditions: [{ type: "project", path: "C:/example/project" }, { type: "bound_plan" },
        { type: "include_sessions", sessions: [{ id: "session-a", name: "Task A" }] },
        { type: "exclude_sessions", sessions: [{ id: "session-b", name: "Task B" }] }],
      destination: { channel: "napcat", gatewayId: "main", params: { target: "group", instanceId: "qq", targetId: "12345" } } };
    config.gateways[0].codexHooks!.completionDeliveries = [completionRule];
    const followup = { enabled: true, cooldownSeconds: 90, rules: [{ id: "review", enabled: true, statusKeys: ["custom-review"], prompt: "Check remaining work" }] };
    config.gateways[0].codexHooks!.planFollowup = followup;
    config.gateways[0].codexHooks!.byAgent = { dsh: {
      ...normalizeCodexHookSettings({ sessionContextEnabled: true }), planFollowup: { ...followup, enabled: false }
    } };
    config.gateways[0].agentAdapters = ["copilotCli"];
    const beforeRoleSave = fs.readFileSync(personaPath, "utf8");
    repo.writeConfig(config);
    assert.equal(fs.readFileSync(personaPath, "utf8"), beforeRoleSave, "Route saves never overwrite role Hook settings");
    repo.writePersonaConfig("Rabi", { codexHooks: config.gateways[0].codexHooks });
    const saved = repo.readConfig().gateways[0];
    assert.equal(saved.codexHooks?.sessionContextEnabled, false);
    assert.equal(saved.codexHooks?.onlyPrimaryPersonaCanSendMessages, false);
    assert.deepEqual(saved.codexHooks?.completionDeliveries, [completionRule]);
    assert.deepEqual(saved.codexHooks?.planFollowup, followup);
    assert.equal(saved.codexHooks?.byAgent?.dsh?.sessionContextEnabled, true);
    assert.equal(saved.codexHooks?.byAgent?.dsh?.planFollowup?.enabled, false);
    assert.deepEqual(JSON.parse(fs.readFileSync(personaPath, "utf8")).codexHooks.planFollowup, followup);
    assert.deepEqual(JSON.parse(fs.readFileSync(personaPath, "utf8")).codexHooks.completionDeliveries, [completionRule]);
    assert.equal(JSON.parse(fs.readFileSync(adapterPath, "utf8")).codexHooks, undefined);
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test("repository reads route config and falls back to personaConfig rules", () => {
  const rootDir = makeTempRoot();
  writeJson(path.join(rootDir, "data", "route", "main", "adapterConfig.json"), {
    enabled: true,
    messageAdapters: ["heartbeat"],
    gatewayPort: 8789,
    agentRoleId: "Rabi"
  });
  writeJson(path.join(rootDir, "data", "roles", "Rabi", "personaConfig.json"), {
    notificationRules: [{ id: "heartbeat", routeKinds: ["heartbeat"], template: "tick\\ntock" }]
  });

  const repo = new ManagerConfigRepository({ rootDir, managerPort: 8790 });
  const config = repo.readConfig();

  assert.equal(config.gateways.length, 1);
  assert.equal(config.gateways[0].id, "main");
  assert.equal(config.gateways[0].agentRoleId, "Rabi");
  assert.equal(config.gateways[0].notificationRules?.[0]?.template, "tick\ntock");
});

test("async repository read preserves the route and persona merge contract", async () => {
  const rootDir = makeTempRoot();
  writeJson(path.join(rootDir, "data", "route", "main", "adapterConfig.json"), {
    enabled: true,
    messageAdapters: ["heartbeat"],
    gatewayPort: 8789,
    agentRoleId: "Rabi"
  });
  writeJson(path.join(rootDir, "data", "roles", "Rabi", "personaConfig.json"), {
    notificationRules: [{ id: "heartbeat", routeKinds: ["heartbeat"], template: "async" }]
  });

  const repo = new ManagerConfigRepository({ rootDir, managerPort: 8790 });
  await repo.ensureDataDirsAsync();
  const persona = await repo.readRoleMessageConfigAsync("Rabi");

  assert.equal(persona.notificationRules?.[0]?.template, "async");
  assert.deepEqual(persona, repo.readRoleMessageConfig("Rabi"));
});

test("repository migrates the legacy persona limit and writes split Route/persona speech settings", () => {
  const rootDir = makeTempRoot();
  const adapterPath = path.join(rootDir, "data", "route", "main", "adapterConfig.json");
  const personaPath = path.join(rootDir, "data", "roles", "Rabi", "personaConfig.json");
  writeJson(adapterPath, {
    enabled: true,
    messageAdapters: ["speech", "heartbeat"],
    gatewayPort: 8789,
    agentRoleId: "Rabi",
    speechPushMode: "keyword"
  });
  writeJson(personaPath, {
    recentMessageLimit: 3,
    notificationRules: [{ id: "heartbeat", routeKinds: ["heartbeat"], template: "tick", agentTarget: { kind: "recipient", recipientId: "primary" } }]
  });

  const repo = new ManagerConfigRepository({ rootDir, managerPort: 8790 });
  const config = repo.readConfig();

  assert.equal(config.gateways[0].recentMessageLimit, undefined);
  assert.equal(config.gateways[0].recentMessageLimits?.speech, 3);
  assert.equal(config.gateways[0].recentMessageLimits?.heartbeat, 3);
  assert.equal(config.gateways[0].routeProfiles?.[0]?.recentMessageLimits?.speech, 3);
  assert.equal(config.gateways[0].speechPushMode, "keyword");

  config.gateways[0].recentMessageLimits = {
    ...config.gateways[0].recentMessageLimits,
    speech: 180,
    heartbeat: 2
  };
  config.gateways[0].speechTriggerKeywords = [" 星海 ", "星海", "XinghaiBuilder"];
  const originalRoleBytes = fs.readFileSync(personaPath, "utf8");
  repo.writeConfig(config);
  assert.equal(fs.readFileSync(personaPath, "utf8"), originalRoleBytes, "Route saves preserve role configuration");
  repo.writePersonaConfig("Rabi", config.gateways[0]);
  const adapter = JSON.parse(fs.readFileSync(adapterPath, "utf8")) as GatewayDefinition;
  const persona = JSON.parse(fs.readFileSync(personaPath, "utf8")) as GatewayDefinition;
  assert.equal(adapter.recentMessageLimit, undefined);
  assert.equal(adapter.recentMessageLimits, undefined);
  assert.equal(adapter.speechTriggerKeywords, undefined);
  assert.equal(adapter.speechPushMode, "keyword");
  assert.equal(persona.recentMessageLimit, undefined);
  assert.equal(persona.recentMessageLimits?.speech, 180);
  assert.equal(persona.recentMessageLimits?.heartbeat, 2);
  assert.deepEqual(persona.speechTriggerKeywords, ["星海", "XinghaiBuilder"]);
});

test("repository migrates persona-owned fields out of legacy adapter and profile data", () => {
  const rootDir = makeTempRoot();
  const adapterPath = path.join(rootDir, "data", "route", "main", "adapterConfig.json");
  const personaPath = path.join(rootDir, "data", "roles", "Rabi", "personaConfig.json");
  writeJson(adapterPath, {
    enabled: true,
    messageAdapters: ["speech"],
    gatewayPort: 8789,
    agentRoleId: "Rabi",
    recentMessageLimit: 23,
    speechTriggerKeywords: [" Rabi ", "rabi", "兔叽"],
    routeProfiles: [{
      id: "Rabi__main",
      agentRoleId: "Rabi",
      speechPushMode: "keyword",
      notificationRules: [{ id: "speech", routeKinds: ["voice_transcript"], template: "" }]
    }]
  });
  writeJson(personaPath, {
    notificationRules: [{ id: "existing", routeKinds: ["private"], template: "keep" }]
  });

  const repo = new ManagerConfigRepository({ rootDir, managerPort: 8790 });
  repo.migrateLegacyConfigs();
  const config = repo.readConfig();
  const adapter = JSON.parse(fs.readFileSync(adapterPath, "utf8")) as GatewayDefinition;
  const persona = JSON.parse(fs.readFileSync(personaPath, "utf8")) as GatewayDefinition;

  assert.equal(adapter.recentMessageLimit, undefined);
  assert.equal(adapter.recentMessageLimits, undefined);
  assert.equal(adapter.speechTriggerKeywords, undefined);
  assert.equal(adapter.routeProfiles, undefined);
  assert.equal(adapter.speechPushMode, "keyword");
  assert.equal(persona.recentMessageLimit, undefined);
  assert.equal(persona.recentMessageLimits?.napcat, 23);
  assert.equal(persona.recentMessageLimits?.speech, 23);
  assert.deepEqual(persona.speechTriggerKeywords, ["Rabi", "兔叽"]);
  assert.deepEqual(persona.automationRules?.filter(rule => rule.trigger.type === "message").map(rule => rule.id), ["existing", "speech", "role-panel-message", "memory-consolidation"]);
  assert.equal(config.gateways[0].speechPushMode, "keyword");
  assert.equal(config.gateways[0].recentMessageLimits?.wecom, 23);
});

test("repository migrates legacy role rules to personaConfig and keeps adapter config clean", () => {
  const rootDir = makeTempRoot();
  const adapterPath = path.join(rootDir, "data", "route", "config-1", "adapterConfig.json");
  const legacyPath = path.join(rootDir, "data", "roles", "Rabi", "roleMessageConfig.json");
  const routesPath = path.join(rootDir, "data", "roles", "Rabi", "routes.json");
  const personaPath = path.join(rootDir, "data", "roles", "Rabi", "personaConfig.json");
  writeJson(adapterPath, {
    enabled: true,
    messageAdapters: ["rolePanel"],
    gatewayPort: 8789,
    agentRoleId: "Rabi",
    notificationRules: [{ id: "legacy-adapter", routeKinds: ["private"], template: "" }],
    roleNotificationRules: {
      "Rabi__config-1": [{ id: "legacy-role-map", routeKinds: ["group_message"], template: "" }]
    },
    roleRouteNames: {
      "Rabi__config-1": "Old Route"
    },
    routeProfiles: [{
      id: "profile-rabi",
      agentRoleId: "Rabi",
      notificationRules: [{ id: "legacy-profile", routeKinds: ["heartbeat"], template: "" }]
    }, {
      id: "profile-momo",
      agentRoleId: "Momo",
      notificationRules: [{ id: "momo-profile", routeKinds: ["private"], template: "" }]
    }]
  });
  writeJson(legacyPath, {
    configs: [{
      configName: "main",
      notificationRules: [{ id: "legacy-role", routeKinds: ["heartbeat"], template: "" }]
    }]
  });
  writeJson(routesPath, {
    notificationRules: [{ id: "legacy-routes", routeKinds: ["group_message"], template: "" }]
  });

  const repo = new ManagerConfigRepository({ rootDir, managerPort: 8790 });
  repo.migrateLegacyConfigs();
  const config = repo.readConfig();

  assert.equal(fs.existsSync(adapterPath), true);
  assert.equal(fs.existsSync(legacyPath), false);
  assert.equal(fs.existsSync(routesPath), false);
  const adapter = JSON.parse(fs.readFileSync(adapterPath, "utf8")) as GatewayDefinition;
  assert.equal(Array.isArray(adapter.notificationRules), false);
  assert.equal(Array.isArray(adapter.routeProfiles), false);
  assert.equal(adapter.roleNotificationRules, undefined);
  assert.equal(adapter.roleRouteNames, undefined);
  const persona = JSON.parse(fs.readFileSync(personaPath, "utf8")) as GatewayDefinition;
  assert.deepEqual(persona.automationRules?.filter(rule => rule.trigger.type === "message").map(rule => rule.id), [
    "legacy-role",
    "legacy-routes",
    "legacy-adapter",
    "legacy-profile",
    "legacy-role-map",
    "role-panel-message",
    "memory-consolidation"
  ]);
  assert.deepEqual(config.gateways[0].notificationRules?.map(rule => rule.id), [
    "legacy-role",
    "legacy-routes",
    "legacy-adapter",
    "legacy-profile",
    "legacy-role-map",
    "memory-consolidation",
    "role-panel-message"
  ]);
  assert.equal(config.gateways[0].notificationRules?.some(rule => rule.id === "default-rolePanel"), false);
  const momoPersona = JSON.parse(fs.readFileSync(path.join(rootDir, "data", "roles", "Momo", "personaConfig.json"), "utf8")) as GatewayDefinition;
  assert.deepEqual(momoPersona.automationRules?.filter(rule => rule.trigger.type === "message").map(rule => rule.id), [
    "momo-profile",
    "role-panel-message"
  ]);
});

test("repository migration preserves existing personaConfig fields and rules", () => {
  const rootDir = makeTempRoot();
  const adapterPath = path.join(rootDir, "data", "route", "main", "adapterConfig.json");
  const personaPath = path.join(rootDir, "data", "roles", "Rabi", "personaConfig.json");
  writeJson(adapterPath, {
    enabled: true,
    messageAdapters: ["heartbeat"],
    gatewayPort: 8789,
    agentRoleId: "Rabi",
    notificationRules: [{ id: "adapter-new", routeKinds: ["heartbeat"], template: "from adapter" }]
  });
  writeJson(personaPath, {
    routeVariables: { tone: "warm" },
    notificationRules: [
      { id: "existing", routeKinds: ["private"], template: "keep me" },
      { id: "adapter-new", routeKinds: ["private"], template: "persona wins by id" }
    ]
  });

  const repo = new ManagerConfigRepository({ rootDir, managerPort: 8790 });
  repo.migrateLegacyConfigs();

  const persona = JSON.parse(fs.readFileSync(personaPath, "utf8")) as GatewayDefinition & { routeVariables?: Record<string, string> };
  assert.deepEqual(persona.routeVariables, { tone: "warm" });
  assert.deepEqual(persona.automationRules
    ?.filter(rule => rule.trigger.type === "message" && rule.action.type === "deliver_agent")
    .map(rule => [rule.id, rule.action.type === "deliver_agent" ? rule.action.template : ""]), [
    ["existing", "keep me"],
    ["adapter-new", "persona wins by id"],
    ["role-panel-message", ""],
    ["memory-consolidation", ""]
  ]);

  repo.writePersonaConfig("Rabi", {
    recentMessageLimits: { speech: 42 },
    speechTriggerKeywords: ["Rabi"],
    languageStyle: { styleSkillUrl: "file:///styles/rabi" }
  });
  const updated = JSON.parse(fs.readFileSync(personaPath, "utf8")) as GatewayDefinition & { routeVariables?: Record<string, string> };
  assert.deepEqual(updated.routeVariables, { tone: "warm" });
  assert.deepEqual(updated.automationRules
    ?.filter(rule => rule.trigger.type === "message" && rule.action.type === "deliver_agent")
    .map(rule => [rule.id, rule.action.type === "deliver_agent" ? rule.action.template : ""]), [
    ["existing", "keep me"],
    ["adapter-new", "persona wins by id"],
    ["memory-consolidation", ""],
    ["role-panel-message", ""]
  ]);
  assert.equal(updated.recentMessageLimits?.speech, 42);
  assert.equal(updated.recentMessageLimits?.napcat, DEFAULT_RECENT_MESSAGE_LIMIT);
  assert.deepEqual(updated.speechTriggerKeywords, ["Rabi"]);
  assert.deepEqual(updated.languageStyle, { styleSkillUrl: "file:///styles/rabi" });
});

test("repository writes normalized configs and removes renamed route files", () => {
  const rootDir = makeTempRoot();
  const oldConfigPath = path.join(rootDir, "data", "route", "old", "adapterConfig.json");
  writeJson(oldConfigPath, { enabled: true, messageAdapters: ["heartbeat"], gatewayPort: 8789 });
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 8790 });
  const next: GatewayDefinition = {
    id: "old",
    configName: "new",
    enabled: true,
    messageAdapters: ["webhook"],
    gatewayPort: 8790,
    agentRoleId: "Rabi",
    notificationRules: [{ id: "heartbeat", routeKinds: ["heartbeat"], template: "hello", agentTarget: { kind: "recipient", recipientId: "primary" } }]
  };

  const written = repo.writeConfig({ gateways: [next] });
  const newConfigPath = path.join(rootDir, "data", "route", "new", "adapterConfig.json");

  assert.equal(written.gateways[0].configName, "new");
  assert.equal(written.gateways[0].webhookPort, 0);
  assert.equal(JSON.parse(fs.readFileSync(newConfigPath, "utf8")).webhookPort, 0);
  assert.equal(fs.existsSync(oldConfigPath), false);
  assert.equal(fs.existsSync(newConfigPath), true);
});

test("repository upgrades legacy Codex agent adapters on read and write", () => {
  const rootDir = makeTempRoot();
  const configPath = path.join(rootDir, "data", "route", "main", "adapterConfig.json");
  writeJson(configPath, {
    enabled: true,
    messageAdapters: ["heartbeat"],
    gatewayPort: 8789,
    agentAdapters: ["codexDesktop", "codexApp", "copilotCli"]
  });

  const repo = new ManagerConfigRepository({ rootDir, managerPort: 8790 });
  const config = repo.readConfig();

  assert.deepEqual(config.gateways[0].agentAdapters, ["codex", "copilotCli"]);
  assert.equal(config.gateways[0].primaryAgentAdapter, "codex");

  repo.writeConfig(config);
  const saved = JSON.parse(fs.readFileSync(configPath, "utf8")) as GatewayDefinition;
  assert.deepEqual(saved.agentAdapters, ["codex", "copilotCli"]);
  assert.equal(saved.primaryAgentAdapter, "codex");
});

test("repository migrates a Copilot-only legacy thread name and saves only the new field", () => {
  const rootDir = makeTempRoot();
  const configPath = path.join(rootDir, "data", "route", "main", "adapterConfig.json");
  writeJson(configPath, {
    enabled: true,
    messageAdapters: ["heartbeat"],
    gatewayPort: 8789,
    agentAdapters: ["copilotCli"],
    codexThreadName: "Legacy Copilot Session"
  });

  const repo = new ManagerConfigRepository({ rootDir, managerPort: 8790 });
  const config = repo.readConfig();

  assert.equal(config.gateways[0].copilotThreadName, "Legacy Copilot Session");
  assert.equal(config.gateways[0].codexThreadName, undefined);

  repo.writeConfig(config);
  const saved = JSON.parse(fs.readFileSync(configPath, "utf8")) as GatewayDefinition;
  assert.equal(saved.copilotThreadName, "Legacy Copilot Session");
  assert.equal(saved.codexThreadName, undefined);
});

test("repository does not reinterpret a Codex thread name for mixed agent routes", () => {
  const rootDir = makeTempRoot();
  const configPath = path.join(rootDir, "data", "route", "main", "adapterConfig.json");
  writeJson(configPath, {
    enabled: true,
    messageAdapters: ["heartbeat"],
    gatewayPort: 8789,
    agentAdapters: ["codex", "copilotCli"],
    codexThreadName: "Codex Session"
  });

  const repo = new ManagerConfigRepository({ rootDir, managerPort: 8790 });
  const config = repo.readConfig();

  assert.equal(config.gateways[0].codexThreadName, "Codex Session");
  assert.equal(config.gateways[0].copilotThreadName, undefined);
});

test("repository writes local cwd-like config paths as project relative paths", () => {
  const rootDir = makeTempRoot();
  const configPath = path.join(rootDir, "data", "route", "main", "adapterConfig.json");
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 8790 });
  repo.writeConfig({
    gateways: [{
      id: "main",
      configName: "main",
      enabled: true,
      messageAdapters: ["napcat"],
      gatewayPort: 8789,
      remoteAgentDefaultCwd: path.join(rootDir, "remote-agent"),
      codexCwd: rootDir,
      copilotCwd: path.join(rootDir, "copilot-project"),
      rolesDir: path.join(rootDir, "data", "roles"),
      napcatInstances: [{
        id: "default",
        enabled: true,
        gatewayPort: 8789,
        httpUrl: "http://127.0.0.1:3000",
        workingDir: path.join(rootDir, "tools", "NapCat")
      }],
      notificationRules: []
    }]
  });

  const saved = JSON.parse(fs.readFileSync(configPath, "utf8")) as GatewayDefinition;
  assert.equal(saved.remoteAgentDefaultCwd, "remote-agent");
  assert.equal(saved.codexCwd, ".");
  assert.equal(saved.copilotCwd, "copilot-project");
  assert.equal(saved.rolesDir, "data/roles");
  assert.equal(saved.napcatInstances?.[0]?.workingDir, "tools/NapCat");
});

test("repository rebases stale same-workspace drive cwd when saving", () => {
  const tempRoot = makeTempRoot();
  const configPath = path.join(tempRoot, "data", "route", "main", "adapterConfig.json");
  const repo = new ManagerConfigRepository({ rootDir: tempRoot, managerPort: 8790 });
  const staleSameWorkspace = tempRoot.replace(/^[A-Za-z]:/, "X:");
  repo.writeConfig({
    gateways: [{
      id: "main",
      configName: "main",
      enabled: true,
      messageAdapters: ["heartbeat"],
      gatewayPort: 8789,
      codexCwd: staleSameWorkspace,
      notificationRules: []
    }]
  });

  const saved = JSON.parse(fs.readFileSync(configPath, "utf8")) as GatewayDefinition;
  assert.equal(saved.codexCwd, ".");
});

test("repository preserves a valid unavailable agent adapter and its opaque binding on save", () => {
  const rootDir = makeTempRoot();
  const configPath = path.join(rootDir, "data", "route", "main", "adapterConfig.json");
  writeJson(configPath, {
    enabled: true,
    messageAdapters: ["heartbeat"],
    gatewayPort: 8789,
    agentAdapters: ["unknown"],
    unknownThreadId: "opaque-original-task"
  });

  const repo = new ManagerConfigRepository({ rootDir, managerPort: 8790 });
  const config = repo.readConfig();

  assert.deepEqual(config.gateways[0].agentAdapters, ["unknown"]);
  repo.writeConfig(config);
  const saved = JSON.parse(fs.readFileSync(configPath, "utf8"));
  assert.deepEqual(saved.agentAdapters, ["unknown"]);
  assert.equal(saved.unknownThreadId, "opaque-original-task");
});

test("repository rejects invalid agent adapter syntax and nonstring values without inventing IDs", () => {
  const rootDir = makeTempRoot();
  writeJson(path.join(rootDir, "data", "route", "main", "adapterConfig.json"), {
    enabled: true,
    messageAdapters: ["heartbeat"],
    gatewayPort: 8789,
    agentAdapters: ["bad/type", "bad type", "", true, false, 123, {}, ["codex"], null]
  });
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 8790 });
  const config = repo.readConfig();
  assert.deepEqual(config.gateways[0].agentAdapters, []);
});

test("repository removes deleted route config files but preserves route history", () => {
  const rootDir = makeTempRoot();
  const keepConfigPath = path.join(rootDir, "data", "route", "keep", "adapterConfig.json");
  const removedConfigPath = path.join(rootDir, "data", "route", "removed", "adapterConfig.json");
  const removedHistoryPath = path.join(rootDir, "data", "route", "removed", "group-messages.jsonl");
  writeJson(keepConfigPath, { enabled: true, messageAdapters: ["heartbeat"], gatewayPort: 8791 });
  writeJson(removedConfigPath, { enabled: true, messageAdapters: ["heartbeat"], gatewayPort: 8792 });
  fs.writeFileSync(removedHistoryPath, `${JSON.stringify({ message: "keep me" })}\n`, "utf8");

  const repo = new ManagerConfigRepository({ rootDir, managerPort: 8790 });
  repo.writeConfig({
    gateways: [{
      id: "keep",
      configName: "keep",
      enabled: true,
      messageAdapters: ["heartbeat"],
      gatewayPort: 8791,
      agentRoleId: "Rabi",
      notificationRules: []
    }]
  });

  assert.equal(fs.existsSync(keepConfigPath), true);
  assert.equal(fs.existsSync(removedConfigPath), false);
  assert.equal(fs.existsSync(removedHistoryPath), true);
});


test("ordinary repository persona saves retain the stored schedule migration boundary", () => {
  const rootDir = makeTempRoot();
  try {
    const repo = new ManagerConfigRepository({ rootDir, managerPort: 31337 });
    const rules = [{ id: "original-task", enabled: true,
      trigger: { type: "schedule", schedule: { id: "clock", type: "interval", intervalSeconds: 60 } },
      action: { type: "deliver_agent", target: { kind: "recipient", recipientId: "primary" }, message: "keep" } }];
    writeJson(repo.adapterConfigPath("main"), { agentRoleId: "Example", gatewayPort: 23001, enabled: true,
      messageAdapters: ["heartbeat"], messageAdaptersDisabled: ["heartbeat"] });
    for (const migrated of [false, true]) {
      writeJson(repo.personaConfigPath("Example"), { automationRules: rules, ...(migrated ? { automationScheduleSchemaVersion: 1 } : {}) });
      repo.writePersonaConfig("Example", { languageStyle: { styleSkillUrl: "changed-style" } });
      const saved = JSON.parse(fs.readFileSync(repo.personaConfigPath("Example"), "utf8"));
      assert.equal(saved.automationScheduleSchemaVersion, migrated ? 1 : undefined);
      const gateway = repo.readConfig().gateways.find(route => route.id === "main")!;
      assert.equal(gateway.automationRules!.find(rule => rule.id === "original-task")!.enabled, true);
      assert.equal(gatewayRuntimeAdapterTypes(gateway).includes("heartbeat"), migrated);
    }
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test("invalid directory fields remain local and can be repaired without defaulting their paths", t => {
 const rootDir=fs.mkdtempSync(path.join(os.tmpdir(),"manager-domain-root-"));
 t.after(()=>fs.rmSync(rootDir,{recursive:true,force:true}));
 fs.mkdirSync(path.join(rootDir,"data"));
 const file=path.join(rootDir,"data","manager.json");
 const raw=JSON.stringify({rolesDir:42,routeDir:"data/healthy-route",computerSettings:{enabled:true}});
 fs.writeFileSync(file,raw);
 const repository=new ManagerConfigRepository({rootDir,managerPort:31337});
 assert.equal(repository.domainRoot("roles").value,undefined);
 assert.equal(repository.domainRoot("roles").error?.field,"rolesDir");
 assert.throws(()=>repository.rolesRoot,error=>(error as {code?:string}).code==="MANAGER_DIRECTORY_INVALID");
 assert.equal(checkedSettings(repository.readComputerSettings()).enabled,true);
 repository.ensureDataDirs();
 assert.equal(fs.readFileSync(file,"utf8"),raw);
 assert.equal(fs.existsSync(path.join(rootDir,"data","healthy-route")),true);
 assert.equal(fs.existsSync(path.join(rootDir,"data","roles")),false);
 repository.writeManagerConfig({...repository.readManagerConfig(),rolesDir:"data/repaired-roles"});
 assert.equal(repository.requireDomainRoot("roles"),path.join(rootDir,"data","repaired-roles"));
 assert.equal(repository.domainRoot("roles").error,undefined);
});

function checkedSettings(read:{settings:unknown;diagnostics?:readonly unknown[]}) {assert.equal(read.diagnostics?.length??0,0);return normalizeSettingsForAssertion(read.settings);}

test("message accounts do not inherit a role from a legacy-looking runtime key", () => {
  const rootDir = makeTempRoot();
  try {
    const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
    const account = "Sample__inbox";
    writeJson(repo.adapterConfigPath(account), { messageServiceConnection: true, gatewayPort: 23001, messageAdapters: ["wecom"] });
    const stored = repo.readConfig().gateways.find(g => g.id === account)!;
    assert.equal(stored.agentRoleId, "");
    assert.ok(stored.routeProfiles?.every(p => !p.agentRoleId));
    assert.throws(() => localPersonaRuntimeForDelivery([{ definition: stored }], "Sample", account, () => "Sample"), /not bound/);
    const explicit = repo.normalize({ ...stored, agentRoleId: "RealRole" });
    assert.equal(explicit.agentRoleId, "RealRole");
    assert.equal(repo.normalize({ id: "Old__inbox", gatewayPort: 23002 }).agentRoleId, "Old");
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test("automation scope and templates cannot ride a connector save into a different role", () => {
  const rootDir = makeTempRoot();
  try {
    const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
    const connector = repo.adapterConfigPath("inbox");
    writeJson(connector, { gatewayPort: 23001, messageServiceConnection: true, agentRoleId: "First", messageAdapters: ["wecom"] });
    writeJson(repo.personaConfigPath("First"), { automationScheduleSchemaVersion: 1, automationRules: [], defaultMessageDeliveryTemplate: "original" });
    writeJson(repo.personaConfigPath("Next"), { automationRules: [], defaultMessageDeliveryTemplate: "other" });
    const files = ["First", "Next"].map(id => repo.personaConfigPath(id));
    const before = files.map(p => fs.readFileSync(p));
    const active = repo.readConfig();
    const item = active.gateways.find(g => g.id === "inbox")!;
    assert.equal(item.automationScheduleSchemaVersion, 1);
    Object.assign(item, { agentRoleId: "Next", automationDeliveryTemplates: [{ id: "old" }], defaultMessageDeliveryTemplate: "stale" });
    repo.writeConfig(active, { configName: "inbox", previousId: "inbox" });
    const persisted = JSON.parse(fs.readFileSync(connector, "utf8"));
    assert.equal(persisted.agentRoleId, "Next");
    for (const key of ["automationRules", "notificationRules", "automationScheduleSchemaVersion", "defaultMessageDeliveryTemplate", "automationDeliveryTemplates"]) {
      assert.equal(Object.hasOwn(persisted, key), false, key);
    }
    assert.equal(repo.readConfig().gateways.find(g => g.id === "inbox")?.automationScheduleSchemaVersion, undefined);
    assert.deepEqual(files.map(p => fs.readFileSync(p)), before);
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test("editing a standalone connector preserves the original automation without materializing role projections", () => {
  const rootDir = makeTempRoot();
  try {
    const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
    const file = repo.adapterConfigPath("inbox");
    const automationRules = [{ id: "independent", sourceRouteIds: ["inbox"], enabled: true,
      trigger: { type: "schedule", schedule: { id: "when", type: "interval", intervalSeconds: 77 } },
      action: { type: "deliver_agent", target: { kind: "recipient", recipientId: "primary" }, message: "Keep", extension: { mode: "fixture" } } }];
    writeJson(file, { gatewayPort: 23001, messageAdapters: [], messageServiceConnection: true, automationScheduleSchemaVersion: 1, automationRules });
    const active = repo.readConfig();
    const item = active.gateways.find(g => g.id === "inbox")!;
    assert.deepEqual(gatewayRuntimeAdapterTypes(item), ["heartbeat"]);
    item.name = "Updated";
    repo.writeConfig(active, { configName: "inbox", previousId: "inbox" });
    const stored = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.deepEqual(stored.automationRules, automationRules);
    assert.equal(stored.automationScheduleSchemaVersion, 1);
    assert.equal(stored.notificationRules, undefined);
    assert.deepEqual(gatewayRuntimeAdapterTypes(repo.readConfig().gateways.find(g => g.id === "inbox")!), ["heartbeat"]);
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test("upgrading only the rule list leaves the active legacy wake words and template protected", t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const file = repo.adapterConfigPath("inbox");
  const role = repo.personaConfigPath("Example");
  const custom = { speechTriggerKeywords: ["keep"], defaultMessageDeliveryTemplate: "keep-template" };
  writeJson(file, { gatewayPort: 23001, agentRoleId: "Example", messageServiceConnection: true, messageAdapters: ["speech"],
    ...custom, notificationRules: [{ id: "retired" }] });
  writeJson(role, { automationRules: [] });
  const original = fs.readFileSync(role);
  const current = repo.readConfig();
  const item = current.gateways[0]!;
  assert.equal(item.roleBindingConstraint, "legacy");
  Object.assign(item, { gatewayPort: 23002, speechTriggerKeywords: ["injected"] });
  repo.writeConfig(current);
  const kept = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(kept.gatewayPort, 23002);
  assert.equal(kept.defaultMessageDeliveryTemplate, custom.defaultMessageDeliveryTemplate);
  assert.deepEqual(kept.speechTriggerKeywords, custom.speechTriggerKeywords);
  assert.equal(kept.notificationRules, undefined);
  assert.equal(kept.roleBindingConstraint, undefined);
  const before = fs.readFileSync(file);
  item.agentRoleId = "";
  assert.throws(() => repo.writeConfig(current), { statusCode: 409, code: "legacy_role_settings" });
  assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(fs.readFileSync(role), original);
});

test("standalone templates and their extensions come only from the stored account", t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const file = repo.adapterConfigPath("mail");
  const templates = { defaultMessageDeliveryTemplate: "  original  ", automationDeliveryTemplates: [
    { id: "message", title: "Mail", triggerType: "message", message: "", template: "keep", extension: { tags: ["saved"] } }
  ] };
  writeJson(file, { gatewayPort: 23_001, messageServiceConnection: true, messageAdapters: ["wecom"], ...templates });
  for (const scope of [{ configName: "mail", previousId: "mail" }, undefined]) {
    const draft = repo.readConfig();
    Object.assign(draft.gateways[0], { name: "Changed", defaultMessageDeliveryTemplate: "injected", automationDeliveryTemplates: [] });
    repo.writeConfig(draft, scope);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(saved.defaultMessageDeliveryTemplate, templates.defaultMessageDeliveryTemplate);
    assert.deepEqual(saved.automationDeliveryTemplates, templates.automationDeliveryTemplates);
    assert.equal(saved.automationRules, undefined, "a displayed default is not a persisted rule");
  }
});

test("a scoped or bulk bind cannot erase independent settings, even when omitted by the caller", t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const first = repo.adapterConfigPath("first"), mail = repo.adapterConfigPath("mail");
  const owner = repo.personaConfigPath("Example");
  writeJson(owner, { automationRules: [], defaultMessageDeliveryTemplate: "separate role" });
  writeJson(first, { gatewayPort: 23_001, messageServiceConnection: true, messageAdapters: ["wecom"] });
  const base = { id: "mail", gatewayPort: 23_002, messageServiceConnection: true, messageAdapters: ["wecom"] };
  const target = { kind: "recipient", recipientId: "primary" };
  for (const original of [
    { automationScheduleSchemaVersion: 1, automationRules: [{ id: "independent", enabled: false,
      trigger: { type: "schedule", schedule: { id: "clock", type: "interval", intervalSeconds: 60 } },
      action: { type: "deliver_agent", target, message: "original", extension: { keep: true } } }] },
    { notificationRules: [{ id: "legacy", routeKinds: ["wecom_message"], agentTarget: target, template: "old" }] },
    { speechTriggerKeywords: ["wake"] },
    { automationDeliveryTemplates: [{ id: "mail", template: "keep", extension: { keep: true } }] },
    { defaultMessageDeliveryTemplate: "custom" },
    { automationRules: { malformed: true } },
    { automationDeliveryTemplates: null }
  ]) {
    writeJson(mail, { ...base, ...original });
    const files = [first, mail, owner];
    const before = files.map(file => fs.readFileSync(file));
    const config = repo.readConfig();
    const altered = { ...config.gateways.find(item => item.id === "first")!, gatewayPort: 23_003 };
    for (const scope of [{ configName: "mail", previousId: "mail" }, undefined]) {
      const binding: GatewayDefinition = { id: "mail", gatewayPort: 23_002, messageServiceConnection: true,
        messageAdapters: ["wecom"], agentRoleId: "Example", agentRoleDeviceId: scope ? "peer" : undefined };
      assert.throws(() => repo.writeConfig({ gateways: [altered, binding] }, scope, config.gateways), /Cannot bind a role to mail/);
      assert.deepEqual(files.map(file => fs.readFileSync(file)), before);
    }
  }
  repo.writeConfig({ gateways: [{ id: "first", gatewayPort: 23_003, messageServiceConnection: true,
    messageAdapters: ["wecom"] }] }, { configName: "first", previousId: "first" });
  assert.equal(repo.readLegacyConnection("first")!.gatewayPort, 23_003);
  assert.equal(JSON.parse(fs.readFileSync(mail, "utf8")).automationDeliveryTemplates, null);
});

test("an empty independent account can still bind without projecting its draft into the role", t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const file = repo.adapterConfigPath("mail");
  writeJson(file, { gatewayPort: 23_001, messageServiceConnection: true, messageAdapters: ["wecom"],
    automationScheduleSchemaVersion: 1, automationRules: [], notificationRules: [], speechTriggerKeywords: [],
    automationDeliveryTemplates: [], defaultMessageDeliveryTemplate: "" });
  const draft = repo.readConfig();
  Object.assign(draft.gateways[0], { agentRoleId: "Example", defaultMessageDeliveryTemplate: "not the owner" });
  repo.writeConfig(draft);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.agentRoleId, "Example");
  for (const key of ["automationRules", "notificationRules", "speechTriggerKeywords", "automationScheduleSchemaVersion",
    "automationDeliveryTemplates", "defaultMessageDeliveryTemplate"]) assert.equal(Object.hasOwn(saved, key), false);
  assert.equal(fs.existsSync(repo.personaConfigPath("Example")), false);
});

test("an embedded silent list survives edits and a same-role storage move before the role upgrade", t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const file = repo.adapterConfigPath("main");
  const moved = path.join(path.dirname(repo.personaConfigPath("Example")), "connections.json");
  const embedded = { automationRules: [], speechTriggerKeywords: ["stored"], defaultMessageDeliveryTemplate: "keep",
    routeProfiles: [{ id: "legacy", agentRoleId: "Example", extra: { key: "original" } }] };
  writeJson(file, { gatewayPort: 23_001, agentRoleId: "Example", messageAdapters: ["wecom"], ...embedded });
  const scope = { configName: "main", previousId: "main" };
  for (const roleConnection of [false, true, true]) {
    const draft = repo.readConfig();
    const current = draft.gateways[0];
    assert.deepEqual(current.notificationRules, []);
    Object.assign(current, { gatewayPort: current.gatewayPort + 1, roleConnection, speechTriggerKeywords: ["injected"] });
    repo.writeConfig(draft, scope);
    const saved = JSON.parse(fs.readFileSync(roleConnection ? moved : file, "utf8"));
    for (const [key, value] of Object.entries(embedded)) assert.deepEqual(saved[key], value);
    assert.deepEqual(repo.readConfig().gateways[0].notificationRules, []);
  }
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(repo.personaConfigPath("Example")), false);
});

test("legacy ownership cannot change until the role owns the settings", t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const file = repo.adapterConfigPath("main");
  const base: GatewayDefinition = { id: "main", gatewayPort: 23_001, messageServiceConnection: true,
    agentRoleId: "Example", messageAdapters: ["wecom"] };
  writeJson(file, { ...base, automationRules: [] });
  const initial = fs.readFileSync(file);
  for (const next of [{ agentRoleId: "" }, { agentRoleId: "Other" }, { agentRoleDeviceId: "peer" }]) {
    assert.throws(() => repo.writeConfig({ gateways: [{ ...base, ...next }] }), /before migrating its legacy role settings/);
    assert.deepEqual(fs.readFileSync(file), initial);
  }
  const role = repo.personaConfigPath("Example");
  writeJson(role, { automationRules: [], defaultMessageDeliveryTemplate: "owner" });
  const original = fs.readFileSync(role);
  repo.writeConfig({ gateways: [{ ...base, agentRoleId: "Other" }] });
  assert.equal(repo.readLegacyConnection("main")!.agentRoleId, "Other");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).automationRules, undefined);
  assert.deepEqual(fs.readFileSync(role), original);
});

test("blank role and device IDs preserve standalone settings after an edit and continue to guard binding", t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31337 });
  const file = repo.adapterConfigPath("mail");
  for (const empty of [{ agentRoleId: "  " }, { agentRoleDeviceId: "  " }]) {
    writeJson(file, { ...empty, gatewayPort: 23001, messageServiceConnection: true, messageAdapters: ["wecom"],
      automationRules: [], defaultMessageDeliveryTemplate: "keep" });
    const config = repo.readConfig();
    const item = config.gateways[0]!;
    assert.equal(item.roleBindingConstraint, "account");
    item.gatewayPort = 23002;
    repo.writeConfig(config);
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.deepEqual(saved.automationRules, []);
    assert.equal(saved.defaultMessageDeliveryTemplate, "keep");
    assert.equal(saved.gatewayPort, 23002);
    const before = fs.readFileSync(file);
    item.agentRoleId = "Team";
    assert.throws(() => repo.writeConfig(config), { code: "account_settings" });
    assert.deepEqual(fs.readFileSync(file), before);
  }
});

test("a scoped save of a modern account cannot remove a different connector with the same suffix", () => {
  const rootDir = makeTempRoot();
  try {
    const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
    const account = "Sample__inbox";
    const other = repo.adapterConfigPath("inbox");
    writeJson(repo.adapterConfigPath(account), { gatewayPort: 23001, messageServiceConnection: true, agentRoleId: "", messageAdapters: [] });
    writeJson(other, { gatewayPort: 23002, agentRoleId: "Other", messageAdapters: [] });
    const before = fs.readFileSync(other);
    const config = repo.readConfig();
    repo.writeConfig(config, { configName: account, previousId: account });
    assert.deepEqual(fs.readFileSync(other), before);
    assert.equal(repo.readConfig().gateways.length, 2);
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test("unbinding a role cannot seed standalone automation from stale projections", () => {
  const rootDir = makeTempRoot();
  try {
    const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
    const file = repo.adapterConfigPath("account");
    writeJson(file, { agentRoleId: "Example", gatewayPort: 23001, messageServiceConnection: true, messageAdapters: [] });
    writeJson(repo.personaConfigPath("Example"), { automationScheduleSchemaVersion: 1, automationRules: [] });
    const config = repo.readConfig();
    const linked = config.gateways.find(g => g.id === "account")!;
    linked.agentRoleId = "";
    repo.writeConfig(config, { configName: "account", previousId: "account" });
    const unlinked = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const key of ["automationScheduleSchemaVersion", "automationRules", "notificationRules"]) {
      assert.equal(Object.hasOwn(unlinked, key), false, key);
    }
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test("an explicit automation list never evaluates obsolete Route notification targets", () => {
  const rootDir = makeTempRoot();
  try {
    const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
    const file = repo.adapterConfigPath("inbox");
    const options = { messageAdapters: ["wecom"], gatewayPort: 23001, agentRoleId: "Example",
      notificationRules: [{ id: "retired", routeKinds: ["private"], agentTarget: { kind: "invalid" } }] };
    writeJson(file, { ...options, automationRules: [] });
    const muted = repo.readLegacyConnection("inbox")!;
    assert.deepEqual(muted.automationRules, []);
    assert.deepEqual(muted.notificationRules, []);
    assert.deepEqual(muted.routeProfiles, []);
    writeJson(file, { ...options, automationRules: [{ id: "kept", enabled: true,
      trigger: { type: "message", routeKinds: ["private"] }, action: { type: "deliver_agent", target: { kind: "recipient", recipientId: "primary" } } }] });
    const active = repo.readLegacyConnection("inbox")!;
    assert.deepEqual(active.notificationRules?.map(rule => rule.id), ["kept"]);
    assert.deepEqual(active.routeProfiles?.[0]?.notificationRules, active.notificationRules);
    writeJson(file, options);
    assert.throws(() => repo.readLegacyConnection("inbox"));
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test("saving a new independent account never assigns a role to a name or a draft", () => {
  const rootDir = makeTempRoot();
  try {
    const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
    const item = repo.normalize({ id: "Team__inbox", messageServiceConnection: true, gatewayPort: 23004, messageAdapters: [] });
    assert.equal(item.id, "Team__inbox");
    assert.equal(item.agentRoleId, "");
    item.automationRules = [];
    item.automationScheduleSchemaVersion = 1;
    repo.writeConfig({ gateways: [item] });
    const data = JSON.parse(fs.readFileSync(repo.adapterConfigPath("Team__inbox"), "utf8"));
    assert.equal(data.automationRules, undefined);
    assert.equal(data.automationScheduleSchemaVersion, undefined);
    assert.equal(data.agentRoleId, "");
    assert.equal(fs.existsSync(repo.adapterConfigPath("inbox")), false);
  } finally { fs.rmSync(rootDir, { recursive: true, force: true }); }
});

test("a raw independent account cannot skip target validation by omitting configName", t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const id = "Team__inbox";
  writeJson(repo.adapterConfigPath(id), { messageServiceConnection: true, gatewayPort: 23_001, messageAdapters: [] });
  const before = fs.readFileSync(repo.adapterConfigPath(id));
  assert.throws(() => repo.writeConfig({ gateways: [{
    id, messageServiceConnection: true, gatewayPort: 23_002, messageAdapters: [],
    automationRules: [{ id: "broken", trigger: { type: "message", routeKinds: ["private"] }, action: { type: "deliver_agent" } }]
  }] }, { configName: id, previousId: id }), /delivery target is required/);
  assert.deepEqual(fs.readFileSync(repo.adapterConfigPath(id)), before);
});

test("editable notification and profile projections cannot alter the canonical automation or source", t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const rule = {
    id: "only-this-connector", sourceRouteIds: ["inbox"], plugin: { tags: ["fixture"] },
    trigger: { type: "message" as const, routeKinds: ["wecom_message"], allowedSpeakerNames: ["Example"], triggerIds: ["one"] },
    action: { type: "deliver_agent" as const, target: { kind: "recipient" as const, recipientId: "primary" } }
  };
  const source = structuredClone(rule);
  const active = repo.normalize({ id: "inbox", agentRoleId: "Example", messageServiceConnection: true, gatewayPort: 23_001,
    messageAdapters: ["wecom"], automationRules: [rule] });
  const expected = structuredClone(active.automationRules);
  const projected = active.notificationRules![0];
  projected.routeKinds!.push("private");
  projected.allowedSpeakerNames!.push("Other");
  projected.triggerIds!.push("two");
  projected.sourceRouteIds!.push("other");
  const extension = projected as typeof projected & { plugin: { tags: string[] } };
  extension.plugin.tags.push("edit");
  assert.deepEqual(active.automationRules, expected);
  const profile = active.routeProfiles![0];
  profile.automationRules![0].enabled = false;
  profile.notificationRules![0].id = "changed";
  active.roleNotificationRules!.inbox[0].template = "edited";
  assert.deepEqual(active.automationRules, expected);
  assert.equal(projected.id, rule.id);
  assert.equal(projected.template, "");
  assert.deepEqual(rule, source);
});

test("a standalone account keeps disabled historical restrictions alongside obsolete role-panel entries", t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const file = repo.adapterConfigPath("account");
  const notificationRules = [
    { id: "role-panel-message", routeKinds: ["role_panel_message"] },
    { id: "disabled", enabled: false, routeKinds: ["wecom_message"], sourceRouteIds: ["account"],
      agentTarget: { kind: "recipient", recipientId: "primary" }, template: "keep" }
  ];
  writeJson(file, { gatewayPort: 23_001, messageServiceConnection: true, messageAdapters: ["wecom"], notificationRules });
  const config = repo.readConfig();
  assert.deepEqual(config.gateways[0].notificationRules?.map(rule => [rule.id, rule.enabled]), [["disabled", false]]);
  config.gateways[0].gatewayPort = 23_002;
  repo.writeConfig(config, { configName: "account", previousId: "account" });
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(stored.notificationRules, notificationRules);
  assert.equal(stored.automationRules, undefined);
  assert.deepEqual(repo.readLegacyConnection("account")?.automationRules?.map(rule => [rule.id, rule.enabled]), [["disabled", false]]);
});

test("extension fields stay local when a normalized rule or a nested schedule is edited", t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const ext = () => ({ labels: ["fixture"] });
  const rule = {
    id: "fixture", plugin: ext(),
    trigger: { type: "schedule" as const, plugin: ext(),
      schedule: { id: "interval", type: "interval" as const, intervalSeconds: 600, plugin: ext() } },
    action: { type: "deliver_agent" as const, target: { kind: "recipient" as const, recipientId: "primary" }, plugin: ext() }
  };
  const before = structuredClone(rule);
  const normalized = repo.normalize({ id: "account", messageServiceConnection: true, gatewayPort: 23_001,
    messageAdapters: [], automationRules: [rule] });
  const current = normalized.automationRules![0] as typeof rule;
  for (const part of [current, current.trigger, current.trigger.schedule, current.action]) {
    part.plugin.labels.push("edited");
    assert.deepEqual(part.plugin.labels, ["fixture", "edited"]);
  }
  assert.deepEqual(rule, before);
});

for (const scoped of [true, false]) {
  test(`a ${scoped ? "scoped" : "bulk"} save cannot reactivate a standalone account's obsolete role projection`, t => {
    const rootDir = makeTempRoot();
    t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
    const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
    const file = repo.adapterConfigPath("inbox");
    const notificationRules = [{ id: "retired", enabled: true, routeKinds: ["wecom_message"],
      agentTarget: { kind: "recipient", recipientId: "primary" }, template: "original", extension: { keep: true } }];
    const base = { gatewayPort: 23_001, messageServiceConnection: true, messageAdapters: ["wecom"] };
    const scope = scoped ? { configName: "inbox", previousId: "inbox" } : undefined;
    for (const projection of [
      { roleNotificationRules: { Old: [] } },
      { routeProfiles: [{ id: "inbox", agentRoleId: "Old" }], notificationRules }
    ]) {
      writeJson(file, { ...base, ...projection });
      const config = repo.readConfig();
      const account = config.gateways.find(item => item.id === "inbox")!;
      assert.deepEqual(account.automationRules, []);
      account.gatewayPort = 23_002;
      repo.writeConfig(config, scope);
      for (let round = 0; round < 2; round++) {
        const reloaded = repo.readLegacyConnection("inbox")!;
        assert.equal(reloaded.gatewayPort, 23_002);
        assert.deepEqual(reloaded.notificationRules, []);
        assert.deepEqual(reloaded.automationRules, []);
        assert.deepEqual(reloaded.routeProfiles, []);
        const stored = JSON.parse(fs.readFileSync(file, "utf8"));
        assert.equal(stored.roleNotificationRules, undefined);
        assert.equal(stored.routeProfiles, undefined);
        assert.deepEqual(stored.notificationRules, "notificationRules" in projection ? notificationRules : undefined);
        if (!round) repo.writeConfig(repo.readConfig(), scope);
      }
    }
  });
}

test("standalone saves preserve explicit automations, independent legacy rules and unconfigured defaults", t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const file = repo.adapterConfigPath("inbox");
  const base = { gatewayPort: 23_001, messageServiceConnection: true, messageAdapters: ["wecom"] };
  const target = { kind: "recipient", recipientId: "primary" };
  const notificationRules = [{ id: "custom", enabled: true, routeKinds: ["wecom_message"], agentTarget: target, template: "kept" }];
  const automationRules = [{ id: "new", enabled: true, trigger: { type: "message", routeKinds: ["wecom_message"] },
    action: { type: "deliver_agent", target, template: "active" } }];
  const stale = { roleNotificationRules: { Old: [] }, notificationRules };
  for (const [input, expected] of [
    [{}, ["default-wecom"]],
    [{ roleNotificationRules: {}, notificationRules }, ["custom"]],
    [{ routeProfiles: [{ id: "inbox", agentRoleId: "" }], notificationRules }, ["custom"]],
    [{ ...stale, automationRules }, ["new"]],
    [{ ...stale, automationRules: [] }, []]
  ] as const) {
    writeJson(file, { ...base, ...input });
    repo.writeConfig(repo.readConfig(), { configName: "inbox", previousId: "inbox" });
    const stored = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.deepEqual(stored.automationRules, "automationRules" in input ? input.automationRules : undefined);
    assert.deepEqual(stored.notificationRules, "notificationRules" in input ? input.notificationRules : undefined);
    assert.deepEqual(repo.readLegacyConnection("inbox")!.notificationRules?.map(rule => rule.id), expected);
  }
});

test("an unreadable automation list cannot be replaced by an empty list or cause a partial bulk save", t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const first = repo.adapterConfigPath("first");
  const last = repo.adapterConfigPath("second");
  const base = { messageServiceConnection: true, messageAdapters: ["wecom"] };
  writeJson(first, { ...base, gatewayPort: 23_001 });
  writeJson(last, { ...base, gatewayPort: 23_002, automationRules: { raw: "keep" }, roleNotificationRules: { Old: [] } });
  const original = [first, last].map(file => fs.readFileSync(file, "utf8"));
  const input = repo.readConfig();
  input.gateways.sort((a, b) => a.id.localeCompare(b.id));
  assert.equal(input.gateways[0]?.id, "first");
  input.gateways[0].gatewayPort = 23_003;
  assert.throws(() => repo.writeConfig(input), /invalid automation list/i);
  assert.deepEqual([first, last].map(file => fs.readFileSync(file, "utf8")), original);
  repo.writeConfig(input, { configName: "first", previousId: "first" });
  assert.equal(repo.readLegacyConnection("first")!.gatewayPort, 23_003);
  assert.equal(fs.readFileSync(last, "utf8"), original[1]);
});

test("an independent keyword connector retains its own wake words after unrelated edits", t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const file = repo.adapterConfigPath("inbox");
  for (const words of [["wake", "hello"], []]) {
    writeJson(file, { gatewayPort: 23_001, messageServiceConnection: true, messageAdapters: ["speech"],
      speechPushMode: "keyword", speechTriggerKeywords: words });
    const config = repo.readConfig();
    const account = config.gateways[0];
    assert.deepEqual(account.speechTriggerKeywords, words);
    account.gatewayPort = 23_002;
    account.speechTriggerKeywords = ["other role"];
    repo.writeConfig(config, { configName: "inbox", previousId: "inbox" });
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).speechTriggerKeywords, words);
    assert.deepEqual(repo.readLegacyConnection("inbox")!.speechTriggerKeywords, words);
  }
});

test("detaching a local or remote role leaves a messaging account with no default recipient", t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const file = repo.adapterConfigPath("inbox");
  const role = repo.personaConfigPath("Former");
  writeJson(role, { automationScheduleSchemaVersion: 1, automationRules: [], speechTriggerKeywords: ["former"] });
  const bytes = fs.readFileSync(role, "utf8");
  for (const agentRoleDeviceId of [undefined, "paired"]) {
    writeJson(file, { agentRoleId: "Former", agentRoleDeviceId, messageServiceConnection: true,
      gatewayPort: 23_001, messageAdapters: ["wecom"] });
    const config = repo.readConfig();
    const account = config.gateways[0];
    assert.equal(account.agentRoleDeviceId, agentRoleDeviceId);
    if (agentRoleDeviceId) {
      // Only the peer owns its role. Same-name local settings are not the remote account's rules.
      assert.deepEqual(repo.readRoleMessageConfig("Former", agentRoleDeviceId), {});
      assert.deepEqual(account.speechTriggerKeywords, []);
      assert.ok(account.routeProfiles?.every(profile => profile.agentRoleDeviceId === agentRoleDeviceId));
    } else {
      assert.deepEqual(account.speechTriggerKeywords, ["former"]);
      assert.equal(account.notificationRules?.some(rule => rule.enabled !== false && rule.routeKinds?.includes("wecom_message")), false);
    }
    account.agentRoleId = "";
    account.agentRoleDeviceId = undefined;
    const saved = repo.writeConfig(config, { configName: "inbox", previousId: "inbox" });
    assert.deepEqual(saved.gateways[0].notificationRules, []);
    const detached = repo.readLegacyConnection("inbox")!;
    assert.deepEqual(detached.automationRules, []);
    assert.deepEqual(detached.notificationRules, []);
    assert.deepEqual(detached.routeProfiles, []);
    assert.equal(detached.agentRoleId, "");
    assert.equal(detached.agentRoleDeviceId, undefined);
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).speechTriggerKeywords, undefined);
    assert.equal(fs.readFileSync(role, "utf8"), bytes);
  }
});

test("a failed standalone account rename keeps its original rules and connection", t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const file = repo.adapterConfigPath("inbox");
  writeJson(file, { gatewayPort: 23_001, messageServiceConnection: true, messageAdapters: ["wecom"], automationRules: [] });
  const original = fs.readFileSync(file, "utf8");
  const input = repo.readConfig();
  input.gateways[0].id = "renamed";
  input.gateways[0].configName = "renamed";
  const blocker = path.dirname(repo.adapterConfigPath("renamed"));
  fs.mkdirSync(path.dirname(blocker), { recursive: true });
  fs.writeFileSync(blocker, "not a directory");
  assert.throws(() => repo.writeConfig(input, { configName: "renamed", previousId: "inbox" }));
  assert.equal(fs.readFileSync(blocker, "utf8"), "not a directory");
  assert.equal(fs.readFileSync(file, "utf8"), original);
  assert.deepEqual(repo.readLegacyConnection("inbox")!.notificationRules, []);
});

test("removing a role and its last message endpoint together cannot revive default delivery when reconnected", t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const file = repo.adapterConfigPath("inbox");
  const role = repo.personaConfigPath("Former");
  writeJson(role, { automationScheduleSchemaVersion: 1, automationRules: [] });
  const original = fs.readFileSync(role, "utf8");
  for (const agentRoleDeviceId of [undefined, "paired"]) {
    writeJson(file, { agentRoleId: "Former", agentRoleDeviceId, messageServiceConnection: true,
      gatewayPort: 23_001, messageAdapters: ["wecom"] });
    const scope = { configName: "inbox", previousId: "inbox" };
    const first = repo.readConfig();
    Object.assign(first.gateways[0], { agentRoleId: "", agentRoleDeviceId: undefined, messageAdapters: [] });
    repo.writeConfig(first, scope);
    const second = repo.readConfig();
    second.gateways[0].messageAdapters = ["wecom"];
    const saved = repo.writeConfig(second, scope);
    const reloaded = repo.readConfig().gateways[0];
    for (const account of [saved.gateways[0], reloaded]) {
      assert.deepEqual(account.messageAdapters, ["wecom"]);
      assert.deepEqual(account.notificationRules, []);
      assert.deepEqual(account.automationRules, []);
      assert.deepEqual(account.routeProfiles, []);
    }
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).automationRules, []);
    assert.equal(fs.readFileSync(role, "utf8"), original);
  }
});

test("cleared role rules never fall back to nested copies, while a legacy-only role remains readable", async t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const file = repo.personaConfigPath("Example");
  const old = { id: "retired", routeKinds: ["private"], template: "", enabled: true };
  const nested = { configs: [{ notificationRules: [old] }] };
  writeJson(file, nested);
  assert.deepEqual(repo.readRoleMessageConfig("Example").automationRules?.map(rule => rule.id), ["retired"]);
  for (const cleared of [{ notificationRules: [] }, { automationRules: [] }, { automationRules: { corrupt: true } }]) {
    writeJson(file, { ...nested, ...cleared });
    const before = fs.readFileSync(file);
    for (const result of [repo.readRoleMessageConfig("Example"), await repo.readRoleMessageConfigAsync("Example")]) {
      assert.deepEqual(result.automationRules, []);
      assert.deepEqual(result.notificationRules ?? [], []);
    }
    assert.deepEqual(fs.readFileSync(file), before);
  }
});

test("an unreadable automation collection cannot start new delivery on a standalone account", t => {
  const rootDir = makeTempRoot();
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
  const file = repo.adapterConfigPath("inbox");
  const broken = { corrupt: true };
  writeJson(file, { gatewayPort: 23001, messageServiceConnection: true, messageAdapters: ["wecom"], automationRules: broken });
  const current = repo.readConfig();
  assert.deepEqual(current.gateways[0].notificationRules, []);
  current.gateways[0].gatewayPort = 23002;
  repo.writeConfig(current, { configName: "inbox", previousId: "inbox" });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).automationRules, broken);
  assert.deepEqual(repo.readLegacyConnection("inbox")!.notificationRules, []);
});

for (const mode of ["replace", "upsert"] as const) {
  test("a new independent inbox keeps an explicit empty automation list on " + mode, t => {
    for (const empty of [true, false]) {
      const rootDir = makeTempRoot();
      t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
      const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
      const item: GatewayDefinition = { id: "inbox", configName: "inbox", gatewayPort: 23_001, enabled: true,
        messageServiceConnection: true, messageAdapters: ["wecom"], ...(empty ? { automationRules: [] } : {}) };
      const scope = mode === "upsert" ? { configName: "inbox", previousId: "inbox" } : undefined;
      repo.writeConfig({ gateways: [mode === "upsert" ? repo.normalize(item) : item] }, scope);
      for (let attempt = 0; attempt < 2; attempt++) {
        const saved = JSON.parse(fs.readFileSync(repo.adapterConfigPath("inbox"), "utf8"));
        assert.deepEqual(saved.automationRules, empty ? [] : undefined);
        const active = repo.readLegacyConnection("inbox")!;
        assert.deepEqual(active.notificationRules?.map(rule => rule.id), empty ? [] : ["default-wecom"]);
        if (!attempt) repo.writeConfig({ gateways: [{ ...active, name: "New name" }] }, scope);
      }
    }
  });
}

test("enabling a configured input keeps deliberate silence but not a generated inactive projection", t => {
  for (const muted of [false, true]) {
    const rootDir = makeTempRoot();
    t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
    const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
    const input: GatewayDefinition = { id: "mail", gatewayPort: 23_001, enabled: true,
      messageServiceConnection: true, messageAdapters: ["wecom"], messageAdaptersDisabled: ["wecom"],
      ...(muted ? { automationRules: [] } : {}) };
    const normalized = repo.normalize(input);
    assert.deepEqual(normalized.automationRules, []);
    repo.writeConfig({ gateways: [connectorWriteDefinition(input, normalized)] });
    const file = repo.adapterConfigPath("mail");
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.deepEqual(saved.automationRules, muted ? [] : undefined);
    const enabled = { ...input, messageAdaptersDisabled: [] };
    repo.writeConfig({ gateways: [connectorWriteDefinition(enabled, repo.normalize(enabled))] });
    assert.deepEqual(repo.readLegacyConnection("mail")!.notificationRules?.map(rule => rule.id), muted ? [] : ["default-wecom"]);
  }
});

test("an empty, not yet connected inbox preserves only deliberately supplied silence", t => {
  for (const style of ["unset", "silent", "projection", "raw"] as const) {
    const rootDir = makeTempRoot();
    t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
    const repo = new ManagerConfigRepository({ rootDir, managerPort: 31_337 });
    const silent = style === "silent" || style === "raw";
    const input: GatewayDefinition = { id: "mail", gatewayPort: 23_001, enabled: true,
      messageServiceConnection: true, messageAdapters: [], ...(silent ? { automationRules: [] } : {}) };
    const draft = style === "projection" ? repo.normalize(input) : input;
    const write = style === "raw" ? draft : connectorWriteDefinition(draft, repo.normalize(draft));
    repo.writeConfig({ gateways: [JSON.parse(JSON.stringify(write))] });
    const persisted = JSON.parse(fs.readFileSync(repo.adapterConfigPath("mail"), "utf8"));
    assert.deepEqual(persisted.automationRules, silent ? [] : undefined, style);
    assert.equal(persisted.routeProfiles, undefined);
    assert.equal(persisted.roleNotificationRules, undefined);
    const enabled: GatewayDefinition = { ...input, messageAdapters: ["wecom"] };
    delete enabled.automationRules;
    repo.writeConfig({ gateways: [connectorWriteDefinition(enabled, repo.normalize(enabled))] });
    assert.deepEqual(repo.readLegacyConnection("mail")!.notificationRules?.map(rule => rule.id),
      silent ? [] : ["default-wecom"], style);
  }
});

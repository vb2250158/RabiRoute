import assert from "node:assert/strict";
import test from "node:test";
import { config, normalizeRuntimeRouteProfiles, rolePathsForRoute } from "./config.js";
import { normalizeGatewayDefinition, type GatewayDefinition, type NotificationRuleDefinition } from "./shared/gatewayConfigModel.js";
import { notificationRuleMismatch } from "./shared/messageRuleMatch.js";

const target = { kind: "recipient" as const, recipientId: "primary" };
function legacy(id: string, routeKinds: string[], enabled = true): NotificationRuleDefinition {
  return { id, enabled, routeKinds, agentTarget: target, template: "" };
}
function account(patch: Partial<GatewayDefinition> = {}) {
  return normalizeGatewayDefinition({
    id: "Dept__Inbox", gatewayPort: 20391, enabled: true,
    messageServiceConnection: true, messageAdapters: ["wecom"], ...patch
  } as GatewayDefinition);
}
const incoming = (routeKind: string) => ({ routeKind, text: "sample", sourceRouteId: "Dept__Inbox", variables: {} });
function matches(rules: NotificationRuleDefinition[] = [], kind = "wecom_message") {
  return rules.filter(rule => !notificationRuleMismatch(rule, incoming(kind))).map(rule => rule.id);
}

test("the complete independent account ID survives the compatibility profile and runtime projection", () => {
  const value = account();
  assert.equal(value.id, "Dept__Inbox");
  const [runtime] = normalizeRuntimeRouteProfiles(value.routeProfiles);
  assert.equal(runtime?.id, "Dept__Inbox");
  assert.equal(runtime.agentRoleId, "");
  assert.deepEqual(matches(runtime.notificationRules), ["default-wecom"]);
  const [again] = normalizeRuntimeRouteProfiles([runtime]);
  assert.equal(again?.id, runtime.id);
  assert.equal(again.agentRoleId, "");
});

test("an explicit empty binding does not inherit the previous process role", () => {
  const previous = config.agentRoleId;
  config.agentRoleId = "Previous";
  try {
    const base = { agentRoleFile: "persona.md", rolesDir: "/local-roles", dataDir: "/account" };
    const blank = rolePathsForRoute({ ...base, agentRoleId: "" });
    assert.equal(blank.roleId, "");
    assert.equal(blank.roleDir, "");
    assert.equal(blank.personaDataDir, base.dataDir);
    assert.equal(rolePathsForRoute(base).roleId, "Previous");
  } finally { config.agentRoleId = previous; }
});

test("a generic endpoint automation cannot match a private chat or turn into a wildcard", () => {
  const generic = { id: "generic", enabled: true, trigger: { type: "message", routeKinds: ["endpoint_message"] },
    action: { type: "deliver_agent", target, template: "" } };
  const [runtime] = normalizeRuntimeRouteProfiles([{ id: "inbox", automationRules: [generic] }]);
  assert.ok(runtime);
  assert.deepEqual(matches(runtime.notificationRules, "private"), []);
  assert.deepEqual(matches(runtime.notificationRules, "endpoint_message"), ["generic"]);
});

test("an unfamiliar route kind cannot widen a legacy rule, a deliberate wildcard still works", () => {
  const [runtime] = normalizeRuntimeRouteProfiles([{ id: "Legacy__Inbox", notificationRules: [
    legacy("retired", ["no_longer_supported"]), legacy("mixed", ["wecom_message", "no_longer_supported"]), legacy("any", [])
  ] }]);
  assert.equal(runtime?.id, "Inbox");
  assert.equal(runtime.agentRoleId, "Legacy");
  assert.deepEqual(matches(runtime.notificationRules, "private"), ["any"]);
  assert.deepEqual(matches(runtime.notificationRules), ["mixed", "any"]);
});

test("retired role projections never enable the default recipient for a disabled account rule", () => {
  const panel = { id: "role-panel-message", enabled: true, routeKinds: ["role_panel_message"], template: "" };
  const muted = legacy("muted", ["wecom_message"], false);
  for (const patch of [{ roleNotificationRules: { old: [] } }, { routeProfiles: [{ id: "Inbox", agentRoleId: "Old" }] }]) {
    const value = account({ ...patch, notificationRules: [panel, muted] });
    assert.deepEqual(matches(value.notificationRules), []);
    assert.deepEqual(matches(normalizeGatewayDefinition(value).notificationRules), []);
    assert.deepEqual(matches(account({ ...patch, notificationRules: [legacy("unverified", ["wecom_message"])] }).notificationRules), []);
  }
  assert.deepEqual(matches(account({ notificationRules: [panel, muted] }).notificationRules), []);
  assert.deepEqual(matches(account({ automationRules: [] }).notificationRules), []);
  assert.deepEqual(matches(account().notificationRules), ["default-wecom"]);
});

test("invalid message filters stay inactive before and after conversion into an automation", () => {
  const wrong = (value: unknown) => value as string[];
  for (const bad of ["wecom_message", 12, { kind: "private" }]) {
    const trigger = { type: "message" as const, routeKinds: wrong(bad) };
    const automation = { id: "damaged", trigger, action: { type: "deliver_agent" as const, target, template: "" } };
    for (const input of [
      { automationRules: [automation] },
      { notificationRules: [legacy("damaged", wrong(bad))] }
    ]) {
      const projected = account(input);
      for (const current of [projected, normalizeGatewayDefinition(projected)]) {
        assert.deepEqual(matches(current.notificationRules, "private"), []);
        assert.deepEqual(matches(current.notificationRules), []);
        assert.equal(current.automationRules?.find(rule => rule.id === "damaged")?.enabled, false);
        const [runtime] = normalizeRuntimeRouteProfiles(current.routeProfiles);
        assert.deepEqual(matches(runtime?.notificationRules, "private"), []);
      }
    }
  }
  const good = { id: "explicit", trigger: { type: "message" as const, routeKinds: [] },
    action: { type: "deliver_agent" as const, target, template: "" } };
  assert.deepEqual(matches(account({ automationRules: [good] }).notificationRules, "private"), ["explicit"]);
  const repaired = { ...good, trigger: { type: "message" as const, routeKinds: ["wecom_message"] } };
  assert.deepEqual(matches(account({ automationRules: [repaired] }).notificationRules), ["explicit"]);
});

test("a scalar source, trigger or speaker restriction cannot expand into an unrestricted message", () => {
  const sample = { ...incoming("wecom_message"), speakerName: "someone", triggerId: "shared" };
  for (const patch of [
    { sourceRouteIds: "Dept__Inbox" },
    { triggerIds: "shared" },
    { allowedSpeakerNames: "other" }
  ]) {
    const raw = { ...legacy("retired", ["wecom_message"]), ...patch } as unknown as NotificationRuleDefinition;
    const { sourceRouteIds, ...trigger } = raw;
    const rule = { id: raw.id, sourceRouteIds, trigger: { type: "message" as const, ...trigger },
      action: { type: "deliver_agent" as const, target, template: "" } };
    for (const input of [{ notificationRules: [raw] }, { automationRules: [rule] }]) {
      const value = account(input);
      assert.equal(value.notificationRules?.length, 1);
      assert.equal(value.notificationRules?.[0].enabled, false);
      assert.ok(notificationRuleMismatch(value.notificationRules![0], sample));
    }
    const [runtime] = normalizeRuntimeRouteProfiles([{ id: "inbox", notificationRules: [raw] }]);
    assert.equal(runtime.notificationRules[0].enabled, false);
  }
});

test("valid empty filters remain wildcards and a valid restricted automation stays enabled", () => {
  const input = legacy("active", ["wecom_message"]);
  const open = account({ notificationRules: [{ ...input, sourceRouteIds: [], triggerIds: [], allowedSpeakerNames: [] }] });
  assert.deepEqual(matches(open.notificationRules), ["active"]);
  const restricted = account({ notificationRules: [{ ...input, sourceRouteIds: ["Dept__Inbox"], triggerIds: ["trigger"], allowedSpeakerNames: ["speaker"] }] });
  const rule = restricted.notificationRules![0];
  assert.ok(notificationRuleMismatch(rule, incoming("wecom_message")));
  assert.equal(notificationRuleMismatch(rule, { ...incoming("wecom_message"), triggerId: "trigger", speakerName: "speaker" }), undefined);
});

test("an existing wildcard owns ordinary messages even when paused or restricted", () => {
  const open = legacy("existing", []);
  const cases: Array<[NotificationRuleDefinition, string[]]> = [
    [open, ["existing"]],
    [{ ...open, enabled: false }, []],
    [{ ...open, regex: "^allow$" }, []],
    [{ ...open, sourceRouteIds: ["Other"] }, []],
    [{ ...open, allowedSpeakerNames: ["Other"] }, []]
  ];
  for (const [rule, expected] of cases) {
    const current = account({ notificationRules: [rule] });
    assert.deepEqual(matches(current.notificationRules), expected);
    assert.deepEqual(matches(normalizeGatewayDefinition(current).notificationRules), expected);
    assert.deepEqual(matches(current.notificationRules, "voice_received"), []);
    assert.deepEqual(matches(current.notificationRules, "recording_camera"), []);
  }
  const limited = account({ notificationRules: [{ ...open, regex: "^allow$" }] });
  assert.equal(notificationRuleMismatch(limited.notificationRules![0], { ...incoming("wecom_message"), text: "allow" }), undefined);
});

test("an unusable speaker or text restriction never becomes an open message rule", () => {
  for (const input of [
    { allowedSpeakerNames: [" ", "\t"] },
    { targetGroupId: 123 }, { targetUserId: 123 }, { regex: { pattern: "specific" } }
  ]) {
    const raw = { ...legacy("limited", ["wecom_message"]), ...input } as unknown as NotificationRuleDefinition;
    const rule = { id: raw.id, trigger: { type: "message" as const, ...raw },
      action: { type: "deliver_agent" as const, target, template: "" } };
    for (const data of [{ notificationRules: [raw] }, { automationRules: [rule] }]) {
      const accountRule = account(data);
      assert.deepEqual(matches(accountRule.notificationRules), []);
      assert.deepEqual(matches(normalizeGatewayDefinition(accountRule).notificationRules), []);
    }
    const [runtime] = normalizeRuntimeRouteProfiles([{ id: "inbox", notificationRules: [raw] }]);
    assert.deepEqual(matches(runtime.notificationRules), []);
  }
});

test("damaged records stay inactive beside valid rules in both runtime projections", () => {
  const valid = legacy("wanted", ["wecom_message"]);
  for (const item of [null, false, "retired", 5, { id: "old-unknown", trigger: { type: "obsolete" }, action: { type: "obsolete" } }]) {
    const projected = account({ automationRules: [item, { id: valid.id, enabled: true,
      trigger: { type: "message", routeKinds: valid.routeKinds }, action: { type: "deliver_agent", target } }] } as unknown as GatewayDefinition);
    assert.deepEqual(matches(projected.notificationRules), ["wanted"]);
    assert.deepEqual(matches(normalizeGatewayDefinition(projected).notificationRules), ["wanted"]);
  }
  const old = account({ notificationRules: [null, false, 123, valid] as unknown as NotificationRuleDefinition[] });
  assert.deepEqual(matches(old.notificationRules), ["wanted"]);
});

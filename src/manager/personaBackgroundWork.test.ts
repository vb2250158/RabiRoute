import assert from "node:assert/strict";
import test from "node:test";
import { defaultAgentRecipients, type AgentSessionDestination } from "../shared/agentDeliveryTarget.js";
import { remoteAgentTargetKey } from "../shared/routeAgentTargets.js";
import { notificationRulesFromPersonaAutomations, type GatewayDefinition, type NotificationRuleDefinition, type PersonaAutomationRuleDefinition } from "../shared/gatewayConfigModel.js";
import { migrateAgentDeliveryConfiguration } from "./agentDeliveryMigration.js";
import { backgroundPersonaId, memoryAutomationRuleId } from "./personaBackgroundWork.js";

const rule: NotificationRuleDefinition = {
  id: "memory-consolidation", enabled: true, routeKinds: ["manual_trigger"],
  triggerIds: ["memory-consolidation"], agentTarget: { kind: "recipient", recipientId: "primary" }, template: ""
};
const owner: GatewayDefinition = {
  id: "account", gatewayPort: 32411, agentRoleId: "Example", enabled: true, agentAdapters: ["codex"],
  primaryAgentTarget: "local:codex", agentRecipients: defaultAgentRecipients(), notificationRules: [rule]
};

test("only an enabled local binding can initiate background persona work", () => {
  for (const overrides of [
    { agentRoleDeviceId: "another-computer" }, { enabled: false }, { agentRoleId: "" },
    { agentRoleId: "  ", messageServiceConnection: true }, { id: "Old__name", agentRoleId: "" }
  ]) {
    assert.equal(backgroundPersonaId({ ...owner, ...overrides }), undefined);
    assert.equal(memoryAutomationRuleId({ ...owner, ...overrides }), undefined);
  }
  assert.equal(backgroundPersonaId(owner), "Example");
  assert.equal(memoryAutomationRuleId(owner), rule.id);
});

test("memory scheduling respects the saved source, trigger, target, and pause state", () => {
  for (const change of [
    { enabled: false }, { sourceRouteIds: ["elsewhere"] }, { routeKinds: ["private"] },
    { triggerIds: [] }, { agentTarget: undefined }, { targetGroupId: "room" }
  ]) assert.equal(memoryAutomationRuleId({ ...owner, notificationRules: [{ ...rule, ...change }] }), undefined);
  assert.equal(memoryAutomationRuleId({ ...owner, notificationRules: [] }), undefined);
  assert.equal(memoryAutomationRuleId({ ...owner, agentRecipients: [] }), undefined);
  assert.equal(memoryAutomationRuleId({ ...owner, primaryAgentTarget: "" }), undefined);
  assert.equal(memoryAutomationRuleId({ ...owner, disabledAgentTargets: ["local:codex"] }), undefined);
  const session = { ...rule, agentTarget: { kind: "session" as const, agentAdapter: "codex", agentTargetId: "local:codex",
    sessionId: "existing", sessionName: "Automated", workspace: "" } };
  assert.equal(memoryAutomationRuleId({ ...owner, primaryAgentTarget: "", notificationRules: [session] }), rule.id);
  assert.equal(memoryAutomationRuleId({ ...owner, disabledAgentTargets: ["local:codex"], notificationRules: [session] }), undefined);
});

test("memory work stops when the selected session loses its owner without borrowing another Agent", () => {
  const selected: AgentSessionDestination = { kind: "session", agentAdapter: "codex", agentTargetId: "local:codex",
    sessionId: "original", sessionName: "Original", workspace: "" };
  const match = (agentTarget: AgentSessionDestination, changes: Partial<GatewayDefinition> = {}) =>
    memoryAutomationRuleId({ ...owner, ...changes, notificationRules: [{ ...rule, agentTarget }] });
  assert.equal(match(selected), rule.id);
  assert.equal(match(selected, { agentAdapters: ["dsh"], primaryAgentTarget: "local:dsh" }), undefined);
  assert.equal(match({ ...selected, agentAdapter: "dsh" }, { agentAdapters: ["codex", "dsh"] }), undefined);
  const binding = { instanceId: "worker", agentId: "qa", ownerDeviceId: "device-a" };
  const id = remoteAgentTargetKey(binding);
  const peer = { ...selected, agentTargetId: id };
  const remote = { id, provider: "codex" as const, ...binding };
  assert.equal(match(peer, { remoteAgentTargets: [remote] }), rule.id);
  assert.equal(match(peer, { remoteAgentTargets: [] }), undefined);
  const bound = { ...peer, instanceBinding: binding };
  assert.equal(match(bound, { remoteAgentTargets: [] }), rule.id);
  assert.equal(match(bound, { disabledAgentTargets: [id] }), undefined);
  assert.equal(match(bound, { remoteAgentTargets: [{ ...remote, provider: "dsh" }] }), undefined);
  const bot = { kind: "ds_bot" as const, agentAdapter: "dsh" as const, agentTargetId: "local:dsh", botId: "bot",
    botName: "Bot", botScopeId: "scope", dshBaseUrl: "http://localhost:18080" };
  assert.equal(memoryAutomationRuleId({ ...owner, agentAdapters: [], primaryAgentTarget: "",
    notificationRules: [{ ...rule, agentTarget: bot }] }), rule.id);
});

test("the scheduler follows scoped migrated IDs and never picks an arbitrary sibling", () => {
  const migrated = migrateAgentDeliveryConfiguration({ automationRules: [] }, [owner, { ...owner, id: "other" }]);
  const rules = notificationRulesFromPersonaAutomations(migrated.persona.automationRules as PersonaAutomationRuleDefinition[]);
  assert.equal(rules.length, 2);
  for (const route of migrated.routes) {
    const selected = memoryAutomationRuleId({ ...route, notificationRules: rules });
    assert.match(selected!, /^memory-consolidation-[a-f0-9]{10}$/);
    assert.equal(selected, rules.find(item => item.sourceRouteIds?.includes(route.id))!.id);
  }
  const renamed = { ...rule, id: "custom" };
  assert.equal(memoryAutomationRuleId({ ...owner, notificationRules: [renamed] }), renamed.id);
  assert.equal(memoryAutomationRuleId({ ...owner, notificationRules: [renamed, rule] }), rule.id);
  assert.equal(memoryAutomationRuleId({ ...owner, notificationRules: [renamed, { ...rule, id: "other" }] }), undefined);
});

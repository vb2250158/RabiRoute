import assert from "node:assert/strict";
import test from "node:test";
import { createRoleEditorActions } from "../../src/plugins/io.rabiroute.manager.persona/web/persona/roleEditorActions";
import type { GatewayDefinition } from "../src/types";

function fixture() {
  const draft = { id: "role", gatewayPort: 0, automationRules: [], heartbeatSkipWhenAgentBusy: true } as GatewayDefinition;
  let changes = 0;
  const actions = createRoleEditorActions(() => draft, () => { changes++; });
  return { draft, actions, changes: () => changes };
}

test("new scheduled tasks have their own normal-delivery default", () => {
  const { draft, actions } = fixture();
  const id = actions.addAutomation("schedule", "deliver_agent");
  const rule = draft.automationRules!.find(rule => rule.id === id)!;
  assert.equal(rule.trigger.type, "schedule");
  if (rule.trigger.type !== "schedule") return;
  assert.equal(rule.trigger.schedule.skipWhenAgentBusy, false);
  assert.equal(rule.trigger.schedule.enabled, true);
});

test("reenabling a legacy task restores its disabled schedule without changing identity or scope", () => {
  const { draft, actions, changes } = fixture();
  draft.automationRules = [{ id: "old", enabled: true, sourceRouteIds: ["route-a", "missing-route"],
    trigger: { type: "schedule", schedule: { id: "old-time", type: "daily_time", timeOfDay: "09:30", enabled: false } },
    action: { type: "run_script", scriptPath: "check.py" } }];
  actions.updateAutomation("old", { enabled: true });
  const rule = draft.automationRules[0];
  assert.equal(rule.enabled, true);
  assert.deepEqual(rule.sourceRouteIds, ["route-a", "missing-route"]);
  assert.deepEqual(JSON.parse(JSON.stringify(rule.trigger)), { type: "schedule", schedule: { id: "old-time", type: "daily_time", timeOfDay: "09:30", enabled: true } });
  actions.updateAutomation("old", { enabled: false });
  assert.equal(draft.automationRules[0].enabled, false);
  assert.equal(changes(), 2);
});

test("the role panel rule can be disabled and removed in the role editor", () => {
  const { draft, actions } = fixture();
  const id = "role-panel-message";
  draft.automationRules = [{
    id, enabled: true,
    trigger: { type: "message", routeKinds: ["role_panel_message"] },
    action: { type: "deliver_agent", target: { kind: "recipient", recipientId: "primary" } }
  }];
  actions.updateAutomation(id, { enabled: false });
  assert.equal(draft.notificationRules?.[0]?.enabled, false);
  actions.removeAutomation(id);
  assert.deepEqual(draft.automationRules, []);
  assert.deepEqual(draft.notificationRules, []);
});

test("a no-op edit does not replace the reactive automation list or its notifications", () => {
  const { draft, actions, changes } = fixture();
  const existing = { id: "A", enabled: false, trigger: { type: "message" as const, routeKinds: ["private"] },
    action: { type: "deliver_agent" as const, target: { kind: "recipient" as const, recipientId: "primary" } } };
  draft.automationRules = [existing];
  draft.notificationRules = [];
  const rules = draft.automationRules;
  const notifications = draft.notificationRules;
  actions.insertAutomation(existing);
  actions.removeAutomation("not-present");
  actions.updateAutomation("not-present", { enabled: true });
  assert.equal(draft.automationRules, rules);
  assert.equal(draft.notificationRules, notifications);
  assert.equal(changes(), 0);
  actions.updateAutomation("A", { enabled: true });
  assert.equal(draft.notificationRules?.[0]?.id, "A");
  assert.equal(draft.notificationRules?.[0]?.enabled, true);
  assert.equal(changes(), 1);
});

test("the role editor only exposes automation actions", () => {
  const { actions } = fixture();
  assert.equal("updateRule" in actions, false);
  assert.equal("updateAutomation" in actions, true);
});

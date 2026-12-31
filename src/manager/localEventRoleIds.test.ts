import assert from "node:assert/strict";
import test from "node:test";
import type { PersonaAutomationRuleDefinition } from "../shared/gatewayConfigModel.js";
import { localEventRoleIds } from "./localEventRoleIds.js";

const rule: PersonaAutomationRuleDefinition = { id: "voice", trigger: { type: "message", routeKinds: ["voice_received"] },
  action: { type: "record_history" } };

test("wearable and recording events cannot infer an owner from the gateway ID or a default role", () => {
  const gateway = { id: "old__account", enabled: true, automationRules: [rule], messageServiceConnection: true };
  for (const kind of [undefined, "voice_received"]) {
    assert.deepEqual(localEventRoleIds(gateway, kind), []);
    assert.deepEqual(localEventRoleIds({ ...gateway, agentRoleId: " " }, kind), []);
    const local = { ...gateway, agentRoleId: "bound" };
    assert.deepEqual(localEventRoleIds(local, kind), ["bound"]);
    assert.deepEqual(localEventRoleIds({ ...local, enabled: false }, kind), []);
    assert.deepEqual(localEventRoleIds({ ...local, agentRoleDeviceId: "other-host" }, kind), []);
  }
});

test("observation roles obey the matching profile, rule, source and host", () => {
  const gateway = { id: "gateway", agentRoleId: "parent", automationRules: [rule], routeProfiles: [
    { id: "local", agentRoleId: "owner" }, { id: "empty", agentRoleId: "" }, { id: "remote", agentRoleId: "peer", agentRoleDeviceId: "other" },
    { id: "off", agentRoleId: "disabled", enabled: false },
    { id: "restricted", agentRoleId: "restricted", automationRules: [{ ...rule, sourceRouteIds: ["elsewhere"] }] }
  ] };
  assert.deepEqual(localEventRoleIds(gateway, "voice_received"), ["owner"]);
  assert.deepEqual(localEventRoleIds(gateway, "recording_window"), []);
  assert.deepEqual(localEventRoleIds(gateway, "voice_received", () => false), []);
  assert.deepEqual(localEventRoleIds({ ...gateway, agentRoleDeviceId: "other" }, "voice_received"), []);
});

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import type { GatewayDefinition, PersonaAutomationRuleDefinition } from "../src/types";
import { remoteAgentTargetKey } from "../../src/shared/routeAgentTargets";
import { routeFlow, routeFlowAgent } from "../../src/plugins/io.rabiroute.manager.core/src/manager/roleRouteFlow";
import { routeFlowTranslations } from "../../src/plugins/io.rabiroute.manager.core/web/routeFlowTranslations";

const overviewSource = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.core/web/pages/OverviewPage.vue", import.meta.url), "utf8");
const motionSource = fs.readFileSync(new URL("../src/motion.css", import.meta.url), "utf8");

function route(patch: Partial<GatewayDefinition> = {}): GatewayDefinition {
  return {
    id: "route", messageAdapters: ["napcat", "rolePanel"], agentAdapters: ["codex"], primaryAgentAdapter: "codex",
    codexThreadName: "RabiRoute 仓库", ...patch
  } as GatewayDefinition;
}

test("a Route reads as its external message endpoints leading to the primary Agent", () => {
  const flow = routeFlow(route());
  // The role panel is the role's own window, not a message source.
  assert.deepEqual(flow.endpoints, [{ type: "napcat", paused: false }]);
  assert.deepEqual(flow.agent, { provider: "codex", remote: false, sessionName: "RabiRoute 仓库", paused: false });
  assert.equal(flow.inputsPaused, false);
  assert.equal(flow.routeDisabled, false);
  assert.equal(routeFlow(route({ enabled: false })).routeDisabled, true);
});

test("a paused endpoint stays on the line, marked paused, instead of disappearing", () => {
  const byList = routeFlow(route({ messageAdapters: ["napcat", "wecom"], messageAdaptersDisabled: ["wecom"] }));
  assert.deepEqual(byList.endpoints, [{ type: "napcat", paused: false }, { type: "wecom", paused: true }]);
  const byPolicy = routeFlow(route({ messageAdapters: ["napcat"], messageAdapterPolicies: { napcat: { inputEnabled: false } } } as Partial<GatewayDefinition>));
  assert.equal(byPolicy.endpoints[0].paused, true);
  const legacy = routeFlow(route({ messageAdapters: ["fennenote", "wearable", "remoteAgent"], messageAdaptersDisabled: ["fennenote"] }));
  assert.deepEqual(legacy.endpoints, [{ type: "speech", paused: true }]);
});

const primaryAutomation: PersonaAutomationRuleDefinition = {
  id: "notify-primary",
  trigger: { type: "message", routeKinds: ["role_panel_message"] },
  action: { type: "deliver_agent", target: { kind: "recipient", recipientId: "primary" } }
};

test("saved automation to the primary Agent supplies an input even with no connectors", () => {
  const flow = routeFlow(route({ messageAdapters: [], automationRules: [primaryAutomation] }));
  assert.deepEqual(flow.endpoints, [{ type: "automation", paused: false }]);
  assert.equal(flow.agent?.provider, "codex");
});

test("automation is counted for its configured route and recipient executor", () => {
  const flow = routeFlow(route({ automationRules: [
    { ...primaryAutomation, sourceRouteIds: ["another-route"] },
    { ...primaryAutomation, action: { type: "record_history" } },
    { ...primaryAutomation, action: { type: "deliver_agent" } },
    { ...primaryAutomation, action: { type: "deliver_agent", target: { kind: "recipient", recipientId: "plan-secretary" } } }
  ] }));
  assert.deepEqual(flow.endpoints, [{ type: "napcat", paused: false }]);

  const custom = routeFlow(route({
    agentRecipients: [{ id: "main", name: "Main", executor: "primary" }],
    automationRules: [{ ...primaryAutomation, sourceRouteIds: ["route"],
      action: { type: "deliver_agent", target: { kind: "recipient", recipientId: "main" } } }]
  }));
  assert.deepEqual(custom.endpoints, [{ type: "napcat", paused: false }, { type: "automation", paused: false }]);
});

test("automation stays visible and paused until at least one delivery is enabled", () => {
  const disabled = { ...primaryAutomation, enabled: false };
  const schedule: PersonaAutomationRuleDefinition = {
    ...primaryAutomation, id: "scheduled-primary",
    trigger: { type: "schedule", schedule: { id: "interval", type: "interval", intervalSeconds: 900, enabled: false } }
  };
  const flow = routeFlow(route({ messageAdapters: [], automationRules: [disabled, schedule] }));
  assert.deepEqual(flow.endpoints, [{ type: "automation", paused: true }]);
  assert.deepEqual(routeFlow(route({ messageAdapters: [], automationRules: [disabled, schedule, primaryAutomation] })).endpoints,
    [{ type: "automation", paused: false }]);
});

test("switching off every input keeps the endpoints and marks the whole line paused", () => {
  assert.equal(routeFlow(route({ messageInputsDisabled: true })).inputsPaused, true);
  assert.equal(routeFlow(route({ messageAdapters: ["napcat", "disabled"] })).inputsPaused, true);
  assert.deepEqual(routeFlow(route({ messageAdapters: ["napcat", "disabled"] })).endpoints, [{ type: "napcat", paused: false }]);
});

test("the Agent end follows the explicit primary target, local or on another computer", () => {
  const local = routeFlowAgent(route({ agentAdapters: ["codex", "workbuddy"], primaryAgentTarget: "local:workbuddy", workbuddySessionName: "周报任务" }));
  assert.deepEqual(local, { provider: "workbuddy", remote: false, sessionName: "周报任务", paused: false });

  const binding = { instanceId: "home-nas", agentId: "dsh-main", ownerDeviceId: "pc-home" };
  const remote = routeFlowAgent(route({
    agentAdapters: [],
    remoteAgentTargets: [{ ...binding, id: remoteAgentTargetKey(binding), provider: "dsh", sessionName: "家里电脑" }],
    primaryAgentTarget: remoteAgentTargetKey(binding)
  } as Partial<GatewayDefinition>));
  assert.deepEqual(remote, { provider: "dsh", remote: true, sessionName: "家里电脑", paused: false });
});

test("a remote target never borrows the local session name of the same provider", () => {
  const binding = { instanceId: "home-nas", agentId: "codex-two", ownerDeviceId: "pc-home" };
  const remote = routeFlowAgent(route({
    agentAdapters: ["codex"], codexThreadName: "本机任务",
    remoteAgentTargets: [{ ...binding, id: remoteAgentTargetKey(binding), provider: "codex" }],
    primaryAgentTarget: remoteAgentTargetKey(binding)
  } as Partial<GatewayDefinition>));
  assert.deepEqual(remote, { provider: "codex", remote: true, sessionName: "", paused: false });
});

test("a configured Agent with paused delivery stays wired, marked paused, instead of looking unselected", () => {
  assert.deepEqual(routeFlowAgent(route({ disabledAgentTargets: ["local:codex"] })), {
    provider: "codex", remote: false, sessionName: "RabiRoute 仓库", paused: true
  });
  assert.equal(routeFlow(route({ disabledAgentTargets: ["local:codex"] })).inputsPaused, false);
});

test("a Route without a usable Agent target shows an open end instead of throwing", () => {
  assert.equal(routeFlowAgent(route({ agentAdapters: [], primaryAgentTarget: "" })), null);
  // A malformed saved target is shown as missing; the Route page owns the repair.
  const broken = route({ remoteAgentTargets: [{ id: "wrong", provider: "codex", instanceId: "a", agentId: "b" }] } as Partial<GatewayDefinition>);
  assert.equal(routeFlowAgent(broken), null);
});

test("Route-flow wording ships in both translated locales", () => {
  assert.deepEqual(Object.keys(routeFlowTranslations.en).sort(), Object.keys(routeFlowTranslations.ja).sort());
  assert.notEqual(routeFlowTranslations.en["暂无路由"], routeFlowTranslations.en["路由状态未同步"]);
  assert.equal(routeFlowTranslations.en["投递已暂停"], "Delivery paused");
  assert.equal(routeFlowTranslations.ja["投递已暂停"], "配信を一時停止中");
});

test("the role list draws Route lines from configuration only", () => {
  assert.match(overviewSource, /<div v-if="card\.routeStatus" class="route-card-flow route-card-state">[\s\S]*?<ul v-else class="route-card-flow route-flow-list"/);
  assert.match(overviewSource, /routeFlow\b/);
  assert.match(overviewSource, /route-flow-agent--paused/);
  // Configuration, not process liveness: the page still never reads runtime state.
  assert.doesNotMatch(overviewSource, /runtimeFor|runtime\.running/);
  // Reduced motion is owned by the shared fallback in motion.css, which also covers this page.
  assert.match(motionSource, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?animation-duration: \.01ms !important[\s\S]*?transition-duration: \.01ms !important/);
  assert.doesNotMatch(overviewSource, /route-flow-travel/);
});

test("role cards keep message inputs compact and expose a read-only list", () => {
  const summary = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.core/web/components/RouteInputSummary.vue", import.meta.url), "utf8");
  assert.doesNotMatch(overviewSource, /grid-auto-rows:\s*1fr/);
  // The actual page is selected by the active contributions in overview-capabilities.test.
  const add = overviewSource.match(/<router-link\b[^>]*class="route-add-input"[^>]*>/)?.[0] ?? "";
  assert.match(add, /v-else-if="gateway && messagePage"/);
  assert.match(add, /:to="\{\s*path: messagePage,\s*query: \{ add: '1' \}\s*\}"/);
  assert.match(overviewSource, /<span v-else class="route-flow-empty">/);
  assert.ok(overviewSource.includes('routeScopedAdaptersPath(store.configNameFor(gw))'));
  assert.match(summary, /entries\.slice\(0, 3\)/);
  assert.match(summary, /v-for="item in matches"/);
  assert.match(summary, /mdi-format-list-bulleted/);
  assert.doesNotMatch(summary, /mdi-chevron-down|v-select|v-autocomplete/);
  assert.match(summary, /<span v-if="entries.length === 1 && !entries\[0\].names/);
});

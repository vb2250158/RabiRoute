import { DEFAULT_ALL_DAY_SETTINGS } from "@shared/allDayRecording";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { compile } from "@vue/compiler-dom";
import { parse } from "@vue/compiler-sfc";
import * as Vue from "vue";
import { automationEndpoint, automationEndpoints, automationTriggerOptions } from "../../src/plugins/io.rabiroute.manager.persona/web/persona/automationEndpoints";
import type { PersonaAutomationRuleDefinition } from "../src/types";

function messageRule(routeKinds: string[]): PersonaAutomationRuleDefinition {
  return { id: "test-rule", trigger: { type: "message", routeKinds }, action: { type: "deliver_agent" } };
}

test("each selectable message type returns to the same category after saving", () => {
  for (const endpoint of automationEndpoints.filter(option => option.value !== "schedule")) {
    assert.equal(automationEndpoint(messageRule([...endpoint.routeKinds])), endpoint.value);
  }
});

test("all schedule modes share the scheduled-task category for either action", () => {
  for (const type of ["interval", "daily_time", "once_at"] as const) {
    for (const action of [{ type: "deliver_agent" }, { type: "run_script", scriptPath: "check.py" }] as const) {
      assert.equal(automationEndpoint({ id: "schedule", trigger: { type: "schedule", schedule: { id: "time", type } }, action }), "schedule");
    }
  }
});

test("legacy, broad, and unknown rules remain visible without changing their filters", () => {
  for (const kinds of [[], ["future_message"], ["heartbeat"]]) {
    const rule = messageRule(kinds);
    const snapshot = JSON.stringify(rule);
    assert.equal(automationEndpoint(rule), "webhook");
    assert.equal(JSON.stringify(rule), snapshot);
  }
  assert.equal(automationEndpoint(messageRule(["private", "weixin_message"])), "napcat");
});

test("clicking an active source tab never replaces a rule's filters with category defaults", () => {
  const file = new URL("../../src/plugins/io.rabiroute.manager.persona/web/components/AutomationEndpointNav.vue", import.meta.url);
  const { descriptor } = parse(fs.readFileSync(file, "utf8"));
  const { code } = compile(descriptor.template!.content, { mode: "function", prefixIdentifiers: true });
  const render = new Function("Vue", code)({ ...Vue, resolveComponent: (name: string) => name });
  function buttons(node: unknown): Vue.VNode[] {
    if (Array.isArray(node)) return node.flatMap(buttons);
    if (!Vue.isVNode(node)) return [];
    return node.type === "button" ? [node] : buttons(node.children);
  }

  for (const kinds of [["private"], ["qqbot_dm"], ["voice_received"], ["endpoint_message"], ["private", "weixin_message"]]) {
    const modelValue = automationEndpoint(messageRule(kinds));
    const changes: string[][] = [];
    const tabs = buttons(render({
      modelValue, visibleEndpoints: automationEndpoints,
      $emit: (name: string, value: string) => changes.push([name, value])
    }, []));
    const active = tabs.find(tab => tab.key === modelValue)?.props?.onClick;
    const other = tabs.find(tab => tab.key === "schedule")?.props?.onClick;
    assert.ok(typeof active === "function" && typeof other === "function");
    active();
    assert.deepEqual(changes, [], "reselecting " + modelValue + " would rewrite " + kinds.join(", "));
    other();
    assert.deepEqual(changes, [["update:modelValue", "schedule"]]);
  }
});

test("speech rules use the speech service category and retain legacy filters", () => {
  for (const endpointType of [undefined, "speech", "fennenote"]) {
    const rule = messageRule(["voice_transcript"]);
    if (rule.trigger.type !== "message") throw new Error("message fixture required");
    Object.assign(rule.trigger, { endpointType, allowedSpeakerNames: ["Speaker"], regex: "hello" });
    const snapshot = JSON.stringify(rule);
    assert.equal(automationEndpoint(rule), "speech");
    assert.equal(JSON.stringify(rule), snapshot);
  }
  assert.equal(automationEndpoints.find(endpoint => endpoint.value === "speech")?.title, "语音服务");
  assert.ok(!automationEndpoints.some(endpoint => endpoint.value === "fennenote"));
});

test("creating a rule offers manual and template previews with an explicit Create button", () => {
  const page = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.persona/web/pages/PersonaTemplatePage.vue", import.meta.url), "utf8");
  const start = page.indexOf('class="app-card glass-card section-card automation-workspace app-card--flat"');
  const end = page.indexOf('<v-dialog v-model="templateVariablesDialog"');
  assert.ok(start >= 0 && end > start);
  const workspace = page.slice(start, end);
  assert.doesNotMatch(workspace, /<v-menu|value="schedule"|定制任务/);
  assert.match(workspace, /@click="openAutomationCreation">.*新增定时任务/);
  assert.match(page, /v-model="automationCreationDialog"[\s\S]*通过模板创建[\s\S]*手动创建/);
  assert.match(page, /<v-autocomplete\s+:model-value="activeAutomation.action.type"[\s\S]*@update:model-value="selectAutomationAction"/);
  assert.match(page, /:prepend-icon="item.raw.icon"/);
  assert.match(page, /activeAutomation.action.type === 'deliver_agent'[\s\S]*任务模板（可选）[\s\S]*selectAutomationTaskTemplate/);
  assert.match(page, /<AutomationWorkflowPicker\s+v-else-if="activeAutomation.action.type === 'run_workflow'"/);
  assert.doesNotMatch(page, /timerInputEnabled|enableTimerInput/);
  assert.match(page, /patchAutomationSchedule\(\{ skipWhenAgentBusy:/);
  assert.match(page, /@click="confirmAutomation"[^>]*>{{ t\(automationPreview \? '新建' : '确定'\) }}/);
  assert.match(page, /automationEdit\.value = JSON\.parse\(JSON\.stringify\(rule\)\)/);
  assert.match(page, /if \(open\) return;[\s\S]*automationEdit\.value = null/);
  assert.match(page, /<AutomationEndpointNav v-model="selectedAutomationEndpoint"/);
  assert.match(page, /<AutomationEndpointNav v-model="selectedEndpoint"/);
});

test("rule trigger tabs require configuration except for built-in schedules and webhooks", () => {
  assert.deepEqual(automationTriggerOptions(new Set()).map(item => item.value), ["schedule", "webhook"]);
  const recording = { ...DEFAULT_ALL_DAY_SETTINGS, sources: { ...DEFAULT_ALL_DAY_SETTINGS.sources, camera: true } };
  assert.deepEqual(automationTriggerOptions(new Set(["wecom"]), recording).map(item => item.value), ["wecom", "schedule", "webhook", "camera", "session"]);
});

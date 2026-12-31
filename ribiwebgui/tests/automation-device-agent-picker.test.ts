import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import * as vue from "vue";

test("automation searches agents once per query and keeps device navigation local", t => {
  const file = new URL("../src/automation/AutomationDeviceAgentPicker.vue", import.meta.url);
  const script = compileScript(parse(fs.readFileSync(file, "utf8")).descriptor, { id: "automation-picker" });
  const code = transformSync(script.content, { loader: "ts", format: "cjs", target: "es2022" }).code;
  const module = { exports: {} as { default: { setup: (...args: any[]) => any } } };
  vm.runInNewContext(code, { module, exports: module.exports, require(name: string) {
    if (name === "vue") return { ...vue, resolveComponent: (name: string) => name };
    if (name.endsWith("PickerSections.vue")) return {};
    if (name.endsWith("i18n/index")) return { useI18n: () => ({ t: (text: string) => text }) };
    throw new Error(name);
  } });
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  let reads = 0;
  const devices = Array.from({ length: 20 }, (_, i) => ({ value: String(i), title: "Computer " + i }));
  const agents = Array.from({ length: 76 }, (_, i) => ({
    id: "agent-" + i, title: i % 4 === 0 ? "Writer" : "Assistant",
    get device() { reads++; return String(Math.floor(i / 4)); }
  }));
  const props = vue.shallowReactive({ devices, agents });
  const picker = scope.run(() => module.exports.default.setup(props, { emit() {}, expose() {} }));
  picker.query.value = "  WRITER  ";
  assert.equal(picker.visibleDevices.value.length, 19);
  assert.equal(picker.visibleAgents.value[0].id, "agent-0");
  assert.equal(reads, agents.length);
  picker.device.value = "6";
  assert.equal(picker.visibleAgents.value[0].id, "agent-24");
  assert.equal(reads, agents.length);
  picker.query.value = "agent-75";
  assert.equal(picker.visibleAgents.value[0].id, "agent-75");
  picker.query.value = "Computer 6";
  assert.equal(picker.visibleAgents.value.length, 4);
  picker.query.value = "Computer 19";
  assert.equal(picker.visibleDevices.value.length, 1);
  assert.equal(picker.sections.value.length, 0);
  picker.query.value = "";
  props.agents = [];
  assert.equal(picker.visibleAgents.value.length, 0);
  assert.equal(picker.sections.value.length, 0);
});

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import * as vue from "vue";

const file = new URL("../src/components/PickerSections.vue", import.meta.url);
const script = compileScript(parse(fs.readFileSync(file, "utf8")).descriptor, { id: "picker-sections" });
const code = transformSync(script.content, { loader: "ts", format: "cjs", target: "es2022" }).code;

test("section navigation and scroll tracking keep one results panel and reset it after a search", async t => {
  class Section { constructor(public offsetTop: number) {} }
  const module = { exports: {} as { default: { setup: (...args: any[]) => any } } };
  vm.runInNewContext(code, { module, exports: module.exports, require: () => vue, HTMLElement: Section });
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const groups = ["chat", "social", "team"].map(key => ({ key, title: key, choices: [key] }));
  const props = vue.reactive({ groups, query: "", initialKey: "social" });
  const model = scope.run(() => module.exports.default.setup(props, { expose() {} }));
  const panel = { scrollTop: 0, children: [new Section(0), new Section(200), new Section(540)] };
  model.results.value = panel;
  await vue.nextTick();
  assert.equal(panel.scrollTop, 200);
  model.locate("team");
  assert.equal(panel.scrollTop, 540);
  assert.equal(props.groups.length, 3);
  panel.scrollTop = 300;
  model.followScroll();
  assert.equal(model.active.value, "social");
  props.query = "chat";
  props.groups = [groups[0]];
  await vue.nextTick();
  assert.equal(panel.scrollTop, 0);
  assert.equal(model.active.value, "chat");
});

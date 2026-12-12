import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import * as vue from "vue";
import * as editor from "./workbenchEditor";

const { configFields } = editor;

const definition = JSON.parse(await readFile(new URL("../../workbench-definition.json", import.meta.url), "utf8"));

// 兜底字段表只在节点定义没有 fields 时才会被用到（nodeConfigFields），
// 但两份表一旦漂移，定义加载不到时「需人工确认」这类字段就会在界面上静默消失。
// 2026-12-12 之前 command 缺 approval、agent 的 multiTurn 只在兜底表里，就是这么漂的。
test("兜底字段表与节点定义逐项一致", () => {
  const kinds = Object.keys(definition.capabilities).filter(kind => configFields[kind]);
  assert.ok(kinds.length >= 5, "至少要覆盖 command / agent / asset / human / generate");
  for (const kind of kinds) {
    const defined = new Map<string, any>((definition.capabilities[kind].fields ?? [])
      .map((field: any): [string, any] => [field.path, field]));
    const fallback = new Map<string, any>(configFields[kind].map((field): [string, any] => [field.path, field]));
    assert.deepEqual([...fallback.keys()].sort(), [...defined.keys()].sort(), `${kind} 的字段路径不一致`);
    for (const [path, field] of defined) {
      const other = fallback.get(path);
      assert.equal(other.label, field.label, `${kind}.${path} 的标签不一致`);
      assert.equal(other.type ?? undefined, field.type ?? undefined, `${kind}.${path} 的类型不一致`);
      assert.deepEqual(other.options ?? undefined, field.options ?? undefined, `${kind}.${path} 的选项不一致`);
    }
  }
});


test("keeps independent reviewer fields mutually exclusive for bound and unbound Agents", async () => {
  const page = new URL("./WorkbenchNodeFields.vue", import.meta.url);
  const descriptor = parse(await readFile(page, "utf8")).descriptor;
  const script = compileScript(descriptor, { id: "WorkbenchNodeFields" });
  const module = { exports: {} as { default?: {
    setup(props: Record<string, unknown>, context: { expose(): void }): { fields: vue.ComputedRef<editor.ConfigField[]> };
  } } };
  const dependencies: Record<string, object> = {
    vue,
    "./workbenchEditor": editor,
    "./AutoDlFields.vue": {},
    "./workflowParameters": {},
    "./autodlVideo": {},
  };
  vm.runInNewContext(transformSync(script.content, { loader: "ts", format: "cjs" }).code, {
    module, exports: module.exports,
    require: (id: string) => {
      assert.ok(Object.hasOwn(dependencies, id), id);
      return dependencies[id];
    },
  });

  const single = "independentFromNodeId";
  const plural = "independentFromNodeIds";
  const bindings = [
    { config: {}, showsSource: true, showsTarget: true },
    { config: { cli: { provider: "codex" } }, showsSource: false, showsTarget: false },
    { config: { target: { threadId: "review-session" } }, showsSource: true, showsTarget: false },
  ];
  for (const fields of [undefined, definition.capabilities.agent.fields]) {
    for (const { config, showsSource, showsTarget } of bindings) {
      for (const [field, value] of [[single, "author"], [plural, ["author-a", "author-b"]]] as const) {
        const props = { kind: "agent", fields, modelValue: { ...config, [field]: value } };
        const setup = module.exports.default!.setup(props, { expose() {} });
        const visible = Array.from(setup.fields.value, ({ path }) => path);
        assert.deepEqual(visible.filter(path => path === single || path === plural), [field]);
        assert.equal(visible.includes("source.sourceThreadId"), showsSource);
        assert.equal(visible.includes("target.threadId"), showsTarget);
      }
    }
  }
});

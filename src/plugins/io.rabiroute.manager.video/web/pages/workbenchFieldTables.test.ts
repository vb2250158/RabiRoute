import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { configFields } from "./workbenchEditor";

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

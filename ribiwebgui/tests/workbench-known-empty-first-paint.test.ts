import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import vm from "node:vm";
import { compileTemplate, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import { createSSRApp, type RenderFunction } from "vue";
import { renderToString } from "vue/server-renderer";

const source = new URL("../../src/plugins/io.rabiroute.manager.video/web/pages/WorkbenchPanel.vue", import.meta.url);
const { descriptor } = parse(readFileSync(source, "utf8"));
const status = (descriptor.template!.content.match(/<p v-if="[^"]+" class="list-message"(?: role="status")?>[\s\S]*?<\/p>/g) ?? [])
  .filter(node => node.includes("正在加载画布") || node.includes("还没有画布"));
assert.equal(status.length, 2, "Use the actual Workbench loading and empty markup");
const template = compileTemplate({
  source: "<div>" + status.join("") + "</div>",
  filename: source.pathname,
  id: "workbench-known-empty",
});
assert.deepEqual(template.errors, []);
const compiled = { exports: {} as { render: RenderFunction } };
vm.runInNewContext(transformSync(template.code, { format: "cjs" }).code, {
  module: compiled,
  exports: compiled.exports,
  require: createRequire(import.meta.url),
});

type State = { listLoading: boolean; listLoaded: boolean; listError: string; rows: object[]; search: string };
const initial: State = { listLoading: false, listLoaded: false, listError: "", rows: [], search: "" };
async function visible(state: Partial<State>) {
  const text = await renderToString(createSSRApp({ data: () => ({ ...initial, ...state }), render: compiled.exports.render }));
  return { loading: text.includes("正在加载画布"), empty: text.includes("还没有画布"), noMatches: text.includes("没有匹配的画布") };
}

test("a known empty Workbench first page stays visible during refresh", async () => {
  assert.deepEqual(await visible({ listLoading: true }), { loading: true, empty: false, noMatches: false });
  assert.deepEqual(await visible({ listLoading: true, listLoaded: true }), { loading: false, empty: true, noMatches: false });
  assert.deepEqual(await visible({ listLoaded: true }), { loading: false, empty: true, noMatches: false });
  assert.deepEqual(await visible({ listLoading: true, listLoaded: true, rows: [{}] }), { loading: false, empty: false, noMatches: false });
  assert.deepEqual(await visible({ listLoaded: true, listError: "temporary error" }), { loading: false, empty: false, noMatches: false });
  assert.deepEqual(await visible({ listLoaded: true, search: "missing" }), { loading: false, empty: false, noMatches: true });
});

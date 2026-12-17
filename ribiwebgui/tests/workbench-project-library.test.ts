import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { compileScript, parse } from "@vue/compiler-sfc";
import { transformSync } from "esbuild";
import { visibleProjects, type ProjectCard, type ProjectCovers } from "../../src/plugins/io.rabiroute.manager.video/web/pages/workbenchProjectLibrary";
import { pluginTranslations } from "../../src/plugins/io.rabiroute.manager.video/web/translations";

const pages = new URL("../../src/plugins/io.rabiroute.manager.video/web/pages/", import.meta.url);
const rows: ProjectCard[] = ["新片", "ＲＡＢＩ demo", "剪辑", "Rabi 设计"].map((title, index) =>
  ({ id: String(index), title, cardCount: index, updatedAt: "2026-01-01" }));
const pins = new Set(["3", "1", "removed"]);
const covers: ProjectCovers = new Map([
  ["0", { kind: "image", url: "cover.png" }], ["1", undefined], ["3", { kind: "video", url: "preview.mp4" }],
]);
const ids = (values: ProjectCard[]) => values.map(project => project.id);

test("the project view preserves server order inside pin groups and never mutates the cache", () => {
  assert.deepEqual(ids(visibleProjects(rows, " ", "all", pins, covers)), ["1", "3", "0", "2"]);
  assert.deepEqual(ids(visibleProjects(rows, "", "pinned", pins, covers)), ["1", "3"]);
  assert.deepEqual(ids(rows), ["0", "1", "2", "3"]);
});

test("query normalizes width and case and intersects the available covers", () => {
  assert.deepEqual(ids(visibleProjects(rows, " rAbI ", "all", pins, covers)), ["1", "3"]);
  assert.deepEqual(ids(visibleProjects(rows, "rabi", "preview", pins, covers)), ["3"]);
  assert.deepEqual(ids(visibleProjects(rows, "", "preview", pins, covers)), ["3", "0"]);
  assert.deepEqual(visibleProjects(rows, "剪辑", "pinned", pins, covers), []);
});

test("broken or unavailable browser storage does not block viewing or pinning projects", () => {
  let value = "invalid";
  let blocked = false;
  const storage = {
    getItem() { if (blocked) throw new Error("blocked"); return value; },
    setItem(_key: string, raw: string) { if (blocked) throw new Error("blocked"); value = raw; },
  };
  const source = readFileSync(new URL("workbenchProjectLibrary.ts", pages), "utf8");
  const module = { exports: {} as typeof import("../../src/plugins/io.rabiroute.manager.video/web/pages/workbenchProjectLibrary") };
  vm.runInNewContext(transformSync(source, { loader: "ts", format: "cjs" }).code, { module, localStorage: storage });
  const { readProjectPins, writeProjectPins } = module.exports;
  assert.equal(readProjectPins().size, 0);
  value = '["",null,"2","2",false]';
  assert.deepEqual([...readProjectPins()], ["2"]);
  writeProjectPins(pins);
  assert.deepEqual([...readProjectPins()], [...pins]);
  blocked = true;
  assert.doesNotThrow(() => writeProjectPins(pins));
  assert.equal(readProjectPins().size, 0);
});

test("create retries use the original ID and name, while a fresh dialog creates a distinct project", () => {
  const source = readFileSync(new URL("WorkbenchProjectLibrary.vue", pages), "utf8");
  const { descriptor } = parse(source, { filename: "WorkbenchProjectLibrary.vue" });
  compileScript(descriptor, { id: "project-library", inlineTemplate: true });
  const script = descriptor.scriptSetup!.content;
  const form = script.slice(script.indexOf("const dialog = ref("));
  assert.ok(form.startsWith("const dialog = ref("));
  let sequence = 0;
  const created: { id: string; title: string }[] = [];
  const props = { busy: false };
  const ref = (value: unknown) => ({ value });
  const { startProject, submitProject, title } = vm.runInNewContext(transformSync(
    form + "\n;({ startProject, submitProject, title })", { loader: "ts" },
  ).code, {
    props, ref, shallowRef: ref, active: ref(true), browserUuid: () => String(++sequence),
    t: (value: string) => value, emit: (_event: string, payload: typeof created[number]) => created.push(payload),
  });
  startProject();
  title.value = "  视频项目   ";
  submitProject();
  props.busy = true;
  submitProject();
  props.busy = false;
  submitProject();
  startProject();
  submitProject();
  assert.deepEqual(created.map(({ id, title }) => [id, title]), [["1", "视频项目"], ["1", "视频项目"], ["2", "未命名项目"]]);
});

test("the project library ships matching English and Japanese catalogs", () => {
  assert.deepEqual(Object.keys(pluginTranslations.en).sort(), Object.keys(pluginTranslations.ja).sort());
  for (const label of ["进入项目", "搜索项目", "新建项目", "置顶项目", "没有匹配的项目", "创建并打开"] as const) {
    assert.ok(pluginTranslations.en[label] && pluginTranslations.ja[label]);
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import { apiModelLibraryRows } from "../src/components/modelLibraryPresentation";
import { modelServiceList } from "../src/components/modelServiceList";
import type { LocalCliProvider } from "../src/localCliCatalog";

const base = { name: "Text", runtime: "Catalog", runtimeIcon: "", size: "", abilities: [], kind: "llm" };
const codex = { ...base, id: "subscription", provider: "codex-subscription", modelId: "text" };
const text = { id: "text", label: "Text" };
const cli: LocalCliProvider = { id: "codex", label: "Codex CLI", installUrl: "", installed: true,
  models: [text, { id: "second", label: "Second" }], imageModels: [{ id: "text", label: "Picture" }] };
const gravity = { ...cli, id: "antigravityCli", label: "Antigravity CLI", imageModels: [] };

test("service counts merge only matching families and deduplicate per kind, including across accounts", () => {
  for (const provider of ["codex-subscription", "chatgpt-plan", "workbuddy-http"]) {
    const workbuddy = provider === "workbuddy-http";
    const name = workbuddy ? "WorkBuddy" : "Codex";
    const sources = [{ ...cli, id: name.toLowerCase() }, gravity, gravity, { ...cli, id: "missing", installed: false }];
    const entries = [{ ...codex, provider }, { ...codex, provider, id: "other-account" },
      { ...codex, id: "user", provider: "compatible", name: name + " API", kind: "image" }];
    const api = apiModelLibraryRows(entries, "", false);
    const list = modelServiceList(api, api, sources, "", false);
    assert.equal(list.count, 3);
    assert.deepEqual(list.rows.map(row => [row.name, !!row.api, !!row.cli]),
      [[name, true, true], [name, true, false], ["Antigravity", false, true]]);
    assert.deepEqual(list.rows[0].counts.map(item => [item.count, item.label]), [[2, "个文本模型"], [1, "个图片模型"]]);
    assert.equal(list.rows[1].counts[0].kind, "image");
    assert.equal(list.rows[2].counts[0].count, 2);
    assert.deepEqual(api.map(row => row.name), [name + " API", name + " API"]);
  }
});

test("search includes CLI-only services and images, preserves total counts and hides unrelated rows when focused", () => {
  const api = apiModelLibraryRows([codex], "", false);
  const find = (query: string) => modelServiceList(api, [], [cli, gravity], query, false);
  for (const query of ["反重力", "Antigravity", "antigravitycli"]) {
    const list = find(query);
    assert.equal(list.count, 1);
    assert.deepEqual(list.rows.filter(row => row.visible).map(row => row.name), ["Antigravity"]);
  }
  assert.equal(find("支持 CLI").count, 2);
  assert.equal(find("支持 API").count, 1);
  assert.equal(find("图片模型").count, 1);
  assert.equal(find("picture").count, 1);
  assert.equal(find("second").rows[0].counts[0].count, 2);
  assert.equal(find("missing").count, 0);
  assert.equal(modelServiceList(api, api, [cli, gravity], "", true, true).count, 1);
  assert.equal(modelServiceList(api, api, [], "", true).rows[0].cli, undefined);
  assert.equal(modelServiceList([], [], [gravity], "", true).rows[0].counts[0].label, "text models");
});

test("workflow counts use the full catalog, references stay separate and a live duplicate wins", () => {
  const entries = ["video", "video", "tts"].map((kind, index) => ({
    ...base, kind, id: "flow-" + index, modelId: "id-" + index, provider: "autodl-comfyui"
  }));
  const api = apiModelLibraryRows(entries, "", false);
  assert.deepEqual(api[0].catalog?.models, []);
  const list = modelServiceList(api, api, [], "", false);
  assert.deepEqual(list.rows[0].counts.map(item => [item.count, item.label]), [[2, "个视频工作流"], [1, "个语音合成工作流"]]);
  const ref = { ...codex, catalogReference: true };
  const mixed = apiModelLibraryRows([ref, { ...codex, id: "live" }, { ...ref, id: "ref", modelId: "unavailable" }], "", false);
  const [row] = modelServiceList(mixed, mixed, [], "", true).rows;
  assert.equal(row.counts[0].count, 1);
  assert.equal(row.counts[0].label, "text model");
  assert.deepEqual(row.referenceCounts[0], { kind: "llm", count: 1, label: "text model", icon: "mdi-chat-processing-outline" });
  assert.equal(row.references, 1);
});

test("reference catalog media is visible by type and marked as reference-only", () => {
  const entries = ["image", "video", "tts"].map(kind => ({
    ...codex, id: `ref-${kind}`, modelId: `ref-${kind}`, kind, catalogReference: true
  }));
  const [row] = modelServiceList(apiModelLibraryRows(entries, "", false), [], [], "", false).rows;
  assert.equal(row.references, 3);
  assert.deepEqual(row.counts, []);
  assert.deepEqual(row.referenceCounts.map(item => [item.count, item.label]), [
    [1, "个图片模型"],
    [1, "个视频模型"],
    [1, "个语音合成模型"],
  ]);
});

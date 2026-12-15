import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { apiModelIndividualRows, apiModelLibraryRows } from "../src/components/modelLibraryPresentation";

const base = { runtime: "OpenAI compatible", runtimeIcon: "mdi-api", abilities: [], size: "—", provider: "compatible" };

test("the library lists one model per service and keeps the originating service for details", () => {
  const entries = [
    { ...base, id: "plan", provider: "chatgpt-plan", name: "Codex · Alpha", modelId: "alpha" },
    { ...base, id: "subscription", provider: "codex-subscription", name: "Codex · Alpha", modelId: "alpha" },
    { ...base, id: "subscription-2", provider: "codex-subscription", name: "Codex · Beta", modelId: "beta" },
    { ...base, id: "custom", name: "Studio API", modelLabel: "Studio Alpha", modelId: "alpha" },
    { ...base, id: "custom", name: "Studio API", modelLabel: "Studio Alpha", modelId: "alpha" },
    { ...base, id: "other", name: "Second API", modelId: "alpha" }
  ];
  const rows = apiModelIndividualRows(entries, "", false);
  assert.deepEqual(rows.map(row => [row.serviceName, row.name, row.modelId]), [
    ["Codex API", "Alpha", "alpha"], ["Codex API", "Beta", "beta"],
    ["Studio API", "Studio Alpha", "alpha"], ["Second API", "alpha", "alpha"]
  ]);
  assert.equal(new Set(rows.map(row => row.id)).size, rows.length);
  assert.deepEqual(rows.map(row => row.serviceId), ["api-family:codex", "api-family:codex", "custom", "other"]);
  assert.ok(rows.every(row => !row.quotaSource && !row.quotaUrl && !row.catalog));
  assert.equal(apiModelLibraryRows(entries, "", false)[0]?.quotaSource, "codex-subscription");
  assert.deepEqual(apiModelIndividualRows(entries, " CODEX API ", true).map(row => row.id), rows.slice(0, 2).map(row => row.id));
  assert.deepEqual(apiModelIndividualRows(entries, "studio alpha", true).map(row => row.id), [rows[2].id]);
});

test("the same model on independent OpenCode connections remains individually addressable", () => {
  const entries = ["one", "two"].map(connectionId => ({
    ...base, id: connectionId, catalogProvider: "opencode-go", connectionId, connectionName: "Studio " + connectionId,
    name: "Studio · Model", modelId: "model", modelLabel: "Model"
  }));
  const services = apiModelLibraryRows(entries, "", true);
  const rows = apiModelIndividualRows(entries, "", true);
  assert.deepEqual(rows.map(row => row.serviceId), services.map(service => service.id));
  assert.deepEqual(rows.map(row => row.serviceName), ["Studio one", "Studio two"]);
  assert.notEqual(rows[0].id, rows[1].id);
  assert.deepEqual(apiModelIndividualRows(entries, "studio TWO", true), [rows[1]]);
});

test("workflow searches preserve per-model capabilities, details and source links", () => {
  const entries = ["Frames", "Audio"].map(label => ({
    ...base, provider: "autodl-comfyui", id: "api-" + label, name: "AutoDL · " + label, modelId: label.toLowerCase(),
    sourceUrl: "https://example.com/" + label, abilities: [{ id: "input", label: "Reference " + label, description: label, detail: "Use " + label }]
  }));
  const rows = apiModelIndividualRows(entries, "", true);
  assert.deepEqual(rows.map(row => row.name), ["Frames", "Audio"]);
  assert.deepEqual(apiModelIndividualRows(entries, "reference audio", true), [rows[1]]);
  assert.equal(rows[1].serviceId, "api-family:autodl");
  assert.deepEqual(rows[1].abilities, entries[1].abilities);
  assert.equal(rows[1].sourceUrl, entries[1].sourceUrl);
});

test("only service tables mount quota controls, while library actions retain their model context", () => {
  const table = readFileSync(new URL("../src/components/ModelLibraryTable.vue", import.meta.url), "utf8");
  assert.match(table, /showSize = computed\(\(\) => props.services \|\| props.rows.length > 0\)/);
  assert.match(table, /<td v-if="showSize"[^>]*>\s*<template v-if="services && type === 'api'">\s*<ModelQuota/);
  assert.equal(table.match(/@click="emit\('apiDetails', row.serviceId \?\? row.id, row.modelId\)"/g)?.length, 2);
  assert.match(table, /"View" : "查看"/);
});

test("one mixed API appears once, and its models link back from each library category", () => {
  const entries = ["llm", "image", "video", "tts", "asr", "speaker"].map(kind => ({
    ...base, id: "client-" + kind, name: "Studio API", kind, modelId: "multi", catalogProvider: "compatible",
    connectionId: "studio", connectionName: "Studio API", catalogReference: kind === "image",
    abilities: [{ id: kind, label: kind, description: kind }]
  }));
  const services = apiModelLibraryRows(entries, "", false);
  assert.equal(services.length, 1);
  assert.equal(services[0]?.catalog?.count, "6 个模型");
  assert.equal(services[0]?.abilities.length, 6);
  assert.equal(services[0]?.connectionId, "studio");
  for (const entry of entries) {
    const [child] = apiModelIndividualRows([entry], "", false);
    assert.equal(child.serviceId, "studio");
    assert.equal(child.name, "multi");
    assert.equal(child.serviceName, "Studio API");
    assert.equal(child.catalogReference, entry.kind === "image");
  }
  assert.equal(apiModelLibraryRows([...entries,{...entries[0],id:"second",connectionId:"studio2"}], "", true).length, 2);
});

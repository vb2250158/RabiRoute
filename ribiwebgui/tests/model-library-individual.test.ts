import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { apiModelIndividualRows, apiModelLibraryRows } from "../src/components/modelLibraryPresentation";
import { apiModelLibraryCapabilities } from "../src/components/apiModelLibraryCapabilities";
import { apiModelServicePreviews, mergeApiModelServices, volcengineAccountRequest } from "../src/components/apiModelCatalog";

const base = { runtime: "OpenAI compatible", runtimeIcon: "mdi-api", abilities: [], size: "—", provider: "compatible" };

test("Volcengine joins Ark with its speech account while quota, search and settings retain the TTS and ASR IDs", () => {
  const account = { provider: "volcengine", providerAccountId: "saved-tts", providerAccountName: "火山引擎", endpoint: "", name: "火山豆包" };
  const tts = { ...account, kind: "tts", id: "saved-tts", model: "seed-tts-2.0" };
  const asr = { ...account, kind: "asr", id: "saved-asr", model: "bigmodel", recognitionMode: "utterance" };
  const other = { ...tts, id: "other", providerAccountId: "other", providerAccountName: "Studio" };
  const chat = { ...account, kind: "llm", id: "ark-chat", model: "doubao", modelLabel: "Doubao Pro",
    catalogProvider: "compatible", connectionId: "standalone-ark-connection" };
  const reference = { ...chat, id: "ark-3d", kind: "3d", model: "3d-model", modelLabel: "3D", catalogReference: true, invocation: null };
  const models = mergeApiModelServices([asr, other, tts], [chat, reference, { ...chat, id: "orphan", providerAccountId: "gone" }]);
  assert.deepEqual(models.map(row => row.id), ["saved-asr", "other", "saved-tts", "ark-chat", "ark-3d"]);
  const entries = models.map(row => ({ ...base, ...row, id: row.id!, modelId: row.model, ...apiModelLibraryCapabilities(row, false) }));
  const [first, second] = apiModelLibraryRows(entries, "", false);
  assert.equal(first.name, "火山引擎");
  assert.equal(second.name, "火山引擎 · Studio");
  assert.equal(first.quotaSource, "volcengine");
  assert.equal(first.connectionId, "saved-tts");
  assert.equal(second.connectionId, "other");
  assert.equal(first.catalog?.count, "4 个模型");
  assert.deepEqual(first.abilities.map(item => item.label), ["语音识别", "语音合成", "文字对话", "仅供查看"]);
  assert.equal(first.abilities.at(-1)?.detail, "三维模型");
  assert.deepEqual(first.catalog?.allModels.filter(m => m.speechSettings).map(m => m.serviceId), ["saved-asr", "saved-tts"]);
  assert.deepEqual(first.catalog?.allModels.map(m => m.label), ["bigmodel", "seed-tts-2.0", "Doubao Pro", "3D"]);
  assert.equal(apiModelLibraryRows(entries, "整句出字", false)[0]?.catalog?.models[0]?.serviceId, "saved-asr");
  assert.equal(apiModelLibraryRows(entries, "Doubao Pro", false)[0]?.connectionId, "saved-tts");
  assert.equal(apiModelLibraryRows(entries, "Studio", true)[0]?.name, "Volcengine · Studio");
  assert.deepEqual(apiModelIndividualRows(entries, "方舟", false).map(m => [m.serviceId, Boolean(m.catalogReference)]), [[first.id, false], [first.id, true]]);
  assert.deepEqual(apiModelIndividualRows(entries, "", false).map(m => [m.serviceId, m.modelServiceId]), [
    [first.id, "saved-asr"], [first.id, "saved-tts"], [first.id, "ark-chat"], [first.id, "ark-3d"], [second.id, "other"]
  ]);
  assert.equal(apiModelIndividualRows(entries, "3d-model", false)[0]?.abilities[0]?.description.includes("仅可查看"), true);
  assert.equal(apiModelLibraryRows(entries.filter(item => item.kind === "asr"), "", false)[0]?.quotaSource, undefined);
  const named = apiModelLibraryRows(entries.map(item => ({ ...item, providerAccountName: "火山引擎" })), "", false);
  assert.notEqual(named[0].name, named[1].name);
  assert.notEqual(named[0].id, named[1].id);
  const legacy = apiModelLibraryRows(entries.slice(0, 3).map(item => ({ ...item, providerAccountId: undefined })), "", false);
  assert.deepEqual(legacy.map(item => item.id), ["saved-asr", "other", "saved-tts"]);
  assert.equal(legacy[2].connectionId, "saved-tts");
});

test("Ark previews retain the operation label without any account access or invocation fields", () => {
  const inputs = [
    { kind: "llm", model: "translate", arkOperation: "translation" },
    { kind: "embedding", model: "image-vectors", arkOperation: "multimodal-embedding" },
    { kind: "audio", model: "audio", arkOperation: "audio" },
  ].map(fields => ({
    ...fields, id: fields.model, name: "Studio", provider: "volcengine",
    endpoint: "https://example.invalid", invocation: "invoke-ark" as const,
    apiKey: "fixture", arkCredential: "separate" as const,
  }));
  const previews = apiModelServicePreviews(inputs);
  for (const [index, preview] of previews.entries()) {
    const source = inputs[index]!;
    assert.equal(preview.arkOperation, source.arkOperation);
    assert.deepEqual(apiModelLibraryCapabilities(preview, false), apiModelLibraryCapabilities(source, false));
    assert.equal(preview.endpoint, "");
    assert.ok(!("apiKey" in preview) && !("arkCredential" in preview) && !("invocation" in preview));
  }
  const unrelated = apiModelServicePreviews([{ ...inputs[0]!, provider: "compatible" }]);
  assert.ok(!("arkOperation" in unrelated[0]!));
});

test("Volcengine lists each connected Ark operation once, with a separate group for catalog-only entries", () => {
  const ark = (model: string, kind: string, arkOperation?: string, catalogReference = false) => {
    const entry = { ...base, id: "api-" + model, name: "Ark", provider: "volcengine", providerAccountId: "owner",
      catalogProvider: "compatible", model, modelId: model, kind, endpoint: "", arkOperation, catalogReference };
    return { ...entry, ...apiModelLibraryCapabilities(entry, false) };
  };
  const entries = [
    ark("chat", "llm"), ark("chat-2", "llm"),
    ark("doubao-seed-translation-old", "llm", undefined, true),
    ark("image-v1", "image", "image"), ark("image-v2", "image", "image"), ark("video", "video", "video"),
    ark("audio", "audio", "audio"), ark("mesh", "3d", "3d"),
    ark("text-vectors", "embedding", "embedding"), ark("image-vectors", "embedding", "multimodal-embedding"),
    ark("translate", "llm", "translation"), ark("legacy", "llm", undefined, true), ark("future", "other", undefined, true)
  ];
  const [account] = apiModelLibraryRows(entries, "", false);
  assert.deepEqual(account.abilities.map(item => item.label), [
    "文字对话", "图片生成", "视频生成", "音频生成", "三维生成", "向量模型", "文本翻译", "仅供查看"
  ]);
  assert.equal(account.abilities.at(-1)?.detail, "文本翻译、文本模型、其他模型");
  const matches = apiModelIndividualRows(entries, "文本翻译", false);
  assert.deepEqual(matches.map(item => [item.modelId, item.catalogReference]), [["doubao-seed-translation-old", true], ["translate", false]]);
  assert.equal(matches[0].abilities[0].icon, "mdi-book-open-outline");
  assert.equal(matches[1].abilities[0].icon, "mdi-translate");
  assert.equal(apiModelIndividualRows(entries, "多模态向量", false)[0].modelId, "image-vectors");
  const references = apiModelIndividualRows(entries, "仅供查看", false);
  assert.deepEqual(references.map(item => item.modelId), ["doubao-seed-translation-old", "legacy", "future"]);
  const [readOnly] = apiModelLibraryRows(entries.filter(entry => entry.catalogReference), "", true);
  assert.deepEqual(readOnly.abilities.map(item => item.label), ["Reference only"]);
  assert.equal(apiModelLibraryCapabilities(entries[2], true).abilities[0].label, "Translation");
  assert.equal(apiModelLibraryCapabilities(entries[9], true).abilities[0].label, "Multimodal embeddings");
});

test("Volcengine account writes omit untouched credentials and previews only persist safe grouping metadata", () => {
  const primary = randomUUID(), separate = randomUUID();
  const owner = { id: "saved-tts", providerAccountId: "saved-tts", providerAccountName: "Studio", provider: "volcengine",
    kind: "tts", model: "seed-tts-2.0", name: "Voice", endpoint: "private endpoint", arkCredential: "separate" as const };
  const request = { kind: "provider", provider: "volcengine", name: "Studio", id: "saved-tts" };
  const { apiKey, ...created } = volcengineAccountRequest("", ` ${primary} `);
  assert.ok(apiKey === primary);
  assert.deepEqual(created, { kind: "provider", provider: "volcengine", name: "火山引擎" });
  assert.deepEqual(volcengineAccountRequest("Studio", "", owner, true), request);
  const { arkApiKey, ...updated } = volcengineAccountRequest("Studio", "", owner, true, separate);
  assert.ok(arkApiKey === separate);
  assert.deepEqual(updated, request);
  assert.deepEqual(volcengineAccountRequest("Studio", "", owner, false, separate), { ...request, useSharedArkKey: true });
  const [preview] = apiModelServicePreviews([{ ...owner, ...volcengineAccountRequest("Studio", primary, owner, true, separate) }]);
  assert.equal(preview.providerAccountId, owner.id);
  assert.equal(preview.providerAccountName, "Studio");
  const cached = JSON.stringify(preview);
  assert.ok(!cached.includes(primary) && !cached.includes(separate) && !/apiKey|arkCredential|private endpoint/i.test(cached));
});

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
  assert.match(table, /showSize = computed\(\(\) => Boolean\(props.services\) \|\| props.rows.length > 0\)/);
  assert.match(table, /<td v-if="showSize"[^>]*>\s*<template v-if="type === 'service'">\s*<ModelQuota v-if="row.api\?\.quotaSource"/);
  assert.equal(table.match(/@click="emit\('apiDetails', row.serviceId \?\? row.id, row.modelServiceId \?\? row.modelId\)"/g)?.length, 2);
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

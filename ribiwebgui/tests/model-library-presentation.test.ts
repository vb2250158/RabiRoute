import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { apiModelLibraryRows, installedMediaLibraryRows, mediaLibraryAbilities, mediaLibrarySource, speechLibraryAbilities } from "../src/components/modelLibraryPresentation";
import { speechModelDetails } from "../src/components/speechModelLibraryDetails";
import { apiModelLibraryCapabilities } from "../src/components/apiModelLibraryCapabilities";
import type { AutoDlWorkflow } from "../src/components/apiModelCatalog";
import type { SpeechManagedModel } from "../../src/shared/speechModelManagement";

test("subscription API models stay grouped while search and details retain the exact models", () => {
  const entries = [
    { id: "wb-auto", provider: "workbuddy-http", modelId: "auto", name: "WorkBuddy · Auto" },
    { id: "wb-flash", provider: "workbuddy-http", modelId: "deepseek-v4.1-flash", name: "WorkBuddy · DeepSeek-V4.1-Flash" },
    { id: "codex-sol", provider: "codex-subscription", modelId: "gpt-6.2-sol", name: "Codex · GPT-6.2-Sol" },
    { id: "grok-43", provider: "grok-subscription", modelId: "grok-4.3", name: "Grok · Grok 4.3" },
    { id: "custom", provider: "compatible", modelId: "custom", name: "Custom model" }
  ].map(row => ({ ...row, abilities: [], runtime: row.provider, runtimeIcon: "mdi-api", size: "—" }));

  const rows = apiModelLibraryRows(entries, "", true);
  assert.deepEqual(rows.map(row => row.name), ["WorkBuddy API", "Codex API", "Grok API", "Custom model"]);
  assert.deepEqual(rows.map(row => row.quotaSource), ["workbuddy-http", "codex-subscription", "grok-subscription", undefined]);
  const [workbuddy] = apiModelLibraryRows(entries, "deepseek", false);
  assert.equal(apiModelLibraryRows(entries, "deepseek", false).length, 1);
  assert.equal(workbuddy?.catalog?.count, "2 个模型");
  assert.deepEqual(workbuddy?.catalog?.models.map(model => model.id), ["deepseek-v4.1-flash"]);
  assert.deepEqual(workbuddy?.catalog?.allModels.map(model => model.serviceId), ["wb-auto", "wb-flash"]);
  assert.equal(apiModelLibraryRows(entries, "codex api", true)[0]?.catalog?.models[0]?.id, "gpt-6.2-sol");
});

test("AutoDL renders one provider with searchable, workflow-specific capabilities", () => {
  const workflows = JSON.parse(readFileSync(new URL("../../packages/autodl-workflows/catalog.json", import.meta.url), "utf8")) as AutoDlWorkflow[];
  const workflow = (id: string) => workflows.find(item => item.id === id);
  const entries = [
    { id: "auto-text", modelId: "minimax_h3_lightx2v_no_pic", name: "AutoDL · H3 文生视频" },
    { id: "auto-ref", modelId: "minimax_h3_zm_nono", name: "AutoDL · H3 多参考" },
    { id: "auto-frames", modelId: "minimax_h3_lightx2v", name: "AutoDL · H3 首尾帧" }
  ].map(row => ({ ...row, provider: "autodl-comfyui", runtime: "AutoDL ComfyUI", runtimeIcon: "mdi-api", size: "—",
    ...apiModelLibraryCapabilities({ provider: "autodl-comfyui", kind: "video", model: row.modelId, endpoint: "", workflow: workflow(row.modelId) }, false) }));
  const [provider] = apiModelLibraryRows(entries, "", false);
  assert.equal(apiModelLibraryRows(entries, "", false).length, 1);
  assert.equal(provider?.name, "AutoDL");
  assert.equal(provider?.catalog?.count, "3 个工作流");
  assert.deepEqual(provider?.catalog?.models, []);
  assert.equal(provider?.quotaUrl, "https://autodl.art/large-model/tokens");
  const [text, reference, frames] = provider!.catalog!.allModels;
  assert.ok(text?.abilities.some(item => item.id === "text-to-video"));
  assert.equal(text?.abilities.some(item => item.id === "reference-image"), false);
  assert.match(reference?.abilities.find(item => item.id === "reference-audio")?.detail ?? "", /0–3/);
  assert.equal(reference?.abilities.some(item => item.id === "text-to-video"), false);
  assert.ok(frames?.abilities.some(item => item.id === "keyframes"));
  assert.deepEqual(apiModelLibraryRows(entries, "参考音频", false)[0]?.catalog?.models.map(item => item.serviceId), ["auto-ref"]);
  const tts = apiModelLibraryCapabilities({ provider: "autodl-comfyui", kind: "tts", model: "indextts2-v1", endpoint: "", workflow: workflow("indextts2-v1") }, true);
  assert.deepEqual(tts.abilities.map(item => item.id), ["tts", "voice-clone", "emotion"]);
});

test("OpenCode lists each connection as a group without a model subtitle", () => {
  const entries = [
    { id: "go", modelId: "deepseek", modelLabel: "DeepSeek Flash", connectionId: "go", connectionName: "OpenCode API" },
    { id: "go-glm", modelId: "glm", modelLabel: "GLM Flash", connectionId: "go", connectionName: "OpenCode API" },
    { id: "other-go", modelId: "glm", modelLabel: "GLM Flash", connectionId: "other-go", connectionName: "Studio Go" }
  ].map(row => ({ ...row, name: row.connectionName + " · " + row.modelLabel, provider: "compatible", catalogProvider: "opencode-go",
    runtime: "OpenAI compatible", abilities: [], runtimeIcon: "mdi-api", size: "—" }));
  const groups = apiModelLibraryRows(entries, "", false);
  assert.deepEqual(groups.map(row => row.name), ["OpenCode API", "Studio Go"]);
  assert.equal(groups[0]?.modelId, undefined);
  assert.equal(groups[0]?.connectionId, "go");
  assert.equal(groups[0]?.quotaSource, "opencode-go");
  assert.equal(groups[0]?.catalog?.count, "2 个模型");
  assert.deepEqual(groups[0]?.catalog?.allModels.map(model => model.label), ["DeepSeek Flash", "GLM Flash"]);
  const [matches] = apiModelLibraryRows(entries, "glm", false);
  assert.deepEqual(matches?.catalog?.models.map(model => model.serviceId), ["go-glm"]);
});

test("Volcengine TTS 2.0 exposes documented features and qualifies the selected voice", () => {
  const service = { kind: "tts", provider: "volcengine", model: "seed-tts-2.0",
    endpoint: "wss://openspeech.bytedance.com/api/v3/tts/bidirection", voice: "zh_female_tuanzi_uranus_bigtts" };
  const result = apiModelLibraryCapabilities(service, false);
  assert.equal(result.sourceUrl?.startsWith("https://docs.volcengine.com/"), true);
  assert.ok(result.abilities.some(tag => tag.label === "双向流式"));
  assert.ok(result.abilities.some(tag => tag.label === "风格指令"));
  assert.match(result.abilities.find(tag => tag.id === "languages")?.detail || "", /当前音色目录：中文/);
  assert.match(result.abilities.find(tag => tag.id === "emotions")?.detail || "", /当前音色未声明/);
  assert.equal(result.abilities.some(tag => tag.id === "clone" || tag.id === "mix"), false);
  assert.ok(apiModelLibraryCapabilities({ ...service, model: "seed-icl-2.0" }, true).abilities.some(tag => tag.label === "Cloned voices"));
});

test("API catalog matches the saved recognition mode and does not infer OpenAI capabilities for compatible endpoints", () => {
  const speech = { kind: "asr", provider: "volcengine", model: "bigmodel", endpoint: "", recognitionMode: "utterance" };
  assert.equal(apiModelLibraryCapabilities(speech, false).abilities.find(tag => tag.id === "recognition-mode")?.label, "整句出字");
  const tts = { kind: "tts", provider: "compatible", model: "gpt-4o-mini-tts", endpoint: "https://api.openai.com/v1/audio/speech" };
  assert.ok(apiModelLibraryCapabilities(tts, true).abilities.some(tag => tag.id === "instructions"));
  assert.deepEqual(apiModelLibraryCapabilities({ ...tts, endpoint: "https://compatible.test/v1/audio/speech" }, true).abilities.map(tag => tag.id), ["tts"]);
  for (const kind of ["image", "video", "speaker"]) {
    assert.deepEqual(apiModelLibraryCapabilities({ ...tts, kind, provider: "http-api" }, false).abilities.map(tag => tag.id), [kind]);
  }
});

test("speech tags retain their catalog purpose and describe model-specific abilities", () => {
  const model: SpeechManagedModel = {
    alias: "tts-indextts2", capability: "tts", name: "IndexTTS2", family: "IndexTTS", source: "fixture",
    sourceUrl: "https://example.com", runtime: "isolated", purposeZh: "中文音色复刻、情绪与时长控制",
    purposeEn: "Chinese voice cloning, emotion and duration control", status: "not_downloaded", downloaded: false
  };
  const chinese = speechLibraryAbilities(model, "语音合成", "mdi-account-voice", false);
  assert.deepEqual(chinese.map(item => item.label), ["语音合成", "音色复刻", "情绪控制", "时长控制（未开放）"]);
  assert.match(chinese[0]!.description, /参考音色.*情绪/);
  assert.match(chinese.at(-1)!.description, /推理未启用.*没有传入目标秒数/);
  assert.equal(speechLibraryAbilities({ ...model, alias: "new-model" }, "Text to speech", "mdi-account-voice", true)[0]?.description, model.purposeEn);
});

test("every listed speech checkpoint has model-specific copy for every tag in both languages", () => {
  const speechCatalog = JSON.parse(readFileSync(new URL("../../src/plugins/rabi-speech/model-catalog.json", import.meta.url), "utf8"));
  for (const model of speechCatalog.models) {
    const details = speechModelDetails[model.alias];
    assert.ok(details, model.alias);
    for (const english of [false, true]) {
      const lang = english ? 1 : 0;
      const sourceUrl = model.repository ? `https://huggingface.co/${model.repository}` : model.download_url;
      const tags = speechLibraryAbilities({ ...model, sourceUrl }, model.capability, "", english);
      assert.equal(tags[0]?.description, details.usage[lang], model.alias);
      assert.ok(tags.every(tag => tag.sourceUrl?.startsWith("https://")), model.alias);
      if (model.capability === "speaker") {
        assert.ok(tags.every(tag => tag.sourceUrl === "https://github.com/modelscope/3D-Speaker"), model.alias);
      }
      for (const tag of tags.slice(1)) {
        assert.equal(tag.description, details.abilities[tag.id]?.[lang], `${model.alias} ${tag.id}`);
      }
    }
  }
  const qwen = speechModelDetails["tts-qwen3-0.6b"]!;
  assert.match(qwen.abilities.multilingual![0], /10 种输出语言.*中文、英语、日语、韩语.*意大利语.*Auto/);
});

const catalog = JSON.parse(readFileSync(new URL("../../src/plugins/io.rabiroute.manager.video/catalog.json", import.meta.url), "utf8"));
test("installed H3 workflows appear under ComfyUI with the full list retained when searching", () => {
  const rows = catalog.models.map((model: { id: string; label: string }) => ({
    id: model.id, name: model.label, abilities: mediaLibraryAbilities(model, [], [], false),
    runtime: "ComfyUI · CUDA", runtimeIcon: "mdi-chip", size: "1 GiB",
  }));
  const [family, image] = installedMediaLibraryRows(rows, "MiniMax H3", false);
  assert.equal(family?.name, "ComfyUI");
  assert.equal(family?.size, "—");
  assert.equal(image, undefined);
  assert.deepEqual(family.workflows?.models.map(row => row.id), ["minimax-h3-fl2va", "minimax-h3-ref2va"]);
  assert.deepEqual(installedMediaLibraryRows(rows, "ComfyUI", false)[0]?.workflows?.matches, []);
  for (const query of ["图生视频", "FL2VA", "首尾帧"]) {
    const workflows = installedMediaLibraryRows(rows, query, false)[0]?.workflows;
    assert.equal(workflows?.count, "2 个工作流");
    assert.deepEqual(workflows?.matches.map(row => row.id), ["minimax-h3-fl2va"]);
  }
  const single = installedMediaLibraryRows(rows.filter(row => row.id !== "minimax-h3-fl2va"), "", true)[0]?.workflows;
  assert.equal(single?.count, "1 workflow");
  assert.equal(single?.models[0]?.name, "MiniMax H3 · Multimodal references");
  assert.equal(installedMediaLibraryRows(rows, "z-image-turbo", false)[0]?.id, "z-image-turbo");
});

test("video workflow tags show actual constraints and missing or invalid model files", () => {
  const media = catalog.models.find((model: { id: string }) => model.id === "minimax-h3-fl2va");
  const abilities = mediaLibraryAbilities(media, [{ id: "fast-768", label: "原生画幅快速预览", installed: false, missingFiles: ["preview.safetensors"] }],
    [{ name: "preview.safetensors", installed: false, state: "invalid" }], false);
  assert.deepEqual(abilities.map(item => item.label), ["文生视频", "图生视频（首帧 / 尾帧）", "生成音频", "原生画幅快速预览"]);
  assert.match(abilities.find(item => item.id === "frames")!.detail!, /firstFrame.*lastFrame.*纯 Base64/);
  assert.match(abilities.at(-1)!.description, /768.*仅生成画面/);
  assert.match(abilities.at(-1)!.detail!, /preview\.safetensors.*损坏或大小不符/);
  assert.equal(mediaLibrarySource(media), media.workflowSource);
});

test("image catalog presents text generation with its repository and no video tags", () => {
  const media = catalog.models.find((model: { id: string }) => model.id === "z-image-turbo");
  const abilities = mediaLibraryAbilities(media, [], [], true);
  assert.deepEqual(abilities.map(item => item.label), ["Text to image"]);
  assert.equal(abilities[0]?.detail, "8 sampling steps.");
  assert.match(abilities[0]!.description, /256–2048.*32/);
  assert.equal(abilities[0]?.sourceUrl, "https://huggingface.co/Tongyi-MAI/Z-Image-Turbo");
  assert.equal(mediaLibrarySource(media), "https://huggingface.co/Comfy-Org/z_image_turbo");
});

test("every media model and configured workflow has details and a help link in both languages", () => {
  for (const model of catalog.models) {
    const profiles = Object.entries<{ label: string }>(model.workflows ?? {});
    const workflows = profiles.map(([id, profile]) => ({ id, label: profile.label, installed: true, missingFiles: [] }));
    for (const english of [false, true]) {
      const tags = mediaLibraryAbilities(model, workflows, [], english);
      const configured = tags.filter(tag => tag.id.startsWith("workflow:"));
      assert.ok(tags.length > 0);
      assert.ok(tags.every(tag => tag.description.length > 30 && tag.sourceUrl?.startsWith("https://")), model.id);
      assert.equal(configured.length, profiles.length);
      for (const [id] of profiles) assert.ok(configured.some(tag => tag.id === `workflow:${id}`), `${model.id} ${id}`);
    }
  }
});

test("the two video models describe different audio VAE requirements and current file state", () => {
  const [frames, reference] = ["frames", "reference"].map(mode => catalog.models.find((model: { mode: string }) => model.mode === mode));
  const files = [{ name: frames.files.audioVae, installed: false, state: "missing" }];
  const frameTags = mediaLibraryAbilities(frames, [{ id: "standard", label: "标准 · 20 步", installed: true, missingFiles: [] }], files, false);
  assert.match(frameTags.find(item => item.id === "generatedAudio")!.detail!, /只有在生成音轨时才需要.*\n待下载/);
  assert.match(frameTags.find(item => item.id === "workflow:standard")!.detail!, /基础工作流文件已齐全.*\n输出音轨还需检查/);
  const refTags = mediaLibraryAbilities(reference, [], files, false);
  assert.match(refTags.find(item => item.id === "generatedAudio")!.detail!, /关闭输出音轨后仍要安装/);
  assert.match(refTags.find(item => item.id === "references")!.detail!, /使用视频原声.*生成音频/);
});

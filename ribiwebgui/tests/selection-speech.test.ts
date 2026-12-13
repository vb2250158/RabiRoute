import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import type { SpeechModel } from "../../src/shared/speechControlContract";
import {
  normalizeSelectionSpeechSettings,
  resolveSelectionSpeechModel
} from "../../src/shared/selectionSpeechContract";

function ttsModel(id: string, isDefault = false, available = true): SpeechModel {
  return {
    id,
    capability: "tts",
    provider: "fixture",
    model: id,
    name: id,
    family: "fixture",
    installed: true,
    enabled: true,
    loaded: false,
    available,
    isDefault,
    languages: ["zh"],
    features: []
  };
}

test("selection speech settings normalize the host preference payload", () => {
  assert.deepEqual(normalizeSelectionSpeechSettings({ enabled: true, advanced: true, model: " local/gpt-sovits " }), {
    enabled: true,
    readAloudEnabled: true,
    advanced: true,
    model: "local/gpt-sovits"
  });
  assert.deepEqual(normalizeSelectionSpeechSettings({ enabled: true, readAloudEnabled: false }), {
    enabled: true,
    readAloudEnabled: false,
    advanced: false,
    model: ""
  });
});

test("selection speech settings keep per-model TTS parameters", () => {
  assert.deepEqual(
    normalizeSelectionSpeechSettings({
      enabled: true, readAloudEnabled: true, advanced: true, model: "local-tts/onnx-vits",
      voice: " speaker:0 ", speed: 1.15, language: "ja", instructions: " 语气轻一点 ", emotion: "平静"
    }),
    {
      enabled: true,
      readAloudEnabled: true,
      advanced: true,
      model: "local-tts/onnx-vits",
      voice: "speaker:0",
      speed: 1.15,
      language: "ja",
      instructions: "语气轻一点",
      emotion: "平静"
    }
  );
  const clamped = normalizeSelectionSpeechSettings({ speed: 9, voice: "   " });
  assert.equal(clamped.speed, 4);
  assert.equal(clamped.voice, undefined);
  assert.equal(clamped.language, undefined);
});

test("selection speech uses the default model until advanced selection is enabled", () => {
  const models = [ttsModel("tts/first"), ttsModel("tts/default", true), ttsModel("tts/offline", false, false)];
  assert.equal(resolveSelectionSpeechModel({ enabled: true, readAloudEnabled: true, advanced: false, model: "tts/first" }, models), "tts/default");
  assert.equal(resolveSelectionSpeechModel({ enabled: true, readAloudEnabled: true, advanced: true, model: "tts/first" }, models), "tts/first");
  assert.equal(resolveSelectionSpeechModel({ enabled: true, readAloudEnabled: true, advanced: true, model: "tts/offline" }, models), "tts/default");
});

test("WebGUI stores trusted system selection settings through Manager and does not inspect browser selections", () => {
  const page = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.core/web/pages/SettingsPage.vue", import.meta.url), "utf8");
  const selection = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.core/web/components/SelectionSpeechSettings.vue", import.meta.url), "utf8");
  const renderer = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.desktop/web/components/renderers/DesktopSettingsRenderer.vue", import.meta.url), "utf8");
  const app = fs.readFileSync(new URL("../src/App.vue", import.meta.url), "utf8");
  const client = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.speech/web/speech/speechControlClient.ts", import.meta.url), "utf8");
  const routes = fs.readFileSync(new URL("../../src/plugins/io.rabiroute.manager.speech/src/manager/speechApiOperations.ts", import.meta.url), "utf8");
  assert.match(page, /TrustedWebRendererHost/);
  assert.match(page, /SelectionSpeechSettings/);
  assert.match(page, /settings-nav/);
  assert.doesNotMatch(page, /selectionSpeechEnabled|selectionSpeechAdvanced|selectionSpeechModel/);
  assert.doesNotMatch(renderer, /开启滑词菜单/);
  assert.doesNotMatch(renderer, /selectionReaderSettings/);
  assert.match(selection, /translateText\('开启滑词菜单'\)/);
  assert.match(selection, /translateText\('滑词朗读'\)/);
  assert.match(selection, /v-model="selectionSpeechAdvanced"[\s\S]{0,240}selectionSpeechLoaded/);
  assert.match(selection, /v-if="selectionSpeechAdvanced"[\s\S]+translateText\('滑词朗读模型'\)/);
  assert.match(selection, /selectionReaderSettings\(\)/);
  assert.match(selection, /updateSelectionReaderSettings/);
  assert.match(selection, /ttsCapabilities/);
  assert.match(selection, /ttsSystemVoices/);
  assert.match(selection, /音色模型/);
  assert.doesNotMatch(app, /selectionchange|window\.getSelection|readSelectedText|deliverSelectedText/);
  assert.match(client, /\/api\/speech\/selection-reader\/settings/);
  assert.match(routes, /id: "selection-reader\.read", method: "GET", path: "\/selection-reader\/settings"/);
  assert.match(routes, /id: "selection-reader\.write", method: "PUT", path: "\/selection-reader\/settings"/);
});

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SelectionSpeechSettingsStore, selectionSpeechSettingsPath } from "./selectionSpeechSettings.js";

test("selection speech settings are host-scoped and fail closed by default", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-selection-speech-"));
  const store = new SelectionSpeechSettingsStore(selectionSpeechSettingsPath(root));

  assert.deepEqual(store.read(), { enabled: false, readAloudEnabled: true, advanced: false, model: "" });
  assert.deepEqual(store.write({ enabled: true, advanced: true, model: " local/gpt-sovits " }), {
    enabled: true,
    readAloudEnabled: true,
    advanced: true,
    model: "local/gpt-sovits"
  });
  assert.deepEqual(store.read(), { enabled: true, readAloudEnabled: true, advanced: true, model: "local/gpt-sovits" });
  assert.deepEqual(store.write({ enabled: true, readAloudEnabled: false, advanced: true, model: "local/gpt-sovits" }), {
    enabled: true,
    readAloudEnabled: false,
    advanced: true,
    model: "local/gpt-sovits"
  });
  for (const computeDeviceId of ["peer-a", ""]) {
    const settings = store.write({ enabled: true, advanced: true, model: "tts/model", computeDeviceId });
    assert.equal(settings.computeDeviceId, computeDeviceId);
    assert.deepEqual(store.read(), settings);
  }
  const tuned = store.write({
    enabled: true, advanced: true, model: "local-tts/onnx-vits",
    voice: "speaker:0", speed: 1.15, language: "ja", instructions: "语气轻一点", emotion: "平静"
  });
  assert.deepEqual(tuned, {
    enabled: true,
    readAloudEnabled: true,
    advanced: true,
    model: "local-tts/onnx-vits",
    voice: "speaker:0",
    speed: 1.15,
    language: "ja",
    instructions: "语气轻一点",
    emotion: "平静"
  });
  assert.deepEqual(store.read(), tuned);
});

test("selection speech settings ignore malformed persisted data", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-selection-speech-broken-"));
  const filePath = selectionSpeechSettingsPath(root);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, "not json", "utf8");

  assert.deepEqual(new SelectionSpeechSettingsStore(filePath).read(), {
    enabled: false,
    readAloudEnabled: true,
    advanced: false,
    model: ""
  });
});

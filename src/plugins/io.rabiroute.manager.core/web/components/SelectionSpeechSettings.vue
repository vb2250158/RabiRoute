<script setup lang="ts">
import { translateText } from "../../../../../ribiwebgui/src/i18n/index";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import ComputerModelPicker from "../../../../../ribiwebgui/src/components/ComputerModelPicker.vue";
import PeerServerSelect from "../../../../../ribiwebgui/src/components/PeerServerSelect.vue";
import { registerPageSaveAction } from "../../../../../ribiwebgui/src/pageSaveAction";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { resolveSelectionSpeechModel, type SelectionSpeechSettings } from "@shared/selectionSpeechContract";
import type { SpeechModel } from "@shared/speechControlContract";
import { speechControlClient } from "../../../io.rabiroute.manager.speech/web/speech/speechControlClient";
import { ttsCapabilities, ttsEmotions, ttsSystemVoices } from "../../../io.rabiroute.manager.speech/web/speech/ttsParameters";

const AUTO_VALUE = "__auto__";
const DEFAULT_VOICE_VALUE = "__default__";
const NO_EMOTION_VALUE = "__none__";

const selectionSpeechEnabled = ref(false);
const selectionReadAloudEnabled = ref(true);
const selectionSpeechAdvanced = ref(false);
const selectionSpeechModel = ref("");
const selectionSpeechDevice = ref<string>();
const speechDefaultDevice = ref("");
const selectionSpeechLabel = ref("");
const selectionVoice = ref("");
const selectionSpeed = ref<number | undefined>();
const selectionLanguage = ref("");
const selectionInstructions = ref("");
const selectionEmotion = ref("");
const previewSpeechModels = new Map<string, SpeechModel[]>();
const loadedModels = ref<SpeechModel[]>([]);
const selectionSpeechLoaded = ref(false);
const selectionSpeechError = ref("");
const hydrating = ref(true);
const saving = ref(false);
const selectionSpeechDirty = ref(false);

const currentModel = computed<SpeechModel | undefined>(() => {
  const id = selectionSpeechModel.value;
  if (!id) return undefined;
  const local = loadedModels.value.find(model => model.id === id);
  if (local) return local;
  for (const models of previewSpeechModels.values()) {
    const match = models.find(model => model.id === id);
    if (match) return match;
  }
  return undefined;
});
const capabilities = computed(() => ttsCapabilities(currentModel.value));
const systemVoices = computed(() => ttsSystemVoices(currentModel.value));
const modelDisplayName = computed(() => selectionSpeechLabel.value || currentModel.value?.name || selectionSpeechModel.value);
const languageOptions = computed(() => [
  { title: translateText("自动识别"), value: AUTO_VALUE },
  ...capabilities.value.languages.map(code => ({ title: languageName(code), value: code }))
]);
const voiceOptions = computed(() => [
  { title: translateText("模型默认音色"), value: DEFAULT_VOICE_VALUE },
  ...systemVoices.value.map(voice => ({ title: voice.name, value: voice.id }))
]);
const emotionOptions = computed(() => [
  { title: translateText("不指定"), value: NO_EMOTION_VALUE },
  ...ttsEmotions.map(value => ({ title: value, value }))
]);
const languageValue = computed({
  get: () => selectionLanguage.value || AUTO_VALUE,
  set: (value: string) => { selectionLanguage.value = value === AUTO_VALUE ? "" : value; }
});
const voiceValue = computed({
  get: () => selectionVoice.value || DEFAULT_VOICE_VALUE,
  set: (value: string) => { selectionVoice.value = value === DEFAULT_VOICE_VALUE ? "" : value; }
});
const emotionValue = computed({
  get: () => selectionEmotion.value || NO_EMOTION_VALUE,
  set: (value: string) => { selectionEmotion.value = value === NO_EMOTION_VALUE ? "" : value; }
});
const hasParameterPanel = computed(() => Boolean(currentModel.value) && (
  capabilities.value.voice || capabilities.value.speed || capabilities.value.language ||
  capabilities.value.instructions || capabilities.value.emotion
));

const selectionChanges = computed(() => JSON.stringify([
  selectionSpeechEnabled.value, selectionReadAloudEnabled.value, selectionSpeechAdvanced.value,
  selectionSpeechModel.value, selectionSpeechDevice.value, selectionVoice.value, selectionSpeed.value,
  selectionLanguage.value, selectionInstructions.value, selectionEmotion.value
]));

function languageName(code: string): string {
  try {
    return new Intl.DisplayNames(["zh"], { type: "language" }).of(code) || code;
  } catch {
    return code;
  }
}

function applySettings(settings: SelectionSpeechSettings): void {
  selectionSpeechEnabled.value = settings.enabled;
  selectionReadAloudEnabled.value = settings.readAloudEnabled;
  selectionSpeechAdvanced.value = settings.advanced;
  selectionSpeechModel.value = settings.model;
  selectionSpeechDevice.value = settings.computeDeviceId;
  selectionVoice.value = settings.voice ?? "";
  selectionSpeed.value = settings.speed;
  selectionLanguage.value = settings.language ?? "";
  selectionInstructions.value = settings.instructions ?? "";
  selectionEmotion.value = settings.emotion ?? "";
}

function requestedSettings(): SelectionSpeechSettings {
  const caps = capabilities.value;
  const settings: SelectionSpeechSettings = {
    enabled: selectionSpeechEnabled.value,
    readAloudEnabled: selectionReadAloudEnabled.value,
    advanced: selectionSpeechAdvanced.value,
    model: selectionSpeechModel.value
  };
  if (selectionSpeechDevice.value) settings.computeDeviceId = selectionSpeechDevice.value;
  if (caps.voice && selectionVoice.value) settings.voice = selectionVoice.value;
  if (caps.speed && typeof selectionSpeed.value === "number") settings.speed = selectionSpeed.value;
  if (caps.language && selectionLanguage.value) settings.language = selectionLanguage.value;
  if (caps.instructions && selectionInstructions.value.trim()) settings.instructions = selectionInstructions.value.trim();
  if (caps.emotion && selectionEmotion.value) settings.emotion = selectionEmotion.value;
  return settings;
}

async function loadSelectionSpeechSettings(): Promise<void> {
  try {
    const settings = await speechControlClient.selectionReaderSettings();
    applySettings(settings);
    try {
      const { models } = await speechControlClient.models({ computeDeviceId: settings.computeDeviceId });
      loadedModels.value = models;
      if (settings.advanced && (settings.computeDeviceId === undefined || !settings.model)) {
        selectionSpeechModel.value = resolveSelectionSpeechModel(settings, models);
      }
      selectionSpeechLabel.value = models.find(model => model.id === selectionSpeechModel.value)?.name || "";
      selectionSpeechError.value = "";
    } finally {
      selectionSpeechLoaded.value = true;
    }
  } catch (cause) {
    selectionSpeechError.value = userFacingError(cause);
  }
}

async function loadSelectionSpeechModels(deviceId: string, signal: AbortSignal) {
  const { models } = await speechControlClient.models({ computeDeviceId: deviceId, signal });
  const voices = models.filter(model => model.capability === "tts" && model.available);
  if (!signal.aborted) previewSpeechModels.set(deviceId, voices);
  return voices.map(model => ({ value: model.id, title: model.name, subtitle: model.id }));
}

function chooseSelectionSpeechModel(deviceId: string, model: string) {
  selectionSpeechDevice.value = deviceId;
  selectionSpeechModel.value = model;
  const chosen = previewSpeechModels.get(deviceId)?.find(item => item.id === model);
  selectionSpeechLabel.value = chosen?.name || "";
  loadedModels.value = previewSpeechModels.get(deviceId) ?? loadedModels.value;
  selectionSpeechError.value = "";
}

function resetParametersForModel(): void {
  const caps = capabilities.value;
  if (!caps.voice) selectionVoice.value = "";
  if (!caps.speed) selectionSpeed.value = undefined;
  if (!caps.language) selectionLanguage.value = "";
  if (!caps.instructions) selectionInstructions.value = "";
  if (!caps.emotion) selectionEmotion.value = "";
  if (caps.language && selectionLanguage.value && !caps.languages.includes(selectionLanguage.value)) selectionLanguage.value = "";
  if (caps.emotion && selectionEmotion.value && !ttsEmotions.includes(selectionEmotion.value)) selectionEmotion.value = "";
  if (caps.voice && selectionVoice.value && systemVoices.value.length && !systemVoices.value.some(voice => voice.id === selectionVoice.value)) {
    selectionVoice.value = "";
  }
}

async function load(): Promise<void> {
  hydrating.value = true;
  try {
    await loadSelectionSpeechSettings();
    await nextTick();
    selectionSpeechDirty.value = false;
  } finally {
    hydrating.value = false;
  }
}

async function save(): Promise<void> {
  const submitted = selectionChanges.value;
  saving.value = true;
  try {
    const saved = await speechControlClient.updateSelectionReaderSettings(requestedSettings());
    if (selectionChanges.value === submitted) {
      hydrating.value = true;
      try {
        applySettings(saved);
        await nextTick();
        selectionSpeechDirty.value = false;
      } finally {
        hydrating.value = false;
      }
    }
    selectionSpeechError.value = "";
  } catch (cause) {
    selectionSpeechError.value = userFacingError(cause);
    throw cause;
  } finally {
    saving.value = false;
  }
}

const ready = computed(() => selectionSpeechLoaded.value);

watch(selectionChanges, () => {
  if (!hydrating.value && selectionSpeechLoaded.value) selectionSpeechDirty.value = true;
});
watch(selectionSpeechModel, () => {
  if (!hydrating.value && selectionSpeechLoaded.value) resetParametersForModel();
});

let unregisterSaveAction: (() => void) | undefined;
onMounted(() => {
  unregisterSaveAction = registerPageSaveAction({
    dirty: selectionSpeechDirty, ready, saving, save
  }, 350, selectionChanges);
  void load();
});
onBeforeUnmount(() => {
  unregisterSaveAction?.();
  unregisterSaveAction = undefined;
});
</script>

<template>
  <v-card class="app-card glass-card section-card selection-settings-card app-card--flat">
    <div class="section-title-row">
      <div>
        <div class="section-title">{{ translateText("划词与朗读") }}</div>
        <div class="section-note">{{ translateText("在 Windows 中划选文字后显示朗读与投递入口，并配置朗读使用的 TTS 模型及其参数。") }}</div>
      </div>
    </div>
    <v-alert v-if="selectionSpeechError" type="error" variant="tonal" density="compact" class="mb-3">{{ selectionSpeechError }}</v-alert>

    <div class="section-title-row compact-row mb-2">
      <div>
        <div class="section-title small-title">{{ translateText("滑词菜单") }}</div>
        <div class="section-note">{{ translateText("划选文字后显示“朗读”和“投递至”；划选本身不执行动作。") }}</div>
      </div>
      <v-switch v-model="selectionSpeechEnabled" :label="translateText('开启滑词菜单')" color="success" density="compact" inset hide-details :disabled="!selectionSpeechLoaded" />
    </div>

    <template v-if="selectionSpeechEnabled">
      <v-divider class="my-3" />
      <div class="section-title-row compact-row mb-2">
        <div>
          <div class="section-title small-title">{{ translateText("滑词朗读") }}</div>
          <div class="section-note">{{ translateText("点击“朗读”才会播放；关闭后悬浮条只保留“投递至”。") }}</div>
        </div>
        <v-switch v-model="selectionReadAloudEnabled" :label="translateText('滑词朗读')" color="success" density="compact" inset hide-details :disabled="!selectionSpeechLoaded" />
      </div>

      <div v-if="selectionSpeechLoaded" class="selection-menu-preview">
        <span>{{ translateText("菜单预览") }}</span>
        <div>
          <span v-if="selectionReadAloudEnabled"><v-icon icon="mdi-volume-high" size="17" />{{ translateText("朗读") }}</span>
          <span><v-icon icon="mdi-send-outline" size="17" />{{ translateText("投递至") }}</span>
        </div>
      </div>

      <template v-if="selectionReadAloudEnabled">
        <v-switch v-model="selectionSpeechAdvanced" :label="translateText('高级选项')" color="primary" density="compact" hide-details :disabled="!selectionSpeechLoaded" />
        <PeerServerSelect v-if="selectionSpeechAdvanced" persist-selection
          v-slot="computers" @changed="speechDefaultDevice = $event">
          <ComputerModelPicker class="mt-3" :label="translateText('滑词朗读模型')"
            :model-id="selectionSpeechModel" :model-label="modelDisplayName || selectionSpeechModel"
            :device-id="selectionSpeechDevice ?? speechDefaultDevice" :computers="computers"
            :disabled="!selectionSpeechLoaded || saving" :load-models="loadSelectionSpeechModels" :choose="chooseSelectionSpeechModel" />
        </PeerServerSelect>
        <div v-else class="selection-model-note">
          {{ translateText("当前模型") }}：<strong>{{ modelDisplayName || translateText("未选择") }}</strong>
          <span>{{ translateText("；开启高级选项可指定其它机器或模型。") }}</span>
        </div>

        <div v-if="hasParameterPanel" class="selection-parameters">
          <div class="section-title-row compact-row">
            <div>
              <div class="section-title small-title">{{ translateText("模型参数") }}</div>
              <div class="section-note">{{ translateText("这里只显示当前模型支持的参数；切换模型后参数按新模型能力重置。") }}</div>
            </div>
          </div>
          <div class="form-grid selection-parameter-grid">
            <v-autocomplete v-if="capabilities.voice" v-model="voiceValue" :items="voiceOptions"
              :label="capabilities.fixedVoice ? translateText('音色模型') : translateText('音色')"
              :hint="capabilities.fixedVoice ? translateText('固定声线模型只能选择内置音色。') : translateText('填写角色音色 ID，留空使用模型默认音色。')"
              persistent-hint density="compact" :disabled="!selectionSpeechLoaded || saving" />
            <v-autocomplete v-if="capabilities.language" v-model="languageValue" :items="languageOptions"
              :label="translateText('语言')" density="compact" :disabled="!selectionSpeechLoaded || saving" hide-details />
            <v-autocomplete v-if="capabilities.emotion" v-model="emotionValue" :items="emotionOptions"
              :label="translateText('整体情绪')" density="compact" :disabled="!selectionSpeechLoaded || saving" hide-details />
          </div>
          <div v-if="capabilities.speed" class="selection-speed-row">
            <span>{{ translateText("语速") }}</span>
            <v-slider :model-value="selectionSpeed ?? capabilities.speed.default"
              @update:model-value="selectionSpeed = $event"
              :min="capabilities.speed.min" :max="capabilities.speed.max" :step="0.05"
              color="primary" hide-details density="compact" :disabled="!selectionSpeechLoaded || saving" />
            <output>{{ (selectionSpeed ?? capabilities.speed.default).toFixed(2) }}</output>
          </div>
          <v-textarea v-if="capabilities.instructions && !capabilities.emotion" v-model="selectionInstructions"
            :label="translateText('说话风格')" :hint="translateText('可选。描述朗读的语气、情绪或表演要求。')" persistent-hint
            rows="2" auto-grow density="compact" class="mt-3" :disabled="!selectionSpeechLoaded || saving" />
        </div>
        <div v-else-if="currentModel" class="selection-model-note">
          {{ translateText("该模型没有可调参数，使用模型默认设置朗读。") }}
        </div>
      </template>
    </template>
  </v-card>
</template>

<style scoped>
.selection-settings-card {
  min-width: 0;
}

.selection-model-note {
  margin-top: 10px;
  color: var(--rr-muted);
  font-size: 12px;
  line-height: 1.6;
}

.selection-model-note strong {
  color: var(--rr-heading);
  font-weight: 600;
}

.selection-parameters {
  margin-top: 14px;
  border-top: 1px solid var(--rr-border-soft);
  padding-top: 12px;
}

.selection-parameter-grid {
  margin-top: 10px;
}

.selection-speed-row {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
  color: var(--rr-muted);
  font-size: 12px;
}

.selection-speed-row output {
  min-width: 36px;
  text-align: right;
  color: var(--rr-text);
  font-variant-numeric: tabular-nums;
}

@media (max-width: 760px) {
  .selection-parameter-grid {
    grid-template-columns: 1fr;
  }
}
.selection-menu-preview, .selection-menu-preview > div, .selection-menu-preview > div > span {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.selection-menu-preview { font-size: .8125rem; padding-block: 6px 12px; color: var(--rr-muted); }
.selection-menu-preview > div { padding: 6px 10px; color: var(--rr-heading); background: var(--rr-subtle); border-radius: var(--rr-radius-m); gap: 16px; }
.selection-menu-preview .v-icon { color: var(--rr-accent-text); }
</style>

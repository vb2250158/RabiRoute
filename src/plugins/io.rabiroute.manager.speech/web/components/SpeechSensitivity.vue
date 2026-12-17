<script setup lang="ts">
import SpeechLevelWaveform from "./SpeechLevelWaveform.vue";
import SpeechParameterSlider from "../../../../../ribiwebgui/src/components/SpeechParameterSlider.vue";
import { computed, ref } from "vue";
import { useSpeechStore } from "../../../../../ribiwebgui/src/stores/speechStore";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { speechControlClient } from "../speech/speechControlClient";

const speech = useSpeechStore();
const editing = ref(false);
const saving = ref(false);
const error = ref("");
const trigger = ref(0);
const peak = ref(0);
const effectivePeak = computed(() => Math.max(trigger.value, peak.value));
const example = Array.from({ length: 100 }, (_, i) => {
  const strength = i >= 12 && i < 35 ? 0.018 : i >= 50 && i < 82 ? 0.052 : 0.004;
  return strength * (0.72 + 0.28 * Math.sin(i * 1.7));
});
const live = computed(() => speech.microphone?.running && speech.microphone.levelHistory?.length);
const gate = computed(() => {
  const mic = speech.microphone;
  return live.value && mic?.config.adaptiveThreshold
    ? Math.max(trigger.value, mic.noiseFloor * mic.config.adaptiveMultiplier + mic.config.adaptiveMargin)
    : trigger.value;
});
const needsPause = computed(() => {
  const mic = speech.microphone;
  return !!mic && (mic.running || mic.config.streamingEnabled);
});

function edit() {
  const config = speech.microphone?.config;
  if (!config) return;
  trigger.value = config.recordThreshold;
  peak.value = config.transcribeThreshold;
  error.value = "";
  editing.value = true;
}

async function save() {
  if (saving.value || needsPause.value) return;
  saving.value = true;
  error.value = "";
  try {
    // The full settings API restarts a running stream or starts a subscribed one.
    const current = await speechControlClient.microphoneStatus();
    if (current.running || current.config.streamingEnabled) {
      await speech.refreshMicrophone();
      error.value = "请先暂停电脑收音，再保存灵敏度。";
      return;
    }
    const updated = await speech.updateMicrophoneSettings({
      ...current.config,
      streamingEnabled: false,
      recordThreshold: trigger.value,
      transcribeThreshold: effectivePeak.value
    });
    if (updated.config.recordThreshold !== trigger.value || updated.config.transcribeThreshold !== effectivePeak.value) {
      error.value = "设置未生效，请刷新后重试。";
      return;
    }
    editing.value = false;
  } catch (cause) {
    error.value = userFacingError(cause);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div v-if="speech.microphone" class="voice-gate">
    <v-btn v-if="!editing" variant="text" size="small" prepend-icon="mdi-tune" @click="edit">录音灵敏度</v-btn>
    <section v-else class="voice-edit">
      <h4><v-icon size="19" aria-hidden="true">mdi-tune</v-icon>录音灵敏度</h4>
      <p>启动阈值越低越灵敏。环境嘈杂时可调高，实际门槛会随底噪变化。</p>
      <SpeechLevelWaveform :levels="live ? speech.microphone.levelHistory : example"
        :record-threshold="trigger" :transcribe-threshold="effectivePeak" :dynamic-threshold="gate"
        :preview-label="live ? '近期音量预览' : '示例音量 · 麦克风未采样'" />
      <div class="voice-levels">
        <SpeechParameterSlider label="录音启动阈值" v-model="trigger"
          :min="0.0001" :max="Math.max(0.3, speech.microphone.config.recordThreshold)"
          :step="0.0001" :decimals="4" :disabled="saving">
          <template #label-end><span class="threshold-key" aria-hidden="true"></span></template>
        </SpeechParameterSlider>
        <SpeechParameterSlider label="转写阈值" :model-value="effectivePeak"
          :min="trigger" :max="Math.max(0.3, trigger + 0.0001, speech.microphone.config.transcribeThreshold)"
          :step="0.0001" :decimals="4" :disabled="saving || trigger >= 1" @update:model-value="peak = $event">
          <template #label-end><span class="threshold-key peak" aria-hidden="true"></span></template>
        </SpeechParameterSlider>
      </div>
      <p v-if="needsPause">请先暂停电脑收音，再保存灵敏度。</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <div class="voice-actions">
        <v-btn size="small" variant="text" prepend-icon="mdi-close" :disabled="saving" @click="editing = false">取消</v-btn>
        <v-btn size="small" color="primary" prepend-icon="mdi-check" :loading="saving" :disabled="needsPause" @click="save">保存</v-btn>
      </div>
    </section>
  </div>
</template>

<style scoped>
.voice-gate { margin-top: 8px; font-size: 14px; color: var(--rr-muted); }
.voice-edit { padding: clamp(10px, 2vw, 18px); border: 1px solid var(--rr-border); border-radius: var(--rr-radius-l); background: var(--rr-surface); }
.voice-edit h4 { display: flex; gap: 8px; align-items: center; margin: 0; font-size: 16px; color: var(--rr-heading, var(--rr-text)); }
.voice-edit p { margin: 6px 0 12px; line-height: 1.55; }
.threshold-key { display: inline-block; width: 22px; vertical-align: middle; margin-inline-start: 4px; border-top: 2px solid var(--rr-error-text); }
.threshold-key.peak { border-top: 2px dashed var(--rr-warning-text); }
.voice-levels { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; container-type: inline-size; margin-top: 12px; }
.voice-levels :deep(.speech-parameter-slider) { min-width: 0; }
@container (max-width: 520px) {
  .voice-levels :deep(.speech-parameter-slider) { grid-template-columns: minmax(0, 1fr) 108px; }
  .voice-levels :deep(.speech-parameter-copy) { grid-column: 1 / -1; }
}
.voice-actions { margin-top: 8px; display: flex; gap: 8px; justify-content: flex-end; }
@media (prefers-reduced-motion: no-preference) {
  .voice-edit { animation: voice-open var(--rr-duration-base) ease-out; }
  @keyframes voice-open { from { opacity: 0; transform: translateY(var(--rr-motion-distance)); } }
}
</style>

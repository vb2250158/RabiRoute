<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import { fetchAudioPreview, readAudioWaveform } from "./workbenchAudioWaveform";

const props = defineProps<{ src: string; label: string }>();
const emit = defineEmits<{ unavailable: [] }>();
const audio = ref<HTMLAudioElement>();
const duration = ref(0);
const elapsed = ref(0);
const playing = ref(false);
const buffering = ref(false);
const loading = ref(true);
const playbackSource = ref("");
const localAudio = shallowRef<Blob>();
const error = ref("");
const peaks = shallowRef<number[]>();
const progress = computed(() => duration.value ? elapsed.value / duration.value : 0);
const displayTime = computed(() => `${formatTime(elapsed.value)} / ${formatTime(duration.value)}`);

function formatTime(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

watch(() => props.src, async (src, _previous, onCleanup) => {
  const controller = new AbortController();
  let objectUrl: string | undefined;
  onCleanup(() => {
    controller.abort();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  });
  duration.value = 0;
  elapsed.value = 0;
  playing.value = false;
  buffering.value = false;
  loading.value = true;
  playbackSource.value = "";
  localAudio.value = undefined;
  error.value = "";
  peaks.value = undefined;
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    const file = await fetchAudioPreview(src, signal);
    if (controller.signal.aborted) return;
    if (file) {
      localAudio.value = file;
      objectUrl = URL.createObjectURL(file);
    }
  } catch {
    // Uncached or large audio can still play through the normal range endpoint.
  }
  if (controller.signal.aborted) return;
  playbackSource.value = objectUrl ?? src;
  loading.value = false;
}, { immediate: true });

watch([() => props.src, localAudio, duration], async ([src, file, length], _previous, onCleanup) => {
  if (!file || !length) return;
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  try {
    const waveform = await readAudioWaveform(src, file, length, controller.signal);
    if (!controller.signal.aborted) peaks.value = waveform;
  } catch {
    // The seek control and playback still work if the decoder cannot produce peaks.
  }
});

function updateMediaTime() {
  const player = audio.value;
  if (!player) return;
  duration.value = Number.isFinite(player.duration) ? player.duration : 0;
  elapsed.value = player.currentTime;
}

function reportBuffering() {
  if (audio.value?.paused === false) buffering.value = true;
}

function seek(event: Event) {
  const player = audio.value;
  if (!duration.value || !player || !(event.target instanceof HTMLInputElement)) return;
  player.currentTime = event.target.valueAsNumber;
  updateMediaTime();
}

async function togglePlayback() {
  const player = audio.value;
  if (!player) return;
  if (!player.paused) { player.pause(); return; }
  error.value = "";
  try { await player.play(); }
  catch {
    if (audio.value === player) error.value = "音频无法播放";
  }
}

function reportError() {
  error.value = "音频无法播放";
  emit("unavailable");
}
</script>

<template>
  <div class="artifact-audio-player" role="group" :aria-label="label" @pointerdown.stop>
    <audio v-if="playbackSource" :key="playbackSource" ref="audio" :src="playbackSource" preload="metadata"
      @loadedmetadata="updateMediaTime" @durationchange="updateMediaTime" @timeupdate="updateMediaTime"
      @play="playing = true" @pause="playing = false; buffering = false" @ended="playing = false; buffering = false"
      @waiting="reportBuffering" @stalled="reportBuffering" @playing="buffering = false" @canplay="buffering = false"
      @error="reportError" />
    <div class="artifact-audio-wave" :class="{ 'has-peaks': peaks }" :style="{ '--played': `${progress * 100}%` }">
      <div v-if="peaks" class="artifact-audio-bars" aria-hidden="true">
        <span v-for="(peak, index) in peaks" :key="index" :style="{ height: `${peak * 100}%` }"
          :class="{ played: (index + .5) / peaks.length <= progress }" />
      </div>
      <input type="range" min="0" :max="duration || 1" step="0.01" :value="elapsed" :disabled="!duration"
        aria-label="播放进度" :aria-valuetext="displayTime" @input="seek" @dblclick.stop />
    </div>
    <div class="artifact-audio-controls">
      <button type="button" :disabled="loading" :aria-label="playing ? '暂停' : '播放'" @click="togglePlayback" @dblclick.stop>
        <v-icon :icon="playing ? 'mdi-pause' : 'mdi-play'" size="16" aria-hidden="true" />
      </button>
      <span v-if="error" class="artifact-audio-error" role="status">{{ error }}</span>
      <span v-else-if="loading || buffering" class="artifact-audio-time" role="status">{{ loading ? '正在加载音频…' : '正在缓冲…' }}</span>
      <span v-else class="artifact-audio-time">{{ displayTime }}</span>
    </div>
  </div>
</template>

<style scoped>
.artifact-audio-player { display:flex; flex:1; flex-direction:column; gap:7px; min-width:0; width:100%; cursor:default; }
.artifact-audio-player audio { display:none; }
.artifact-audio-wave { position:relative; flex:1; min-height:56px; border-radius:6px; overflow:hidden; background:var(--rr-surface-raised,var(--rr-surface)); }
.artifact-audio-wave:not(.has-peaks)::before { content:""; position:absolute; inset:50% 6px auto; height:1px; background:linear-gradient(to right,var(--rr-accent) 0 var(--played),var(--rr-border-strong) var(--played) 100%); }
.artifact-audio-wave:focus-within { outline:1px solid var(--rr-accent); outline-offset:-1px; }
.artifact-audio-bars { position:absolute; inset:6px; display:flex; gap:1px; align-items:center; }
.artifact-audio-bars span { flex:1 1 0; min-width:0; border-radius:2px; background:var(--rr-muted); opacity:.7; }
.artifact-audio-bars .played { background:var(--rr-accent); opacity:1; }
.artifact-audio-wave input { position:absolute; inset:0; width:100%; height:100%; margin:0; opacity:0; cursor:pointer; }
.artifact-audio-wave input:disabled { cursor:default; }
.artifact-audio-controls { display:flex; align-items:center; gap:9px; }
.artifact-audio-controls button { display:grid; place-items:center; width:28px; height:26px; flex:none; border:1px solid var(--rr-border); border-radius:6px; color:var(--rr-accent); background:var(--rr-surface-glass); }
.artifact-audio-controls button:is(:hover,:focus-visible) { border-color:var(--rr-accent); color:var(--rr-heading); }
.artifact-audio-controls button:disabled { opacity:.55; }
.artifact-audio-time { color:var(--rr-muted); font-size:11px; font-variant-numeric:tabular-nums; }
.artifact-audio-error { color:var(--rr-error-text); font-size:11px; }
</style>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { DesktopPetAnimation } from "../../../../../ribiwebgui/src/desktopPetClient";
import { useI18n } from "../../../../../ribiwebgui/src/i18n";
import { usePersonaService } from "../../../../../ribiwebgui/src/roleClient/personaServiceClient";
const personaService = usePersonaService();
const { locale } = useI18n();

const props = defineProps<{ animation: DesktopPetAnimation; name: string; uses: string[]; playing: boolean; staticImage: boolean }>();
const emit = defineEmits<{ toggle: []; stop: [] }>();
const frame = ref(0);
const hasPlaybackFrame = ref(false);
const playbackError = ref(false);
const coverError = ref(false);
const coverReady = ref(false);
const coverCanvas = ref<HTMLCanvasElement | null>(null);
let timer: ReturnType<typeof setTimeout> | undefined;

const isSequence = computed(() => props.animation.type === "png-sequence");
const duration = computed(() => {
  const { assets, fps } = props.animation;
  if (!isSequence.value || assets.length < 2 || fps <= 0) return "";
  return new Intl.NumberFormat(locale.value, {
    style: "unit",
    unit: "second",
    maximumFractionDigits: 1
  }).format(assets.length / fps);
});
const coverSource = computed(() => {
  const index = isSequence.value ? Math.floor(props.animation.assets.length / 2) : 0;
  const asset = props.animation.assets[index];
  return asset ? personaService.resource(asset) : "";
});
const playbackSource = computed(() => {
  const asset = props.animation.assets[frame.value];
  return asset ? personaService.resource(asset) : "";
});

function resetPlayback() {
  clearTimeout(timer);
  frame.value = 0;
  hasPlaybackFrame.value = false;
}

function captureCover(event: Event) {
  const image = event.currentTarget as HTMLImageElement;
  const canvas = coverCanvas.value;
  const context = canvas?.getContext("2d");
  if (!canvas || !context || !image.naturalWidth || !image.naturalHeight) {
    coverError.value = true;
    return;
  }
  const scale = Math.min(1, 320 / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  coverReady.value = true;
}

function playbackLoaded() {
  if (!props.playing) return;
  hasPlaybackFrame.value = true;
  if (!isSequence.value || props.animation.assets.length < 2) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (frame.value + 1 < props.animation.assets.length) frame.value += 1;
    else if (props.animation.loop) frame.value = 0;
    else emit("stop");
  }, 1000 / props.animation.fps);
}

function playbackFailed() {
  playbackError.value = true;
  emit("stop");
}

watch(() => props.playing, playing => {
  resetPlayback();
  if (playing) playbackError.value = false;
});
watch(coverSource, () => {
  coverError.value = false;
  coverReady.value = false;
});
onBeforeUnmount(resetPlayback);
</script>

<template>
  <component :is="staticImage ? 'div' : 'button'" :type="staticImage ? undefined : 'button'" class="pet-preview" @click="!staticImage && emit('toggle')">
    <span class="pet-preview-stage">
      <span v-show="!hasPlaybackFrame" class="pet-preview-cover rr-panel-enter">
        <span v-if="coverError || !coverSource" class="pet-preview-feedback">素材加载失败</span>
        <template v-else-if="isSequence">
          <img :key="coverSource" :src="coverSource" :alt="staticImage ? name : ''" loading="lazy" @error="coverError = true" />
        </template>
        <template v-else>
          <canvas v-show="coverReady" ref="coverCanvas" class="rr-panel-enter" aria-hidden="true" />
          <img v-if="!coverReady" :key="coverSource" :src="coverSource" alt="" class="pet-preview-decoder"
            loading="lazy" @load="captureCover" @error="coverError = true" />
        </template>
      </span>
      <img v-if="playing && playbackSource" v-show="hasPlaybackFrame" class="pet-preview-playback rr-panel-enter"
        :src="playbackSource" alt="" @load="playbackLoaded" @error="playbackFailed" />
      <span v-if="!staticImage" class="pet-preview-control">
        <v-icon size="18" aria-hidden="true">{{ playing ? "mdi-stop" : "mdi-play" }}</v-icon>
        <span class="pet-preview-control-label">{{ playing ? "停止预览" : "播放预览" }}</span>
      </span>
    </span>
    <span class="pet-preview-caption">
      <strong>{{ name }}</strong>
      <small v-if="duration" class="pet-preview-duration" data-no-i18n>{{ duration }}</small>
      <span v-if="uses.length" class="pet-preview-triggers">
        <span v-for="use in uses" :key="use">{{ use }}</span>
      </span>
      <span v-if="playbackError" class="pet-preview-feedback" role="status">素材加载失败，请重试。</span>
    </span>
  </component>
</template>

<style scoped>
.pet-preview {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: 1px solid var(--rr-border-soft);
  border-radius: var(--rr-card-radius, 8px);
  background: var(--rr-subtle);
  color: inherit;
  text-align: start;
}
button.pet-preview { cursor: pointer; }
button.pet-preview:hover, button.pet-preview:focus-visible { border-color: rgb(var(--v-theme-secondary)); }
button.pet-preview:focus-visible { outline: 2px solid rgb(var(--v-theme-secondary)); outline-offset: 2px; }
.pet-preview-stage {
  position: relative;
  display: grid;
  place-items: center;
  flex: none;
  width: 100%;
  height: 112px;
  overflow: hidden;
  border-radius: inherit;
  background: radial-gradient(ellipse, rgba(var(--v-theme-secondary), .12), transparent 80%);
}
.pet-preview-cover, .pet-preview-playback { position: absolute; inset: 0; }
.pet-preview-cover { display: grid; place-items: center; }
.pet-preview-stage img, .pet-preview-stage canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  padding: 4px;
  object-fit: contain;
}
.pet-preview-decoder { opacity: 0; }
.pet-preview-control {
  position: absolute;
  right: 4px;
  bottom: 4px;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 2px 4px;
  border: 1px solid var(--rr-border-soft);
  border-radius: 6px;
  background: rgb(var(--v-theme-surface));
  font-size: 11px;
}
@media (hover: hover) {
  .pet-preview-control-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .pet-preview:hover .pet-preview-control-label,
  .pet-preview:focus-visible .pet-preview-control-label {
    position: static;
    width: auto;
    height: auto;
    clip-path: none;
  }
}
.pet-preview-caption {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: baseline;
  gap: 2px 5px;
  width: 100%;
  padding: 4px 7px 7px;
  line-height: 1.3;
  overflow-wrap: anywhere;
}
.pet-preview-caption strong { color: var(--rr-heading); font-size: 13px; }
.pet-preview-duration { color: var(--rr-muted); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.pet-preview-triggers { grid-column: 1 / -1; display: grid; gap: 3px; margin-top: 3px; color: var(--rr-muted); font-size: 12px; line-height: 1.45; }
.pet-preview-caption .pet-preview-feedback { grid-column: 1 / -1; }
.pet-preview-feedback { padding: 4px; color: var(--rr-muted); font-size: 12px; }
</style>

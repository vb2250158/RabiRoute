<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { DesktopPetLibraryState } from "../../../../../../ribiwebgui/src/desktopPetLibrary";
import { drawPetFrame, usePetFramePlayer } from "./petFramePlayer";
import { petDuration } from "./petMotion";

const props = defineProps<{
  state: DesktopPetLibraryState | undefined;
  name: string;
  animationId: string;
  caption?: string[];
  playing: boolean;
  speed: number;
  loop: boolean;
  resolve: (asset: string) => string;
}>();

const emit = defineEmits<{
  "update:playing": [value: boolean];
  "update:speed": [value: number];
  "update:loop": [value: boolean];
  ended: [];
}>();

const canvas = ref<HTMLCanvasElement | null>(null);
const { frame, total, ready, failed, image, seek, restart } = usePetFramePlayer({
  state: () => props.state,
  playing: () => props.playing,
  speed: () => props.speed,
  loop: () => props.loop,
  resolve: props.resolve,
  eager: true,
  onEnded: () => emit("ended")
});

const speeds = [0.5, 1, 2];
const sequence = computed(() => props.state?.type === "png-sequence");
const singleSource = computed(() => props.state && !sequence.value ? props.resolve(props.state.assets[0]) : "");
const duration = computed(() => petDuration(props.state));
const current = computed(() => props.state?.fps ? Math.min(duration.value, frame.value / props.state.fps) : 0);
const progress = computed(() => total.value > 1 ? `${(frame.value / (total.value - 1)) * 100}%` : "0%");

function draw(): void {
  if (canvas.value && image.value) drawPetFrame(canvas.value, image.value);
}

function onSeek(event: Event): void {
  seek(Number((event.target as HTMLInputElement).value));
}

watch([image, canvas], draw, { flush: "post" });

let observer: ResizeObserver | undefined;
onMounted(() => {
  if (!canvas.value || typeof ResizeObserver === "undefined") return;
  observer = new ResizeObserver(draw);
  observer.observe(canvas.value);
});
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
  <div class="pet-stage" :class="{ 'is-playing': playing, 'is-loading': Boolean(state) && !ready && !failed, 'is-empty': !state }">
    <div class="pet-stage__backdrop" aria-hidden="true">
      <span class="pet-stage__floor"></span>
    </div>
    <div class="pet-stage__status">
      <span class="pet-stage__dot" aria-hidden="true"></span>
      <span>{{ state ? (playing ? "播放中" : "已暂停") : "没有可预览的动作" }}</span>
    </div>
    <div v-if="state" class="pet-stage__badge" data-no-i18n>
      {{ sequence ? `${total} 帧 · ${state.fps} FPS` : state.type.toUpperCase() }}
    </div>
    <div :key="animationId || 'empty'" class="pet-stage__figure">
      <img v-if="singleSource" :src="singleSource" :alt="name" draggable="false" />
      <canvas v-else-if="state" ref="canvas" role="img" :aria-label="`${name} 预览`"></canvas>
      <v-progress-circular v-if="state && !ready && !failed" indeterminate size="28" width="3" color="secondary" class="pet-stage__spinner" />
      <span v-if="failed" class="pet-stage__failed">素材加载失败</span>
    </div>
    <Transition name="pet-stage-caption">
      <div v-if="caption && caption.length" :key="caption.join('')" class="pet-stage__caption"><template v-for="(part, index) in caption" :key="index">{{ part }}</template></div>
    </Transition>
    <div v-if="state" class="pet-stage__transport">
      <button type="button" class="pet-stage__play" :aria-label="playing ? '暂停预览' : '播放预览'" @click="emit('update:playing', !playing)">
        <v-icon :icon="playing ? 'mdi-pause' : 'mdi-play'" size="22" />
      </button>
      <button type="button" class="pet-stage__icon" aria-label="从头播放" @click="restart()">
        <v-icon icon="mdi-restart" size="18" />
      </button>
      <button type="button" class="pet-stage__icon" :class="{ 'is-on': loop }" :aria-pressed="loop" aria-label="循环预览" @click="emit('update:loop', !loop)">
        <v-icon icon="mdi-repeat" size="18" />
      </button>
      <div class="pet-stage__speed" role="group" aria-label="预览速度">
        <button v-for="item in speeds" :key="item" type="button" :aria-pressed="speed === item" @click="emit('update:speed', item)">{{ item }}×</button>
      </div>
    </div>
    <div v-if="state && sequence && total > 1" class="pet-stage__scrub">
      <input type="range" min="0" :max="total - 1" :value="frame" :style="{ '--pet-progress': progress }" aria-label="逐帧预览" @input="onSeek" />
      <span data-no-i18n>{{ current.toFixed(1) }} / {{ duration.toFixed(1) }} 秒</span>
    </div>
    <div v-if="state" class="pet-stage__meta">
      <strong>{{ name }}</strong>
      <code data-no-i18n>{{ animationId }}</code>
      <span>{{ state.loop ? "循环" : "单次" }}<template v-if="state.next"> · 结束后回到 {{ state.next }}</template></span>
    </div>
  </div>
</template>

<style scoped>
.pet-stage {
  position: relative;
  display: grid;
  gap: 10px;
  padding: 12px;
  overflow: hidden;
  border: 1px solid var(--rr-border-soft);
  border-radius: 18px;
  background: var(--rr-surface);
  box-shadow: var(--rr-shadow-card), var(--rr-highlight);
}

.pet-stage__backdrop {
  position: absolute;
  inset: 0 0 auto;
  height: 312px;
  border-bottom: 1px solid var(--rr-border-faint);
  background:
    radial-gradient(120% 85% at 50% 0%, color-mix(in srgb, var(--rr-accent) 22%, transparent), transparent 62%),
    radial-gradient(circle at 1px 1px, var(--rr-grid-line) 1px, transparent 1.5px) 0 0 / 16px 16px,
    var(--rr-subtle);
}

.pet-stage__floor {
  position: absolute;
  left: 50%;
  bottom: 20px;
  width: 58%;
  height: 24px;
  border-radius: 50%;
  background: radial-gradient(ellipse, color-mix(in srgb, var(--rr-heading) 24%, transparent), transparent 70%);
  filter: blur(2px);
  transform: translateX(-50%);
  transition: transform var(--rr-duration-slow) var(--rr-ease-out);
}

.pet-stage.is-playing .pet-stage__floor { transform: translateX(-50%) scaleX(1.04); }

.pet-stage__status,
.pet-stage__badge {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  justify-self: start;
  padding: 3px 9px;
  border: 1px solid var(--rr-border-faint);
  border-radius: 999px;
  background: var(--rr-surface-glass);
  color: var(--rr-muted);
  font-size: 12px;
  line-height: 18px;
}

.pet-stage__badge { justify-self: end; grid-row: 1; grid-column: 1; font-variant-numeric: tabular-nums; }

.pet-stage__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--rr-disabled);
  transition: background var(--rr-duration-fast) var(--rr-ease-out);
}

.pet-stage.is-playing .pet-stage__dot {
  background: var(--rr-accent);
  box-shadow: 0 0 0 0 color-mix(in srgb, var(--rr-accent) 60%, transparent);
  animation: pet-stage-pulse var(--rr-duration-shimmer) var(--rr-ease-out) infinite;
}

.pet-stage__figure {
  position: relative;
  z-index: 1;
  display: grid;
  place-items: end center;
  height: 276px;
  margin-top: -34px;
  animation: pet-stage-in var(--rr-duration-slow) var(--rr-ease-out);
}

.pet-stage__figure canvas,
.pet-stage__figure img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  filter: drop-shadow(0 10px 14px color-mix(in srgb, var(--rr-heading) 18%, transparent));
}

.pet-stage__spinner { position: absolute; align-self: center; }
.pet-stage__failed { align-self: center; color: var(--rr-muted); font-size: 13px; }

.pet-stage__caption {
  position: relative;
  z-index: 1;
  justify-self: center;
  max-width: 100%;
  padding: 4px 12px;
  border-radius: 999px;
  background: var(--rr-accent-strong);
  color: var(--rr-on-accent-strong);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pet-stage-caption-enter-active { transition: opacity var(--rr-duration-base) var(--rr-ease-out), transform var(--rr-duration-base) var(--rr-ease-spring); }
.pet-stage-caption-leave-active { transition: opacity var(--rr-duration-exit) linear; }
.pet-stage-caption-enter-from { opacity: 0; transform: translateY(8px) scale(.92); }
.pet-stage-caption-leave-to { opacity: 0; }

.pet-stage__transport { position: relative; z-index: 1; display: flex; align-items: center; gap: 6px; }

.pet-stage__play,
.pet-stage__icon {
  display: inline-grid;
  place-items: center;
  border: 1px solid var(--rr-border-soft);
  background: var(--rr-surface);
  color: var(--rr-text);
  cursor: pointer;
  transition: transform var(--rr-duration-fast) var(--rr-ease-spring), border-color var(--rr-duration-fast) var(--rr-ease-out),
    background var(--rr-duration-fast) var(--rr-ease-out), color var(--rr-duration-fast) var(--rr-ease-out);
}

.pet-stage__play {
  width: 42px;
  height: 42px;
  border-color: transparent;
  border-radius: 50%;
  background: var(--rr-accent-strong);
  color: var(--rr-on-accent-strong);
  box-shadow: var(--rr-shadow-raised);
}

.pet-stage__icon { width: 34px; height: 34px; border-radius: 10px; }
.pet-stage__play:hover { transform: scale(1.07); }
.pet-stage__play:active { transform: scale(.94); }
.pet-stage__icon:hover { border-color: var(--rr-accent); color: var(--rr-accent-text); }
.pet-stage__icon.is-on { border-color: var(--rr-accent); background: var(--rr-accent-surface); color: var(--rr-accent-text); }
.pet-stage__play:focus-visible,
.pet-stage__icon:focus-visible,
.pet-stage__speed button:focus-visible,
.pet-stage__scrub input:focus-visible { outline: 2px solid var(--rr-accent); outline-offset: 2px; }

.pet-stage__speed {
  display: inline-flex;
  margin-left: auto;
  padding: 2px;
  border: 1px solid var(--rr-border-soft);
  border-radius: 10px;
  background: var(--rr-subtle);
}

.pet-stage__speed button {
  min-width: 38px;
  height: 28px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--rr-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: background var(--rr-duration-fast) var(--rr-ease-out), color var(--rr-duration-fast) var(--rr-ease-out);
}

.pet-stage__speed button[aria-pressed="true"] { background: var(--rr-surface); color: var(--rr-accent-text); box-shadow: var(--rr-shadow-raised); }

.pet-stage__scrub { position: relative; z-index: 1; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 10px; color: var(--rr-muted); font-size: 12px; font-variant-numeric: tabular-nums; }

.pet-stage__scrub input {
  width: 100%;
  height: 6px;
  margin: 0;
  border-radius: 999px;
  background: linear-gradient(90deg, var(--rr-accent) var(--pet-progress, 0%), var(--rr-border) var(--pet-progress, 0%));
  appearance: none;
  cursor: pointer;
}

.pet-stage__scrub input::-webkit-slider-thumb {
  width: 14px;
  height: 14px;
  border: 2px solid var(--rr-accent);
  border-radius: 50%;
  background: var(--rr-surface);
  box-shadow: var(--rr-shadow-raised);
  appearance: none;
  transition: transform var(--rr-duration-fast) var(--rr-ease-spring);
}

.pet-stage__scrub input::-moz-range-thumb {
  width: 12px;
  height: 12px;
  border: 2px solid var(--rr-accent);
  border-radius: 50%;
  background: var(--rr-surface);
  box-shadow: var(--rr-shadow-raised);
}

.pet-stage__scrub input:hover::-webkit-slider-thumb { transform: scale(1.25); }

.pet-stage__meta {
  position: relative;
  z-index: 1;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 8px;
  color: var(--rr-muted);
  font-size: 12px;
}

.pet-stage__meta strong { color: var(--rr-heading); font-size: 14px; }
.pet-stage__meta code { padding: 1px 6px; border-radius: 6px; background: var(--rr-subtle); font-family: var(--rr-font-mono); font-size: 11px; overflow-wrap: anywhere; }

@keyframes pet-stage-in {
  from { opacity: 0; transform: translateY(10px) scale(var(--rr-motion-scale)); }
  to { opacity: 1; transform: none; }
}

@keyframes pet-stage-pulse {
  70% { box-shadow: 0 0 0 7px transparent; }
  100% { box-shadow: 0 0 0 0 transparent; }
}

@media (prefers-reduced-motion: reduce) {
  .pet-stage__figure { animation: none; }
  .pet-stage.is-playing .pet-stage__dot { animation: none; }
}
</style>

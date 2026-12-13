<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { DesktopPetLibraryState } from "../../../../../../ribiwebgui/src/desktopPetLibrary";
import { drawPetFrame, usePetFramePlayer } from "./petFramePlayer";

const props = defineProps<{
  state: DesktopPetLibraryState | undefined;
  playing?: boolean;
  resolve: (asset: string) => string;
  label?: string;
}>();

const canvas = ref<HTMLCanvasElement | null>(null);
const { image, ready, failed } = usePetFramePlayer({
  state: () => props.state,
  playing: () => Boolean(props.playing),
  resolve: props.resolve,
  eager: false
});
const singleSource = computed(() => props.state && props.state.type !== "png-sequence" ? props.resolve(props.state.assets[0]) : "");

watch([image, canvas], () => {
  if (canvas.value && image.value) drawPetFrame(canvas.value, image.value);
}, { flush: "post" });
</script>

<template>
  <span class="pet-thumb" :class="{ 'is-loading': Boolean(state) && !ready && !failed, 'is-failed': failed }">
    <img v-if="singleSource" :src="singleSource" :alt="label || ''" draggable="false" />
    <canvas v-else ref="canvas" role="img" :aria-label="label || ''" />
    <span v-if="failed" class="pet-thumb__failed" aria-hidden="true">!</span>
  </span>
</template>

<style scoped>
.pet-thumb {
  position: relative;
  display: inline-grid;
  place-items: center;
  overflow: hidden;
  border-radius: 9px;
  background:
    radial-gradient(ellipse at 50% 62%, color-mix(in srgb, var(--rr-accent) 16%, transparent), transparent 72%),
    var(--rr-subtle);
}

.pet-thumb canvas,
.pet-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.pet-thumb.is-loading::after {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(100deg, transparent 20%, color-mix(in srgb, var(--rr-surface) 75%, transparent) 50%, transparent 80%);
  background-size: 200% 100%;
  animation: pet-thumb-shimmer var(--rr-duration-shimmer) linear infinite;
}

.pet-thumb__failed {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: var(--rr-muted);
  font-size: 12px;
  font-weight: 700;
}

@keyframes pet-thumb-shimmer {
  from { background-position: 200% 0; }
  to { background-position: -200% 0; }
}
</style>

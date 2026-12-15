<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import { lastDesktopFrame } from "./deviceCardPreview";
import { readDeviceThumbnail } from "./deviceCardPreviewCache";

const props = defineProps<{ icon: string; previewKey?: string }>();
const url = ref("");

watch([() => props.previewKey, () => props.previewKey ? lastDesktopFrame(props.previewKey) : undefined], ([key, frame], _, cleanup) => {
  if (!key) return;
  let disposed = false;
  function display(blob: Blob) {
    if (!disposed) url.value = URL.createObjectURL(blob);
  }
  if (frame) display(frame);
  else void readDeviceThumbnail(key).then(cached => {
    if (cached) display(cached.blob);
  }).catch(() => {});
  cleanup(() => {
    disposed = true;
    const previous = url.value;
    url.value = "";
    if (previous) void nextTick(() => URL.revokeObjectURL(previous));
  });
}, { immediate: true });
</script>

<template>
  <div class="device-card-preview" aria-hidden="true">
    <img v-if="url" :src="url" alt="" decoding="async" />
    <span v-else class="device-card-preview__cover">
      <v-icon :icon="icon" size="28" />
    </span>
  </div>
</template>

<style scoped>
.device-card-preview {
  position: absolute;
  inset-inline-end: 10px;
  inset-block: 10px;
  inline-size: var(--device-card-preview-width);
  display: grid;
  place-items: center;
  overflow: hidden;
  pointer-events: none;
  border: 1px solid var(--rr-border-soft);
  border-radius: var(--rr-radius-m);
  color: var(--rr-accent-strong);
  background:
    radial-gradient(ellipse at 78% 14%, rgba(var(--v-theme-primary), .16), transparent 74%),
    var(--rr-subtle);
}
.device-card-preview__cover {
  display: grid;
  place-items: center;
  inline-size: 54px;
  block-size: 54px;
  border: 1px solid var(--rr-border);
  border-radius: var(--rr-radius-l);
  background: var(--rr-surface);
}
.device-card-preview img {
  position: absolute;
  inset: 0;
  inline-size: 100%;
  block-size: 100%;
  object-fit: contain;
}
</style>

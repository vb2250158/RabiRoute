<script setup lang="ts">
import { nextTick, ref, watch } from "vue";
import { previewAccessDenied } from "../../../../../ribiwebgui/src/readPreviewCache";
import { devicePreviewInterval, type DeviceCardPreviewQueue } from "./deviceCardPreview";
import { devicePreviewCacheKey, makeDeviceThumbnail, readDeviceThumbnail, writeDeviceThumbnail } from "./deviceCardPreviewCache";
import { ComputerControlRequestError, type ComputerControlClient } from "./computerControlClient";
import { computerTargetKey, type ComputerTarget } from "./computerControlPresentation";

const props = defineProps<{
  icon: string;
  queue?: DeviceCardPreviewQueue;
  managerId?: string;
  target?: ComputerTarget;
  client?: ComputerControlClient;
}>();
const element = ref<HTMLElement>();
const url = ref("");

function setThumbnail(blob?: Blob) {
  const previous = url.value;
  url.value = blob ? URL.createObjectURL(blob) : "";
  if (previous) void nextTick(() => URL.revokeObjectURL(previous));
}

watch([
  element, () => props.queue, () => props.managerId,
  () => props.target && computerTargetKey(props.target), () => props.client
], ([node, queue, managerId, targetKey, client], _, cleanup) => {
  if (!node || !queue || !managerId || !targetKey || !client) return;
  const key = devicePreviewCacheKey(managerId, targetKey);
  let visible = false;
  let visibilityRevision = 0;
  const registration = queue.observe(node, Date.now() + 350, async signal => {
    const target = props.target;
    if (!target) return;
    const at = Date.now();
    try {
      const frame = await client.action(target, { action: "screen.capture", maxWidth: 320 }, signal);
      if (signal.aborted) return;
      const blob = await makeDeviceThumbnail(frame);
      if (signal.aborted || !blob) return;
      setThumbnail(blob);
      if (key) void writeDeviceThumbnail(key, blob, at).catch(() => {});
    } catch (error) {
      if (signal.aborted || !(error instanceof ComputerControlRequestError) || !previewAccessDenied(error.status)) return;
      visibilityRevision++;
      setThumbnail();
      if (key) void writeDeviceThumbnail(key).catch(() => {});
    }
  }, inView => {
    if (visible === inView) return;
    visible = inView;
    const revision = ++visibilityRevision;
    if (!inView || !key || url.value) return;
    void readDeviceThumbnail(key).then(cached => {
      if (!cached || revision !== visibilityRevision || url.value) return;
      registration.deferUntil(cached.at + devicePreviewInterval);
      setThumbnail(cached.blob);
    }).catch(() => {});
  });
  cleanup(() => {
    visibilityRevision++;
    registration.dispose();
    setThumbnail();
  });
}, { flush: "post" });
</script>

<template>
  <div ref="element" class="device-card-preview" aria-hidden="true">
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

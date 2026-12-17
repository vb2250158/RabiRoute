<script setup lang="ts">
import { nextTick, onMounted, onBeforeUnmount, ref, watch } from "vue";
import { forgetThumbnail, lastDesktopFrame, pendingThumbnail, publishThumbnail, queueThumbnail } from "./deviceCardPreview";
import { decodeDeviceThumbnail, readDeviceThumbnail } from "./deviceCardPreviewCache";
import { ComputerControlRequestError, type ComputerControlClient } from "./computerControlClient";
import type { ComputerTarget } from "./computerControlPresentation";
import { previewAccessDenied } from "../../../../../ribiwebgui/src/readPreviewCache";

import DevicePreviewArtwork from "./DevicePreviewArtwork.vue";

const props = defineProps<{
  icon: string; kind?: "computer" | "phone" | "display" | "glasses"; node?: boolean;
  previewKey?: string; revision?: number; target?: ComputerTarget; client?: ComputerControlClient;
}>();
const url = ref("");
const element = ref<HTMLElement>();
const visible = ref(false);
const foreground = ref(false);
const loaded = ref(false);
let observer: IntersectionObserver | undefined;
let requested = false;
let handledRevision = props.revision;
function updateVisibility() { foreground.value = !document.hidden; }
onMounted(() => {
  if (!props.client || !element.value) return;
  observer = new IntersectionObserver(entries => { visible.value = entries.at(-1)?.isIntersecting ?? false; });
  observer.observe(element.value);
  updateVisibility();
  document.addEventListener("visibilitychange", updateVisibility);
});
onBeforeUnmount(() => {
  observer?.disconnect();
  document.removeEventListener("visibilitychange", updateVisibility);
});

watch(() => props.previewKey, () => { requested = false; }, { flush: "sync" });
watch([() => props.previewKey, () => props.previewKey ? lastDesktopFrame(props.previewKey) : undefined], ([key, frame], _, cleanup) => {
  loaded.value = false;
  if (!key) return;
  let disposed = false;
  function display(blob?: Blob) {
    if (disposed) return;
    if (blob) url.value = URL.createObjectURL(blob);
    loaded.value = true;
  }
  if (frame) display(frame);
  else void readDeviceThumbnail(key).then(cached => display(cached?.blob), () => display());
  cleanup(() => {
    disposed = true;
    const previous = url.value;
    url.value = "";
    if (previous) void nextTick(() => URL.revokeObjectURL(previous));
  });
}, { immediate: true });

watch([() => props.previewKey, () => !!props.target, () => props.revision, visible, foreground, loaded],
  ([key, eligible, revision, inView, active, ready], _, cleanup) => {
    const client = props.client;
    if (!key || !eligible || !client || !inView || !active || !ready) return;
    if (revision === handledRevision && (requested || url.value)) return;
    const controller = new AbortController();
    cleanup(() => controller.abort());
    void queueThumbnail(controller.signal, async signal => {
      const target = props.target;
      if (!target || pendingThumbnail(key)) return;
      requested = true;
      handledRevision = revision;
      try {
        const frame = await client.deviceCardThumbnail(target, signal);
        if (!signal.aborted && !pendingThumbnail(key)) await publishThumbnail(key, decodeDeviceThumbnail(frame));
      } catch (error) {
        if (controller.signal.aborted) { requested = false; return; }
        if (error instanceof ComputerControlRequestError && previewAccessDenied(error.status)) {
          const previous = url.value;
          url.value = "";
          if (previous) URL.revokeObjectURL(previous);
          forgetThumbnail(key);
        }
      }
    });
  });
</script>

<template>
  <div ref="element" class="device-card-preview" aria-hidden="true">
    <template v-if="url">
      <div class="device-card-preview__backdrop" :style="{ backgroundImage: 'url(' + url + ')' }" />
      <img :src="url" alt="" decoding="async" />
    </template>
    <DevicePreviewArtwork v-else :kind="kind" :icon="icon" :node="node" />
  </div>
</template>

<style scoped>
.device-card-preview {
  position: absolute; inset: 0; overflow: hidden; pointer-events: none;
  background: var(--rr-subtle);
}
.device-card-preview__backdrop {
  position: absolute; inset: -20px; background-size: cover; background-position: center;
  filter: blur(14px); opacity: .38;
}
.device-card-preview img {
  display: block; position: relative; width: 100%; height: 100%; object-fit: contain;
}
[data-status="offline"] > .device-control-card__media > .device-card-preview { filter: grayscale(1); }
</style>

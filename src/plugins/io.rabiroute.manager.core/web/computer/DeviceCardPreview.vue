<script setup lang="ts">
import { nextTick, onMounted, onBeforeUnmount, ref, watch } from "vue";
import { forgetThumbnail, lastDesktopFrame, pendingThumbnail, publishThumbnail, queueThumbnail } from "./deviceCardPreview";
import { decodeDeviceThumbnail, readDeviceThumbnail } from "./deviceCardPreviewCache";
import { ComputerControlRequestError, type ComputerControlClient } from "./computerControlClient";
import type { ComputerTarget } from "./computerControlPresentation";
import { previewAccessDenied } from "../../../../../ribiwebgui/src/readPreviewCache";

const props = defineProps<{ icon: string; previewKey?: string; revision?: number; target?: ComputerTarget; client?: ComputerControlClient }>();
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

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { devicePreviewCacheKey, readDeviceThumbnail, writeDeviceThumbnail } from '../computer/deviceCardPreviewCache';
import { readModelCallThumbnail } from './modelCallMediaPreview';

const props = defineProps<{ src: string; identity: string; video: boolean; fetchAllowed: boolean }>();
const frame = ref<HTMLElement>();
const visible = ref(false);
const imageUrl = ref('');
let observer: IntersectionObserver | undefined;

onMounted(() => {
  if (typeof IntersectionObserver !== 'function') { visible.value = true; return; }
  observer = new IntersectionObserver(entries => { visible.value = entries.some(entry => entry.isIntersecting); },
    { rootMargin: '80px' });
  if (frame.value) observer.observe(frame.value);
});
onBeforeUnmount(() => observer?.disconnect());

watch(() => [visible.value, props.identity, props.fetchAllowed] as const, async ([show, identity, fetchAllowed], _, cleanup) => {
  if (!show) return;
  const controller = new AbortController();
  cleanup(() => {
    controller.abort();
    if (imageUrl.value) URL.revokeObjectURL(imageUrl.value);
    imageUrl.value = '';
  });
  const key = devicePreviewCacheKey(window.__RABI_MANAGER_API_BASE__ || window.location.origin, identity, 'modelCall');
  const cached = key ? await readDeviceThumbnail(key).catch(() => undefined) : undefined;
  if (controller.signal.aborted) return;
  const blob = cached?.blob ?? (fetchAllowed
    ? await readModelCallThumbnail(props.src, props.video, controller.signal).catch(() => undefined) : undefined);
  if (!blob || controller.signal.aborted) return;
  imageUrl.value = URL.createObjectURL(blob);
  if (!cached && key) void writeDeviceThumbnail(key, blob).catch(() => undefined);
});
</script>

<template>
  <span ref="frame" class="call-media-frame">
    <img v-if="imageUrl" :src="imageUrl" alt="" />
    <v-icon v-if="!imageUrl || video" :icon="video ? 'mdi-play-circle-outline' : 'mdi-image-outline'"
      :class="{ 'video-overlay': imageUrl && video }" />
  </span>
</template>

<style scoped>
.call-media-frame { display: grid; place-items: center; width: 100%; height: 100%; position: relative; }
.call-media-frame img { width: 100%; height: 100%; object-fit: cover; }
.video-overlay { position: absolute; inset-inline-end: 4px; inset-block-end: 4px; background: var(--rr-surface); border-radius: 50%; }
</style>

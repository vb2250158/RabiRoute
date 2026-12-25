<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowReactive, watch } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import type { SessionImage } from '../../../../../ribiwebgui/src/agentSessionHistory';

const props = defineProps<{
  images: readonly SessionImage[];
  loadImage: (id: string, signal: AbortSignal) => Promise<string>;
}>();
const { t } = useI18n();
const strip = ref<HTMLElement>();
const sources = shallowReactive(new Map<string, string>());
const ratios = shallowReactive(new Map<string, number>());
const pending = new Map<string, AbortController>();
const preview = ref(''), zoom = ref(false);
const rows = computed(() => {
  const groups: SessionImage[][] = [];
  for (let start = 0; start < props.images.length; start += 3) groups.push(props.images.slice(start, start + 3));
  return groups;
});
const available = computed(() => props.images.flatMap(({ id }) => id && sources.get(id) ? [id] : []));
const position = computed(() => available.value.indexOf(preview.value));
function move(step: number) {
  const count = available.value.length;
  if (count > 1) show(available.value[(position.value + count + step) % count]!);
}
function measured(id: string, event: Event) {
  const image = event.currentTarget as HTMLImageElement;
  if (image.naturalHeight) ratios.set(id, image.naturalWidth / image.naturalHeight);
}
function unavailable(id: string) {
  if (preview.value === id) preview.value = '';
  sources.set(id, '');
  ratios.delete(id);
}
let visible = false;
async function load(id: string) {
  if (pending.has(id)) return;
  const request = new AbortController();
  pending.set(id, request);
  sources.delete(id);
  try {
    const url = await props.loadImage(id, request.signal);
    if (!request.signal.aborted) sources.set(id, url);
  } catch {
    if (!request.signal.aborted) sources.set(id, '');
  } finally {
    if (pending.get(id) === request) pending.delete(id);
  }
}
function sync() {
  const keys = new Set(props.images.map(image => image.id));
  for (const [id, request] of pending) {
    if (!keys.has(id)) { request.abort(); pending.delete(id); }
  }
  for (const id of sources.keys()) if (!keys.has(id)) {
    sources.delete(id);
    ratios.delete(id);
  }
  if (!keys.has(preview.value)) preview.value = '';
  if (visible) for (const id of keys) if (id && !sources.has(id)) void load(id);
}
watch(() => props.images, sync);
watch(strip, (element, _, cleanup) => {
  if (!element) return;
  if (typeof IntersectionObserver === 'undefined') { visible = true; sync(); return; }
  const observer = new IntersectionObserver(entries => {
    visible = entries.some(entry => entry.isIntersecting);
    if (visible) sync();
  }, { rootMargin: '220px' });
  observer.observe(element);
  cleanup(() => observer.disconnect());
});
onBeforeUnmount(() => { for (const request of pending.values()) request.abort(); });
function show(id: string) {
  if (sources.get(id)) { zoom.value = false; preview.value = id; }
  else void load(id);
}
</script>

<template>
  <div ref="strip" class="session-images" :class="{ single: images.length === 1 }">
    <div v-for="(row, rowIndex) in rows" :key="rowIndex" class="session-image-row">
      <template v-for="(image, index) in row" :key="image.id || index">
        <span v-if="!image.id" class="session-thumb">{{ t('图片不可用') }}</span>
        <button v-else type="button" class="session-thumb" :aria-busy="!sources.has(image.id)"
          :style="{ '--image-ratio': ratios.get(image.id) }"
          :aria-label="(sources.get(image.id) === '' ? t('重新加载图片') : t('查看图片预览')) + ' ' + (rowIndex * 3 + index + 1)"
          @click="show(image.id)">
          <img v-if="sources.get(image.id)" :src="sources.get(image.id)" alt="" decoding="async"
            @load="measured(image.id, $event)" @error="unavailable(image.id)">
          <template v-else-if="sources.has(image.id)">
            <v-icon icon="mdi-refresh" size="18" />{{ t('重新加载图片') }}
          </template>
          <v-progress-circular v-else indeterminate :size="18" :width="2" />
        </button>
      </template>
    </div>
  </div>
  <v-dialog v-if="preview" :model-value="true" width="auto" max-width="96vw"
    :aria-label="t('查看图片预览')" @update:model-value="preview = ''"
    @keydown.left.stop.prevent="move(-1)" @keydown.right.stop.prevent="move(1)">
    <div class="session-preview">
      <div class="session-image-tools">
        <div v-if="available.length > 1" class="session-image-navigation">
          <v-btn icon="mdi-chevron-left" variant="text" :aria-label="t('上一张图片')" @click="move(-1)" />
          <span aria-live="polite">{{ position + 1 }} / {{ available.length }}</span>
          <v-btn icon="mdi-chevron-right" variant="text" :aria-label="t('下一张图片')" @click="move(1)" />
        </div>
        <v-btn :href="sources.get(preview)" :download="'image.' + sources.get(preview)?.split(';', 1)[0]?.slice(11)"
          icon="mdi-download-outline" variant="text" :aria-label="t('下载图片')" />
        <v-btn icon="mdi-close" variant="text" :aria-label="t('关闭')" @click="preview = ''" />
      </div>
      <div class="session-original">
        <button type="button" :aria-pressed="zoom" :class="{ zoom }" @click="zoom = !zoom">
          <img :key="preview" :src="sources.get(preview)" :alt="t('查看图片预览')">
        </button>
      </div>
    </div>
  </v-dialog>
</template>

<style scoped>
.session-images{display:grid;grid-template-columns:minmax(0,1fr);gap:5px;max-width:100%;}
.rr-chat-content:not(:empty)+.session-images{margin-block-start:6px;}
.session-image-row{display:flex;gap:5px;min-width:0;}
/* Each image contributes its own width at the same height. Flex shrinks all three together. */
.session-thumb{--ratio:clamp(.65,var(--image-ratio,1.6),2.3);display:flex;position:relative;align-items:center;justify-content:center;
  gap:4px;width:calc(96px * var(--ratio));aspect-ratio:var(--ratio);min-width:0;padding:0;border:0;
  border-radius:var(--rr-radius-m);background:var(--rr-subtle);overflow:hidden;
  color:var(--rr-accent-text);font-size:var(--rr-text-sm);}
.single .session-thumb{--ratio:var(--image-ratio,1.6);width:min(260px,calc(280px * var(--ratio)));max-width:100%;}
button.session-thumb:hover::after,button.session-thumb:focus-visible::after{content:'';position:absolute;inset:0;border:2px solid var(--rr-accent-text);border-radius:inherit;pointer-events:none;}
.session-thumb img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;cursor:zoom-in;}
.session-preview{background:var(--rr-surface);color:var(--rr-text);border-radius:var(--rr-radius-s);overflow:hidden;}
.session-image-tools{display:flex;justify-content:flex-end;align-items:center;}
.session-image-navigation{display:flex;align-items:center;margin-inline-end:auto;font-variant-numeric:tabular-nums;font-size:var(--rr-text-sm);}
.session-original{max-width:94vw;max-height:calc(90dvh - 48px);overflow:auto;}
.session-original button,.session-original img{display:block;cursor:zoom-in;margin:auto;}
.session-original img{max-width:94vw;max-height:calc(90dvh - 48px);object-fit:contain;}
.session-original .zoom img{max-height:none;max-width:none;cursor:zoom-out;}
</style>

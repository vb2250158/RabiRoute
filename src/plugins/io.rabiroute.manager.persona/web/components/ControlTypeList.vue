<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref } from 'vue';

type OperationType = { label: string; title: string; icon: string };
const props = defineProps<{ items: OperationType[] }>();
const line = ref<HTMLElement>();
const width = ref(0);
const fit = computed(() => {
  // Reserve room for the overflow count. Labels use short names and fit as complete units.
  const widths = props.items.map(item => 27 + Array.from(item.label).reduce((total, character) => total + (/\p{ASCII}/u.test(character) ? 7 : 13), 0));
  if (widths.reduce((total, value) => total + value, 0) <= width.value) return widths.length;
  let remaining = Math.max(0, width.value - 28);
  return widths.findIndex(value => (remaining -= value) < 0);
});
const visible = computed(() => props.items.slice(0, Math.max(0, fit.value)));
const hidden = computed(() => props.items.slice(visible.value.length));
let observer: ResizeObserver | undefined;
onMounted(() => {
  if (!line.value) return;
  observer = new ResizeObserver(entries => { width.value = entries[0].contentRect.width; });
  observer.observe(line.value);
});
onScopeDispose(() => observer?.disconnect());
</script>

<template>
  <div ref="line" class="control-type-line" :aria-label="items.map(item => item.title).join(' · ')">
    <span v-for="item in visible" :key="item.title" class="control-type" :title="item.title" tabindex="0">
      <v-icon :icon="item.icon" size="15" aria-hidden="true" />{{ item.label }}
    </span>
    <span v-if="hidden.length" class="control-type" :title="hidden.map(item => item.title).join(' · ')" tabindex="0">+{{ hidden.length }}</span>
  </div>
</template>

<style scoped>
.control-type-line { display: flex; gap: 8px; min-width: 0; overflow: hidden; color: var(--rr-text-muted, var(--rr-text)); font-size: 12px; }
.control-type { display: inline-flex; align-items: center; flex: none; gap: 4px; white-space: nowrap; }
</style>

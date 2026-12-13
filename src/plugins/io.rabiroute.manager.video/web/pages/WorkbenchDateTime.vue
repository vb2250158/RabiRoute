<script setup lang="ts">
import { computed } from 'vue';
import { splitDateTime } from '../../workbenchGraph.mjs';

const props = defineProps<{ value: string; name: string; utcOffset?: string }>();
const emit = defineEmits<{ change: [value: string] }>();
const parts = computed(() => splitDateTime(props.value));
const offset = computed(() => parts.value?.offset ?? props.utcOffset ?? 'Z');
const zone = computed(() => offset.value === 'Z' ? 'UTC' : `UTC${offset.value}`);
// A partial keyboard edit is not a request to clear the saved value.
function edit(event: Event) {
  const input = event.target as HTMLInputElement;
  if (!input.validity.valid) return;
  const local = input.value.length === 16 ? `${input.value}:00` : input.value;
  if (local === (parts.value?.local ?? '')) return;
  if (!local) emit('change', '');
  else if (splitDateTime(local + offset.value)) emit('change', local + offset.value);
}
function restoreIncomplete(event: Event) {
  const input = event.target as HTMLInputElement;
  if (!input.validity.valid) input.value = parts.value?.local ?? '';
}
</script>

<template>
  <span class="date-time-field">
    <input type="datetime-local" step="1" min="0001-01-01T00:00:00" max="9999-12-31T23:59:59"
      :aria-label="`${name} 参数值`" :title="`${name} · ${zone}`" :value="parts?.local ?? ''"
      @input="edit" @blur="restoreIncomplete" />
    <span class="zone" dir="ltr">{{ zone }}</span>
  </span>
</template>

<style scoped>
.date-time-field { display:flex; align-items:center; flex-wrap:wrap; gap:4px 8px; min-width:0; font-size:12px; }
.date-time-field input { flex:1 1 208px; min-width:0; max-width:100%; padding:5px 7px; font:inherit; font-variant-numeric:tabular-nums; color:var(--rr-text); background:var(--rr-surface); border:1px solid var(--rr-border); border-radius:var(--rr-radius-s); }
.date-time-field input:focus-visible { outline:1px solid var(--rr-accent); outline-offset:1px; }
.zone { color:var(--rr-muted); white-space:nowrap; font-variant-numeric:tabular-nums; }
</style>

<script setup lang="ts">
import { computed } from "vue";

const props = withDefaults(defineProps<{
  label: string;
  modelValue: string | number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  hint?: string;
  decimals?: number;
  disabled?: boolean;
}>(), {
  suffix: "",
  hint: "",
  decimals: 0,
  disabled: false
});

const emit = defineEmits<{
  "update:modelValue": [value: number];
}>();

const numericValue = computed(() => {
  const value = Number(props.modelValue);
  return Number.isFinite(value) ? Math.min(props.max, Math.max(props.min, value)) : props.min;
});

function update(value: unknown): void {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return;
  const clamped = Math.min(props.max, Math.max(props.min, parsed));
  emit("update:modelValue", Number(clamped.toFixed(Math.max(0, props.decimals))));
}
</script>

<template>
  <div class="speech-parameter-slider">
    <div class="speech-parameter-copy">
      <strong>{{ label }} <slot name="label-end" /></strong>
      <span v-if="hint">{{ hint }}</span>
    </div>
    <v-slider
      class="speech-parameter-track"
      color="accent"
      track-color="primary"
      :model-value="numericValue"
      :min="min"
      :max="max"
      :step="step"
      :disabled="disabled"
      :aria-label="label"
      thumb-label
      hide-details
      @update:model-value="update"
    />
    <v-text-field
      class="speech-parameter-input"
      density="compact"
      variant="outlined"
      type="number"
      :model-value="numericValue"
      :min="min"
      :max="max"
      :step="step"
      :disabled="disabled"
      :suffix="suffix"
      :aria-label="`${label}精确值`"
      hide-details
      @update:model-value="update"
    />
  </div>
</template>

<style scoped>
.speech-parameter-slider {
  display: grid;
  grid-template-columns: minmax(130px, .7fr) minmax(190px, 1.5fr) 118px;
  gap: 14px;
  align-items: center;
  min-height: 58px;
  padding: 8px 12px;
  border: 1px solid var(--rr-border);
  border-radius: var(--rr-radius-l);
  background: var(--rr-subtle);
}
.speech-parameter-copy { display: grid; gap: 2px; }
.speech-parameter-copy strong { color: var(--rr-text); font-size: 12px; }
.speech-parameter-copy span { color: var(--rr-muted-faint); font-size: 10px; line-height: 1.35; }
.speech-parameter-track { min-width: 0; }
.speech-parameter-input { min-width: 0; }
@media (max-width: 880px) {
  .speech-parameter-slider { grid-template-columns: 1fr 108px; }
  .speech-parameter-copy { grid-column: 1 / -1; }
}
</style>

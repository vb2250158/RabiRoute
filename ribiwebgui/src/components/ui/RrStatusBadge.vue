<script setup lang="ts">
import { computed } from "vue";

export type RrStatusTone = "success" | "warning" | "error" | "info" | "running" | "neutral";

const props = withDefaults(defineProps<{
  label: string;
  tone?: RrStatusTone;
  size?: "small" | "default";
  dot?: boolean;
  pulse?: boolean;
  icon?: boolean | string;
}>(), { tone: "neutral", size: "default", dot: true, pulse: false, icon: undefined });

const toneIcons: Partial<Record<RrStatusTone, string>> = {
  success: "mdi-check-circle-outline",
  warning: "mdi-alert-outline",
  error: "mdi-alert-circle-outline",
  info: "mdi-information-outline"
};

const iconName = computed(() => {
  if (typeof props.icon === "string") return props.icon;
  if (props.icon === false) return "";
  return toneIcons[props.tone] ?? "";
});
</script>

<template>
  <span class="rr-badge" :class="[`rr-badge--${tone}`, `rr-badge--${size}`, { 'rr-badge--pulse': pulse }]">
    <v-icon v-if="iconName" :icon="iconName" class="rr-badge__icon" aria-hidden="true" />
    <span v-else-if="dot" class="rr-badge__dot" aria-hidden="true" />
    <span class="rr-badge__label">{{ label }}</span>
  </span>
</template>

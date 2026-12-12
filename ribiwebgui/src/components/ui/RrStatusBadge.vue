<script setup lang="ts">
export type RrStatusTone = "success" | "warning" | "error" | "info" | "running" | "neutral";

withDefaults(defineProps<{
  label: string;
  tone?: RrStatusTone;
  size?: "small" | "default";
  dot?: boolean;
  pulse?: boolean;
}>(), { tone: "neutral", size: "default", dot: true, pulse: false });
</script>

<template>
  <span class="rr-badge" :class="[`rr-badge--${tone}`, `rr-badge--${size}`, { 'rr-badge--pulse': pulse }]">
    <span v-if="dot" class="rr-badge__dot" aria-hidden="true" />
    <span class="rr-badge__label">{{ label }}</span>
  </span>
</template>

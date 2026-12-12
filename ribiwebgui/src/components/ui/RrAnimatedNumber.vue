<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";

const props = withDefaults(defineProps<{
  value: number;
  duration?: number;
  decimals?: number;
}>(), { duration: 300, decimals: 0 });

const reducedMotion = typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
const shown = ref(props.value);
let frame = 0;

function animate(from: number, to: number): void {
  cancelAnimationFrame(frame);
  if (reducedMotion || from === to) { shown.value = to; return; }
  const start = performance.now();
  const step = (now: number): void => {
    const progress = Math.min(1, (now - start) / props.duration);
    shown.value = from + (to - from) * (1 - Math.pow(1 - progress, 3));
    if (progress < 1) frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
}

watch(() => props.value, (next, previous) => animate(typeof previous === "number" ? previous : next, next));
onBeforeUnmount(() => cancelAnimationFrame(frame));

const text = computed(() => shown.value.toFixed(props.decimals));
</script>

<template>
  <span class="rr-number">{{ text }}</span>
</template>

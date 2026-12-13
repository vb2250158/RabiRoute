<script setup lang="ts">
import { computed } from "vue";
import { rrIllustrations, type RrIllustrationKind } from "./illustrations";

const props = withDefaults(defineProps<{ kind: RrIllustrationKind; size?: "default" | "compact" }>(), { size: "default" });
const shape = computed(() => rrIllustrations[props.kind]);
</script>

<template>
  <svg class="rr-illustration" :class="'rr-illustration--' + size" viewBox="0 0 96 72" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <path v-for="(d, index) in shape.main" :key="'m' + index" :d="d" pathLength="1" :style="{ animationDelay: index * 90 + 'ms' }" />
    <g class="rr-illustration__accent">
      <path v-for="(d, index) in shape.accent" :key="'a' + index" :d="d" pathLength="1" :style="{ animationDelay: 260 + index * 90 + 'ms' }" />
      <circle v-for="(dot, index) in shape.dots || []" :key="'d' + index" :cx="dot[0]" :cy="dot[1]" :r="dot[2]" fill="currentColor" stroke="none" />
    </g>
  </svg>
</template>

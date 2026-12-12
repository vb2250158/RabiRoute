<script setup lang="ts">
import { computed } from "vue";

const props = withDefaults(defineProps<{
  variant?: "page" | "cards" | "list" | "text";
  lines?: number;
}>(), { variant: "list", lines: 3 });

const count = computed(() => Math.max(1, props.lines));
</script>

<template>
  <div class="rr-skeleton" :class="`rr-skeleton--${variant}`" aria-hidden="true">
    <template v-if="variant === 'page'">
      <div class="rr-skeleton__block rr-skeleton__block--title" />
      <div class="rr-skeleton__row">
        <div class="rr-skeleton__block rr-skeleton__block--tall" />
        <div class="rr-skeleton__block rr-skeleton__block--tall" />
      </div>
      <div class="rr-skeleton__block rr-skeleton__block--short" />
    </template>
    <template v-else-if="variant === 'cards'">
      <div v-for="index in count" :key="index" class="rr-skeleton__block rr-skeleton__block--card" />
    </template>
    <template v-else-if="variant === 'text'">
      <div
        v-for="index in count"
        :key="index"
        class="rr-skeleton__block rr-skeleton__block--line"
        :class="{ 'rr-skeleton__block--last': index === count }"
      />
    </template>
    <template v-else>
      <div v-for="index in count" :key="index" class="rr-skeleton__block rr-skeleton__block--row" />
    </template>
  </div>
</template>

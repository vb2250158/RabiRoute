<script lang="ts">
// Resolve bundled artwork once for every picker, tab and connector card.
const files = import.meta.glob<string>("./brands/*.{svg,png}", { eager: true, query: "?inline", import: "default" });
import { messageBrandKey } from "./messageBrandKey";
const sources = new Map<string, string>();
for (const [path, url] of Object.entries(files)) {
  const key = path.slice(path.lastIndexOf("/") + 1, path.lastIndexOf("."));
  if (path.endsWith(".png") || !sources.has(key)) sources.set(key, url);
}
</script>

<script setup lang="ts">
import { computed } from "vue";

const props = withDefaults(defineProps<{ endpoint: string; fallback: string; size?: number }>(), { size: 34 });

const artwork = computed(() => sources.get(messageBrandKey(props.endpoint)));
</script>

<template>
  <v-avatar :size="size" :rounded="artwork ? 0 : 'lg'" :color="artwork ? 'transparent' : 'surface-variant'" aria-hidden="true">
    <img v-if="artwork" :data-endpoint-brand="endpoint" :src="artwork" alt="" />
    <v-icon v-else :icon="fallback" :size="Math.round(size * 0.6)" />
  </v-avatar>
</template>

<style scoped>
img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
</style>

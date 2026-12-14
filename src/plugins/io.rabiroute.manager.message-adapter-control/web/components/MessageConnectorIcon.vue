<script setup lang="ts">
import { computed } from "vue";

/** Reuse the shared official endpoint artwork alongside the connector cards. */
const props = withDefaults(defineProps<{ endpoint: string; fallback: string; size?: number }>(), { size: 34 });

const brandUrls = import.meta.glob<string>("../../../../../ribiwebgui/src/messageEndpoints/brands/*.svg", {
  eager: true, query: "?url", import: "default"
});

const sources = computed<Record<string, string>>(() => {
  const map: Record<string, string> = {};
  for (const [path, url] of Object.entries(brandUrls)) {
    const name = path.split("/").pop()?.replace(/\.svg$/, "");
    if (name) map[name] = url;
  }
  return map;
});

const artwork = computed(() => sources.value[props.endpoint]);
</script>

<template>
  <v-avatar :size="size" rounded="lg" :color="artwork ? 'transparent' : 'surface-variant'" aria-hidden="true">
    <img v-if="artwork" :src="artwork" alt="" width="100" height="100" />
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

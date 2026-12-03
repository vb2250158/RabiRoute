<script setup lang="ts">
defineProps<{ text: string }>();
</script>

<template>
  <v-tooltip location="top" :max-width="320" open-on-hover open-on-focus open-on-click>
    <template #activator="{ props }">
      <v-btn v-bind="props" icon="mdi-help-circle-outline" variant="text" size="x-small"
        density="comfortable" type="button" :aria-label="text" @click.stop @mousedown.stop.prevent />
    </template>
    {{ text }}
  </v-tooltip>
</template>

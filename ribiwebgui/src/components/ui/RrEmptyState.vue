<script setup lang="ts">
withDefaults(defineProps<{
  title: string;
  description?: string;
  icon?: string;
  compact?: boolean;
}>(), { description: "", icon: "mdi-inbox-outline", compact: false });
</script>

<template>
  <div class="rr-empty" :class="{ 'rr-empty--compact': compact }" role="status">
    <v-icon v-if="icon" :icon="icon" class="rr-empty__icon" aria-hidden="true" />
    <p class="rr-empty__title">{{ title }}</p>
    <p v-if="description || $slots.description" class="rr-empty__description">
      <slot name="description">{{ description }}</slot>
    </p>
    <div v-if="$slots.actions" class="rr-empty__actions">
      <slot name="actions" />
    </div>
  </div>
</template>

<script setup lang="ts">
defineProps<{
  title: string;
  description?: string;
}>();
</script>

<template>
  <section class="rr-danger">
    <div class="rr-danger__copy">
      <h3 class="rr-danger__title">{{ title }}</h3>
      <p v-if="description || $slots.description" class="rr-danger__description">
        <slot name="description">{{ description }}</slot>
      </p>
    </div>
    <div class="rr-danger__actions">
      <slot />
    </div>
  </section>
</template>

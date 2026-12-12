<script setup lang="ts">
defineProps<{ name: string; status?: string }>();
</script>

<template>
  <span class="role-device-tag" :title="[name, status].filter(Boolean).join(' · ')" data-no-i18n>{{ name }}</span>
</template>

<style scoped>
.role-device-tag {
  flex: 0 0 auto;
  min-width: 0;
  max-width: 55%;
  padding: 0 6px;
  border: 1px solid var(--rr-border-faint);
  border-radius: var(--rr-radius-m);
  background: var(--rr-subtle);
  color: var(--rr-muted-soft);
  font-size: 11px;
  font-weight: 500;
  line-height: 16px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>

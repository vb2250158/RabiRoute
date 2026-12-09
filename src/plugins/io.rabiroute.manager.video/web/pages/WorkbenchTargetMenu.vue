<script setup lang="ts">
defineProps<{ label: string; title?: string; searchLabel: string }>();
const open = defineModel<boolean>("open", { required: true });
const search = defineModel<string>("search", { required: true });
</script>

<template>
  <v-menu v-model="open" :close-on-content-click="false" location="bottom start">
    <template #activator="{ props: menu }">
      <button v-bind="menu" type="button" class="settings-trigger workbench-target-trigger" :aria-label="label" :title="title">
        <span class="workbench-target-selection"><slot name="selection" /></span>
        <v-icon icon="mdi-chevron-down" size="14" />
      </button>
    </template>
    <v-card class="workbench-target-menu" role="dialog" :aria-label="label">
      <v-text-field v-model="search" :aria-label="searchLabel" :placeholder="searchLabel"
        prepend-inner-icon="mdi-magnify" variant="outlined" density="compact" hide-details autofocus />
      <div class="workbench-target-columns">
        <v-list density="compact" class="workbench-target-list"><slot name="sources" /></v-list>
        <v-list density="compact" class="workbench-target-list"><slot name="choices" /></v-list>
      </div>
      <slot name="footer" />
    </v-card>
  </v-menu>
</template>

<style scoped>
.workbench-target-trigger { min-width: 0; max-width: 100%; }
.workbench-target-trigger > .v-icon { margin-inline-start: auto; }
.workbench-target-selection { display: grid; min-width: 0; text-align: start; }
.workbench-target-selection :slotted(*) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.workbench-target-menu { width: min(550px, calc(100vw - 24px)); padding: 8px; }
.workbench-target-columns { display: grid; grid-template-columns: minmax(0, 42fr) minmax(0, 58fr); gap: 8px; }
.workbench-target-list { min-width: 0; max-height: min(320px, 42vh); overflow-y: auto; }
.workbench-target-list + .workbench-target-list { border-inline-start: 1px solid var(--rr-border); }
@media (max-width: 480px) {
  .workbench-target-columns { grid-template-columns: 1fr; gap: 0; }
  .workbench-target-list { max-height: 24vh; }
  .workbench-target-list + .workbench-target-list { border-inline-start: 0; border-block-start: 1px solid var(--rr-border); }
}
</style>

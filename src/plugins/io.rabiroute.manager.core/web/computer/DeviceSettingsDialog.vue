<script setup lang="ts">
import { useId } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";

defineProps<{ open: boolean; name: string; icon: string; eager?: boolean }>();
const emit = defineEmits<{ "update:open": [open: boolean] }>();
const { t } = useI18n();
const titleId = useId();
</script>

<template>
  <v-dialog :model-value="open" :aria-labelledby="titleId" :aria-hidden="!open || undefined" :eager="eager" max-width="1120" scrollable
    @update:model-value="emit('update:open', $event)">
    <template #activator="{ props }">
      <v-btn v-bind="props" class="device-settings-trigger" icon="mdi-cog-outline" size="small" variant="text"
        :aria-label="`${t('设置')} · ${name}`" :title="t('设置')" />
    </template>
    <v-card class="device-settings-dialog">
      <header class="device-settings-heading">
        <span class="device-settings-icon"><v-icon :icon="icon" size="26" /></span>
        <div class="device-settings-title">
          <p>{{ t('设置') }}</p>
          <h2 :id="titleId">{{ name }}</h2>
        </div>
        <v-btn icon="mdi-close" variant="text" :aria-label="t('关闭')" @click="emit('update:open', false)" />
      </header>
      <v-card-text class="device-settings-body">
        <slot />
      </v-card-text>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.device-settings-trigger.v-btn { position: absolute; inset-block-start: 12px; inset-inline-end: 12px; }
.device-settings-dialog.v-card {
  background: var(--rr-surface);
  border: 1px solid var(--rr-border);
  border-radius: var(--rr-radius-l);
  min-height: min(520px, 80dvh);
}
.device-settings-heading {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 16px;
  padding: 24px clamp(16px, 4vw, 32px);
  border-bottom: 1px solid var(--rr-border-soft);
  background: var(--rr-subtle);
}
.device-settings-icon {
  display: grid;
  place-items: center;
  width: 48px;
  height: 48px;
  border-radius: var(--rr-radius-m);
  background: rgba(var(--v-theme-primary), .12);
  color: var(--rr-accent-strong);
}
.device-settings-title p { color: var(--rr-muted); font-size: .875rem; margin: 0 0 3px; }
.device-settings-title h2 { color: var(--rr-heading); font-size: clamp(1.2rem, 3vw, 1.7rem); line-height: 1.25; margin: 0; overflow-wrap: anywhere; }
.device-settings-body.v-card-text { padding: clamp(16px, 4vw, 32px); }
@media (max-width: 480px) {
  .device-settings-heading { gap: 10px; padding-block: 16px; }
  .device-settings-icon { width: 38px; height: 38px; }
}
</style>

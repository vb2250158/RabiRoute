<script setup lang="ts">
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import RabiPhoneScreenControl from "./RabiPhoneScreenControl.vue";
import type { PhoneDevice } from "./phoneDevice";

defineProps<{ phone: PhoneDevice }>();
const emit = defineEmits<{ close: [] }>();
const { t } = useI18n();
</script>

<template>
  <v-dialog :model-value="true" :aria-label="t('远程控制')" scrollable max-width="840"
    @update:model-value="open => { if (!open) emit('close') }">
    <v-card class="phone-remote-control">
      <v-card-title class="phone-remote-header">
        <div class="phone-remote-title">
          <strong data-no-i18n>{{ phone.displayName }}</strong>
          <span>{{ t('远程控制') }}</span>
        </div>
        <v-btn size="small" variant="text" icon="mdi-close" :aria-label="t('关闭')" @click="emit('close')" />
      </v-card-title>
      <v-divider />
      <v-card-text class="phone-remote-content">
        <RabiPhoneScreenControl v-if="phone.online && phone.capabilities.includes('phone-screen-v1')" :phone="phone" remote />
        <p v-else role="status">{{ t('手机当前离线。') }}</p>
      </v-card-text>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.phone-remote-header { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.phone-remote-title { display: grid; gap: 2px; min-width: 0; }
.phone-remote-title strong { color: var(--rr-heading); overflow-wrap: anywhere; white-space: normal; font-size: 1rem; }
.phone-remote-title span, .phone-remote-content p { color: var(--rr-muted); font-size: .85rem; }
.phone-remote-content { min-width: 0; }
</style>

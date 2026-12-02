<script setup lang="ts">
import { translateText } from "../../../../../ribiwebgui/src/i18n/index";
import type { ConnectorTileStatus } from "../messageEndpointConnection";

defineProps<{ status: ConnectorTileStatus; name: string; disabled?: boolean }>();
defineEmits<{ reconnect: [] }>();
</script>

<template>
  <span v-if="status === 'initializing'" class="d-inline-flex align-center ga-2 text-medium-emphasis text-caption" role="status">
    <v-progress-circular size="14" width="2" color="secondary" indeterminate aria-hidden="true" />
    {{ translateText("初始化中") }}
  </span>
  <div v-else-if="status === 'failed'" class="d-flex flex-column align-end">
    <span class="text-error text-caption" role="status">{{ translateText("连接失败") }}</span>
    <v-btn size="x-small" variant="tonal" color="secondary" :disabled="disabled"
      :aria-label="translateText('重新连接') + ' · ' + name" @click="$emit('reconnect')">
      {{ translateText("重新连接") }}
    </v-btn>
  </div>
  <slot v-else />
</template>

<script setup lang="ts">
import { computed } from "vue";
import { translateText } from "../../../../../ribiwebgui/src/i18n/index";
import type { ConnectorTileStatus } from "../messageEndpointConnection";

const props = defineProps<{ status: ConnectorTileStatus; previewStatus?: ConnectorTileStatus; name: string; disabled?: boolean; offlineLabel?: string }>();
defineEmits<{ reconnect: [] }>();
const showingPreview = computed(() => (props.status === "loading" || props.status === "unchecked") && props.previewStatus !== undefined);
const shown = computed(() => showingPreview.value ? props.previewStatus ?? props.status : props.status);

const statusLabel = {
  loading: "正在读取状态",
  unchecked: "暂无状态",
  connecting: "正在连接",
  starting: "正在启动",
  stopping: "正在停止",
  recovering: "正在恢复连接",
  waiting: "等待服务连接",
  setup: "待配置",
  login: "需要登录",
  offline: "暂不可用",
  failed: "连接失败"
};
</script>

<template>
  <span v-if="shown === 'loading' || shown === 'starting' || shown === 'stopping' || shown === 'connecting' || shown === 'recovering'" class="d-inline-flex align-center ga-2 text-medium-emphasis text-caption" role="status">
    <v-progress-circular size="14" width="2" color="secondary" indeterminate aria-hidden="true" />
    {{ translateText(statusLabel[shown]) }}
  </span>
  <span v-else-if="shown === 'waiting' || shown === 'unchecked'" class="text-medium-emphasis text-caption" role="status">{{ translateText(statusLabel[shown]) }}</span>
  <div v-else-if="shown !== 'switch'" class="d-flex flex-column align-end">
    <span class="text-caption" :class="shown === 'failed' ? 'text-error' : 'text-medium-emphasis'" role="status">
      {{ translateText(shown === 'offline' && offlineLabel ? offlineLabel : statusLabel[shown]) }}
    </span>
    <v-btn v-if="!showingPreview" size="x-small" variant="tonal" color="secondary" :disabled="disabled"
      :aria-label="translateText(shown === 'setup' ? '连接' : '重新连接') + ' · ' + name" @click="$emit('reconnect')">
      {{ translateText(shown === "setup" ? "连接" : "重新连接") }}
    </v-btn>
  </div>
  <slot v-else />
</template>

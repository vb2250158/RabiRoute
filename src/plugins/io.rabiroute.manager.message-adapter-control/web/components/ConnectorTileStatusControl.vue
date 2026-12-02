<script setup lang="ts">
import { translateText } from "../../../../../ribiwebgui/src/i18n/index";
import type { ConnectorTileStatus } from "../messageEndpointConnection";

defineProps<{ status: ConnectorTileStatus; name: string; disabled?: boolean; offlineLabel?: string }>();
defineEmits<{ reconnect: [] }>();

const statusLabel = {
  loading: "正在读取状态",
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
  <span v-if="status === 'loading' || status === 'starting' || status === 'stopping' || status === 'connecting' || status === 'recovering'" class="d-inline-flex align-center ga-2 text-medium-emphasis text-caption" role="status">
    <v-progress-circular size="14" width="2" color="secondary" indeterminate aria-hidden="true" />
    {{ translateText(statusLabel[status]) }}
  </span>
  <span v-else-if="status === 'waiting'" class="text-medium-emphasis text-caption" role="status">{{ translateText(statusLabel[status]) }}</span>
  <div v-else-if="status !== 'switch'" class="d-flex flex-column align-end">
    <span class="text-caption" :class="status === 'failed' ? 'text-error' : 'text-medium-emphasis'" role="status">
      {{ translateText(status === 'offline' && offlineLabel ? offlineLabel : statusLabel[status]) }}
    </span>
    <v-btn size="x-small" variant="tonal" color="secondary" :disabled="disabled"
      :aria-label="translateText(status === 'setup' ? '连接' : '重新连接') + ' · ' + name" @click="$emit('reconnect')">
      {{ translateText(status === "setup" ? "连接" : "重新连接") }}
    </v-btn>
  </div>
  <slot v-else />
</template>

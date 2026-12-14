<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "../../../../ribiwebgui/src/i18n/index";
import { useGatewayStore } from "../../../../ribiwebgui/src/stores/gatewayStore";
import MessageEndpointDependencyPanel from "../../../../ribiwebgui/src/messageEndpoints/MessageEndpointDependencyPanel.vue";
import type { MessageEndpointCardContext } from "../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext";

defineProps<{ context?: MessageEndpointCardContext }>();
const { t } = useI18n();
const store = useGatewayStore();
type Fields = { bilibiliLiveAppId?: string; bilibiliLiveCredentialRef?: string };
const fields = computed(() => store.selectedGateway as Fields | undefined);
const runtime = computed(() => store.selectedRuntime);
const state = computed(() => runtime.value.gatewayStatus?.messageAdapters?.bilibili);
const current = computed(() => runtime.value.running && runtime.value.pid === runtime.value.gatewayStatus?.pid);
</script>

<template>
  <div v-if="fields">
    <div class="catalog-param-grid">
      <v-text-field v-model="fields.bilibiliLiveAppId" :label="t('直播项目 ID')" density="compact"
        @update:model-value="store.touch()" />
      <v-text-field v-model="fields.bilibiliLiveCredentialRef" :label="t('本机凭据引用')" placeholder="MY_ROOM"
        density="compact" @update:model-value="store.touch()" />
    </div>
    <p class="text-body-2 mb-2">{{ t('填写直播开放平台的项目 ID。本机凭据应包含开发密钥和主播身份码。') }}</p>
    <v-btn href="https://play-live.bilibili.com/" target="_blank" rel="noopener noreferrer" variant="text" size="small">
      {{ t('获取主播身份码') }}
    </v-btn>
    <div v-if="current && state?.authenticated && state.roomId" class="status-row">
      <span>{{ t('直播间') }}</span><code>{{ String(state.roomId) }}</code>
    </div>
    <p v-if="current && state?.message" class="text-body-2 mb-2">{{ state.message }}</p>
    <MessageEndpointDependencyPanel :scan="context?.scan" :loading="context?.scanLoading"
      :error="context?.scanError" @refresh="context?.refreshScan?.()" />
  </div>
</template>

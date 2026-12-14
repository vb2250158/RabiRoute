<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import type { MessageEndpointCardContext } from "../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext";
import MessageEndpointDependencyPanel from "../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointDependencyPanel.vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { publishedHttpCallbackUrl } from "../../../../../ribiwebgui/src/webhookRuntimeEndpoint";

const props = defineProps<{ context?: MessageEndpointCardContext }>();
const { t } = useI18n();
const store = useGatewayStore();
const gateway = computed(() => store.selectedGateway);
const settings = computed(() => (gateway.value ?? {}) as Partial<{
  xiaohongshuMiniappAppId: string;
  xiaohongshuMiniappWebhookPort: number;
  xiaohongshuMiniappWebhookPath: string;
}>);
const state = computed(() => store.selectedRuntime.gatewayStatus?.messageAdapters?.["xiaohongshu-miniapp"] as
  { authenticated?: boolean; callbackPath?: string; lastError?: string } | undefined);
const callback = computed(() => state.value?.callbackPath
  ? publishedHttpCallbackUrl(store.selectedRuntime, "xiaohongshu-miniapp", state.value.callbackPath)
  : "");
</script>

<template>
  <div v-if="gateway">
    <div class="catalog-param-grid">
      <v-text-field v-model="settings.xiaohongshuMiniappAppId" label="AppID" density="compact"
        hide-details @update:model-value="store.touch()" />
      <v-text-field v-model.number="settings.xiaohongshuMiniappWebhookPort" :label="t('回调端口')" type="number"
        density="compact" min="0" max="65535" hide-details @update:model-value="store.touch()" />
      <v-text-field v-model="settings.xiaohongshuMiniappWebhookPath" :label="t('回调路径')" density="compact"
        hide-details placeholder="/xiaohongshu-miniapp" @update:model-value="store.touch()" />
    </div>
    <div class="status-row">
      <span>{{ t("小红书回调验证") }}</span><b>{{ t(state?.authenticated ? "已验证" : "待验证") }}</b>
    </div>
    <div v-if="callback" class="status-row"><span>{{ t("回调地址") }}</span><b>{{ callback }}</b></div>
    <p v-if="state?.lastError" class="text-error text-body-2">{{ t(state.lastError) }}</p>
    <p class="text-body-2">{{ t("在主机配置小程序凭据，再在小红书开放平台设置 HTTPS 回调。") }}</p>
    <v-btn href="https://miniapp.xiaohongshu.com/" target="_blank" rel="noopener noreferrer" variant="text"
      append-icon="mdi-open-in-new">{{ t("打开小红书小程序开放平台") }}</v-btn>
    <MessageEndpointDependencyPanel :scan="props.context?.scan" :loading="props.context?.scanLoading"
      :error="props.context?.scanError" @refresh="props.context?.refreshScan?.()" />
  </div>
</template>

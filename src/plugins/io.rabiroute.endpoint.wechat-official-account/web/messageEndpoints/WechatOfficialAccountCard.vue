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
  wechatOfficialAccountAppId: string;
  wechatOfficialAccountWebhookPort: number;
  wechatOfficialAccountWebhookPath: string;
}>);
const state = computed(() => store.selectedRuntime.gatewayStatus?.messageAdapters?.["wechat-official-account"] as
  { authenticated?: boolean; callbackPath?: string; lastError?: string } | undefined);
const callback = computed(() => state.value?.callbackPath
  ? publishedHttpCallbackUrl(store.selectedRuntime, "wechat-official-account", state.value.callbackPath)
  : "");
</script>

<template>
  <div v-if="gateway">
    <div class="catalog-param-grid">
      <v-text-field v-model="settings.wechatOfficialAccountAppId" label="AppID" density="compact"
        hide-details @update:model-value="store.touch()" />
      <v-text-field v-model.number="settings.wechatOfficialAccountWebhookPort" :label="t('回调端口')" type="number"
        density="compact" min="0" max="65535" hide-details @update:model-value="store.touch()" />
      <v-text-field v-model="settings.wechatOfficialAccountWebhookPath" :label="t('回调路径')" density="compact"
        hide-details placeholder="/wechat-official-account" @update:model-value="store.touch()" />
    </div>
    <div class="status-row">
      <span>{{ t("微信回调验证") }}</span><b>{{ t(state?.authenticated ? "已验证" : "待验证") }}</b>
    </div>
    <div v-if="callback" class="status-row"><span>{{ t("回调地址") }}</span><b>{{ callback }}</b></div>
    <p v-if="state?.lastError" class="text-error text-body-2">{{ t(state.lastError) }}</p>
    <p class="text-body-2">{{ t("在主机配置公众号凭据，再在微信公众平台设置 HTTPS 回调和安全模式。") }}</p>
    <v-btn href="https://mp.weixin.qq.com/" target="_blank" rel="noopener noreferrer" variant="text"
      append-icon="mdi-open-in-new">{{ t("打开微信公众平台") }}</v-btn>
    <MessageEndpointDependencyPanel :scan="props.context?.scan" :loading="props.context?.scanLoading"
      :error="props.context?.scanError" @refresh="props.context?.refreshScan?.()" />
  </div>
</template>

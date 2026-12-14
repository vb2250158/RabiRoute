<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "../../../../ribiwebgui/src/i18n/index";
import { useGatewayStore } from "../../../../ribiwebgui/src/stores/gatewayStore";
import MessageEndpointDependencyPanel from "../../../../ribiwebgui/src/messageEndpoints/MessageEndpointDependencyPanel.vue";
import type { MessageEndpointCardContext } from "../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext";
import { publishedHttpCallbackUrl } from "../../../../ribiwebgui/src/webhookRuntimeEndpoint";

defineProps<{ context?: MessageEndpointCardContext }>();
const { t } = useI18n();
const store = useGatewayStore();
type Fields = { douyinClientKey?: string; douyinOpenId?: string; douyinCredentialRef?: string; douyinWebhookPort?: number };
const fields = computed(() => store.selectedGateway as Fields | undefined);
const runtime = computed(() => store.selectedRuntime);
const state = computed(() => runtime.value.gatewayStatus?.messageAdapters?.douyin);
const callback = computed(() => publishedHttpCallbackUrl(runtime.value, "douyin", "/douyin"));
</script>

<template>
  <div v-if="fields">
    <div class="catalog-param-grid">
      <v-text-field v-model="fields.douyinClientKey" label="Client Key" density="compact" @update:model-value="store.touch()" />
      <v-text-field v-model="fields.douyinOpenId" :label="t('企业号 Open ID')" density="compact" @update:model-value="store.touch()" />
      <v-text-field v-model="fields.douyinCredentialRef" :label="t('本机凭据引用')" :hint="t('使用本机凭据引用，表单只保存引用名。')"
        persistent-hint placeholder="MY_ACCOUNT" density="compact" @update:model-value="store.touch()" />
      <v-text-field v-model.number="fields.douyinWebhookPort" :label="t('回调端口')" type="number" min="0" max="65535"
        placeholder="0" density="compact" @update:model-value="store.touch()" />
    </div>
    <div v-if="callback" class="status-row">
      <span>{{ t('回调地址') }}</span><code>{{ callback }}</code>
    </div>
    <p v-if="callback" class="text-body-2 mb-2">{{ t(state?.authenticated ? '已收到签名私信' : '等待签名私信') }}</p>
    <p class="text-body-2 mb-2">{{ t('公网 HTTPS 回调需转发到下方本机地址，并订阅 receive_msg。') }}</p>
    <MessageEndpointDependencyPanel :scan="context?.scan" :loading="context?.scanLoading"
      :error="context?.scanError" @refresh="context?.refreshScan?.()" />
  </div>
</template>

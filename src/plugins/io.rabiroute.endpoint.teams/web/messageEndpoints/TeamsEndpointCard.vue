<script setup lang="ts">
import { computed } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { applyAdapterDefaults } from "../../../../../ribiwebgui/src/utils/gatewayHelpers";
import MessageEndpointDependencyPanel from "../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointDependencyPanel.vue";
import { publishedHttpCallbackUrl } from "../../../../../ribiwebgui/src/webhookRuntimeEndpoint";

type TeamsRouteFields = {
  teamsAppId?: string;
  teamsAppPassword?: string;
  teamsTenantId?: string;
  teamsWebhookPort?: number | string;
  teamsWebhookPath?: string;
  teamsAllowedServiceUrlPrefixes?: string;
};

const store = useGatewayStore();

const runtime = computed(() => store.selectedRuntime);

const gateway = computed(() => store.selectedGateway);

const fields = computed(() => gateway.value as unknown as TeamsRouteFields | undefined);

const teamsState = computed(() => runtime.value.gatewayStatus?.messageAdapters?.teams || runtime.value.gatewayStatus?.teams || {} as Record<string, any>);

const configured = computed(() => Boolean(fields.value?.teamsAppId?.trim() && fields.value?.teamsAppPassword?.trim()));

const connected = computed(() => teamsState.value.connected === true);

const authenticated = computed(() => teamsState.value.authenticated === true);

const canSend = computed(() => teamsState.value.egressReady === true);

function touch(): void { if (gateway.value) applyAdapterDefaults(gateway.value); store.touch(); }

function webhookPath(): string {
  const path = fields.value?.teamsWebhookPath?.trim();
  return path ? (path.startsWith("/") ? path : `/${path}`) : "/teams";
}

function callbackUrl(): string {
  return publishedHttpCallbackUrl(runtime.value, "teams", webhookPath());
}

/** Unverified local address is shown separately so it is never mistaken for a published lease. */
const localCallbackUrl = computed(() => {
  const port = Number(teamsState.value.callbackPort);
  if (!Number.isSafeInteger(port) || port <= 0) return "";
  return callbackUrl() ? "" : `http://127.0.0.1:${port}${webhookPath()}（本机地址，未经监听租约发布）`;
});

const endpointProps = defineProps<{ context?: import("../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext").MessageEndpointCardContext }>();
const context = computed(() => endpointProps.context);
</script>
<template>
  <div v-if="gateway && fields">
    <div class="catalog-param-grid">
      <v-text-field v-model="fields.teamsAppId" label="App ID（Microsoft App ID）" placeholder="00000000-0000-0000-0000-000000000000"
        density="compact" hide-details @update:model-value="touch" />
      <v-text-field v-model="fields.teamsAppPassword" type="password" label="App Password（客户端密码）"
        density="compact" hide-details @update:model-value="touch" />
      <v-text-field v-model="fields.teamsTenantId" label="Tenant ID（可选，单租户机器人填写）"
        density="compact" hide-details @update:model-value="touch" />
      <v-text-field v-model.number="fields.teamsWebhookPort" type="number" label="回调端口（0 表示使用 Gateway 端口）"
        density="compact" hide-details @update:model-value="touch" />
      <v-text-field v-model="fields.teamsWebhookPath" label="回调路径" placeholder="/teams"
        density="compact" hide-details @update:model-value="touch" />
      <v-text-field v-model="fields.teamsAllowedServiceUrlPrefixes" label="额外 serviceUrl 前缀（逗号分隔，可留空）"
        density="compact" hide-details @update:model-value="touch" />
    </div>
    <div v-if="callbackUrl()" class="status-row"><span>回调地址</span><b>{{ callbackUrl() }}</b></div>
    <div v-else-if="localCallbackUrl" class="status-row"><span>回调地址</span><b>{{ localCallbackUrl }}</b></div>
    <p class="text-body-2 mt-2 mb-1">Azure Bot 的 Messaging endpoint 填上面的回调地址（经反向代理暴露到公网）。</p>
    <div class="status-row"><span>已启用</span><b>{{ configured ? "是" : "否，缺少 App ID / App Password" }}</b></div>
    <div class="status-row"><span>传输已连接</span><b>{{ connected ? "是" : "否" }}</b></div>
    <div class="status-row"><span>已鉴权</span><b>{{ authenticated ? "是" : "否，尚未收到带 Bearer 的活动" }}</b></div>
    <div class="status-row"><span>可外发</span><b>{{ canSend ? "是" : "否，需先收到入站活动以缓存 serviceUrl" }}</b></div>
    <v-alert v-if="teamsState.lastError" type="warning" density="compact" variant="tonal" class="mt-3">{{ teamsState.lastError }}</v-alert>
    <MessageEndpointDependencyPanel :scan="context?.scan" :loading="context?.scanLoading"
      :error="context?.scanError" @refresh="context?.refreshScan?.()" />
  </div>
</template>
<style scoped>
.status-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding: 4px 0;
  font-size: 0.875rem;
}
.status-row b {
  font-weight: 500;
  text-align: right;
  overflow-wrap: anywhere;
}
</style>

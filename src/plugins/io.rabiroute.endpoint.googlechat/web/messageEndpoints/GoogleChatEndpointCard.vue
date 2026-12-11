<script setup lang="ts">
import { computed } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { applyAdapterDefaults } from "../../../../../ribiwebgui/src/utils/gatewayHelpers";
import MessageEndpointDependencyPanel from "../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointDependencyPanel.vue";
import { publishedHttpCallbackUrl } from "../../../../../ribiwebgui/src/webhookRuntimeEndpoint";

const store = useGatewayStore();

const runtime = computed(() => store.selectedRuntime);

const gateway = computed(() => store.selectedGateway);

/** 路由字段由本包 route-config.json 声明，宿主 Route 类型不预先枚举这些键。 */
const settings = computed<Record<string, any>>(() => (gateway.value ?? {}) as unknown as Record<string, any>);

const state = computed<Record<string, any>>(() => runtime.value.gatewayStatus?.messageAdapters?.googlechat || runtime.value.gatewayStatus?.googlechat || {});

const enabled = computed(() => Array.isArray(gateway.value?.messageAdapters)
  ? gateway.value!.messageAdapters!.includes("googlechat")
  : gateway.value?.messageAdapterType === "googlechat");

const configured = computed(() => Boolean(settings.value.googlechatServiceAccountJson));

const callbackVerification = computed(() => settings.value.googlechatVerificationToken
  ? "verification token 已配置，事件体必须匹配"
  : "未配置，事件来源不校验（experimental）");

const webhookPath = computed(() => {
  const saved = String(settings.value.googlechatWebhookPath || "/googlechat").trim();
  return saved.startsWith("/") ? saved : `/${saved}`;
});

const publishedCallback = computed(() => publishedHttpCallbackUrl(runtime.value, "googlechat", webhookPath.value));

const localCallback = computed(() => {
  const port = Number(state.value.callbackPort ?? 0);
  return port > 0 ? `http://127.0.0.1:${port}${webhookPath.value}` : "";
});

function touch(): void { if (gateway.value) applyAdapterDefaults(gateway.value); store.touch(); }

const endpointProps = defineProps<{ context?: import("../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext").MessageEndpointCardContext }>();
const context = computed(() => endpointProps.context);
</script>
<template>
  <div v-if="gateway">
    <div class="catalog-param-grid">
      <v-textarea v-model="settings.googlechatServiceAccountJson" label="服务账号 JSON" density="compact"
        hide-details rows="3" auto-grow placeholder="粘贴 Google Cloud 服务账号的完整 JSON（含 client_email 与 private_key）"
        @update:model-value="touch" />
      <v-text-field v-model="settings.googlechatVerificationToken" type="password" label="Verification Token" density="compact"
        hide-details placeholder="Google Chat 应用配置里的旧式验证口令，可留空" @update:model-value="touch" />
      <v-text-field v-model.number="settings.googlechatWebhookPort" type="number" label="回调端口" density="compact"
        hide-details placeholder="0 表示自动分配，并回退到本路由的监听端口" @update:model-value="touch" />
      <v-text-field v-model="settings.googlechatWebhookPath" label="回调路径" density="compact"
        hide-details placeholder="/googlechat" @update:model-value="touch" />
      <v-text-field v-model="settings.googlechatApiBaseUrl" label="Chat API 地址" density="compact"
        hide-details placeholder="https://chat.googleapis.com/v1" @update:model-value="touch" />
    </div>
    <div class="status-row"><span>已启用</span><b>{{ enabled ? "是" : "否" }}</b></div>
    <div class="status-row"><span>传输已连接</span><b>{{ state.connected ? "是" : "否" }}</b></div>
    <div class="status-row"><span>已鉴权</span><b>{{ state.authenticated ? "是" : "否" }}</b></div>
    <div class="status-row"><span>可外发</span><b>{{ configured ? "是" : "否" }}</b></div>
    <div class="status-row"><span>回调校验</span><b>{{ callbackVerification }}</b></div>
    <div v-if="state.botAccount" class="status-row"><span>机器人账号</span><b>{{ state.botAccount }}</b></div>
    <div v-if="publishedCallback || localCallback" class="status-row">
      <span>回调地址</span><b>{{ publishedCallback || localCallback }}</b>
    </div>
    <p v-if="state.message" class="text-body-2 mt-2 mb-0">{{ state.message }}</p>
    <p v-if="state.lastError" class="text-error text-body-2 mb-0">{{ state.lastError }}</p>
    <p class="text-body-2 mt-2 mb-0">
      本版只确认回调带 <code>Authorization: Bearer</code>，未做 Google 签发 OIDC 的完整验签。未配置 Verification Token 时状态会保持
      <code>signatureVerified: false</code>：请在 Google Cloud 侧用服务账号的 JWT 校验回调来源，或补一个固定的 Verification Token。
    </p>
    <MessageEndpointDependencyPanel :scan="context?.scan" :loading="context?.scanLoading"
      :error="context?.scanError" @refresh="context?.refreshScan?.()" />
  </div>
</template>

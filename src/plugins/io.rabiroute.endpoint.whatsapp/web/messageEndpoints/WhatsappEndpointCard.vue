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

const state = computed<Record<string, any>>(() => runtime.value.gatewayStatus?.messageAdapters?.whatsapp || runtime.value.gatewayStatus?.whatsapp || {});

const enabled = computed(() => Array.isArray(gateway.value?.messageAdapters)
  ? gateway.value!.messageAdapters!.includes("whatsapp")
  : gateway.value?.messageAdapterType === "whatsapp");

const configured = computed(() => Boolean(settings.value.whatsappPhoneNumberId && settings.value.whatsappAccessToken));

const signatureMode = computed(() => settings.value.whatsappAppSecret ? "已配置，回调必须带签名" : "未配置，回调不校验签名");

const webhookPath = computed(() => {
  const saved = String(settings.value.whatsappWebhookPath || "/whatsapp").trim();
  return saved.startsWith("/") ? saved : `/${saved}`;
});

const publishedCallback = computed(() => publishedHttpCallbackUrl(runtime.value, "whatsapp", webhookPath.value));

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
      <v-text-field v-model="settings.whatsappPhoneNumberId" label="Phone Number ID" density="compact"
        hide-details placeholder="Meta 应用里的 WhatsApp 业务号码 ID" @update:model-value="touch" />
      <v-text-field v-model="settings.whatsappAccessToken" type="password" label="Access Token" density="compact"
        hide-details placeholder="永久访问口令" @update:model-value="touch" />
      <v-text-field v-model="settings.whatsappVerifyToken" type="password" label="Webhook Verify Token" density="compact"
        hide-details placeholder="与 Meta 后台填写的验证口令一致" @update:model-value="touch" />
      <v-text-field v-model="settings.whatsappAppSecret" type="password" label="App Secret" density="compact"
        hide-details placeholder="用于校验 X-Hub-Signature-256，可留空" @update:model-value="touch" />
      <v-text-field v-model.number="settings.whatsappWebhookPort" type="number" label="回调端口" density="compact"
        hide-details placeholder="0 表示自动分配，并回退到本路由的监听端口" @update:model-value="touch" />
      <v-text-field v-model="settings.whatsappWebhookPath" label="回调路径" density="compact"
        hide-details placeholder="/whatsapp" @update:model-value="touch" />
      <v-text-field v-model="settings.whatsappGraphBaseUrl" label="Graph API 地址" density="compact"
        hide-details placeholder="https://graph.facebook.com/v21.0" @update:model-value="touch" />
    </div>
    <div class="status-row"><span>已启用</span><b>{{ enabled ? "是" : "否" }}</b></div>
    <div class="status-row"><span>传输已连接</span><b>{{ state.connected ? "是" : "否" }}</b></div>
    <div class="status-row"><span>已鉴权</span><b>{{ state.authenticated ? "是" : "否" }}</b></div>
    <div class="status-row"><span>可外发</span><b>{{ configured ? "是" : "否" }}</b></div>
    <div class="status-row"><span>签名校验</span><b>{{ signatureMode }}</b></div>
    <div v-if="publishedCallback || localCallback" class="status-row">
      <span>回调地址</span><b>{{ publishedCallback || localCallback }}</b>
    </div>
    <p v-if="state.message" class="text-body-2 mt-2 mb-0">{{ state.message }}</p>
    <p v-if="state.lastError" class="text-error text-body-2 mb-0">{{ state.lastError }}</p>
    <p class="text-body-2 mt-2 mb-0">
      在 Meta 应用后台把回调地址指向本机入口（通常经 HTTPS 隧道），订阅 messages 字段后即可收消息。
    </p>
    <MessageEndpointDependencyPanel :scan="context?.scan" :loading="context?.scanLoading"
      :error="context?.scanError" @refresh="context?.refreshScan?.()" />
  </div>
</template>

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

const state = computed<Record<string, any>>(() => runtime.value.gatewayStatus?.messageAdapters?.sms || runtime.value.gatewayStatus?.sms || {});

const enabled = computed(() => Array.isArray(gateway.value?.messageAdapters)
  ? gateway.value!.messageAdapters!.includes("sms")
  : gateway.value?.messageAdapterType === "sms");

const configured = computed(() => Boolean(settings.value.smsAccountSid && settings.value.smsAuthToken && settings.value.smsFrom));

const signatureMode = computed(() => settings.value.smsPublicWebhookUrl
  ? "已配置公网回调地址，回调按 X-Twilio-Signature 校验"
  : "未配置公网回调地址，回调不校验签名");

const webhookPath = computed(() => {
  const saved = String(settings.value.smsWebhookPath || "/sms").trim();
  return saved.startsWith("/") ? saved : `/${saved}`;
});

const publishedCallback = computed(() => publishedHttpCallbackUrl(runtime.value, "sms", webhookPath.value));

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
      <v-text-field v-model="settings.smsAccountSid" label="Account SID" density="compact"
        hide-details placeholder="Twilio 控制台里的 Account SID（AC 开头）" @update:model-value="touch" />
      <v-text-field v-model="settings.smsAuthToken" type="password" label="Auth Token" density="compact"
        hide-details placeholder="同时用于外发鉴权和入站签名校验" @update:model-value="touch" />
      <v-text-field v-model="settings.smsFrom" label="发送号码" density="compact"
        hide-details placeholder="+15550001111（Twilio 号码或已注册的发送方）" @update:model-value="touch" />
      <v-text-field v-model="settings.smsApiBaseUrl" label="API 地址" density="compact"
        hide-details placeholder="https://api.twilio.com" @update:model-value="touch" />
      <v-text-field v-model.number="settings.smsWebhookPort" type="number" label="回调端口" density="compact"
        hide-details placeholder="0 表示自动分配，并回退到本路由的监听端口" @update:model-value="touch" />
      <v-text-field v-model="settings.smsWebhookPath" label="回调路径" density="compact"
        hide-details placeholder="/sms" @update:model-value="touch" />
      <v-text-field v-model="settings.smsPublicWebhookUrl" label="公网回调地址" density="compact"
        hide-details placeholder="https://你的域名/sms（Twilio 实际访问的完整地址，可留空）" @update:model-value="touch" />
    </div>
    <div class="status-row"><span>已启用</span><b>{{ enabled ? "是" : "否" }}</b></div>
    <div class="status-row"><span>传输已连接</span><b>{{ state.connected ? "是" : "否" }}</b></div>
    <div class="status-row"><span>已鉴权</span><b>{{ state.authenticated ? "是" : "否" }}</b></div>
    <div class="status-row"><span>可外发</span><b>{{ configured ? "是" : "否" }}</b></div>
    <div class="status-row"><span>签名校验</span><b>{{ state.signatureVerified ? "最近一条回调已验签" : signatureMode }}</b></div>
    <div v-if="publishedCallback || localCallback" class="status-row">
      <span>回调地址</span><b>{{ publishedCallback || localCallback }}</b>
    </div>
    <p v-if="state.message" class="text-body-2 mt-2 mb-0">{{ state.message }}</p>
    <p v-if="state.lastError" class="text-error text-body-2 mb-0">{{ state.lastError }}</p>
    <p class="text-body-2 mt-2 mb-0">
      在 Twilio 号码的 Messaging 配置里把「A message comes in」指向本机入口（通常经 HTTPS 隧道），
      并把同一地址填写到上面的公网回调地址，入站签名校验才会生效。
    </p>
    <MessageEndpointDependencyPanel :scan="context?.scan" :loading="context?.scanLoading"
      :error="context?.scanError" @refresh="context?.refreshScan?.()" />
  </div>
</template>

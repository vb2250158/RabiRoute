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

const state = computed<Record<string, any>>(() => runtime.value.gatewayStatus?.messageAdapters?.line || runtime.value.gatewayStatus?.line || {});

const enabled = computed(() => Array.isArray(gateway.value?.messageAdapters)
  ? gateway.value!.messageAdapters!.includes("line")
  : gateway.value?.messageAdapterType === "line");

const configured = computed(() => Boolean(settings.value.lineChannelAccessToken && settings.value.lineChannelSecret));

const botIdentity = computed(() => String(settings.value.lineBotUserId || "").trim()
  ? "已填写，可识别自身回声"
  : "未填写，自身回声无法识别");

const webhookPath = computed(() => {
  const saved = String(settings.value.lineWebhookPath || "/line").trim();
  return saved.startsWith("/") ? saved : `/${saved}`;
});

const publishedCallback = computed(() => publishedHttpCallbackUrl(runtime.value, "line", webhookPath.value));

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
      <v-text-field v-model="settings.lineChannelAccessToken" type="password" label="Channel Access Token" density="compact"
        hide-details placeholder="Messaging API 渠道的长期访问令牌，用于外发" @update:model-value="touch" />
      <v-text-field v-model="settings.lineChannelSecret" type="password" label="Channel Secret" density="compact"
        hide-details placeholder="用于校验 X-Line-Signature，必填" @update:model-value="touch" />
      <v-text-field v-model="settings.lineBotUserId" label="机器人 userId" density="compact"
        hide-details placeholder="可选；填写后能识别自身回声，避免回环" @update:model-value="touch" />
      <v-text-field v-model.number="settings.lineWebhookPort" type="number" label="回调端口" density="compact"
        hide-details placeholder="0 表示自动分配，并回退到本路由的监听端口" @update:model-value="touch" />
      <v-text-field v-model="settings.lineWebhookPath" label="回调路径" density="compact"
        hide-details placeholder="/line" @update:model-value="touch" />
      <v-text-field v-model="settings.lineApiBaseUrl" label="API 地址" density="compact"
        hide-details placeholder="https://api.line.me" @update:model-value="touch" />
    </div>
    <div class="status-row"><span>已启用</span><b>{{ enabled ? "是" : "否" }}</b></div>
    <div class="status-row"><span>传输已连接</span><b>{{ state.connected ? "是" : "否" }}</b></div>
    <div class="status-row"><span>已鉴权</span><b>{{ state.authenticated ? "是" : "否" }}</b></div>
    <div class="status-row"><span>可外发</span><b>{{ configured ? "是" : "否" }}</b></div>
    <div class="status-row"><span>自身识别</span><b>{{ botIdentity }}</b></div>
    <div v-if="publishedCallback || localCallback" class="status-row">
      <span>回调地址</span><b>{{ publishedCallback || localCallback }}</b>
    </div>
    <p v-if="state.message" class="text-body-2 mt-2 mb-0">{{ state.message }}</p>
    <p v-if="state.lastError" class="text-error text-body-2 mb-0">{{ state.lastError }}</p>
    <p class="text-body-2 mt-2 mb-0">
      在 LINE 官方账号管理后台把 Webhook URL 指向本机入口（必须 HTTPS，通常经隧道），启用 Webhook 后即可收消息。
    </p>
    <MessageEndpointDependencyPanel :scan="context?.scan" :loading="context?.scanLoading"
      :error="context?.scanError" @refresh="context?.refreshScan?.()" />
  </div>
</template>

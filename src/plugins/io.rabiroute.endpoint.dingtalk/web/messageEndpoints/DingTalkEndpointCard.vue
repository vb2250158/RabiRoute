<script setup lang="ts">
import { computed } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { applyAdapterDefaults } from "../../../../../ribiwebgui/src/utils/gatewayHelpers";
import MessageEndpointDependencyPanel from "../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointDependencyPanel.vue";
import type { MessageEndpointCardContext } from "../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext";

const store = useGatewayStore();

const runtime = computed(() => store.selectedRuntime);

const gateway = computed(() => store.selectedGateway);

const state = computed<Record<string, any>>(() => {
  const status = runtime.value.gatewayStatus as unknown as
    | { messageAdapters?: Record<string, Record<string, any>>; dingtalk?: Record<string, any> }
    | undefined;
  return status?.messageAdapters?.dingtalk || status?.dingtalk || {};
});

/**
 * dingtalkClientId 等端点自有字段还没有进入宿主 GatewayDefinition 类型，
 * 这里按字符串键读写同一份 Route 定义，保存时由宿主原样序列化。
 */
type RouteRecord = Record<string, unknown>;
function route(): RouteRecord {
  return (gateway.value ?? {}) as unknown as RouteRecord;
}
function readField(key: string): string {
  const value = route()[key];
  return typeof value === "string" ? value : "";
}
function writeField(key: string, value: string): void {
  route()[key] = value;
  touch();
}
function field(key: string) {
  return computed({
    get: () => readField(key),
    set: (value: string) => writeField(key, value)
  });
}

const clientId = field("dingtalkClientId");
const clientSecret = field("dingtalkClientSecret");
const robotCode = field("dingtalkRobotCode");
const webhookUrl = field("dingtalkWebhookUrl");
const apiBaseUrl = field("dingtalkApiBaseUrl");

function touch(): void { if (gateway.value) applyAdapterDefaults(gateway.value); store.touch(); }

const endpointProps = defineProps<{ context?: MessageEndpointCardContext }>();
const context = computed(() => endpointProps.context);

const enabled = computed(() => {
  const current = gateway.value;
  if (!current) return false;
  const adapters = Array.isArray(current.messageAdapters) ? current.messageAdapters : [];
  return current.enabled !== false && (adapters.includes("dingtalk") || current.messageAdapterType === "dingtalk");
});

/** Webhook 能直接发消息；机器人接口还要求 robotCode 与接收人 userId。 */
const canSend = computed(() => Boolean(webhookUrl.value.trim())
  || (Boolean(clientId.value.trim()) && Boolean(clientSecret.value.trim()) && Boolean(robotCode.value.trim())));

const statusText = computed(() => {
  const current = state.value;
  return {
    enabled: enabled.value ? "已启用" : "未启用",
    transport: current.connected ? "传输已连接" : "传输未连接",
    auth: current.authenticated ? "已鉴权" : "未鉴权",
    send: canSend.value ? "可外发" : "不可外发"
  };
});
</script>
<template>
  <div v-if="gateway">
    <div class="catalog-param-grid">
      <v-text-field v-model="clientId" label="AppKey" density="compact" hide-details
        placeholder="钉钉应用的 AppKey（dingtalkClientId）" />
      <v-text-field v-model="clientSecret" label="AppSecret" type="password" density="compact" hide-details
        placeholder="钉钉应用的 AppSecret（dingtalkClientSecret）" />
      <v-text-field v-model="robotCode" label="机器人 Code" density="compact" hide-details
        placeholder="机器人接口外发用的 robotCode" />
      <v-text-field v-model="webhookUrl" label="群会话 Webhook" density="compact" hide-details
        placeholder="可选；填写后外发优先走群机器人 Webhook" />
      <v-text-field v-model="apiBaseUrl" label="API 地址" density="compact" hide-details
        placeholder="https://api.dingtalk.com" />
    </div>
    <p class="text-body-2 mt-2 mb-0">API 地址留空时使用 https://api.dingtalk.com。AppKey/AppSecret 用于 Stream 长连接与单聊外发；只填群会话 Webhook 也能外发到群，但收不到消息。</p>
    <div class="mt-3" role="status" aria-live="polite">
      <p class="text-body-2 mb-0">
        {{ statusText.enabled }} · {{ statusText.transport }} · {{ statusText.auth }} · {{ statusText.send }}
      </p>
      <p v-if="state.lastError" class="text-error text-body-2 mb-0">{{ state.lastError }}</p>
      <p v-else-if="state.message" class="text-body-2 mb-0">{{ state.message }}</p>
    </div>
    <MessageEndpointDependencyPanel :scan="context?.scan" :loading="context?.scanLoading"
      :error="context?.scanError" @refresh="context?.refreshScan?.()" />
  </div>
</template>

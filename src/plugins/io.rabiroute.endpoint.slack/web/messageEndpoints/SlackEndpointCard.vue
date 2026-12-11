<script setup lang="ts">
import { computed } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { applyAdapterDefaults } from "../../../../../ribiwebgui/src/utils/gatewayHelpers";
import MessageEndpointDependencyPanel from "../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointDependencyPanel.vue";

const store = useGatewayStore();

const runtime = computed(() => store.selectedRuntime);

const gateway = computed(() => store.selectedGateway);

/** 这三个字段由本端 route-config.json 声明，宿主把它们叠加到路由配置上。 */
type SlackGatewayFields = {
  slackBotToken?: string;
  slackAppToken?: string;
  slackApiBaseUrl?: string;
};

const fields = computed(() => (gateway.value ?? {}) as unknown as SlackGatewayFields);

const slackState = computed(() => (
  runtime.value?.gatewayStatus?.messageAdapters?.slack
  || runtime.value?.gatewayStatus?.slack
  || {}
) as Record<string, any>);

const enabled = computed(() => {
  const route = (gateway.value ?? {}) as unknown as {
    messageAdapters?: readonly string[];
    messageAdapterType?: string;
  };
  if (Array.isArray(route.messageAdapters) && route.messageAdapters.includes("slack")) return true;
  return route.messageAdapterType === "slack";
});

const transportConnected = computed(() => slackState.value.connected === true);

const authenticated = computed(() => slackState.value.authenticated === true);

const canSend = computed(() => enabled.value
  && Boolean(fields.value.slackBotToken?.trim())
  && transportConnected.value
  && authenticated.value);

const statusError = computed(() => slackState.value.status === "error"
  ? String(slackState.value.lastError || slackState.value.message || "")
  : "");

function touch(): void { if (gateway.value) applyAdapterDefaults(gateway.value); store.touch(); }

function setField(name: keyof SlackGatewayFields, value: string | number | null): void {
  fields.value[name] = typeof value === "string" ? value : String(value ?? "");
  touch();
}

const endpointProps = defineProps<{ context?: import("../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext").MessageEndpointCardContext }>();
const context = computed(() => endpointProps.context);
</script>
<template>
  <div v-if="gateway">
    <p class="text-body-2 mb-2">
      Bot Token 用于发消息，App-Level Token（xapp-）用于 Socket Mode 接收事件；两项都需要在 Slack 应用里开启。
    </p>
    <div class="catalog-param-grid">
      <v-text-field :model-value="fields.slackBotToken" label="Bot Token" type="password" density="compact"
        hide-details autocomplete="off" placeholder="xoxb-"
        @update:model-value="value => setField('slackBotToken', value)" />
      <v-text-field :model-value="fields.slackAppToken" label="App-Level Token" type="password" density="compact"
        hide-details autocomplete="off" placeholder="xapp-"
        @update:model-value="value => setField('slackAppToken', value)" />
      <v-text-field :model-value="fields.slackApiBaseUrl" label="API 地址" density="compact" hide-details
        placeholder="可留空使用 https://slack.com/api"
        @update:model-value="value => setField('slackApiBaseUrl', value)" />
    </div>
    <div class="d-flex flex-column ga-1 text-body-2 mt-3">
      <div class="d-flex justify-space-between ga-3">
        <span class="text-medium-emphasis">已启用</span>
        <b>{{ enabled ? "已启用" : "未启用" }}</b>
      </div>
      <div class="d-flex justify-space-between ga-3">
        <span class="text-medium-emphasis">传输已连接</span>
        <b>{{ transportConnected ? "已连接" : "未连接" }}</b>
      </div>
      <div class="d-flex justify-space-between ga-3">
        <span class="text-medium-emphasis">已鉴权</span>
        <b>{{ authenticated ? "已鉴权" : "未鉴权" }}</b>
      </div>
      <div class="d-flex justify-space-between ga-3">
        <span class="text-medium-emphasis">可外发</span>
        <b>{{ canSend ? "可外发" : "不可外发" }}</b>
      </div>
    </div>
    <p v-if="slackState.message" class="text-body-2 mt-2 mb-0">{{ slackState.message }}</p>
    <p v-if="slackState.lastMessageAt" class="text-body-2 mb-0">
      最近消息：{{ slackState.lastMessageAt }}（累计 {{ slackState.messageCount ?? 0 }} 条）
    </p>
    <v-alert v-if="statusError" type="error" variant="tonal" density="compact" class="mt-2">
      {{ statusError }}
    </v-alert>
    <MessageEndpointDependencyPanel :scan="context?.scan" :loading="context?.scanLoading"
      :error="context?.scanError" @refresh="context?.refreshScan?.()" />
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { applyAdapterDefaults } from "../../../../../ribiwebgui/src/utils/gatewayHelpers";
import MessageEndpointDependencyPanel from "../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointDependencyPanel.vue";

const store = useGatewayStore();

const runtime = computed(() => store.selectedRuntime);

const gateway = computed(() => store.selectedGateway);

/** 这四个字段由本端 route-config.json 声明，宿主把它们叠加到路由配置上。 */
type TelegramGatewayFields = {
  telegramBotToken?: string;
  telegramApiBaseUrl?: string;
  telegramPollTimeoutSeconds?: number;
};

const fields = computed(() => (gateway.value ?? {}) as unknown as TelegramGatewayFields);

const telegramState = computed(() => (
  runtime.value?.gatewayStatus?.messageAdapters?.telegram
  || runtime.value?.gatewayStatus?.telegram
  || {}
) as Record<string, any>);

const enabled = computed(() => {
  const route = (gateway.value ?? {}) as unknown as {
    messageAdapters?: readonly string[];
    messageAdapterType?: string;
  };
  if (Array.isArray(route.messageAdapters) && route.messageAdapters.includes("telegram")) return true;
  return route.messageAdapterType === "telegram";
});

const transportConnected = computed(() => telegramState.value.connected === true);

const authenticated = computed(() => telegramState.value.authenticated === true);

const canSend = computed(() => enabled.value
  && Boolean(fields.value.telegramBotToken?.trim())
  && transportConnected.value
  && authenticated.value);

const statusError = computed(() => telegramState.value.status === "error"
  ? String(telegramState.value.lastError || telegramState.value.message || "")
  : "");

function touch(): void { if (gateway.value) applyAdapterDefaults(gateway.value); store.touch(); }

function setPollTimeout(value: string | number | null): void {
  const numeric = Number(value);
  fields.value.telegramPollTimeoutSeconds = Number.isFinite(numeric) && numeric > 0 ? numeric : 30;
  touch();
}

const endpointProps = defineProps<{ context?: import("../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext").MessageEndpointCardContext }>();
const context = computed(() => endpointProps.context);
</script>
<template>
  <div v-if="gateway">
    <p class="text-body-2 mb-2">使用 @BotFather 创建机器人后填入令牌；长轮询要求该机器人没有设置 webhook。</p>
    <div class="catalog-param-grid">
      <v-text-field :model-value="fields.telegramBotToken" label="Telegram 机器人令牌" type="password"
        density="compact" hide-details autocomplete="off" @update:model-value="value => { fields.telegramBotToken = value; touch(); }" />
      <v-text-field :model-value="fields.telegramApiBaseUrl" label="接口地址" density="compact" hide-details
        placeholder="可留空使用 https://api.telegram.org"
        @update:model-value="value => { fields.telegramApiBaseUrl = value; touch(); }" />
      <v-text-field :model-value="fields.telegramPollTimeoutSeconds ?? 30" label="长轮询超时（秒）" type="number"
        min="1" max="50" density="compact" hide-details @update:model-value="setPollTimeout" />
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
    <p v-if="telegramState.message" class="text-body-2 mt-2 mb-0">{{ telegramState.message }}</p>
    <p v-if="telegramState.lastMessageAt" class="text-body-2 mb-0">
      最近消息：{{ telegramState.lastMessageAt }}（累计 {{ telegramState.messageCount ?? 0 }} 条）
    </p>
    <v-alert v-if="statusError" type="error" variant="tonal" density="compact" class="mt-2">
      {{ statusError }}
    </v-alert>
    <MessageEndpointDependencyPanel :scan="context?.scan" :loading="context?.scanLoading"
      :error="context?.scanError" @refresh="context?.refreshScan?.()" />
  </div>
</template>

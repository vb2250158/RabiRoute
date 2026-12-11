<script setup lang="ts">
import { computed } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { applyAdapterDefaults } from "../../../../../ribiwebgui/src/utils/gatewayHelpers";
import MessageEndpointDependencyPanel from "../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointDependencyPanel.vue";

const store = useGatewayStore();

const runtime = computed(() => store.selectedRuntime);

const gateway = computed(() => store.selectedGateway);

// 路由字段由本包 route-config.json 投影，宿主 GatewayDefinition 不逐个声明端点字段。
type MattermostFields = {
  mattermostBaseUrl?: string;
  mattermostBotToken?: string;
  mattermostTeamId?: string;
};

const config = computed(() => (gateway.value ?? {}) as unknown as MattermostFields);

const state = computed(() => runtime.value.gatewayStatus?.messageAdapters?.mattermost
  || runtime.value.gatewayStatus?.mattermost
  || {} as Record<string, any>);

const enabled = computed(() => {
  const adapters = Array.isArray(gateway.value?.messageAdapters) ? gateway.value.messageAdapters : [];
  return adapters.includes("mattermost");
});

// 卡片只描述配置是否够用；真实连接状态以网关回写的状态为准。
const canSend = computed(() => Boolean(config.value.mattermostBaseUrl?.trim())
  && Boolean(config.value.mattermostBotToken?.trim()));

function touch(): void { if (gateway.value) applyAdapterDefaults(gateway.value); store.touch(); }

const endpointProps = defineProps<{ context?: import("../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext").MessageEndpointCardContext }>();
const context = computed(() => endpointProps.context);
</script>
<template>
  <div v-if="gateway">
    <div class="catalog-param-grid">
      <v-text-field v-model="config.mattermostBaseUrl" label="服务器地址" placeholder="https://mattermost.example.com" density="compact"
        hide-details @update:model-value="touch" />
      <v-text-field v-model="config.mattermostBotToken" label="机器人令牌" type="password" density="compact"
        hide-details @update:model-value="touch" />
      <v-text-field v-model="config.mattermostTeamId" label="团队 ID（可选）" density="compact" hide-details @update:model-value="touch" />
    </div>
    <div class="status-row"><span>已启用</span><b>{{ enabled ? "是" : "否" }}</b></div>
    <div class="status-row"><span>传输已连接</span><b>{{ state.connected ? "是" : "否" }}</b></div>
    <div class="status-row"><span>已鉴权</span><b>{{ state.authenticated ? "是" : "否" }}</b></div>
    <div class="status-row"><span>可外发</span><b>{{ canSend ? "是" : "否" }}</b></div>
    <p v-if="state.message" class="text-body-2 mt-2 mb-0">{{ state.message }}</p>
    <MessageEndpointDependencyPanel :scan="context?.scan" :loading="context?.scanLoading"
      :error="context?.scanError" @refresh="context?.refreshScan?.()" />
  </div>
</template>

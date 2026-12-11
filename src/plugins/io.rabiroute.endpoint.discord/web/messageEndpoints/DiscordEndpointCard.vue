<script setup lang="ts">
import { computed } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { applyAdapterDefaults } from "../../../../../ribiwebgui/src/utils/gatewayHelpers";
import MessageEndpointDependencyPanel from "../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointDependencyPanel.vue";

const store = useGatewayStore();

const runtime = computed(() => store.selectedRuntime);

type DiscordGatewayDraft = NonNullable<typeof store.selectedGateway> & {
  discordBotToken?: string;
  discordApplicationId?: string;
  discordApiBaseUrl?: string;
};
const gateway = computed(() => store.selectedGateway as DiscordGatewayDraft | undefined);

const discordState = computed(() => runtime.value.gatewayStatus?.messageAdapters?.discord || runtime.value.gatewayStatus?.discord || {} as Record<string, any>);

const credentialsFilled = computed(() => Boolean(gateway.value?.discordBotToken && gateway.value?.discordApplicationId));

const enabled = computed(() => Array.isArray(gateway.value?.messageAdapters) && gateway.value!.messageAdapters!.includes("discord"));

const transportConnected = computed(() => Boolean(discordState.value.connected));

const authenticated = computed(() => Boolean(discordState.value.authenticated));

const canSend = computed(() => credentialsFilled.value && authenticated.value && discordState.value.status !== "error");

function touch(): void { if (gateway.value) applyAdapterDefaults(gateway.value); store.touch(); }

const endpointProps = defineProps<{ context?: import("../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext").MessageEndpointCardContext }>();
const context = computed(() => endpointProps.context);
</script>
<template>
  <div v-if="gateway">
    <div class="d-flex flex-wrap align-center ga-2 mb-3">
      <v-chip size="small" variant="tonal" :color="enabled ? 'success' : 'default'">{{ enabled ? "已启用" : "未启用" }}</v-chip>
      <v-chip size="small" variant="tonal" :color="transportConnected ? 'success' : 'default'">{{ transportConnected ? "传输已连接" : "传输未连接" }}</v-chip>
      <v-chip size="small" variant="tonal" :color="authenticated ? 'success' : 'default'">{{ authenticated ? "已鉴权" : "未鉴权" }}</v-chip>
      <v-chip size="small" variant="tonal" :color="canSend ? 'success' : 'default'">{{ canSend ? "可外发" : "暂不可外发" }}</v-chip>
      <v-chip size="small" variant="outlined" :color="credentialsFilled ? 'success' : 'warning'">{{ credentialsFilled ? "凭据已填写" : "凭据未填写" }}</v-chip>
    </div>
    <div class="catalog-param-grid">
      <v-text-field v-model="gateway.discordBotToken" label="Bot Token" type="password" density="compact"
        hide-details @update:model-value="touch" />
      <v-text-field v-model="gateway.discordApplicationId" label="Application ID" density="compact"
        hide-details @update:model-value="touch" />
      <v-text-field v-model="gateway.discordApiBaseUrl" label="API 地址" density="compact" hide-details
        placeholder="https://discord.com/api/v10" @update:model-value="touch" />
    </div>
    <p class="text-body-2 text-medium-emphasis mt-2 mb-0">
      填写 Discord 开发者后台的 Bot Token；Application ID 用于把发送人身份固定到这台机器人。
    </p>
    <p v-if="discordState.message" class="text-body-2 mt-2 mb-0">{{ discordState.message }}</p>
    <p v-if="discordState.lastError" role="alert" class="text-error text-body-2 mt-1 mb-0">{{ discordState.lastError }}</p>
    <MessageEndpointDependencyPanel :scan="context?.scan" :loading="context?.scanLoading"
      :error="context?.scanError" @refresh="context?.refreshScan?.()" />
  </div>
</template>

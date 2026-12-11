<script setup lang="ts">
import { computed } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { applyAdapterDefaults } from "../../../../../ribiwebgui/src/utils/gatewayHelpers";
import MessageEndpointDependencyPanel from "../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointDependencyPanel.vue";

const store = useGatewayStore();

const runtime = computed(() => store.selectedRuntime);

const gateway = computed(() => store.selectedGateway);

/** Zulip 字段归 Route 所有，共享的 Gateway 类型里没有列出它们。 */
const fields = computed(() => (gateway.value ?? {}) as unknown as Record<string, any>);

const zulipState = computed(() => runtime.value.gatewayStatus?.messageAdapters?.zulip || runtime.value.gatewayStatus?.zulip || {} as Record<string, any>);

const enabled = computed(() => Array.isArray((gateway.value as any)?.messageAdapters) && (gateway.value as any).messageAdapters.includes("zulip"));

const connected = computed(() => Boolean(zulipState.value.connected));

const authenticated = computed(() => Boolean(zulipState.value.authenticated));

const canSend = computed(() => enabled.value && connected.value && authenticated.value);

const statusMessage = computed(() => String(zulipState.value.lastError || zulipState.value.message || "尚未收到 Zulip 运行状态。"));

function touch(): void { if (gateway.value) applyAdapterDefaults(gateway.value); store.touch(); }

const endpointProps = defineProps<{ context?: import("../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext").MessageEndpointCardContext }>();
const context = computed(() => endpointProps.context);
</script>
<template>
  <div v-if="gateway">
    <div class="catalog-param-grid">
      <v-text-field v-model="fields.zulipSiteUrl" label="Zulip 站点地址" placeholder="https://chat.example.com"
        density="compact" hide-details @update:model-value="touch" />
      <v-text-field v-model="fields.zulipBotEmail" label="机器人邮箱" placeholder="rabi-bot@chat.example.com"
        density="compact" hide-details @update:model-value="touch" />
      <v-text-field v-model="fields.zulipApiKey" label="API Key" type="password"
        density="compact" hide-details @update:model-value="touch" />
      <v-text-field v-model="fields.zulipDefaultTopic" label="默认话题" placeholder="RabiRoute"
        density="compact" hide-details @update:model-value="touch" />
    </div>
    <p class="text-body-2 mt-2 mb-0">机器人邮箱与 API Key 来自 Zulip 的「设置 → 机器人」；频道消息默认发到该话题下。</p>
    <template v-if="runtime.running !== undefined">
      <div class="status-row"><span>已启用</span><b>{{ enabled ? '是' : '否' }}</b></div>
      <div class="status-row"><span>传输已连接</span><b>{{ connected ? '是' : '否' }}</b></div>
      <div class="status-row"><span>已鉴权</span><b>{{ authenticated ? '是' : '否' }}</b></div>
      <div class="status-row"><span>可外发</span><b>{{ canSend ? '是' : '否' }}</b></div>
      <div class="status-row"><span>最近状态</span><b>{{ statusMessage }}</b></div>
    </template>
    <MessageEndpointDependencyPanel :scan="context?.scan" :loading="context?.scanLoading"
      :error="context?.scanError" @refresh="context?.refreshScan?.()" />
  </div>
</template>

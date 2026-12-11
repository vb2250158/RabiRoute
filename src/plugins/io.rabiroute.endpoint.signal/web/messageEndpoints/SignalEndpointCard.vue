<script setup lang="ts">
import { computed } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { applyAdapterDefaults } from "../../../../../ribiwebgui/src/utils/gatewayHelpers";
import MessageEndpointDependencyPanel from "../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointDependencyPanel.vue";

const store = useGatewayStore();

const runtime = computed(() => store.selectedRuntime);

const gateway = computed(() => store.selectedGateway);

/** Signal 字段归 Route 所有，共享的 Gateway 类型不会列出它们。 */
const fields = computed(() => (gateway.value ?? {}) as unknown as Record<string, any>);

const signalState = computed(() => runtime.value.gatewayStatus?.messageAdapters?.signal || runtime.value.gatewayStatus?.signal || {} as Record<string, any>);

const enabled = computed(() => Array.isArray((gateway.value as any)?.messageAdapters) && (gateway.value as any).messageAdapters.includes("signal"));

const connected = computed(() => Boolean(signalState.value.connected));

const authenticated = computed(() => Boolean(signalState.value.authenticated));

const canSend = computed(() => enabled.value && connected.value && authenticated.value);

const statusMessage = computed(() => String(signalState.value.lastError || signalState.value.message || "尚未收到 Signal 运行状态。"));

function touch(): void { if (gateway.value) applyAdapterDefaults(gateway.value); store.touch(); }

const endpointProps = defineProps<{ context?: import("../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext").MessageEndpointCardContext }>();
const context = computed(() => endpointProps.context);
</script>
<template>
  <div v-if="gateway">
    <div class="catalog-param-grid">
      <v-text-field v-model="fields.signalBaseUrl" label="Signal 服务地址" placeholder="http://127.0.0.1:8080"
        density="compact" hide-details @update:model-value="touch" />
      <v-text-field v-model="fields.signalNumber" label="Signal 手机号" placeholder="+491234567890"
        density="compact" hide-details @update:model-value="touch" />
    </div>
    <p class="text-body-2 mt-2 mb-0">Signal 服务地址指向 signal-cli REST API（默认本机 8080）。手机号是该实例已注册的 E.164 号码，用于接收与自己消息过滤。</p>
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

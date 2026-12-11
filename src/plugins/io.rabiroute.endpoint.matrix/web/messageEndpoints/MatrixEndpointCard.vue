<script setup lang="ts">
import { computed } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { applyAdapterDefaults } from "../../../../../ribiwebgui/src/utils/gatewayHelpers";
import MessageEndpointDependencyPanel from "../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointDependencyPanel.vue";

const store = useGatewayStore();

const runtime = computed(() => store.selectedRuntime);

const gateway = computed(() => store.selectedGateway);

/** Matrix fields are Route-owned, so the shared Gateway type does not list them. */
const fields = computed(() => (gateway.value ?? {}) as unknown as Record<string, any>);

const matrixState = computed(() => runtime.value.gatewayStatus?.messageAdapters?.matrix || runtime.value.gatewayStatus?.matrix || {} as Record<string, any>);

const enabled = computed(() => Array.isArray((gateway.value as any)?.messageAdapters) && (gateway.value as any).messageAdapters.includes("matrix"));

const connected = computed(() => Boolean(matrixState.value.connected));

const authenticated = computed(() => Boolean(matrixState.value.authenticated));

const canSend = computed(() => enabled.value && connected.value && authenticated.value);

const statusMessage = computed(() => String(matrixState.value.lastError || matrixState.value.message || "尚未收到 Matrix 运行状态。"));

function touch(): void { if (gateway.value) applyAdapterDefaults(gateway.value); store.touch(); }

const endpointProps = defineProps<{ context?: import("../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext").MessageEndpointCardContext }>();
const context = computed(() => endpointProps.context);
</script>
<template>
  <div v-if="gateway">
    <div class="catalog-param-grid">
      <v-text-field v-model="fields.matrixHomeserverUrl" label="Matrix 服务器地址" placeholder="https://matrix.org"
        density="compact" hide-details @update:model-value="touch" />
      <v-text-field v-model="fields.matrixUserId" label="Matrix 用户 ID" placeholder="@rabi:matrix.org"
        density="compact" hide-details @update:model-value="touch" />
      <v-text-field v-model="fields.matrixAccessToken" label="访问令牌" type="password"
        density="compact" hide-details @update:model-value="touch" />
      <v-text-field v-model="fields.matrixPassword" label="密码（无令牌时用于登录）" type="password"
        density="compact" hide-details @update:model-value="touch" />
    </div>
    <p class="text-body-2 mt-2 mb-0">访问令牌留空时，用用户 ID 与密码登录换取令牌；令牌只保存在内存，不写入 Route。</p>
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

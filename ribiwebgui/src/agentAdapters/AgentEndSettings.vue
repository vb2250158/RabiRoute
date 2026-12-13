<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { agentInstanceDisplayName, type InstanceAgent } from "@shared/agentInstance";
import { useI18n } from "../i18n";
import { managerAccessToken } from "../managerApi";
import { peerManagerPath } from "../peerManagerTarget";
import { pluginCatalogStore } from "../pluginCatalogStore";
import { userFacingError } from "../userFacingError";
import type { AgentScanResult, GatewayDefinition } from "../types";
import InstanceAgentSettings from "../components/InstanceAgentSettings.vue";
import AgentEndDshAuthorization from "./AgentEndDshAuthorization.vue";
import { agentEndProvider, agentEndSelectionKey, type AgentEndMachine } from "./agentEndDirectory";

const props = defineProps<{ instance: AgentEndMachine; agent: InstanceAgent }>();
const emit = defineEmits<{ saved: []; observed: [key: string, status: 'online' | 'offline' | 'unknown'] }>();
const { t } = useI18n();
const provider = computed(() => agentEndProvider(props.agent.provider));
const key = computed(() => agentEndSelectionKey(props.instance, props.agent));
const nodeSettings = computed(() => props.instance.kind === 'node' && !!props.instance.instanceId);
const canProbe = computed(() => props.instance.kind === 'host' && props.agent.provider !== 'deviceAgent' && props.instance.status === 'online');
const localDsh = computed(() => props.instance.local && provider.value === 'dsh');
const result = ref<AgentScanResult>();
const error = ref('');
const busy = ref(false);
let generation: AbortController | undefined;

async function scan(baseUrl?: string) {
  if (!canProbe.value || (busy.value && !baseUrl)) return;
  generation?.abort();
  const controller = new AbortController();
  const owner = props.instance.ownerDeviceId || '';
  const type = provider.value;
  const target = key.value;
  generation = controller;
  busy.value = true;
  error.value = '';
  try {
    const token = managerAccessToken();
    const catalog = pluginCatalogStore.agentAdapters.value.find(entry => entry.type === type);
    const query = owner ? new URLSearchParams() : catalog?.renderer.agentScanQuery?.({ dshBaseUrl: baseUrl } as GatewayDefinition, { limit: 1 }) ?? new URLSearchParams();
    const path = peerManagerPath(owner, `/api/agent-adapters/scan/${encodeURIComponent(type)}${query.size ? `?${query}` : ''}`);
    const response = await fetch(path, { cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
      headers: token ? { 'x-rabiroute-webgui-token': token } : {} });
    const body = await response.json();
    const observed = body.agents?.[type] as AgentScanResult | undefined;
    if (!response.ok || observed?.type !== type) throw new Error(body.message || '未取得此 Agent 的检查结果。');
    if (controller.signal.aborted || target !== key.value) return;
    result.value = observed;
    emit('observed', target, observed.hostReady === false || observed.installed === false || (observed.auth?.required && observed.auth.loggedIn === false) ? 'offline'
      : observed.hostReady === true && (!observed.auth?.required || observed.auth.loggedIn === true) ? 'online' : 'unknown');
  } catch (failure) {
    if (!controller.signal.aborted && target === key.value) {
      error.value = userFacingError(failure);
      emit('observed', target, 'unknown');
    }
  } finally {
    if (generation === controller) { generation = undefined; busy.value = false; }
  }
}

watch([key, canProbe], ([, allowed], _, onCleanup) => {
  result.value = undefined;
  error.value = '';
  if (allowed) void scan();
  onCleanup(() => { generation?.abort(); generation = undefined; busy.value = false; });
}, { immediate: true });

function external(value?: string): string | undefined {
  try { const url = new URL(value || ''); return ['http:', 'https:'].includes(url.protocol) ? url.href : undefined; }
  catch { return undefined; }
}
</script>

<template>
  <InstanceAgentSettings v-if="nodeSettings" :key="key" :instance="instance" :agent="agent" @saved="emit('saved')" />
  <div v-else class="d-grid ga-3">
    <v-alert v-if="!canProbe" type="info" variant="tonal" density="compact">
      {{ t(instance.status === 'offline' ? '这台机器离线，恢复连接后可以检查 Agent。' : '此 Agent 由所属设备管理。') }}
    </v-alert>
    <template v-else>
      <div class="d-flex flex-wrap align-center justify-space-between ga-2">
        <span>{{ t('连接状态') }} · {{ agentInstanceDisplayName(instance) }}</span>
        <v-btn size="small" variant="text" prepend-icon="mdi-refresh" :loading="busy" @click="scan()">{{ t('重新检查') }}</v-btn>
      </div>
      <v-progress-linear v-if="busy" indeterminate color="primary" :aria-label="t('正在检查 Agent')" />
      <v-alert v-if="error" type="warning" variant="tonal" density="compact" role="alert">{{ error }}</v-alert>
      <template v-if="result">
        <div class="d-flex flex-wrap ga-2 align-center">
          <v-chip size="small" :color="result.installed ? 'success' : 'warning'">{{ t(result.installed ? '已发现安装或服务' : '未发现安装或服务') }}</v-chip>
          <v-chip v-if="result.hostReady === false" size="small" color="warning">{{ t('宿主尚未就绪') }}</v-chip>
          <v-chip v-if="result.auth?.required" size="small" :color="result.auth.loggedIn ? 'success' : 'warning'">
            {{ t(result.auth.loggedIn === true ? '已登录' : result.auth.loggedIn === false ? '未登录' : '登录状态未确认') }}
          </v-chip>
        </div>
        <p v-if="result.auth?.message" class="text-body-2">{{ result.auth.message }}</p>
        <div class="d-flex flex-wrap ga-2">
          <v-btn v-if="instance.local && result.auth?.loggedIn !== true && external(result.auth?.loginUrl)" :href="external(result.auth?.loginUrl)" target="_blank" rel="noopener noreferrer" variant="tonal" size="small">{{ t('打开登录') }}</v-btn>
          <template v-for="candidate in result.installCandidates" :key="candidate.label">
            <v-btn v-if="external(candidate.url)" :href="external(candidate.url)" target="_blank" rel="noopener noreferrer" variant="text" size="small">{{ candidate.label }}</v-btn>
          </template>
        </div>
        <v-alert v-for="warning in result.warnings" :key="warning" type="warning" variant="tonal" density="compact">{{ warning }}</v-alert>
      </template>
      <AgentEndDshAuthorization v-if="localDsh" @authorized="address => scan(address)" />
      <p v-else-if="!instance.local" class="text-body-2 text-medium-emphasis">{{ t('安装和登录请在所属机器上完成。') }}</p>
    </template>
  </div>
</template>

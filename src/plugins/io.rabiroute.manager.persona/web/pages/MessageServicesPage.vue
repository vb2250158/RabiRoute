<script setup lang="ts">
import MessageEndpointIcon from '../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointIcon.vue';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import MessageEndpointEditor from '../components/MessageEndpointEditor.vue';
import EndpointConversationHistory from '../components/EndpointConversationHistory.vue';
import NapcatConversationHistory from '../components/NapcatConversationHistory.vue';
import { providePersonaService } from '../persona/personaServiceClient';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { messageEndpointCatalog } from '../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCatalog';
import { pluginCatalogStore } from '../../../../../ribiwebgui/src/pluginCatalogStore';
import { useGatewayStore } from '../../../../../ribiwebgui/src/stores/gatewayStore';
import { userFacingError } from '../../../../../ribiwebgui/src/userFacingError';

type Instance = { gatewayId: string; adapter: string; instanceId?: string; name: string };
const keyOf = (instance: Instance) => JSON.stringify([instance.gatewayId, instance.adapter, instance.instanceId]);
const store = useGatewayStore();
const service = providePersonaService('');
const { t } = useI18n();
const instances = ref<Instance[]>([]);
const selectedAdapter = ref('');
const selectedKey = ref('');
const perAdapter = new Map<string, string>();
const catalog = computed(() => messageEndpointCatalog(pluginCatalogStore.settingsRenderers.value));
const installed = computed(() => {
  const metadata = new Map(catalog.value.map(item => [String(item.type), item]));
  const types = new Set(instances.value.map(item => item.adapter));
  return [...catalog.value.map(item => item.type), ...[...types].filter(type => !metadata.has(type))]
    .filter(type => types.has(type))
    .map(type => ({ type, title: metadata.get(type)?.title ?? type, icon: metadata.get(type)?.icon ?? 'mdi-puzzle-outline',
      layout: metadata.get(type)?.historyLayout ?? (type === 'napcat' ? 'group-chat' : 'conversations') }));
});
const activeInstances = computed(() => instances.value.filter(item => item.adapter === selectedAdapter.value));
const selected = computed(() => activeInstances.value.find(item => keyOf(item) === selectedKey.value));
const activeType = computed(() => installed.value.find(item => item.type === selectedAdapter.value));
const historyScope = computed(() => selected.value ? {
  gatewayId: selected.value.gatewayId, adapter: selected.value.adapter, instanceId: selected.value.instanceId
} : undefined);
const qqRoutes = computed(() => selected.value && selected.value.adapter === 'napcat'
  ? [{ routeId: selected.value.gatewayId, name: selected.value.name, instanceId: selected.value.instanceId }] : []);
// One Route may host several QQ accounts; each arrives as its own instance, so
// the selected instance stays the only one this panel reads history for.
const version = ref(0);
const messageVersion = ref(0);
const gatewayConnectionChange = ref<{ gatewayId: string }>();
const loading = ref(true);
const error = ref('');
let request: AbortController | undefined;
let events: EventSource | undefined;

async function refreshInstances() {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  try {
    const response = await service.fetch('/api/message-services/instances', { signal: controller.signal });
    const result = await response.json();
    if (!response.ok || result.code !== 0 || !Array.isArray(result.data?.instances)) {
      throw new Error(result.message || t('消息记录读取失败'));
    }
    if (controller.signal.aborted) return;
    instances.value = result.data.instances;
    error.value = '';
    version.value += 1;
  } catch (cause) {
    if (!controller.signal.aborted) error.value = userFacingError(cause);
  } finally {
    if (request === controller) loading.value = false;
  }
}

function selectAdapter(value: unknown) {
  if (typeof value !== 'string') return;
  selectedAdapter.value = value;
  const first = activeInstances.value[0];
  selectedKey.value = perAdapter.get(value) || (first ? keyOf(first) : '');
}
function selectInstance(value: unknown) {
  // Tabs removed during an adapter change can still emit their old key.
  if (typeof value !== 'string' || (value && !activeInstances.value.some(item => keyOf(item) === value))) return;
  selectedKey.value = value;
  perAdapter.set(selectedAdapter.value, value);
}
watch(installed, list => {
  if (!list.some(item => item.type === selectedAdapter.value)) selectAdapter(list[0]?.type || '');
});
watch(activeInstances, list => {
  if (!list.some(item => keyOf(item) === selectedKey.value)) selectInstance(list[0] ? keyOf(list[0]) : '');
});
watch(() => store.routeCatalogRevisionHash, () => { void refreshInstances(); });
onMounted(() => {
  void refreshInstances();
  events = service.events('/api/events');
  for (const event of ['ready', 'route_catalog_startup_changed', 'plugin_catalog_changed']) {
    events.addEventListener(event, () => { void refreshInstances(); });
  }
  events.addEventListener('message_endpoint_history_changed', raw => {
    try {
      if (JSON.parse((raw as MessageEvent).data).gatewayId === selected.value?.gatewayId) messageVersion.value += 1;
    } catch { /* Ignore malformed hints. */ }
  });
  events.addEventListener('gateway_connection_changed', raw => {
    try {
      const { gatewayId } = JSON.parse((raw as MessageEvent).data);
      if (gatewayId === selected.value?.gatewayId) gatewayConnectionChange.value = { gatewayId };
    } catch { /* Refresh remains available. */ }
  });
});
onBeforeUnmount(() => { events?.close(); request?.abort(); });

const editor = ref<InstanceType<typeof MessageEndpointEditor>>();
async function focusCreatedEndpoint(routeId: string) {
  await refreshInstances();
  const created = instances.value.find(item => item.gatewayId === routeId);
  if (created) {
    selectAdapter(created.adapter);
    selectInstance(keyOf(created));
  }
}
</script>

<template>
  <div class="page-shell message-services-shell">
    <div class="message-services-heading">
      <v-tabs v-if="installed.length" :model-value="selectedAdapter" show-arrows color="secondary"
        :aria-label="t('消息端')" @update:model-value="selectAdapter">
        <v-tab v-for="item in installed" :key="item.type" :value="item.type">
          <MessageEndpointIcon :endpoint="item.type" :fallback="item.icon" :size="18" class="me-2" />{{ t(item.title) }}
        </v-tab>
      </v-tabs>
      <v-btn color="secondary" variant="tonal" prepend-icon="mdi-plus" :disabled="!editor?.available"
        @click="editor?.openAdd()">{{ t('添加消息端') }}</v-btn>
    </div>
    <div v-if="activeInstances.length" class="message-instance-row">
      <v-tabs :key="selectedAdapter" :model-value="selectedKey" class="message-instance-tabs" density="compact" hide-slider show-arrows
        :aria-label="t('消息端实例')" @update:model-value="selectInstance">
        <v-tab v-for="(item, index) in activeInstances" :key="keyOf(item)" :value="keyOf(item)"
          :title="item.name">{{ activeInstances.filter(other => other.name === item.name).length > 1 ? `${item.name} · ${index + 1}` : item.name }}</v-tab>
      </v-tabs>
      <v-btn variant="text" size="small" prepend-icon="mdi-cog-outline" :disabled="!selected || !editor?.available"
        @click="selected && editor?.openSettings(selected)">{{ t('消息端配置') }}</v-btn>
    </div>
    <v-progress-linear v-if="loading" indeterminate color="secondary" />
    <v-alert v-if="error" type="warning" variant="tonal">{{ error }}</v-alert>
    <div v-if="selected && historyScope" class="message-instance-content" role="tabpanel" :aria-label="selected.name" :key="selectedKey">
      <NapcatConversationHistory v-if="activeType?.layout === 'group-chat'" role-id="" :history-scope="historyScope"
        :routes="qqRoutes" :version="version" :message-version="messageVersion" :gateway-connection-change="gatewayConnectionChange" active />
      <EndpointConversationHistory v-else role-id="" :history-scope="historyScope" :adapter="selected.adapter"
        :title="selected.name" :version="version" :message-version="messageVersion" active />
    </div>
    <p v-else-if="!loading && !error" class="text-medium-emphasis">{{ t('尚未添加消息端') }}</p>
    <MessageEndpointEditor :instances="instances" ref="editor" @saved="focusCreatedEndpoint" />
  </div>
</template>

<style scoped>
.message-services-shell { display: flex; flex-direction: column; gap: 12px; min-width: 0; min-height: 0; height: var(--rr-content-height, calc(100dvh - 64px)); padding-bottom: 16px; }
.message-services-heading, .message-instance-row { display: flex; gap: 8px; align-items: center; min-width: 0; }
.message-services-heading > .v-tabs, .message-instance-tabs { flex: 1; min-width: 0; }
.message-services-heading > .v-btn { margin-inline-start: auto; flex-shrink: 0; }
.message-instance-row { border-bottom: 1px solid var(--rr-border); }
.message-instance-tabs :deep(.v-tab) { text-transform: none; letter-spacing: normal; margin-inline-end: 4px; border-radius: 8px 8px 0 0; }
.message-instance-tabs :deep(.v-tab--selected) { background: var(--rr-surface); color: rgb(var(--v-theme-secondary)); }
.message-instance-content { flex: 1; min-height: 0; min-width: 0; display: flex; flex-direction: column; }
</style>

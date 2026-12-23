<script setup lang="ts">
import MessageEndpointIcon from '../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointIcon.vue';
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { napcatInstanceLabel } from '../persona/napcatInstanceLabel';
import MessageServicesOverview from '../components/MessageServicesOverview.vue';
import { messageInstanceKey as keyOf, resolveHistoryTarget, type MessageServiceInstance as Instance } from '../persona/messageServiceSelection';
import MessageEndpointEditor from '../components/MessageEndpointEditor.vue';
import SocialPlatformDialog from '../components/SocialPlatformDialog.vue';
import { readSocialPlatforms, socialChoices, type Platform } from '../persona/socialPlatforms';
import { isWebPageRouteActive } from '../../../../../ribiwebgui/src/pluginPages';
import EndpointConversationHistory from '../components/EndpointConversationHistory.vue';
import NapcatConversationHistory from '../components/NapcatConversationHistory.vue';
import { providePersonaService } from '../persona/personaServiceClient';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { messageEndpointCatalog } from '../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCatalog';
import { pluginCatalogStore } from '../../../../../ribiwebgui/src/pluginCatalogStore';
import { useGatewayStore } from '../../../../../ribiwebgui/src/stores/gatewayStore';
import { userFacingError } from '../../../../../ribiwebgui/src/userFacingError';

const route = useRoute();
const router = useRouter();
const detail = ref(false);
const query = ref('');
const missing = ref(false);
const heading = ref<HTMLElement>();
let trigger: HTMLElement | undefined;
let readTarget = true;
const store = useGatewayStore();
const service = providePersonaService('');
const { t } = useI18n();
const instances = ref<Instance[]>([]);
const selectedAdapter = ref('');
const selectedKey = ref('');
const perAdapter = new Map<string, string>();
const catalog = computed(() => messageEndpointCatalog(pluginCatalogStore.settingsRenderers.value));
const platforms = ref<Platform[]>([]);
const social = computed(() => socialChoices(platforms.value, catalog.value, t));
const platformId = ref('');
const currentPlatform = computed(() => social.value.find(item => item.platform.id === platformId.value));
const fromPicker = ref(false);
const socialFailed = ref(false);
const socialEnabled = computed(() => isWebPageRouteActive(pluginCatalogStore.pages.value, 'global.social-publish'));
const reload = ref(0);
watch([socialEnabled, reload], async ([enabled], _, onCleanup) => {
  platforms.value = [];
  socialFailed.value = false;
  if (!enabled) return;
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  try {
    const response = await service.fetch('/api/social-media/capabilities', { signal: controller.signal, redirect: 'error' });
    const body = await response.json();
    if (!response.ok || body?.code !== 0) throw new Error();
    if (!controller.signal.aborted) platforms.value = readSocialPlatforms(body.platforms);
  } catch {
    if (!controller.signal.aborted) socialFailed.value = true;
  }
}, { immediate: true });
function showPlatform(id: string, back = false) {
  fromPicker.value = back;
  platformId.value = id;
}
watch([() => route.query.social, social], ([id, items]) => {
  if (typeof id !== 'string' || !items.some(item => item.platform.id === id)) return;
  showPlatform(id);
  const { social: _social, ...query } = route.query;
  void router.replace({ query });
}, { immediate: true });
const installed = computed(() => {
  const metadata = new Map(catalog.value.map(item => [String(item.type), item]));
  const types = new Set(instances.value.map(item => item.adapter));
  return [...catalog.value.map(item => item.type), ...[...types].filter(type => !metadata.has(type))]
    .filter(type => types.has(type))
    .map(type => ({ type, title: metadata.get(type)?.title ?? type, icon: metadata.get(type)?.icon ?? 'mdi-puzzle-outline',
      layout: metadata.get(type)?.historyLayout ?? (type === 'napcat' ? 'group-chat' : 'conversations') }));
});
const displayInstances = computed(() => instances.value.map(item =>
  item.adapter === 'napcat' ? { ...item, name: napcatInstanceLabel(item, store.runtimeFor(item.gatewayId)) } : item
));
const activeInstances = computed(() => displayInstances.value.filter(item => item.adapter === selectedAdapter.value));
// A refreshed account label does not change the underlying conversation.
const selected = computed(() => instances.value.find(item =>
  item.adapter === selectedAdapter.value && keyOf(item) === selectedKey.value
));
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
    const next: Instance[] = result.data.instances;
    if (detail.value && !next.some(item => keyOf(item) === selectedKey.value)) {
      detail.value = false;
      missing.value = true;
    }
    instances.value = next;
    if (readTarget) openTarget();
    error.value = '';
    version.value += 1;
  } catch (cause) {
    if (!controller.signal.aborted) error.value = userFacingError(cause);
  } finally {
    if (request === controller) loading.value = false;
  }
}

function showAccount(item: Instance) {
  trigger = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  viewHistory(item);
  void nextTick(() => heading.value?.querySelector('button')?.focus());
}
function viewHistory(item: Instance) {
  if (!instances.value.some(row => keyOf(row) === keyOf(item))) return;
  selectAdapter(item.adapter);
  selectInstance(keyOf(item));
  missing.value = false;
  detail.value = true;
}
function openTarget() {
  readTarget = false;
  const target = resolveHistoryTarget(instances.value, route.query);
  if (target) viewHistory(target);
  else {
    detail.value = false;
    missing.value = target === null;
  }
}
function backToServices() {
  detail.value = false;
  missing.value = false;
  if (trigger) void nextTick(() => trigger?.focus({ preventScroll: true }));
  const rest = { ...route.query };
  for (const key of ['gatewayId', 'routeId', 'adapter', 'instanceId']) delete rest[key];
  if (Object.keys(rest).length !== Object.keys(route.query).length) void router.replace({ query: rest });
}
watch([() => route.query.gatewayId, () => route.query.routeId, () => route.query.adapter, () => route.query.instanceId], () => {
  if (loading.value || error.value) readTarget = true;
  else openTarget();
});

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
  void store.ensureDiagnostics();
  events = service.events('/api/events');
  let connected = false;
  events.addEventListener('ready', () => {
    if (connected) {
      void refreshInstances();
      void store.ensureDiagnostics(true);
    }
    connected = true;
  });
  for (const event of ['route_catalog_startup_changed', 'plugin_catalog_changed']) {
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
      if (instances.value.some(item => item.gatewayId === gatewayId)) void store.ensureDiagnostics(true);
      if (gatewayId === selected.value?.gatewayId) gatewayConnectionChange.value = { gatewayId };
    } catch { /* Refresh remains available. */ }
  });
});
onBeforeUnmount(() => { events?.close(); request?.abort(); });

const editor = ref<InstanceType<typeof MessageEndpointEditor>>();
function configurePlatform(type: string, instance?: Instance) {
  if (!currentPlatform.value?.endpoints.some(endpoint => endpoint.type === type)) return;
  platformId.value = '';
  void editor.value?.openSettings(instance, type);
}
function backToPicker() {
  platformId.value = '';
  editor.value?.openAdd('social');
}
watch([() => route.query.add, () => editor.value?.available], ([add, available]) => {
  if (add !== '1' || !available) return;
  editor.value?.openAdd();
  const { add: _add, ...query } = route.query;
  void router.replace({ query });
}, { flush: 'post' });
async function focusCreatedEndpoint(routeId: string) {
  await refreshInstances();
  if (error.value) return;
  void store.ensureDiagnostics(true);
  // Saving a shared route gives no account ID. Keep the selected account intact.
  const created = instances.value.filter(item => item.gatewayId === routeId);
  if (detail.value && created.length === 1) viewHistory(created[0]);
}
</script>

<template>
  <div class="page-shell message-services-shell">
    <v-alert v-if="missing" type="warning" variant="tonal" closable @click:close="backToServices">{{ t('消息端实例已不可用') }}</v-alert>
    <v-alert v-if="socialFailed && !detail" type="warning" variant="tonal" density="compact">
      {{ t('暂时无法读取社媒投稿平台，已安装的消息端仍可使用。') }}
      <v-btn variant="text" @click="reload++">{{ t('重试') }}</v-btn>
    </v-alert>
    <MessageServicesOverview v-show="!detail" v-model="query" :instances="displayInstances" :catalog="catalog" :ready="!loading && !error"
      :social="social" @platform="showPlatform" @browse="editor?.openAdd('social')"
      @history="showAccount" @configure="editor?.openSettings($event)" @add="editor?.openAdd()" />
    <div v-if="detail" ref="heading" class="message-services-heading">
      <v-btn variant="text" icon="mdi-arrow-left" :title="t('返回消息服务')" :aria-label="t('返回消息服务')" @click="backToServices" />
      <v-tabs v-if="installed.length" :model-value="selectedAdapter" show-arrows center-active color="secondary"
        :aria-label="t('消息端')" @update:model-value="selectAdapter">
        <v-tab v-for="item in installed" :key="item.type" :value="item.type">
          <MessageEndpointIcon :endpoint="item.type" :fallback="item.icon" :size="item.type === 'napcat' ? 26 : 18" class="message-service-icon me-2" />{{ t(item.title) }}
        </v-tab>
      </v-tabs>
      <v-btn color="secondary" variant="tonal" prepend-icon="mdi-plus" :disabled="!editor?.available"
        @click="editor?.openAdd()">{{ t('添加消息端') }}</v-btn>
    </div>
    <div v-if="detail && activeInstances.length" class="message-instance-row">
      <v-tabs :key="selectedAdapter" :model-value="selectedKey" class="message-instance-tabs" density="compact" hide-slider show-arrows
        :aria-label="t('消息端实例')" @update:model-value="selectInstance">
        <v-tab v-for="(item, index) in activeInstances" :key="keyOf(item)" :value="keyOf(item)"
          :title="item.name">{{ activeInstances.filter(other => other.name === item.name).length > 1 ? `${item.name} · ${index + 1}` : item.name }}</v-tab>
      </v-tabs>
      <v-btn class="message-instance-settings" variant="text" size="small" prepend-icon="mdi-cog-outline"
        :aria-label="t('消息端配置')" :title="t('消息端配置')" :disabled="!selected || !editor?.available"
        @click="selected && editor?.openSettings(selected)">{{ t('消息端配置') }}</v-btn>
    </div>
    <v-progress-linear v-if="loading" indeterminate color="secondary" />
    <v-alert v-if="error" type="warning" variant="tonal">{{ error }}
      <v-btn variant="text" @click="refreshInstances">{{ t('重试') }}</v-btn>
    </v-alert>
    <div v-if="detail && selected && historyScope" class="message-instance-content" role="tabpanel" :aria-label="selected.name" :key="selectedKey">
      <NapcatConversationHistory v-if="activeType?.layout === 'group-chat'" role-id="" :history-scope="historyScope"
        :routes="qqRoutes" :version="version" :message-version="messageVersion" :gateway-connection-change="gatewayConnectionChange" active>
        <template #login>
          <v-btn size="x-small" variant="text" :disabled="!editor?.available" @click="selected && editor?.openLogin(selected)">{{ t('去登录') }}</v-btn>
        </template>
      </NapcatConversationHistory>
      <EndpointConversationHistory v-else role-id="" :history-scope="historyScope" :adapter="selected.adapter"
        :title="selected.name" :version="version" :message-version="messageVersion" active />
    </div>
    <SocialPlatformDialog v-if="currentPlatform" :choice="currentPlatform" :instances="instances" :from-picker="fromPicker"
      @close="platformId = ''" @back="backToPicker" @configure="configurePlatform" />
    <MessageEndpointEditor :instances="instances" :social="social" ref="editor" @saved="focusCreatedEndpoint" @platform="showPlatform($event, true)"
      @login-closed="gatewayConnectionChange = { gatewayId: $event }" />
  </div>
</template>

<style scoped>
.message-service-icon { flex: none; aspect-ratio: 1; }
.message-service-icon :deep(img) { width: 100%; height: 100%; object-fit: contain; }
.message-services-shell { container: message-services / inline-size; display: flex; flex-direction: column; gap: 12px; min-width: 0; min-height: 0; height: var(--rr-content-height, calc(100dvh - 64px)); padding-bottom: 16px; }
.message-services-heading, .message-instance-row { display: flex; gap: 8px; align-items: center; min-width: 0; }
.message-services-heading > .v-tabs, .message-instance-tabs { flex: 1; min-width: 0; }
.message-services-heading > .v-btn:last-child { margin-inline-start: auto; flex-shrink: 0; }
.message-instance-row { border-bottom: 1px solid var(--rr-border); }
.message-instance-tabs :deep(.v-tab) { text-transform: none; letter-spacing: normal; margin-inline-end: 4px; border-radius: 8px 8px 0 0; }
.message-instance-tabs :deep(.v-tab--selected) { background: var(--rr-surface); color: rgb(var(--v-theme-secondary)); }
.message-instance-content { flex: 1; min-height: 0; min-width: 0; display: flex; flex-direction: column; }
@container message-services (max-width: 560px) {
  .message-services-heading { flex-wrap: wrap; gap: 4px; }
  .message-services-heading > .v-tabs { order: 1; flex-basis: 100%; }
  .message-instance-row .v-btn { padding-inline: 8px; }
  .message-instance-tabs :deep(:is(.v-slide-group__prev, .v-slide-group__next)) { min-width: 26px; flex-basis: 26px; }
  .message-instance-settings.v-btn { flex: none; width: 36px; min-width: 36px; height: 36px; }
  .message-instance-settings :deep(.v-btn__prepend) { margin-inline: 0; }
  .message-instance-settings :deep(.v-btn__content) { display: none; }
}
</style>

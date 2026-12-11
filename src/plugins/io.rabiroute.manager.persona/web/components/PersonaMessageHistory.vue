<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { MessageHistoryChannelCatalog } from '@shared/personaHistoryChannels';
import { automationHistoryGroup, historyChannels, historyChannelTabs, messageServiceChannels } from '../../../../../ribiwebgui/src/personaHistoryChannels';
import { messageEndpointCatalog } from '../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCatalog';
import { pluginCatalogStore } from '../../../../../ribiwebgui/src/pluginCatalogStore';
import { usePersonaService } from '../persona/personaServiceClient';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { userFacingError } from '../../../../../ribiwebgui/src/userFacingError';
import { previewAccessDenied, readPreview, writePreview } from '../../../../../ribiwebgui/src/readPreviewCache';
import EndpointConversationHistory from './EndpointConversationHistory.vue';
import PersonaTaskHistory from './PersonaTaskHistory.vue';
import NapcatConversationHistory from './NapcatConversationHistory.vue';
import PersonaSearchTestDialog from './PersonaSearchTestDialog.vue';
import PersonaRoleTimeline from './PersonaRoleTimeline.vue';
import PersonaMessages from './PersonaMessages.vue';

const props = defineProps<{ messageServices?: boolean; roleId: string; version: number; messageVersion: number; catalogVersion: number; captureVersion: number;
  gatewayConnectionChange?: { gatewayId: string }; indexResult?: { day: string; failed: boolean } }>();
const { fetch, deviceId } = usePersonaService(), { t } = useI18n();
const route = useRoute(), router = useRouter();
const recordingOpen = computed(() => route.query.tab === 'all-day-recording');
const recordingLocation = computed(() => ({ query: { ...route.query, tab: 'all-day-recording' } }));
function selectChannel(channelId: string) {
  connectionOpen.value = false;
  selected.value = channelId;
  if (!recordingOpen.value) return;
  const query = { ...route.query };
  delete query.tab;
  void router.push({ query });
}
const catalog = ref<MessageHistoryChannelCatalog>({ adapters: [], chatCategories: [] });
const endpoints = computed(() => messageEndpointCatalog(pluginCatalogStore.settingsRenderers.value));
const timelineChannels = computed(() => historyChannels(catalog.value, endpoints.value));
const channels = computed(() => props.messageServices
  ? messageServiceChannels(catalog.value, endpoints.value, !deviceId)
  : historyChannels({ adapters: [], chatCategories: catalog.value.chatCategories }));
const configuredAdapters = computed(() => new Set(catalog.value.adapters));
const connectionOpen = ref(false);
const selected = ref(''), visited = ref(new Set<string>());
const automationOpen = ref(false);
const automationChannel = ref('');
const channelNavigation = ref<HTMLElement>();
const tabs = computed(() => props.messageServices ? channels.value : historyChannelTabs(channels.value, automationOpen.value));
const selectedAdapter = computed(() => channels.value.find(channel => channel.id === selected.value)?.adapter);
const activeTab = computed(() => {
  if (recordingOpen.value) return null;
  if (!automationOpen.value && channels.value.some(channel => channel.automation && channel.id === selected.value)) {
    return automationHistoryGroup.id;
  }
  return selected.value;
});
async function openAutomation() {
  automationOpen.value = true;
  selectChannel(automationChannel.value || tabs.value[0]!.id);
  await nextTick();
  channelNavigation.value?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
}
async function closeAutomation() {
  automationOpen.value = false;
  await nextTick();
  channelNavigation.value?.querySelector<HTMLElement>('[data-history-automation-group]')?.focus();
}
function selectTab(value: unknown) {
  if (typeof value !== 'string' || value === automationHistoryGroup.id) return;
  if (automationOpen.value) automationChannel.value = value;
  selectChannel(value);
}
const timelineSource = ref('all');
const timelineFilters = computed(() => [
  { value: 'all', title: t('全部'), source: undefined },
  ...timelineChannels.value.filter(channel => channel.adapter || channel.category)
    .map(channel => ({ value: channel.id, title: t(channel.label), source: channel })),
  { value: 'capture', title: t('画面采集'), source: 'capture' as const },
  { value: 'saved', title: t('已保存的记录'), source: 'saved' as const },
]);
const timelineFilter = computed(() => timelineFilters.value.find(option => option.value === timelineSource.value) ?? timelineFilters.value[0]!);
const searchTestOpen = ref(false);
const error = ref(''), warnings = ref<string[]>([]), catalogLoading=ref(true);
const catalogPreview = ref(false);
const previewKey = () => ['message-channels', deviceId, props.roleId];
let request: AbortController | undefined;
async function refreshCatalog() {
  request?.abort(); const controller = new AbortController(); request = controller;catalogLoading.value=true;
  const key = previewKey();
  try {
    const response = await fetch(`/api/roles/${encodeURIComponent(props.roleId)}/message-history-channels`, { signal: controller.signal });
    if (controller.signal.aborted) return;
    if (previewAccessDenied(response.status)) {
      catalog.value = { adapters: [], chatCategories: [] };
      catalogPreview.value = false;
      writePreview(key, undefined);
    }
    const result = await response.json();
    if (controller.signal.aborted) return;
    if (!response.ok || result.code !== 0) throw new Error(result.message || t('消息记录读取失败'));
    catalog.value = result.data; warnings.value = result.data.warnings ?? []; error.value = '';
    catalogPreview.value = false;
    writePreview(key, { adapters: catalog.value.adapters, chatCategories: catalog.value.chatCategories });
  } catch (cause) { if (!controller.signal.aborted) error.value = userFacingError(cause); }
  finally {if(request===controller)catalogLoading.value=false;}
}
watch(() => props.catalogVersion, refreshCatalog);
watch(() => props.roleId, () => {
  const cached = readPreview<MessageHistoryChannelCatalog>(previewKey());
  catalog.value = cached ?? { adapters: [], chatCategories: [] };
  catalogPreview.value = Boolean(cached);
  visited.value = new Set<string>();
  automationOpen.value = false;
  automationChannel.value = '';
  selected.value = channels.value[0]?.id ?? '';
  void refreshCatalog();
}, { immediate: true });
watch(channels,list=>{
  const available=new Set(list.map(channel=>channel.id));
  visited.value=new Set([...visited.value].filter(id=>available.has(id)));
  if(!available.has(selected.value))selected.value=list[0]?.id??'';
}, { immediate: true });
watch(timelineFilter, option => { timelineSource.value = option.value; });
watch(selected, id => { visited.value.add(id); }, { immediate: true });
onBeforeUnmount(() => { request?.abort(); });
</script>

<template>
  <div class="persona-message-history">
    <div class="history-channel-header">
      <div ref="channelNavigation" class="history-channel-navigation">
        <v-btn v-if="automationOpen" variant="text" prepend-icon="mdi-arrow-left" class="history-automation-back"
          :aria-label="t('返回消息渠道')" :title="t('返回消息渠道')" @click="closeAutomation">
          <span class="history-automation-back-label">{{ t(automationHistoryGroup.label) }}</span>
        </v-btn>
        <v-tabs :key="String(automationOpen)" :model-value="activeTab" :mandatory="!recordingOpen" @update:model-value="selectTab"
          color="secondary" show-arrows class="history-channel-tabs" :class="{ 'history-automation-tabs': automationOpen }"
          :aria-label="t(messageServices ? '消息端' : automationOpen ? automationHistoryGroup.label : '消息渠道')">
          <v-tab v-for="tab in tabs" :key="tab.id" :value="tab.id" :prepend-icon="tab.icon"
            :append-icon="tab.id === automationHistoryGroup.id ? 'mdi-chevron-right' : undefined"
            :aria-expanded="tab.id === automationHistoryGroup.id ? false : undefined"
            :data-history-automation-group="tab.id === automationHistoryGroup.id ? '' : undefined"
            @click="tab.id === automationHistoryGroup.id && openAutomation()">
            {{ t(tab.label) }}
          </v-tab>
        </v-tabs>
      </div>
      <div v-if="!messageServices || recordingOpen" class="history-channel-toolbar">
        <v-btn variant="text" prepend-icon="mdi-magnify" :aria-label="t('搜索接口测试')" :title="t('搜索接口测试')" @click="searchTestOpen = true">
          <span class="history-channel-action-label">{{ t('搜索接口测试') }}</span>
        </v-btn>
        <v-btn v-if="!recordingOpen" variant="text" prepend-icon="mdi-timeline-clock-outline" :aria-label="t('全天记录')" :title="t('全天记录')" :to="recordingLocation">
          <span class="history-channel-action-label">{{ t('全天记录') }}</span>
        </v-btn>
        <v-autocomplete v-else v-model="timelineSource" :items="timelineFilters" :label="t('来源')" variant="outlined"
          density="compact" hide-details class="history-timeline-filter" />
      </div>
    </div>
    <div v-if="messageServices && !recordingOpen && selectedAdapter && !deviceId" class="history-service-actions">
      <v-btn variant="tonal" size="small" prepend-icon="mdi-cog-outline" @click="connectionOpen = true">
        {{ t('连接配置') }}
      </v-btn>
      <v-dialog v-model="connectionOpen" max-width="640" :aria-label="t('连接配置')">
        <v-card v-if="connectionOpen">
          <v-card-title class="d-flex align-center justify-space-between">
            {{ t('连接配置') }}
            <v-btn icon="mdi-close" variant="text" :aria-label="t('关闭')" @click="connectionOpen = false" />
          </v-card-title>
          <PersonaMessages :key="selectedAdapter" :endpoint="selectedAdapter" />
        </v-card>
      </v-dialog>
    </div>
    <p v-if="catalogPreview" class="text-caption text-medium-emphasis">{{ t('上次读取') }}</p>
    <PersonaSearchTestDialog v-model="searchTestOpen" :role-id="roleId" />
    <div v-if="recordingOpen" class="history-recording-panel">
      <PersonaRoleTimeline :key="timelineFilter.value" :role-id="roleId" :version="version" :message-version="messageVersion" :capture-version="captureVersion" :index-result="indexResult" :source-filter="timelineFilter.source" :channels="timelineChannels" />
    </div>
    <v-alert v-if="!recordingOpen && error" type="error" variant="tonal" class="mb-3">{{ error }}</v-alert>
    <v-alert v-if="!recordingOpen&&!catalogLoading&&!channels.length&&!error" type="info" variant="tonal" class="mb-3">{{ t(messageServices ? '暂无可用的消息端。' : '请先在角色配置中添加消息端。') }}</v-alert>
    <v-alert v-for="warning in recordingOpen ? [] : warnings" :key="warning" type="warning" variant="tonal" class="mb-3">{{ t(warning) }}</v-alert>
    <template v-for="channel in channels" :key="channel.id">
      <div v-if="visited.has(channel.id)" v-show="!recordingOpen && selected === channel.id" class="history-channel-panel" :data-history-channel="channel.id" role="tabpanel" :aria-label="t(channel.label)">
        <PersonaTaskHistory v-if="channel.category" :role-id="roleId" :version="version" :active="!recordingOpen && selected === channel.id" :category="channel.category" />
        <v-alert v-else-if="messageServices && channel.adapter && !configuredAdapters.has(channel.adapter) && !catalogLoading && !error"
          type="info" variant="tonal">{{ t('此角色尚未连接该消息端。') }}</v-alert>
        <NapcatConversationHistory v-else-if="channel.historyLayout === 'group-chat' && (!messageServices || configuredAdapters.has(channel.adapter ?? ''))" :role-id="roleId" :version="catalogVersion"
          :active="!recordingOpen && selected === channel.id" :routes="catalog.qqRoutes??[]" :message-version="messageVersion"
          :gateway-connection-change="gatewayConnectionChange" />
        <EndpointConversationHistory v-else-if="channel.adapter && (!messageServices || configuredAdapters.has(channel.adapter))" :role-id="roleId" :adapter="channel.adapter" :title="channel.label" :version="catalogVersion" :message-version="messageVersion" :active="!recordingOpen && selected === channel.id" />
      </div>
    </template>
  </div>
</template>

<style scoped>
.persona-message-history{display:flex;flex-direction:column;min-height:0;min-width:0;height:100%;}
.history-channel-header{display:flex;align-items:center;gap:8px;flex:none;min-width:0;margin-bottom:16px;position:sticky;top:var(--v-layout-top, 0px);z-index:5;background:rgb(var(--v-theme-background));}
.history-service-actions{display:flex;justify-content:flex-end;margin-bottom:12px;}
.history-channel-navigation{display:flex;align-items:center;flex:1;min-width:0;}
.history-channel-tabs{flex:1;min-width:0;}
.history-automation-back{flex:none;border-inline-end:1px solid var(--rr-border);text-transform:none;letter-spacing:normal;}
.history-channel-toolbar{display:flex;align-items:center;gap:8px;flex:none;}
.history-timeline-filter{width:clamp(115px,20vw,210px);}
.history-channel-panel{display:flex;flex-direction:column;flex:1;min-height:0;min-width:0;}
.history-recording-panel{flex:1;min-height:0;min-width:0;overflow:auto;}
.history-channel-tabs :deep(.v-tab) {text-transform:none;letter-spacing:normal;}
@media(max-width:760px){
  .history-channel-header,.history-channel-toolbar{gap:4px;}
  .history-channel-action-label{display:none;}
  .history-channel-toolbar :deep(.v-btn){min-width:36px;width:36px;padding:6px;}
  .history-channel-toolbar :deep(.v-btn__prepend){margin-inline:0;}
}
@media(max-width:640px){
  .history-automation-back{min-width:40px;width:40px;padding:0;}
  .history-automation-back-label{display:none;}
  .history-automation-back :deep(.v-btn__prepend){margin-inline:0;}
}
</style>

<script setup lang="ts">
import { computed } from 'vue';
import type { MessageAccountState } from '@shared/messageAccountState';
import MessageEndpointIcon from '../../messageEndpoints/MessageEndpointIcon.vue';
import { useI18n } from '../../i18n/index';
import { pluginCatalogStore } from '../../pluginCatalogStore';
import { isWebPageRouteActive } from '../../pluginPages';
import { roleMessageHistoryPath } from '../../roleScopedNavigation';
import type { MessageEndpointCatalogEntry } from '../../messageEndpoints/messageEndpointCatalog';
import { isAdapterDisabled } from '../../utils/gatewayHelpers';
import { useGatewayStore } from '../../stores/gatewayStore';
import { useRoleStore } from '../../stores/roleStore';
import { accountConnectionState, isRemoteMessageRole, messageInstanceKey, messageInstanceState, messageRoleBinding, type MessageServiceInstance } from '../model/messageServiceSelection';
import { matchingPlatforms, type SocialChoice } from '../model/socialPlatforms';

const props = defineProps<{
  instances: MessageServiceInstance[];
  accountStates?: ReadonlyMap<string, MessageAccountState>;
  catalog: readonly MessageEndpointCatalogEntry[];
  social: readonly SocialChoice[];
  ready: boolean;
}>();
const emit = defineEmits<{ history: [item: MessageServiceInstance]; configure: [item: MessageServiceInstance]; add: []; browse: []; platform: [id: string] }>();
const query = defineModel<string>({ required: true });
const { t } = useI18n();
const store = useGatewayStore();
const roles = useRoleStore();
const roleHistoryActive = computed(() => isWebPageRouteActive(pluginCatalogStore.pages.value, 'role.message-history'));
const roleHistory = computed(() => ({
  path: roleMessageHistoryPath(roles.selectedRoleId),
  query: roles.sourceDeviceId ? { source: roles.sourceDeviceId } : {}
}));
const deliveries = computed(() => isWebPageRouteActive(pluginCatalogStore.pages.value, 'global.deliveries'));
const platforms = computed(() => matchingPlatforms(props.social, query.value));
const rows = computed(() => {
  const metadata = new Map<string, MessageEndpointCatalogEntry>(props.catalog.map(entry => [entry.type, entry]));
  const runtime = props.accountStates ? undefined : new Map(store.managerRows.map(row => [row.id, row]));
  const localRoles = new Map(roleHistoryActive.value ? roles.catalogFor('').items.map(role => [role.roleId, role.title] as const) : []);
  const counts = new Map<string, number>();
  for (const item of props.instances) counts.set(item.name, (counts.get(item.name) || 0) + 1);
  return props.instances.map(item => {
    const route = runtime?.get(item.gatewayId);
    const status = props.accountStates?.get(messageInstanceKey(item));
    const endpoint = metadata.get(item.adapter);
    const platform = endpoint ? t(endpoint.title) : item.adapter;
    const id = status?.roleId ?? messageRoleBinding(route);
    const remote = status ? status.remoteRole : isRemoteMessageRole(route, id);
    const assigned = status ? status.roleTitle : id && route?.roleInfo?.selectedRoleId === id ? route.roleInfo.selectedRoleTitle : '';
    const role = (id && !remote && (assigned || localRoles.get(id))) || id;
    const state = status ? accountConnectionState(status, status.running)
      : route && endpoint && isAdapterDisabled(route, endpoint.type) ? '已停用' : messageInstanceState(item, route);
    const connected = state === '已连接' || state === '已登录';
    const detail = (counts.get(item.name) || 0) > 1 ? [platform, item.gatewayId, item.instanceId].filter(Boolean).join(' · ') : platform;
    const socialId = props.social.find(choice => choice.endpoints.some(entry => entry.type === item.adapter))?.platform.id;
    return { item, endpoint, platform, detail, role, state, connected, socialId,
      search: [detail, item.name, item.adapter, id, role, t(state)].join(' ').toLowerCase() };
  });
});
const searchLabel = computed(() => t(rows.value.some(row => row.role) ? '搜索平台、实例或角色' : '搜索平台或账号'));
const filtered = computed(() => {
  const text = query.value?.trim().toLowerCase();
  return text ? rows.value.filter(row => row.search.includes(text)) : rows.value;
});
</script>

<template>
  <section class="service-overview" :aria-label="t('消息服务')">
    <div class="service-tools">
      <v-text-field v-model="query" hide-details clearable density="compact" variant="outlined" prepend-inner-icon="mdi-magnify"
        :aria-label="searchLabel" :placeholder="searchLabel" @click:clear="query = ''" />
      <div class="service-actions">
        <v-btn v-if="roleHistoryActive && roles.selectedRoleId" variant="text" :to="roleHistory">{{ t('角色消息记录') }}</v-btn>
        <v-btn v-if="deliveries" variant="text" to="/deliveries">{{ t('投递记录') }}</v-btn>
        <v-btn v-if="social.length" variant="tonal" color="secondary" prepend-icon="mdi-share-variant" @click="emit('browse')">{{ t('社媒平台') }}</v-btn>
        <v-btn variant="flat" color="secondary" prepend-icon="mdi-plus" :disabled="!catalog.length && !social.length" @click="emit('add')">{{ t('添加消息端') }}</v-btn>
      </div>
    </div>
    <div class="service-grid" v-if="filtered.length">
      <article class="service-item" v-for="row in filtered" :key="messageInstanceKey(row.item)">
        <div class="service-header">
          <MessageEndpointIcon :endpoint="row.item.adapter" :fallback="row.endpoint?.icon || 'mdi-puzzle-outline'" :size="36" />
          <div class="service-identity">
            <h3>
              <button type="button" data-no-i18n @click="emit('history', row.item)">{{ row.item.name }}</button>
            </h3>
            <span class="service-detail" data-no-i18n>{{ row.detail }}</span>
          </div>
          <span class="service-state" :class="{ connected: row.connected, disconnected: row.state === '未连接' }">{{ t(row.state) }}</span>
        </div>
        <div class="service-role" v-if="row.role">
          <span>{{ t('绑定角色') }}</span>
          <strong data-no-i18n>{{ row.role }}</strong>
        </div>
        <div class="service-actions">
          <v-btn v-if="row.socialId" variant="text" @click="emit('platform', row.socialId)">{{ t('平台功能') }}</v-btn>
          <v-btn variant="text" :disabled="!row.endpoint" @click="emit('configure', row.item)">{{ t('实例配置') }}</v-btn>
          <v-btn variant="tonal" color="secondary" @click="emit('history', row.item)">{{ t('查看记录') }}</v-btn>
        </div>
      </article>
    </div>
    <p v-else-if="ready && !platforms.length" class="service-empty" role="status">{{ instances.length ? t('没有匹配的消息端') : t('尚未添加消息端') }}</p>
    <section v-if="platforms.length" class="social-matches">
      <h3 class="text-subtitle-1 font-weight-medium mb-2">{{ query.trim() ? t('社媒平台') : t('投稿平台与账号') }}</h3>
      <div class="service-grid">
        <button v-for="choice in platforms" :key="choice.type" type="button" class="social-match" @click="emit('platform', choice.platform.id)">
          <MessageEndpointIcon :endpoint="choice.brand" :fallback="choice.icon" :size="30" />
          <span class="text-truncate"><strong>{{ t(choice.title) }}</strong>
            <span class="service-detail d-block text-truncate" data-no-i18n>{{ choice.platform.accounts.join(' · ') || choice.note }}</span>
          </span>
          <v-icon icon="mdi-chevron-right" class="ms-auto" size="20" />
        </button>
      </div>
    </section>
  </section>
</template>

<style scoped>
.service-overview { container: services-overview / inline-size; min-width: 0; min-height: 0; overflow: auto; padding: 2px; color: var(--rr-text); }
.service-tools, .service-header, .service-role, .service-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; justify-content: space-between; }
.service-tools { gap: 12px; margin-bottom: 16px; }
.service-tools .v-text-field { flex: 1 1 260px; max-width: 480px; min-width: 0; }
.service-tools .service-actions { margin-inline-start: auto; justify-content: flex-end; column-gap: 4px; }
.service-actions :deep(.v-btn) { padding-inline: 12px; letter-spacing: normal; text-transform: none; }
.service-tools .service-actions :deep(.v-btn) { padding-inline: 8px; }
.service-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); gap: 16px; }
.service-item { display: flex; flex-direction: column; min-width: 0; padding: 18px 18px 14px; border: 1px solid var(--rr-border); border-radius: var(--rr-radius-l, 16px); background: var(--rr-surface); }
.service-item:hover { border-color:var(--rr-accent-border); }
.service-header { flex-wrap:nowrap; gap:12px; padding-bottom:16px; }
.service-identity { flex:1; min-width:0; }
.service-identity .service-detail { font-size:13px; color:var(--rr-muted-soft); }
.service-state { display:inline-flex; align-items:center; gap:6px; max-width:39%; font-size:12px; color:var(--rr-muted); overflow-wrap:anywhere; }
.service-state::before { content:''; flex:none; width:7px; height:7px; border-radius:50%; border:1px solid currentColor; }
.service-state.connected { color:var(--rr-success-text); }
.service-state.connected::before, .service-state.disconnected::before { background:currentColor; }
.service-state.disconnected { color:var(--rr-warning-text); background:var(--rr-warning-surface); padding:3px 7px; border-radius:var(--rr-radius-s); }
.service-item h3 { margin:0; font-size:16px; line-height:1.55; }
.service-item h3 button { max-width: 100%; text-align: start; overflow-wrap: anywhere; color: inherit; }
.service-item h3 button:hover { text-decoration: underline; }
.service-item h3 button:focus-visible { outline: 2px solid rgb(var(--v-theme-secondary)); outline-offset: 3px; }
.service-role, .service-detail, .service-empty { color: var(--rr-muted); font-size: 14px; overflow-wrap: anywhere; }
.service-role { justify-content:flex-start; align-items:baseline; gap:5px 12px; padding-bottom:12px; font-size:13px; }
.service-role strong { color:var(--rr-text); font-weight:600; }
.service-item .service-actions { margin-top:auto; border-top:1px solid var(--rr-border); padding-top:10px; gap:4px; }
.service-item .service-actions :deep(.v-btn:first-child) { margin-inline-start:-8px; }
@container services-overview (max-width: 440px) {
  .service-header { gap:8px; }
  .service-item { padding:12px; }
}
.service-empty { text-align: center; padding: 40px 0; }
.social-matches { margin-top: 16px; }
.social-match { min-width: 0; display: flex; align-items: center; text-align: start; gap: 12px; padding: 14px 16px; border: 1px solid var(--rr-border); border-radius: var(--rr-radius-l); background: var(--rr-surface); }
.social-match:hover, .social-match:focus-visible { border-color: rgb(var(--v-theme-secondary)); }
</style>

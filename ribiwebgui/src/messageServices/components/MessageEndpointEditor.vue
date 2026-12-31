<script setup lang="ts">
import MessageEndpointIcon from '../../messageEndpoints/MessageEndpointIcon.vue';
import { computed, ref, nextTick, onScopeDispose, watch } from 'vue';
import { useI18n } from '../../i18n/index';
import { messageEndpointCatalog } from '../../messageEndpoints/messageEndpointCatalog';
import MessageEndpointPicker from '../../messageEndpoints/MessageEndpointPicker.vue';
import { pluginCatalogStore } from '../../pluginCatalogStore';
import { useGatewayStore } from '../../stores/gatewayStore';
import MessageLoginCard from './MessageLoginCard.vue';
import { platformPickerEntries, type SocialChoice } from '../model/socialPlatforms';
import { messageInstanceKey as keyOf, type MessageServiceInstance as LoginInstance } from '../model/messageServiceSelection';

const props = defineProps<{ instances?: LoginInstance[]; social?: SocialChoice[] }>();
const emit = defineEmits<{ saved: [routeId: string]; loginClosed: [gatewayId: string]; platform: [id: string] }>();
const store = useGatewayStore();
const { t } = useI18n();
const catalog = computed(() => messageEndpointCatalog(pluginCatalogStore.settingsRenderers.value));
const adding = ref(false);
const initialGroup = ref('');
const choices = computed(() => platformPickerEntries(catalog.value, props.social ?? []));
const editorOpen = ref(false);
const loginOnly = ref(false);
const preparing = ref(false);
const error = ref('');
const adapter = ref('');
const entry = computed(() => catalog.value.find(item => item.type === adapter.value));
const rows = ref<LoginInstance[]>([]);
const rail = ref<HTMLElement>();
const labels = computed(() => {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const item of rows.value) {
    if (seen.has(item.name)) duplicates.add(item.name);
    seen.add(item.name);
  }
  return rows.value.map((item, index) => duplicates.has(item.name) ? item.name + ' · ' + (index + 1) : item.name);
});
const pending = ref('');
const busy = computed(() => preparing.value || store.saving);
// Bookmarks may omit a unique account ID. The settings and login buttons
// always refer to one exact entry, including its legacy-history scope.
const scopeKey = (item: LoginInstance) => JSON.stringify([keyOf(item), !!item.acceptsLegacyInstance]);
let requested = '';
function unavailable() {
  error.value = t('消息端实例已不可用');
}
function removeRevoked(allowed: (item: LoginInstance) => boolean) {
  const visible = rows.value.filter(item => item.gatewayId === pending.value || allowed(item));
  if (visible.length === rows.value.length) return;
  if (requested && !visible.some(item => scopeKey(item) === requested)) {
    requested = '';
    unavailable();
    if (!pending.value) visible.length = 0;
  }
  rows.value = visible;
  if (!visible.length) editorOpen.value = false;
}
// A removal within a still-present gateway must also unmount the old form.
// Keep local drafts that have not been published by the directory yet.
watch(() => props.instances?.map(scopeKey) ?? [], (current, previous) => {
  if (!editorOpen.value && !preparing.value) return;
  const active = new Set(current);
  const removed = new Set(previous.filter(key => !active.has(key)));
  if (preparing.value && removed.has(requested)) requested = '';
  if (removed.size) removeRevoked(item => !removed.has(scopeKey(item)));
});
// The editor holds its own list to keep unfinished accounts in place. Drop a removed
// connection only after the store has finished reconciling its mutation receipt.
watch(() => editorOpen.value && !busy.value && !store.error
  ? store.gateways.map(item => item.id) : undefined, ids => {
  if (!ids || !rows.value.length) return;
  const active = new Set(ids);
  removeRevoked(item => active.has(item.gatewayId));
});
let disposed = false;
function release() {
  if (loginOnly.value && !disposed && rows.value[0]) emit('loginClosed', rows.value[0].gatewayId);
  requested = '';
  loginOnly.value = false;
  if (pending.value && !store.isSavedGateway(pending.value)) store.discardMessageEndpointDraft(pending.value);
  pending.value = '';
  rows.value = [];
  adapter.value = '';
}
onScopeDispose(() => { disposed = true; release(); });

function focus(index: number) {
  void nextTick(() => rail.value?.children[index]?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
}
function addAccount() {
  if (!entry.value || pending.value) return;
  const name = t(entry.value.title);
  const gatewayId = store.prepareMessageEndpoint(name);
  pending.value = gatewayId;
  rows.value.push({ gatewayId, adapter: entry.value.type, name });
  focus(rows.value.length - 1);
}
function saved(id: string) {
  if (pending.value === id) pending.value = '';
  emit('saved', id);
}
async function open(instance?: LoginInstance, type = instance?.adapter, signIn = false) {
  if (busy.value || editorOpen.value || !type) return;
  preparing.value = true;
  error.value = '';
  try {
    const owner = [store.meta?.applicationGenerationId, store.meta?.managerInstanceId];
    requested = instance ? scopeKey(instance) : '';
    const target = () => {
      if (!requested || store.managerConnected === false || type !== instance?.adapter) return;
      if (owner[0] && (store.meta?.applicationGenerationId !== owner[0] || store.meta?.managerInstanceId !== owner[1])) return;
      const matches = props.instances?.filter(item => scopeKey(item) === requested);
      if (matches?.length !== 1) return;
      const current = matches[0];
      const gateway = store.gateways.find(item => item.id === current.gatewayId);
      if (!gateway) return;
      if (current.adapter === 'napcat' && Array.isArray(gateway.napcatInstances)
        && !gateway.napcatInstances.some(account => account.id === current.instanceId)) return;
      return current;
    };
    await store.ensureRouteConfig();
    if (disposed) return;
    if (store.error) throw new Error();
    if (instance && !target()) return unavailable();
    if (type === 'napcat' || type === 'rabilink') void store.loadNetworkOptions();
    // Login forms need provider details only after the user opens an existing account.
    if (instance || props.instances?.some(item => item.adapter === type)) await store.ensureDiagnostics();
    if (disposed) return;
    if (instance && store.diagnosticsLoaded === false) throw new Error();
    const exact = target();
    if (instance && !exact) return unavailable();
    // Visible cards can request a QR code. Only mount the account that requested sign-in.
    rows.value = signIn && exact ? [exact] : (props.instances ?? []).filter(item => item.adapter === type);
    loginOnly.value = signIn;
    adapter.value = type;
    if (!instance) addAccount();
    if (!rows.value.length) throw new Error();
    editorOpen.value = true;
    if (exact && !signIn) focus(rows.value.findIndex(item => scopeKey(item) === requested));
  } catch {
    error.value = t('暂时无法读取账号，请重试。');
  } finally { adding.value = false; preparing.value = false; }
}
function openAdd(group = '') { error.value = ''; initialGroup.value = group; adding.value = true; }
function choose(type: string) {
  const choice = props.social?.find(item => item.type === type);
  if (choice) {
    adding.value = false;
    emit('platform', choice.platform.id);
  } else if (catalog.value.some(item => item.type === type)) {
    void open(undefined, type);
  }
}
function openLogin(instance: LoginInstance) { return open(instance, instance.adapter, true); }
defineExpose({ openAdd, openSettings: open, openLogin, available: computed(() => choices.value.length > 0) });
</script>

<template>
  <MessageEndpointPicker v-model="adding" :endpoints="choices" :initial-group="initialGroup" :loading="preparing" :title="t('添加消息端')" @choose="choose" />
  <v-dialog v-model="editorOpen" :width="loginOnly ? 548 : 1080" height="min(548px, calc(100dvh - 48px))" :persistent="busy" @after-leave="release">
    <v-card rounded="xl" class="endpoint-login">
      <v-card-title class="d-flex align-center account-editor-title">
        <MessageEndpointIcon :endpoint="adapter" :fallback="entry?.icon || 'mdi-message-outline'" :size="22" />
        <span>{{ loginOnly ? t('登录') : t('消息端配置') }}</span>
        <v-spacer />
        <v-btn v-if="!loginOnly && instances && entry && !['speech','rabilink','xiaomiHome'].includes(adapter)"
          size="small" color="primary" variant="text" class="add-account" :aria-label="t('添加账号')" :title="t('添加账号')"
          :disabled="busy || !!pending" @click="addAccount"><v-icon icon="mdi-plus" /><span class="ml-1">{{ t('添加账号') }}</span></v-btn>
        <v-btn icon="mdi-close" variant="text" size="small" :disabled="busy" :aria-label="t('关闭')" @click="editorOpen = false" />
      </v-card-title>
      <div ref="rail" class="login-rail" role="list" :aria-label="t('消息端实例')">
        <MessageLoginCard v-for="(item, index) in rows" :key="keyOf(item)" :selected="item" :entry="entry"
          :label="labels[index]"
          :active="editorOpen" :creating="item.gatewayId === pending" @saved="saved" />
      </div>
    </v-card>
  </v-dialog>
  <v-snackbar v-if="error" :model-value="true" @update:model-value="error = ''">{{ error }}</v-snackbar>
</template>
<style scoped>
.endpoint-login { container: account-editor / inline-size; }
.account-editor-title { gap: 8px; }
.endpoint-login { height: 100%; overflow: hidden; }
.login-rail {
  display: flex; flex: 1; min-height: 0; gap: 16px; margin: 8px 20px 20px;
  overflow-x: auto; overscroll-behavior-inline: contain; scroll-snap-type: x proximity;
}
.login-rail > * { flex: 1 0 min(100%, 336px); max-width: 498px; scroll-snap-align: start; min-width: 0; }
.login-rail > :first-child { margin-inline-start: auto; }
.login-rail > :last-child { margin-inline-end: auto; }
@container account-editor (max-width: 430px) {
  .endpoint-login .add-account { min-width: 36px; padding-inline: 4px; }
  .endpoint-login .add-account span.ml-1 { display: none; }
  .endpoint-login :deep(.v-card-title) { padding-inline: 12px; gap: 4px; font-size: 1rem; }
  .login-rail { margin: 4px 10px 12px; }
}
</style>

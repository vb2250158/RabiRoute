<script setup lang="ts">
import MessageEndpointIcon from '../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointIcon.vue';
import { computed, ref, nextTick, onScopeDispose, watch } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { messageEndpointCatalog } from '../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCatalog';
import MessageEndpointPicker from '../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointPicker.vue';
import { pluginCatalogStore } from '../../../../../ribiwebgui/src/pluginCatalogStore';
import { useGatewayStore } from '../../../../../ribiwebgui/src/stores/gatewayStore';
import MessageLoginCard from './MessageLoginCard.vue';
import type { LoginInstance } from '../persona/messageLogins';
import { platformPickerEntries, type SocialChoice } from '../persona/socialPlatforms';
import { messageInstanceKey as keyOf, resolveHistoryTarget } from '../persona/messageServiceSelection';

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
// The editor holds its own list to keep unfinished accounts in place. Drop a removed
// connection only after the store has finished reconciling its mutation receipt.
watch(() => editorOpen.value && !busy.value && !store.error
  ? store.gateways.map(item => item.id) : undefined, ids => {
  if (!ids || !rows.value.length) return;
  const active = new Set(ids);
  const remaining = rows.value.filter(item => item.gatewayId === pending.value || active.has(item.gatewayId));
  if (!remaining.length) editorOpen.value = false;
  else if (remaining.length !== rows.value.length) rows.value = remaining;
});
let disposed = false;
function release() {
  if (loginOnly.value && !disposed) emit('loginClosed', rows.value[0].gatewayId);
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
    await store.ensureRouteConfig();
    if (disposed) return;
    if (store.error) throw new Error();
    const instances = props.instances ?? [];
    // Visible cards can request a QR code. Only mount the account that requested sign-in.
    if (signIn && instance) {
      const target = resolveHistoryTarget(instances, instance);
      if (!target) {
        error.value = t('消息端实例已不可用');
        return;
      }
      rows.value = [target];
    } else {
      rows.value = instances.filter(item => item.adapter === type);
    }
    loginOnly.value = signIn;
    adapter.value = type;
    if (!instance) addAccount();
    if (!rows.value.length) throw new Error();
    editorOpen.value = true;
    if (instance && !signIn) focus(rows.value.findIndex(item => keyOf(item) === keyOf(instance)));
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

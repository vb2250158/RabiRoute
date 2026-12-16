<script setup lang="ts">
import MessageEndpointIcon from '../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointIcon.vue';
import { computed, onMounted, onScopeDispose, ref, watch, toRefs } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import type { MessageEndpointCatalogEntry } from '../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCatalog';
import MessageEndpointCardHost from '../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointCardHost.vue';
import { useGatewayStore } from '../../../../../ribiwebgui/src/stores/gatewayStore';
import { applyAdapterDefaults, isAdapterDisabled, setGatewayAdapters, toggleAdapterDisabled } from '../../../../../ribiwebgui/src/utils/gatewayHelpers';
import { loginFields, accountLabel, type LoginInstance } from '../persona/messageLogins';

const props = defineProps<{ selected: LoginInstance; entry?: MessageEndpointCatalogEntry; label: string; creating: boolean; active: boolean }>();
const { selected, entry, creating } = toRefs(props);
const emit = defineEmits<{ saved: [routeId: string] }>();
const store = useGatewayStore();
const { t } = useI18n();
const preparing = ref(false);
const error = ref('');
const draft = ref<Record<string, string>>({});
const busy = computed(() => preparing.value || store.saving);
const adapter = computed(() => selected.value.adapter);
const gateway = computed(() => store.gateways.find(item => item.id === selected.value.gatewayId));
const needsSavedRoute = computed(() => adapter.value === 'bilibili-inbox');
const nativeLogin = computed(() => needsSavedRoute.value || ['douyin-personal', 'xiaohongshu-personal', 'email', 'bilibili', 'napcat', 'qqbot', 'weixin', 'xiaomiHome'].includes(adapter.value));
const fields = computed(() => loginFields[adapter.value] ?? []);
const disabled = computed(() => gateway.value && entry.value && isAdapterDisabled(gateway.value, entry.value.type));
const routeProfile = computed(() => gateway.value && accountLabel(adapter.value, gateway.value, store.runtimeFor(gateway.value.id).gatewayStatus));

// These providers keep secrets in their own authorization store, outside the route.
const separateAuth = computed(() => ['facebook-messenger', 'tiktok-business'].includes(adapter.value));
const account = ref<{ name: string; authenticated: boolean }>();
const profile = computed(() => separateAuth.value ? account.value : routeProfile.value);
const reading = ref(false);
const editing = ref(!nativeLogin.value && (creating.value || (fields.value.length > 0 && !profile.value?.authenticated)));
const container = ref<HTMLElement>();
const visible = ref(false);
const visited = ref(false);
let disposed = false;
let observer: IntersectionObserver | undefined;
onMounted(() => {
  observer = new IntersectionObserver(([item]) => {
    visible.value = item.isIntersecting;
    if (visible.value) visited.value = true;
  });
  observer.observe(container.value!);
  if (creating.value && ['napcat', 'weixin'].includes(adapter.value)) void saveLogin();
});
onScopeDispose(() => { disposed = true; observer?.disconnect(); });

async function authorize(method: 'GET' | 'PUT', signal?: AbortSignal) {
  const id = selected.value.gatewayId;
  const url = '/api/message/' + adapter.value + '/routes/' + encodeURIComponent(id) + '/authorization';
  const response = await fetch(url, {
    method, signal,
    ...(method === 'PUT' ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(draft.value) } : {})
  });
  const result = await response.json();
  if (disposed || signal?.aborted) return;
  if (!response.ok || result.code !== 0 || (method === 'PUT' && !result.data)) throw new Error();
  const data = result.data;
  account.value = data ? { name: data.accountLabel || data.pageId || data.businessId, authenticated: true } : undefined;
  editing.value = !data;
}

watch(visited, async (opened, _, cleanup) => {
  if (!opened || !separateAuth.value || creating.value) return;
  const request = new AbortController();
  cleanup(() => request.abort());
  reading.value = true;
  try { await authorize('GET', request.signal); }
  catch { if (!disposed) error.value = t('暂时无法读取账号，请重试。'); }
  finally { reading.value = false; }
});

async function saveLogin() {
  const target = gateway.value;
  const type = entry.value?.type;
  if (!target || !type || preparing.value) return;
  error.value = '';
  preparing.value = true;
  try {
    if (creating.value) setGatewayAdapters(target, [type]);
    if (isAdapterDisabled(target, type)) toggleAdapterDisabled(target, type);
    if (!separateAuth.value) {
      for (const [key] of fields.value) {
        const value = draft.value[key];
        if (value !== undefined && value !== '') Object.assign(target, { [key]: value });
      }
    }
    if (!separateAuth.value || creating.value || store.isGatewayDirty(target.id)) {
      applyAdapterDefaults(target);
      store.touch();
      await store.save(target.id);
    }
    if (disposed) return;
    if (separateAuth.value) await authorize(Object.keys(draft.value).length ? 'PUT' : 'GET');
    if (disposed || selected.value?.gatewayId !== target.id) return;
    if (!separateAuth.value) editing.value = false;
    draft.value = {};
    if (creating.value) {
      emit('saved', target.id);
    }
  } catch {
    error.value = t('账号保存失败，请重试。');
  } finally { preparing.value = false; }
}

// The QQ bot plugin publishes a stable account reference after QR or manual sign-in.
watch(() => [gateway.value?.id, gateway.value?.qqbotAccountId] as const, ([routeId, id], [previousRoute, previous]) => {
  if (routeId && routeId === previousRoute && adapter.value === 'qqbot' && id && id !== previous && store.isGatewayDirty(gateway.value!.id)) void saveLogin();
});

</script>
<template>
  <section ref="container" role="listitem" class="login-instance" :aria-label="label">
    <v-card variant="outlined" rounded="lg" class="instance-body">
      <h3 class="text-subtitle-2 text-truncate mb-3" :title="label">{{ label }}</h3>
        <p v-if="!entry || !gateway" role="status">{{ t('消息端暂不可用') }}</p>
        <div v-else-if="error" role="alert" class="d-flex align-center ga-2">
          {{ error }} <v-btn variant="text" @click="saveLogin">{{ t('重试') }}</v-btn>
        </div>
        <v-progress-linear v-else-if="reading || (preparing && creating && adapter !== 'bilibili' && adapter !== 'email')" indeterminate color="primary" />
        <v-btn v-else-if="disabled" color="primary" variant="tonal" @click="saveLogin">{{ t('启用') }}</v-btn>
        <MessageEndpointCardHost v-else-if="nativeLogin && (!needsSavedRoute || !creating) && (visible || visited)" :renderers="[entry.renderer]"
          :context="{ messageEndpointType: adapter, routeId: selected.gatewayId, instanceId: selected.instanceId,
            loginRequested: true, guidedSetup: creating && adapter === 'xiaomiHome', connectionReady: saveLogin }"
          :active="active && visible" enabled :lifecycle-revision="0" />
        <v-btn v-else-if="needsSavedRoute && creating" variant="tonal" color="primary" :disabled="preparing" @click="saveLogin">{{ t('添加') }}</v-btn>
        <v-skeleton-loader v-else-if="nativeLogin" type="avatar, text" />
        <form v-else-if="editing" class="d-flex flex-column ga-4" @submit.prevent="saveLogin">

          <v-text-field v-for="[key, label, secret] in fields" :key="key" v-model="draft[key]" :label="t(label)"
            :type="secret ? 'password' : 'text'" :autocomplete="secret ? 'new-password' : 'off'" hide-details="auto" />
          <v-btn color="primary" type="submit" :loading="busy" :disabled="separateAuth ? fields.some(([key]) => !draft[key]?.trim()) : fields.length > 0 && !Object.values(draft).some(value => value?.trim())">{{ t(fields.length ? '登录' : '添加') }}</v-btn>
        </form>
        <div v-else class="d-flex flex-column align-center ga-2 py-4">
          <MessageEndpointIcon :endpoint="entry.type" :fallback="entry.icon" :size="48" />
          <strong class="text-h6">{{ profile?.name || selected.name }}</strong>
          <span v-if="profile?.authenticated" class="text-success">{{ t('已登录') }}</span>
          <v-btn v-if="fields.length" color="primary" variant="text" @click="editing = true">{{ t(profile?.authenticated ? '切换账号' : '登录') }}</v-btn>
        </div>
    </v-card>
  </section>
</template>
<style scoped>
.login-instance { container: account-login / inline-size; }
.instance-body { height: 100%; padding: 16px; overflow: auto; border-color: rgba(var(--v-border-color), var(--v-border-opacity)); overflow-wrap: anywhere; }
.instance-body :deep(.v-tab) { min-width: 0; padding-inline: 5px; }
@container account-login (max-width: 430px) { .instance-body { padding: 12px; } }
</style>

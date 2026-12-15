<script setup lang="ts">
import { computed, onScopeDispose, reactive, ref, watch } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { useGatewayStore } from '../../../../../ribiwebgui/src/stores/gatewayStore';
import type { MessageEndpointCardContext } from '../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext';
import { mailProfile, passwordSettings, oauthServers, validAddress, type MailServers, type OAuthProvider } from '../../src/providers';

const props = defineProps<{ context: MessageEndpointCardContext }>();
const { t } = useI18n();
const store = useGatewayStore();
const route = computed(() => store.gateways.find(item => item.id === props.context.routeId));
const saved = (route.value ?? {}) as Partial<MailServers> & { emailUsername?: string; emailOAuthRef?: string };
const state = computed(() => store.runtimeFor(props.context.routeId).gatewayStatus?.messageAdapters?.email as
  { updatedAt?: string; authenticated?: boolean; lastError?: string } | undefined);
const mode = ref(saved.emailOAuthRef ? 'oauth' : 'account');
const address = ref(saved.emailUsername || '');
const official = ref(address.value);
const secret = ref('');
const profile = computed(() => mailProfile(address.value));
const kind = computed(() => profile.value?.kind);
const manual = ref(Boolean((saved.emailImapHost || saved.emailSmtpHost) && !saved.emailOAuthRef &&
  (!profile.value || Object.entries(profile.value.settings).some(([key, value]) => saved[key as keyof MailServers] !== value))));
const servers = reactive({
  emailImapHost: saved.emailImapHost || '', emailImapPort: saved.emailImapPort || 993,
  emailSmtpHost: saved.emailSmtpHost || '', emailSmtpPort: saved.emailSmtpPort || 465,
  emailSmtpSecure: saved.emailSmtpSecure !== false
});
const settings = computed(() => passwordSettings(address.value, secret.value, manual.value ? servers : undefined));
const label = computed(() => {
  if (['qq', 'netease', 'code'].includes(kind.value || '')) return t('客户端授权码');
  if (['google', 'apple', 'app'].includes(kind.value || '')) return t('应用专用密码');
  return t('邮箱密码或授权码');
});
const editing = ref(!state.value?.authenticated);
const feedback = ref('');
const waiting = ref<string>();
const busy = ref(false);
const lock = computed(() => busy.value || store.saving);
const previous = ref<string>();
const submitted = ref(false);
const stale = computed(() => submitted.value && previous.value === state.value?.updatedAt);
const failed = computed(() => !stale.value && state.value?.lastError && !/emailSmtpHost|emailImapHost/.test(state.value.lastError));
const authenticated = computed(() => !stale.value && state.value?.authenticated);
watch(authenticated, value => { if (value && submitted.value) editing.value = false; });
watch(manual, () => { secret.value = ''; });
watch(mode, () => { feedback.value = ''; });
async function apply(fields: Record<string, unknown>) {
  const target = route.value;
  if (!target || !props.context.connectionReady) return;
  previous.value = state.value?.updatedAt;
  submitted.value = true;
  if (saved.emailUsername !== fields.emailUsername) Object.assign(target, { emailFrom: '', emailDisplayName: '' });
  Object.assign(target, fields);
  await props.context.connectionReady();
  secret.value = '';
  await store.refreshGatewayRuntimeStates();
  if (authenticated.value) editing.value = false;
}
async function login() {
  if (lock.value || !settings.value) return;
  busy.value = true;
  try { await apply(settings.value); }
  finally { busy.value = false; }
}

async function request(body: object) {
  const res = await fetch('/api/message/email/authorization', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
  });
  const reply = await res.json();
  if (!res.ok || reply.code !== 0) throw new Error();
  return reply.data;
}
let disposed = false;
function cancel() {
  const key = waiting.value;
  waiting.value = undefined;
  if (key) void request({ action: 'cancel', key }).catch(() => {});
}
onScopeDispose(() => { disposed = true; cancel(); });
async function authorize(provider: OAuthProvider) {
  const username = official.value.trim();
  if (lock.value || !validAddress(username)) return;
  busy.value = true;
  feedback.value = '';
  const popup = window.open('about:blank', '_blank');
  if (popup) popup.opener = null;
  try {
    if (!popup) { feedback.value = t('请允许在新窗口中打开授权页。'); return; }
    const start = await request({ action: 'start', username, provider });
    if (start.state === 'unconfigured') {
      popup.close();
      feedback.value = provider === 'google' ? t('本机未配置 Google 授权应用。可在账号登录中使用应用专用密码。') : t('本机未配置 Microsoft 授权应用。请在邮箱插件中配置应用 ID。');
      return;
    }
    waiting.value = start.key;
    if (disposed) { popup.close(); cancel(); return; }
    popup.location.replace(start.url);
    while (waiting.value && !disposed) {
      await new Promise(resolve => setTimeout(resolve, 1800));
      if (!waiting.value) return;
      const result = await request({ action: 'poll', key: waiting.value });
      if (!waiting.value || disposed) return;
      if (result.state === 'waiting') continue;
      if (result.state !== 'authorized' || !result.ref) throw new Error();
      await apply({ ...oauthServers(provider, username), emailUsername: username, emailOAuthRef: result.ref, emailPassword: '' });
      return;
    }
  } catch {
    popup?.close();
    feedback.value = t('授权未完成，请重试。');
  } finally { cancel(); busy.value = false; }
}
</script>

<template>
  <div v-if="!editing && authenticated" class="d-flex flex-column align-center ga-3 py-6">
    <v-icon icon="mdi-email-check-outline" color="success" size="44" />
    <strong>{{ route && 'emailUsername' in route ? route.emailUsername : address }}</strong>
    <span class="text-success">{{ t('已登录') }}</span>
    <v-btn variant="text" color="primary" @click="editing = true">{{ t('切换账号') }}</v-btn>
  </div>
  <div v-else>
    <v-tabs v-model="mode" color="primary" grow height="40" class="mb-4" :disabled="lock">
      <v-tab value="account">{{ t('账号登录') }}</v-tab>
      <v-tab value="oauth">{{ t('官方授权') }}</v-tab>
    </v-tabs>
    <form v-if="mode === 'account'" class="d-flex flex-column ga-3" @submit.prevent="login">
      <v-text-field v-model.trim="address" :label="t('邮箱地址')" autocomplete="username" type="email" density="comfortable" hide-details :disabled="lock" />
      <template v-if="kind === 'microsoft' && !manual">
        <p class="text-body-2">{{ t('Outlook 需要 Microsoft 官方授权。') }}</p>
        <v-btn color="primary" :disabled="lock" @click="official = address; mode = 'oauth'">{{ t('前往官方授权') }}</v-btn>
      </template>
      <template v-else>
        <v-text-field v-model="secret" :label="label" type="password" autocomplete="new-password" density="comfortable" hide-details :disabled="lock" />
        <div class="text-body-2 text-medium-emphasis" role="status">
          <template v-if="kind === 'qq'">{{ t('开启 IMAP/SMTP 后生成授权码，QQ 登录密码无法使用。') }}
            <a href="https://mail.qq.com/" target="_blank" rel="noopener noreferrer">{{ t('打开 QQ 邮箱') }}</a>
          </template>
          <template v-else-if="kind === 'google'">{{ t('开启两步验证后，使用 16 位应用专用密码。') }}
            <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener noreferrer">{{ t('获取应用专用密码') }}</a>
          </template>
          <template v-else-if="!profile && validAddress(address) && !manual">{{ t('未识别邮箱服务商，请手动设置服务器或选择官方授权。') }}</template>
          <template v-else-if="!manual && !profile">{{ t('输入邮箱地址，自动匹配收发服务器。') }}</template>
        </div>
        <v-btn v-if="!manual" color="primary" type="submit" :loading="busy" :disabled="lock || !settings">{{ t('登录') }}</v-btn>
      </template>
      <v-btn variant="text" size="small" class="align-self-center" :disabled="lock" :aria-expanded="manual"
        :append-icon="manual ? 'mdi-chevron-up' : 'mdi-chevron-down'" @click="manual = !manual">{{ t('手动设置服务器') }}</v-btn>
      <template v-if="manual">
        <div class="server-row">
          <v-text-field v-model.trim="servers.emailImapHost" label="IMAP" hide-details density="compact" :disabled="lock" />
          <v-text-field v-model.number="servers.emailImapPort" type="number" :label="t('端口')" min="1" max="65535" hide-details density="compact" :disabled="lock" />
          <v-text-field v-model.trim="servers.emailSmtpHost" label="SMTP" hide-details density="compact" :disabled="lock" />
          <v-text-field v-model.number="servers.emailSmtpPort" type="number" :label="t('端口')" min="1" max="65535" hide-details density="compact" :disabled="lock" @update:model-value="servers.emailSmtpSecure = Number($event) !== 587" />
        </div>
        <v-switch v-model="servers.emailSmtpSecure" :label="servers.emailSmtpSecure ? t('SMTP 直连 TLS') : 'SMTP STARTTLS'" hide-details density="compact" :disabled="lock" />
        <v-btn color="primary" type="submit" :loading="busy" :disabled="lock || !settings">{{ t('登录') }}</v-btn>
      </template>
    </form>
    <div v-else class="d-flex flex-column ga-3">
      <v-text-field v-model.trim="official" type="email" :label="t('邮箱地址')" density="comfortable" hide-details :disabled="lock" />
      <p class="text-body-2 text-medium-emphasis">{{ t('在运行 RabiRoute 的电脑上打开授权页，确认收发邮件权限。') }}</p>
      <v-btn variant="outlined" prepend-icon="mdi-google" :disabled="lock || !validAddress(official)" @click="authorize('google')">{{ t('使用 Google 账号继续') }}</v-btn>
      <v-btn variant="outlined" prepend-icon="mdi-microsoft" :disabled="lock || !validAddress(official)" @click="authorize('microsoft')">{{ t('使用 Microsoft 账号继续') }}</v-btn>
      <v-btn v-if="waiting" variant="text" @click="cancel">{{ t('取消授权') }}</v-btn>
      <p v-if="feedback" role="alert" class="text-body-2 text-warning">{{ feedback }}</p>
    </div>
    <p v-if="failed" class="text-error text-body-2 mt-2" role="alert">{{ state?.lastError }}</p>
    <p v-else-if="submitted && !authenticated" role="status" class="text-body-2 mt-2">{{ t('正在等待邮箱服务器确认登录。') }}</p>
  </div>
</template>
<style scoped>
.server-row { display: grid; grid-template-columns: minmax(0, 1fr) 96px; gap: 12px; }
a { color: rgb(var(--v-theme-primary)); }
</style>

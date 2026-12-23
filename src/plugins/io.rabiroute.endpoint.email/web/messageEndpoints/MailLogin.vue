<script setup lang="ts">
import { computed, nextTick, onScopeDispose, reactive, ref, watch } from 'vue';
import MailboxView from './MailboxView.vue';
import QqWebLogin from './QqWebLogin.vue';
import MailEventRules from './MailEventRules.vue';
import { parseSharedInbox } from '../../src/sharedInboxLink';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { useGatewayStore } from '../../../../../ribiwebgui/src/stores/gatewayStore';
import type { MessageEndpointCardContext } from '../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext';
import { mailProfile, profiles, oauthServers, validAddress, type MailServers, type OAuthProvider } from '../../src/providers';
import { availableProviders, loginMethods, loginSettings, mailbox, type Availability, type LoginMethod } from '../../src/login';

const props = defineProps<{ context: MessageEndpointCardContext }>();
const { t } = useI18n();
const store = useGatewayStore();
const route = computed(() => store.gateways.find(item => item.id === props.context.routeId));
type AccountFields = Partial<MailServers> & { emailUsername?: string; emailOAuthRef?: string; emailLinkRef?: string };
const saved = (route.value ?? {}) as AccountFields;
const registered = computed(() => (route.value as AccountFields | undefined)?.emailUsername ?? '');
const shared = computed(() => !!(route.value as AccountFields | undefined)?.emailLinkRef);
const panel = ref<'account' | 'mail' | 'rules' | 'link' | 'remove' | 'removed'>('account');
const link = ref('');
const parsed = computed(() => parseSharedInbox(link.value));
const standalone = computed(() => !!route.value?.messageServiceConnection && !route.value.roleConnection &&
  route.value.messageAdapters?.length === 1 && route.value.messageAdapters[0] === 'email');
const removable = computed(() => !!registered.value && store.isSavedGateway(props.context.routeId));
const state = computed(() => store.runtimeFor(props.context.routeId).gatewayStatus?.messageAdapters?.email as
  { updatedAt?: string; authenticated?: boolean; lastError?: string; account?: string; expired?: boolean } | undefined);
const account = ref(saved.emailUsername || '');
const webRoute = ref('');
const browserAccounts = ref<string[]>([]);
let listing = 0;
async function loadWebAccounts() {
  const id = ++listing;
  try {
    const res = await fetch('/api/message/email/mailbox', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'accounts' }) });
    const body = await res.json();
    if (res.ok && listing === id && body.code === 0 && Array.isArray(body.data.accounts)) {
      browserAccounts.value = body.data.accounts.flatMap((item: { source?: string; account: string }) =>
        item.source === 'qq-web' ? [item.account] : []);
    }
  } catch { if (listing === id) browserAccounts.value = []; }
}
void loadWebAccounts();
const address = computed(() => mailbox(account.value));
const complete = computed(() => validAddress(address.value));
const profile = computed(() => mailProfile(address.value));
const kind = computed(() => profile.value?.kind);
const availability = ref<Availability>();
const unavailable = ref(false);
const checking = ref(false);
const methods = computed(() => loginMethods(address.value, availability.value));
const choice = ref<LoginMethod | undefined>(saved.emailOAuthRef ? 'oauth' : undefined);
const mode = computed(() => choice.value && methods.value.includes(choice.value) ? choice.value : methods.value[0]);
const selected = computed(() => complete.value || choice.value ? mode.value : null);
const official = computed(() => availableProviders(address.value, availability.value));
const secret = ref('');
const manual = ref(Boolean((saved.emailImapHost || saved.emailSmtpHost) && !saved.emailOAuthRef &&
  (!profile.value || Object.entries(profile.value.settings).some(([key, value]) => saved[key as keyof MailServers] !== value))));
const servers = reactive({
  emailImapHost: saved.emailImapHost || '', emailImapPort: saved.emailImapPort || 993,
  emailSmtpHost: saved.emailSmtpHost || '', emailSmtpPort: saved.emailSmtpPort || 465,
  emailSmtpSecure: saved.emailSmtpSecure !== false
});
const settings = computed(() => loginSettings(address.value, mode.value, secret.value, manual.value ? servers : undefined));
const label = computed(() => {
  if (!selected.value) return t('邮箱密码或授权码');
  if (mode.value === 'password') return t('邮箱密码');
  if (kind.value === 'qq') return t('QQ 邮箱授权码（16 位）');
  if (['google', 'apple', 'app'].includes(kind.value || '')) return t('应用专用密码');
  return t('客户端授权码');
});
const picker = ref(false);
const addressField = ref<{ focus: () => void; $el: HTMLElement }>();
const domains = computed(() => {
  const names: Record<string, string> = {
    google: 'Gmail / Google', microsoft: 'Outlook / Microsoft', netease: t('网易邮箱'), apple: 'iCloud',
    qq: t('QQ 邮箱')
  };
  return profiles.flatMap(row => row.domains.map(domain => ({
    title: [names[row.kind], '@' + domain].filter(Boolean).join('  '), value: domain
  })));
});
function chooseDomain(domain: string) {
  const local = account.value.trim().split('@')[0];
  account.value = local + '@' + domain;
  picker.value = false;
  addressField.value?.focus();
  if (!local) requestAnimationFrame(() => addressField.value?.$el.querySelector('input')?.setSelectionRange(0, 0));
}
const editing = ref(!state.value?.authenticated);
const feedback = ref('');
const waiting = ref<string>();
const busy = ref(false);
const lock = computed(() => busy.value || store.saving);
const previous = ref<string>();
const submitted = ref(false);
const stale = computed(() => submitted.value && previous.value === state.value?.updatedAt);
const failed = computed(() => !stale.value && state.value?.lastError && !/emailSmtpHost|emailImapHost/.test(state.value.lastError));
const authenticated = computed(() => !stale.value && state.value?.authenticated && state.value.account === registered.value);
watch(panel, value => {
  feedback.value = '';
  if (value !== 'link') link.value = '';
  secret.value = '';
});
watch(() => [props.context.routeId, registered.value], () => {
  webRoute.value = '';
  if (panel.value === 'mail' || panel.value === 'rules') panel.value = 'account';
});
watch(authenticated, value => { if (value && submitted.value) editing.value = false; });
watch(address, (next, before) => {
  if (mailProfile(next) !== mailProfile(before) || (validAddress(before) && next.split('@')[1] !== before.split('@')[1])) {
    choice.value = undefined;
    manual.value = false;
    Object.assign(servers, { emailImapHost: '', emailSmtpHost: '', emailImapPort: 993, emailSmtpPort: 465, emailSmtpSecure: true });
  }
});
watch([address, mode, manual], () => {
  webRoute.value = '';
  secret.value = '';
  feedback.value = '';
  submitted.value = false;
});
watch(manual, enabled => {
  if (enabled && profile.value) Object.assign(servers, profile.value.settings);
});
async function checkProviders() {
  if (checking.value) return;
  checking.value = true;
  unavailable.value = false;
  try {
    const result = await request({ action: 'availability' });
    availability.value = { google: result.google === true, microsoft: result.microsoft === true };
  } catch { availability.value = undefined; unavailable.value = true; }
  finally { checking.value = false; }
}
watch([editing, kind, mode], () => {
  if (editing.value && (kind.value === 'google' || mode.value === 'oauth') && !availability.value) void checkProviders();
}, { immediate: true });

async function apply(fields: Record<string, unknown>) {
  const target = route.value;
  if (!target || !props.context.connectionReady) return;
  previous.value = state.value?.updatedAt;
  submitted.value = true;
  if (saved.emailUsername !== fields.emailUsername) Object.assign(target, { emailFrom: '', emailDisplayName: '' });
  Object.assign(target, { emailLinkRef: '' }, fields);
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

function pasteAccount(event: ClipboardEvent) {
  const value = event.clipboardData?.getData('text/plain')?.trim() || '';
  if (!/^https?:\/\//i.test(value)) return;
  event.preventDefault();
  if (lock.value) return;
  panel.value = 'link';
  link.value = value;
}
async function connectShare() {
  if (!parsed.value || lock.value) return;
  const access = parsed.value;
  busy.value = true;
  feedback.value = '';
  try {
    const response = await fetch('/api/message/email/share', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(access)
    });
    const reply = await response.json();
    if (disposed) return;
    if (!response.ok || reply.code !== 0 || !reply.data?.ref || reply.data.account !== access.account) throw new Error();
    account.value = access.account;
    // Let the provider change clear the previous form before tracking the new sign-in.
    await nextTick();
    if (disposed) return;
    await apply({ emailUsername: access.account, emailLinkRef: reply.data.ref,
      emailPassword: '', emailOAuthRef: '', emailSmtpHost: '', emailImapHost: '', emailFrom: '', emailDisplayName: '' });
    panel.value = 'account';
    if (authenticated.value) editing.value = false;
  } catch { feedback.value = t('无法连接分享邮箱，请检查链接。'); }
  finally { busy.value = false; }
}

const removalTarget = ref('');
function askRemove() {
  removalTarget.value = registered.value;
  panel.value = 'remove';
}
async function removeAccount() {
  const target = route.value;
  if (!target || !removable.value || registered.value !== removalTarget.value || lock.value) return;
  busy.value = true;
  feedback.value = '';
  try {
    if (browserAccounts.value.includes(removalTarget.value)) {
      const response = await fetch('/api/message/email/webmail', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'close', account: removalTarget.value }) });
      if (!(response.ok && (await response.json()).data?.state === 'closed')) throw new Error();
      void loadWebAccounts();
    }
    if (standalone.value) await store.deleteGateway(target.id);
    else {
      Object.assign(target, { emailUsername: '', emailLinkRef: '', emailPassword: '', emailOAuthRef: '',
        emailImapHost: '', emailSmtpHost: '', emailFrom: '', emailDisplayName: '' });
      store.touch();
      await store.save(target.id);
    }
    if (store.error) throw new Error();
    panel.value = 'removed';
  } catch { feedback.value = t('移除失败，请刷新账号后重试。'); }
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
  const username = address.value;
  if (lock.value || mode.value !== 'oauth' || !official.value.includes(provider)) return;
  busy.value = true;
  feedback.value = '';
  const popup = window.open('about:blank', '_blank');
  if (popup) popup.opener = null;
  try {
    if (!popup) { feedback.value = t('请允许在新窗口中打开授权页。'); return; }
    const start = await request({ action: 'start', username, provider });
    if (start.state === 'unconfigured') {
      popup.close();
      await checkProviders();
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
  <MailboxView v-if="webRoute" :route-id="webRoute" :account="address" @close="webRoute = ''" />
  <MailboxView v-else-if="panel === 'mail' && authenticated" :route-id="context.routeId" :account="registered" @close="panel = 'account'" />
  <MailEventRules v-else-if="panel === 'rules'" :route-id="context.routeId" :account="registered" @close="panel = 'account'" />
  <form v-else-if="panel === 'link'" class="d-flex flex-column ga-3" @submit.prevent="connectShare">
    <strong>{{ t('分享收件箱') }}</strong>
    <v-text-field v-model="link" :label="t('粘贴收件箱分享链接')" type="password" autocomplete="off"
      autocapitalize="none" spellcheck="false" :disabled="lock" hide-details density="comfortable" prepend-inner-icon="mdi-link" />
    <span v-if="parsed" class="text-body-2 text-break" data-no-i18n>{{ parsed.account }}</span>
    <p class="text-body-2 text-medium-emphasis">{{ t('支持 icloud.mida.vip 收件箱，仅可收信。首次连接会开始计算分享有效期。') }}</p>
    <p v-if="feedback" class="text-error text-body-2" role="alert">{{ feedback }}</p>
    <v-btn color="primary" type="submit" :disabled="lock || !parsed" :loading="busy">{{ t('连接收件箱') }}</v-btn>
    <v-btn type="button" variant="text" :disabled="lock" @click="panel = 'account'">{{ t('返回') }}</v-btn>
  </form>
  <div v-else-if="panel === 'remove'" class="d-flex flex-column ga-3">
    <strong>{{ t('从 Rabi 移除这个账号？') }}</strong>
    <span data-no-i18n class="text-break">{{ removalTarget }}</span>
    <p v-if="browserAccounts.includes(removalTarget)" class="text-body-2">{{ t('同时关闭此账号的独立窗口。腾讯登录状态由浏览器保留。') }}</p>
    <p class="text-body-2">{{ standalone ? t('将移除此账号的连接和本地路由配置。服务商的邮件会保留。') : t('只清除当前邮箱的登录配置，保留同一路由中的其他消息端。') }}</p>
    <p v-if="feedback" class="text-error text-body-2" role="alert">{{ feedback }}</p>
    <div class="d-flex justify-end ga-2">
      <v-btn variant="text" :disabled="lock" @click="panel = 'account'">{{ t('取消') }}</v-btn>
      <v-btn color="error" :disabled="lock || registered !== removalTarget" :loading="busy" @click="removeAccount">{{ t('确认移除') }}</v-btn>
    </div>
  </div>
  <p v-else-if="panel === 'removed'" role="status">{{ t('已从 Rabi 移除账号。') }}</p>
  <div v-else-if="!editing && authenticated" class="d-flex flex-column align-center ga-3 py-4">
    <v-icon icon="mdi-email-check-outline" color="success" size="44" />
    <strong>{{ route && 'emailUsername' in route ? route.emailUsername : address }}</strong>
    <span class="text-success">{{ state?.expired ? t('分享已过期，仅可查看历史邮件。') : shared ? t('只读收件箱') : t('已登录') }}</span>
    <v-btn block color="primary" prepend-icon="mdi-inbox-outline" @click="panel = 'mail'">{{ t('查看邮件') }}</v-btn>
    <v-btn block variant="outlined" prepend-icon="mdi-bell-outline" @click="panel = 'rules'">{{ t('收信规则') }}</v-btn>
    <v-btn variant="text" color="primary" @click="editing = true">{{ t('切换账号') }}</v-btn>
    <v-btn v-if="removable" variant="text" color="error" size="small" @click="askRemove">{{ t('移除账号') }}</v-btn>
  </div>
  <form v-else class="mail-login d-flex flex-column ga-3" @submit.prevent="login">
    <v-text-field ref="addressField" v-model.trim="account" :label="t('邮箱地址或 QQ 号')" autocomplete="username" @paste.capture="pasteAccount"
      inputmode="email" autocapitalize="none" spellcheck="false" :suffix="address !== account.trim() ? '@qq.com' : undefined"
      density="comfortable" hide-details :disabled="lock" prepend-inner-icon="mdi-email-outline">
      <template #append-inner>
        <v-btn type="button" icon="mdi-chevron-down" variant="text" size="small" :title="t('选择邮箱后缀')"
          :aria-label="t('选择邮箱后缀')" :aria-expanded="picker" :disabled="lock" @click.stop="picker = !picker" />
      </template>
    </v-text-field>
    <v-autocomplete v-if="browserAccounts.some(item => item !== address)" :items="browserAccounts" :label="t('已连接的网页邮箱')"
      density="compact" hide-details :disabled="lock" :model-value="browserAccounts.includes(address) ? address : undefined"
      @update:model-value="value => { if (value) { account = value; choice = undefined; } }" />
    <v-autocomplete v-if="picker" :items="domains" :label="t('搜索邮箱服务商或后缀')" autofocus
      density="compact" hide-details :disabled="lock" @update:model-value="chooseDomain" @keydown.esc.stop="picker = false" />
    <v-tabs :model-value="selected" :mandatory="false" grow height="38" color="primary" :disabled="lock" @update:model-value="choice = $event as LoginMethod">
      <v-tab v-if="kind === 'qq'" value="web">{{ t('扫码或密码') }}</v-tab>
      <v-tab v-else value="password" :disabled="!methods.includes('password')">{{ t('邮箱密码') }}</v-tab>
      <v-tab value="code" :disabled="!methods.includes('code')">{{ t('客户端授权码') }}</v-tab>
      <v-tab value="oauth" :disabled="!methods.includes('oauth')">{{ t('官方授权') }}</v-tab>
    </v-tabs>
    <template v-if="mode === 'web'">
      <QqWebLogin :address="address" :disabled="lock" @open="webRoute = $event" @change="loadWebAccounts" />
    </template>
    <template v-else-if="mode !== 'oauth'">
      <v-text-field :key="mode" v-model="secret" :label="label" type="password" prepend-inner-icon="mdi-lock-outline"
        :autocomplete="mode === 'password' ? 'current-password' : 'new-password'" density="comfortable" hide-details
        :disabled="lock || !complete" />
      <div class="text-body-2 text-medium-emphasis" role="status">
        <template v-if="kind === 'qq'">{{ t('连接后可浏览历史邮件。收信规则只处理新来信。') }}</template>
        <template v-else-if="kind === 'netease'">{{ t('在网易邮箱的设置中打开 POP3/SMTP/IMAP，开启 IMAP/SMTP 后生成授权码。') }}
          <a :href="'https://mail.' + profile?.domains[0] + '/'" target="_blank" rel="noopener noreferrer">{{ t('打开网易邮箱') }}</a>
        </template>
        <template v-else-if="kind === 'google'">{{ t('开启两步验证后，使用 16 位应用专用密码。') }}
          <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener noreferrer">{{ t('获取应用专用密码') }}</a>
        </template>
        <template v-else-if="!complete">{{ t('输入邮箱地址后自动选择登录方式。QQ 邮箱可直接输入 QQ 号。') }}</template>
        <template v-else-if="!profile && !manual">{{ t('自定义域名请设置服务器，或使用官方授权。') }}</template>
        <template v-else-if="mode === 'code'">{{ t('在邮箱的安全设置中生成客户端授权码或应用专用密码。') }}</template>
      </div>
      <v-btn v-if="(complete && kind !== 'qq') || manual" type="button" variant="text" size="small" class="align-self-center" :disabled="lock" :aria-expanded="manual"
        :append-icon="manual ? 'mdi-chevron-up' : 'mdi-chevron-down'" @click="manual = !manual">{{ t('手动设置服务器') }}</v-btn>
      <template v-if="manual">
        <div class="server-row">
          <v-text-field v-model.trim="servers.emailImapHost" label="IMAP" hide-details density="compact" :disabled="lock" />
          <v-text-field v-model.number="servers.emailImapPort" type="number" :label="t('端口')" min="1" max="65535" hide-details density="compact" :disabled="lock" />
          <v-text-field v-model.trim="servers.emailSmtpHost" label="SMTP" hide-details density="compact" :disabled="lock" />
          <v-text-field v-model.number="servers.emailSmtpPort" type="number" :label="t('端口')" min="1" max="65535" hide-details density="compact" :disabled="lock" @update:model-value="servers.emailSmtpSecure = Number($event) !== 587" />
        </div>
        <v-switch v-model="servers.emailSmtpSecure" :label="servers.emailSmtpSecure ? t('SMTP 直连 TLS') : 'SMTP STARTTLS'" hide-details density="compact" :disabled="lock" />
      </template>
      <v-btn color="primary" type="submit" height="40" :loading="busy" :disabled="lock || !settings">{{ t('登录') }}</v-btn>
      <div v-if="kind === 'qq'" class="qq-help text-body-2">
        <div class="d-flex align-center justify-space-between flex-wrap ga-1 mb-1">
          <strong>{{ t('如何获取授权码？') }}</strong>
          <a href="https://mail.qq.com/" target="_blank" rel="noopener noreferrer">{{ t('打开 QQ 邮箱') }} <v-icon icon="mdi-open-in-new" size="14" /></a>
        </div>
        <ol class="pl-5">
          <li>{{ t('在 QQ 邮箱网页版打开「设置 → 账号与安全 → 安全设置」。') }}</li>
          <li>{{ t('开启 IMAP/SMTP，点「生成授权码」，验证后粘贴到上方。') }}</li>
        </ol>
      </div>
    </template>
    <template v-else>
      <p v-if="!complete" class="text-body-2">{{ t('请输入完整邮箱地址。') }}</p>
      <v-progress-linear v-else-if="checking" color="primary" indeterminate />
      <template v-else-if="official.length">
        <p class="text-body-2 text-medium-emphasis">{{ t('在运行 RabiRoute 的电脑上打开授权页，确认收发邮件权限。') }}</p>
        <v-btn v-for="provider in official" :key="provider" type="button" variant="outlined" :prepend-icon="'mdi-' + provider"
          :disabled="lock" @click="authorize(provider)">{{ provider === 'google' ? t('使用 Google 账号继续') : t('使用 Microsoft 账号继续') }}</v-btn>
        <v-btn v-if="waiting" type="button" variant="text" @click="cancel">{{ t('取消授权') }}</v-btn>
      </template>
      <div v-else class="text-body-2" role="status">
        <p v-if="unavailable">{{ t('暂时无法查询授权方式。') }}</p>
        <p v-else-if="kind === 'google'">{{ t('本机尚未启用 Google 登录，可选择「客户端授权码」使用应用专用密码。') }}</p>
        <p v-else-if="kind === 'microsoft'">{{ t('此邮箱需要 Microsoft 授权，请联系管理员启用 Microsoft 登录。') }}</p>
        <p v-else>{{ t('本机尚未启用 Google 或 Microsoft 登录。') }}</p>
        <v-btn type="button" size="small" variant="text" color="primary" :disabled="lock" @click="checkProviders">{{ t('重新检查') }}</v-btn>
      </div>
      <p v-if="feedback" role="alert" class="text-body-2 text-warning">{{ feedback }}</p>
    </template>
    <p v-if="mode !== 'web' && failed && (submitted || address === saved.emailUsername)" class="text-error text-body-2" role="alert">{{ state?.lastError }}</p>
    <p v-else-if="submitted && !authenticated" role="status" class="text-body-2">{{ t('正在等待邮箱服务器确认登录。') }}</p>
    <div class="d-flex flex-wrap align-center justify-center ga-1">
      <v-btn v-if="authenticated" type="button" size="small" variant="text" :disabled="lock" @click="editing = false">{{ t('返回') }}</v-btn>
      <v-btn type="button" size="small" color="primary" variant="text" prepend-icon="mdi-link" :disabled="lock" @click="panel = 'link'">{{ t('分享收件箱') }}</v-btn>
      <v-btn v-if="removable && address === registered && mode !== 'web'" type="button" size="small" variant="text" :disabled="lock" @click="panel = 'rules'">{{ t('收信规则') }}</v-btn>
      <v-btn v-if="removable && address === registered" type="button" size="small" color="error" variant="text" :disabled="lock" @click="askRemove">{{ t('移除账号') }}</v-btn>
    </div>
  </form>
</template>
<style scoped>
.mail-login { container-type: inline-size; }
.mail-login :deep(.v-tab) { text-transform: none; }
.mail-login :deep(.v-tab:disabled .v-btn__content) { opacity: var(--v-disabled-opacity); }
@container (max-width: 340px) {
  .mail-login :deep(.v-tab) { font-size: .75rem; letter-spacing: 0; padding-inline: 2px; }
}
.server-row { display: grid; grid-template-columns: minmax(0, 1fr) 96px; gap: 12px; }
.qq-help { border-top: thin solid rgba(var(--v-border-color), var(--v-border-opacity)); padding-top: 12px; }
a:not(.v-btn) { color: rgb(var(--v-theme-primary)); }
</style>

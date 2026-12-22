<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "../i18n/index";
import { requestApiModel, type DesktopProfile, type LoginProvider } from "./apiModelCatalog";

type Account = { id: string; username: string | null; authorizationRequired: boolean; active?: boolean };
type Roster = {
  accounts: Account[];
  available: Account[];
  desktop?: (DesktopProfile & { id?: string; username?: string | null })[];
  writable: boolean;
  identity: { applicationGenerationId: string; managerInstanceId: string };
};
type Challenge = { loginId: string; userCode?: string; verificationUrl: string; expiresAt: number };
type Result = { state: "waiting" | "connected" | "cancelled"; username?: string };

const props = defineProps<{ initial: LoginProvider; accountId?: string }>();
const emit = defineEmits<{ close: []; changed: [provider: LoginProvider, removed: boolean] }>();
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const provider = ref(props.initial);
const roster = ref<Roster>();
const target = ref(props.accountId);
const removing = ref<Account>();
const loading = ref(false);
const pending = ref("");
const needsReadback = ref(false);
const error = ref("");
const status = ref("");
const challenge = ref<Challenge>();
const controller = new AbortController();
const loginPath = "/api/model-services/subscription-login";
const path = () => "/api/model-services/" + (provider.value === "codex" ? "codex-subscription-accounts" : "workbuddy-accounts");
const accountName = (account: Account) => account.username || label("账号 ", "Account ") + account.id.slice(0, 6);
const desktopOnly = computed(() => roster.value?.desktop?.filter(profile =>
  !roster.value?.accounts.some(account => account.id === profile.id)) ?? []);
const desktopFor = (account: Account) => roster.value?.desktop?.find(profile => profile.id === account.id);
const desktopState = (state?: DesktopProfile['state']) => state === 'signed-in'
  ? label('桌面已登录', 'Signed in on desktop') : state === 'expired'
  ? label('桌面登录已过期', 'Desktop login expired') : label('检测到桌面账号', 'Desktop account detected');
let timer: ReturnType<typeof setTimeout> | undefined;
let scanTimer: ReturnType<typeof setInterval> | undefined;
let scanning = false;

// A background read must never replace the result of an action or close a confirmation.
async function refreshDesktop() {
  const before = roster.value;
  const busy = () => loading.value || pending.value || challenge.value || removing.value || needsReadback.value;
  if (provider.value !== "workbuddy" || document.hidden || !before || busy() || scanning) return;
  scanning = true;
  try {
    const result = await requestApiModel<Roster>(path(), {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]), cache: "no-store",
    });
    if (controller.signal.aborted || before !== roster.value || busy()) return;
    const active = (data: Roster) => data.accounts.find(a => a.active)?.id;
    if (active(before) !== active(result) || JSON.stringify(before.desktop) !== JSON.stringify(result.desktop)) {
      status.value = "";
      emit("changed", "workbuddy", false);
    }
    roster.value = result;
  } catch { /* Retain the last good list and retry on the next scan. */ }
  finally { scanning = false; }
}

function message(cause: unknown) {
  const copy: Record<string, string> = {
    HTTP_401: label("请先登录 RabiRoute。", "Sign in to RabiRoute first."),
    HTTP_404: label("当前服务版本尚未支持此操作。", "Update the service to use this action."),
    MODEL_SERVICE_ACCESS_DENIED: label("当前连接没有管理账号的权限。", "This connection cannot manage accounts."),
    MODEL_SERVICE_MANAGER_CHANGED: label("服务已重启，请刷新账号列表。", "Service restarted. Refresh the account list."),
    MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_NOT_FOUND: label("账号已不存在，请刷新列表。", "Account no longer available. Refresh the list."),
    MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_MISMATCH: label("登录的账号与所选账号不符，原账号未改变。", "The sign-in did not match. The selected account is unchanged."),
    MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED: label("授权已失效，请重新登录。", "Sign in again to renew access."),
    MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE: label("当前服务暂时无法保存账号。", "Account storage is unavailable."),
    MODEL_SERVICE_CODEX_CLI_UNAVAILABLE: label("请在模型服务电脑上安装或更新 Codex CLI，再重试。", "Install or update Codex CLI on the model host and retry."),
    MODEL_SERVICE_LOGIN_BUSY: label("登录请求较多，请稍后重试。", "Too many pending sign-ins. Try again shortly."),
    MODEL_SERVICE_LOGIN_FAILED: label("授权未完成，请检查网络后重新登录。", "Could not complete sign-in. Check your connection and retry."),
    MODEL_SERVICE_LOGIN_EXPIRED: label("本次登录已过期，请重新开始。", "Sign-in expired. Start again."),
    MODEL_SERVICE_LOGIN_SAVE_FAILED: label("无法确认账号是否已保存，请刷新列表。", "Could not confirm the save. Refresh the list."),
  };
  return copy[cause instanceof Error ? cause.message : ""] ?? label("操作结果暂未确认，请刷新列表。", "Could not confirm the result. Refresh the list.");
}

async function load(next = provider.value) {
  if (loading.value || pending.value || challenge.value) return;
  if (provider.value !== next) {
    provider.value = next;
    target.value = undefined;
    roster.value = undefined;
    status.value = "";
  }
  removing.value = undefined;
  loading.value = true;
  error.value = "";
  try {
    const result = await requestApiModel<Roster>(path(), { signal: controller.signal, cache: "no-store" });
    if (controller.signal.aborted) return;
    if (needsReadback.value) emit("changed", next, true);
    roster.value = result;
    needsReadback.value = false;
  } catch (cause) {
    roster.value = undefined;
    if (!controller.signal.aborted) error.value = message(cause);
  } finally { loading.value = false; }
}

function write<T>(url: string, body?: object, closing = false) {
  const { applicationGenerationId, managerInstanceId } = roster.value!.identity;
  return requestApiModel<T>(url, {
    method: body ? "POST" : "DELETE", cache: "no-store", keepalive: closing,
    signal: closing ? undefined : AbortSignal.any([controller.signal, AbortSignal.timeout(40_000)]),
    headers: {
      "x-rabiroute-expected-application-generation-id": applicationGenerationId,
      "x-rabiroute-expected-manager-instance-id": managerInstanceId,
      ...(body && { "content-type": "application/json" }),
    },
    body: body && JSON.stringify(body),
  });
}

async function update(account: Account, action: "activate" | "add" | "remove") {
  if (!roster.value?.writable || pending.value || loading.value || challenge.value || needsReadback.value) return;
  pending.value = account.id;
  error.value = status.value = "";
  try {
    const remove = action === "remove";
    roster.value = provider.value === "workbuddy" ? await write<Roster>(path(), { action, id: account.id })
      : remove ? await write<Roster>(path() + "/" + account.id) : await write<Roster>(path(), { id: account.id });
    removing.value = undefined;
    status.value = (remove ? label("已移除 ", "Removed ") : label("已连接 ", "Connected ")) + accountName(account);
    emit("changed", provider.value, remove);
  } catch (cause) {
    needsReadback.value = true;
    error.value = message(cause);
  } finally { pending.value = ""; }
}

function stopLogin() {
  clearTimeout(timer);
  const loginId = challenge.value?.loginId;
  challenge.value = undefined;
  target.value = undefined;
  if (loginId) void write(loginPath, { action: "cancel", provider: provider.value, loginId }, true).catch(() => {});
}

async function poll(current: Challenge, retry = 0) {
  if (challenge.value !== current || controller.signal.aborted) return;
  try {
    const result = await write<Result>(loginPath, { action: "poll", provider: provider.value, loginId: current.loginId });
    if (controller.signal.aborted || challenge.value !== current) return;
    if (result.state === "connected") {
      challenge.value = undefined;
      target.value = undefined;
      status.value = label("已连接 ", "Connected ") + (result.username || (provider.value === "codex" ? "Codex" : "WorkBuddy"));
      emit("changed", provider.value, false);
      await load();
      return;
    }
    timer = setTimeout(() => poll(current), 2000);
  } catch (cause) {
    if (controller.signal.aborted || challenge.value !== current) return;
    if (retry < 2 && !(cause instanceof Error && cause.message.startsWith("MODEL_SERVICE_"))) {
      timer = setTimeout(() => poll(current, retry + 1), 2400);
      return;
    }
    stopLogin();
    needsReadback.value = true;
    error.value = message(cause);
  }
}

async function start(accountId?: string) {
  if (!roster.value?.writable || loading.value || pending.value || challenge.value || needsReadback.value) return;
  error.value = status.value = "";
  removing.value = undefined;
  target.value = accountId;
  pending.value = "start";
  try {
    const next = await write<Challenge>(loginPath, { action: "start", provider: provider.value, accountId });
    if (controller.signal.aborted) return;
    challenge.value = next;
    const current = challenge.value;
    timer = setTimeout(() => poll(current), 1800);
  } catch (cause) { error.value = message(cause); }
  finally { pending.value = ""; }
}
onMounted(() => {
  void load();
  window.addEventListener("focus", refreshDesktop);
  document.addEventListener("visibilitychange", refreshDesktop);
  scanTimer = setInterval(refreshDesktop, 10000);
});
onBeforeUnmount(() => {
  clearInterval(scanTimer);
  window.removeEventListener("focus", refreshDesktop);
  document.removeEventListener("visibilitychange", refreshDesktop);
  stopLogin();
  controller.abort();
});
</script>

<template>
  <v-dialog :model-value="true" :persistent="Boolean(pending)" max-width="580" scrollable
    :aria-label="label('添加账号', 'Add account')" @update:model-value="open => { if (!open && !pending) emit('close') }">
    <v-card :title="label('添加账号', 'Add account')">
      <v-card-text class="accounts">
        <div class="providers" role="group" :aria-label="label('服务', 'Service')">
          <v-btn v-for="item in (['codex','workbuddy'] as const)" :key="item" color="primary"
            :aria-pressed="provider === item" :variant="provider === item ? 'tonal' : 'text'"
            :disabled="loading || Boolean(pending || challenge)" @click="load(item)">
            {{ item === 'codex' ? 'Codex' : 'WorkBuddy' }}
          </v-btn>
        </div>
        <v-progress-linear v-if="loading" indeterminate color="primary" />
        <v-alert v-if="error" type="error" density="compact" variant="tonal">
          {{ error }}
          <v-btn size="small" variant="text" @click="load()">{{ label('刷新列表', 'Refresh list') }}</v-btn>
        </v-alert>
        <v-alert v-if="status" type="success" density="compact" variant="tonal" role="status">{{ status }}</v-alert>
        <template v-if="roster">
          <section v-if="provider === 'workbuddy' && desktopOnly.length && !challenge" class="desktop-status">
            <div class="desktop-title"><v-icon size="17">mdi-monitor</v-icon> {{ label('本机发现的账号', 'Detected on this computer') }}</div>
            <div v-for="profile in desktopOnly" :key="profile.id || profile.region" class="row">
              <div>
                <strong>{{ profile.username || 'WorkBuddy' }}</strong>
                <div>{{ profile.region === 'cn' ? label('国内版', 'China') : label('国际版', 'International') }} · {{ desktopState(profile.state) }}</div>
              </div>
              <span v-if="profile.region === 'global'">{{ label('仅检测', 'Detection only') }}</span>
              <v-btn v-else-if="roster.writable && profile.id" color="primary" variant="flat" size="small"
                :disabled="Boolean(pending) || loading || needsReadback" :loading="pending === 'start' && target === profile.id"
                @click="start(profile.id)">{{ label('连接此账号', 'Connect account') }}</v-btn>
            </div>
          </section>
          <p v-if="!roster.writable" class="note">{{ label('当前服务只支持查看账号。', 'Accounts are read-only on this service.') }}</p>
          <section v-else-if="challenge" class="signin" role="status">
            <strong>{{ label('等待浏览器授权', 'Waiting for browser approval') }}</strong>
            <template v-if="challenge.userCode">
              <p>{{ label('在 ChatGPT 授权页输入下方设备码。请勿将设备码发给他人。', 'Enter this code on the ChatGPT page. Keep it private.') }}</p>
              <code class="device-code" translate="no">{{ challenge.userCode }}</code>
            </template>
            <p v-else>{{ label('在 WorkBuddy 授权页确认登录，完成后这里会自动更新。', 'Confirm sign-in on the WorkBuddy page. This list will update automatically.') }}</p>
            <div class="row">
              <v-btn color="primary" variant="flat" append-icon="mdi-open-in-new" :href="challenge.verificationUrl"
                target="_blank" rel="noopener noreferrer">{{ label('打开授权页', 'Open sign-in page') }}</v-btn>
              <v-btn variant="text" @click="stopLogin">{{ label('取消登录', 'Cancel sign-in') }}</v-btn>
            </div>
          </section>
          <section v-else class="signin" :class="{ 'add-other': provider === 'workbuddy' && roster.desktop?.length && !target }">
            <p class="note" v-if="target">{{ label('请登录原账号，完成后将更新它的授权。', 'Sign in to the original account to renew access.') }}</p>
            <p v-else-if="provider === 'codex'" class="note">{{ label('使用 ChatGPT 账号授权，当前 Codex 客户端的登录保持不变。', 'Sign in with ChatGPT. Your current Codex session stays signed in.') }}</p>
            <p v-else-if="!roster.desktop?.length" class="note">{{ label('未检测到 WorkBuddy 桌面登录。可直接登录国内版，或在桌面客户端登录后返回。', 'No desktop sign-in detected. Sign in to WorkBuddy China here or return after signing in on the desktop.') }}</p>
            <v-btn color="primary" :variant="provider === 'workbuddy' && roster.desktop?.length && !target ? 'tonal' : 'flat'"
              prepend-icon="mdi-login" :loading="pending === 'start' && !desktopOnly.some(p => p.id === target)"
              :disabled="Boolean(pending) || loading || needsReadback" @click="start(target)">
              {{ provider === 'codex' ? label('使用 ChatGPT 登录', 'Sign in with ChatGPT') : target ? label('重新授权', 'Renew access')
                : roster.desktop?.length ? label('添加其他国内版账号', 'Add another China account') : label('授权 WorkBuddy 国内版', 'Connect WorkBuddy China') }}
            </v-btn>
            <v-btn v-if="target" variant="text" size="small" @click="target = undefined">{{ label('改为添加新账号', 'Add a different account') }}</v-btn>
          </section>
          <template v-if="!challenge">
            <details v-if="roster.available.length && roster.writable">
              <summary>{{ label('导入本机已授权账号', 'Import existing sign-ins') }} ({{ roster.available.length }})</summary>
              <div v-for="account in roster.available" :key="account.id" class="row">
                <span>{{ accountName(account) }}</span>
                <v-btn size="small" color="primary" variant="text" :disabled="Boolean(pending) || needsReadback || loading"
                  @click="update(account,'add')">{{ label('导入', 'Import') }}</v-btn>
              </div>
            </details>
            <div class="row">
              <strong>{{ label('已添加账号', 'Saved accounts') }} · {{ roster.accounts.length }}</strong>
              <v-btn size="small" variant="text" prepend-icon="mdi-refresh" :disabled="Boolean(pending) || loading"
                @click="load()">{{ label('刷新列表', 'Refresh list') }}</v-btn>
            </div>
            <p v-if="!roster.accounts.length" class="note">{{ label('授权成功后，账号会自动出现在这里。', 'Accounts appear here after sign-in.') }}</p>
            <ul v-else class="account-list">
              <li v-for="account in roster.accounts" :key="account.id">
                <div class="row">
                  <div>
                    <strong>{{ accountName(account) }}</strong>
                    <small v-if="account.active">{{ account.authorizationRequired ? label('已选择', 'Selected') : label('当前使用', 'Active') }}</small>
                    <div v-if="desktopFor(account)" class="note">{{ label('国内版', 'China') }} · {{ desktopState(desktopFor(account)?.state) }}</div>
                    <div v-if="account.authorizationRequired" class="note text-warning">{{ label('需重新授权', 'Sign in required') }}</div>
                  </div>
                  <div v-if="roster.writable && !removing" class="actions">
                    <v-btn v-if="account.active === false && !account.authorizationRequired" size="small" variant="text" color="primary"
                      :disabled="Boolean(pending) || loading || needsReadback" @click="update(account, 'activate')">{{ label('切换', 'Use') }}</v-btn>
                    <v-btn size="small" variant="text" color="primary" :disabled="Boolean(pending) || loading || needsReadback"
                      @click="start(account.id)">{{ label('重新登录', 'Sign in again') }}</v-btn>
                    <v-btn size="small" variant="text" :disabled="Boolean(pending) || loading || needsReadback"
                      :aria-label="label('移除 ', 'Remove ') + accountName(account)" @click="removing = account">{{ label('移除', 'Remove') }}</v-btn>
                  </div>
                </div>
                <div v-if="removing?.id === account.id">
                  <p class="note">{{ label('移除后，RabiRoute 将停止使用此账号。', 'RabiRoute will stop using this account.') }}</p>
                  <div class="actions">
                    <v-btn size="small" variant="text" :disabled="Boolean(pending)" @click="removing = undefined">{{ label('取消', 'Cancel') }}</v-btn>
                    <v-btn size="small" color="error" variant="tonal" :disabled="needsReadback || loading"
                      :loading="pending === account.id" @click="update(account, 'remove')">{{ label('确认移除', 'Remove account') }}</v-btn>
                  </div>
                </div>
              </li>
            </ul>
          </template>
        </template>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" :disabled="Boolean(pending)" @click="emit('close')">{{ label('关闭', 'Close') }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.accounts, .signin, .desktop-status { display: grid; gap: 12px; align-content: start; overflow-wrap: anywhere; }
.accounts { padding-block-start: 4px !important; grid-template-columns: minmax(0, 1fr); }
.providers { display: grid; grid-template-columns: 1fr 1fr; border-bottom: 1px solid var(--rr-border); padding-bottom: 8px; }
.desktop-status, .note, small { color: var(--rr-muted); font-size: var(--rr-text-sm); }
.desktop-status { padding: 12px 16px; border-radius: var(--rr-radius-m); background: var(--rr-subtle); }
.desktop-status strong { color: var(--rr-text); font-size: var(--rr-text-md); }
.desktop-title { display: flex; gap: 6px; align-items: center; }
.desktop-status .row + .row { padding-block-start: 10px; border-top: 1px solid var(--rr-border); }
.signin.add-other { background: none; padding: 0; }
.signin { padding: 16px; background: var(--rr-subtle); border-radius: var(--rr-radius-m); justify-items: start; }
.device-code { user-select: all; letter-spacing: .1em; color: var(--rr-accent-text); font-size: 1.5rem; font-weight: 700; }
.row, .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.row { justify-content: space-between; width: 100%; }
.row > div:first-child { min-width: 0; flex: 1 1 10rem; }
.actions { justify-content: end; margin-inline-start: auto; }
.account-list { list-style: none; padding: 0; margin: 0; }
.account-list li { padding: 8px 0; border-top: 1px solid var(--rr-border); }
small { margin-inline-start: 6px; color: var(--rr-accent-text); }
summary { cursor: pointer; color: var(--rr-accent-text); font-size: var(--rr-text-sm); }
</style>

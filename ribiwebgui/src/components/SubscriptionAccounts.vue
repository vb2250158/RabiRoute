<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "../i18n/index";
import { readWithSignal } from "../readWithinDeadline";
import { requestApiModel, type DesktopProfile, type LoginProvider } from "./apiModelCatalog";
import { codexProxyMessage } from "./modelQuotaPresentation";
import { filterPlatforms, loginPlatforms, platformList } from "./subscriptionPlatforms";
import { subscriptionWriteOptions, type Account, type Roster } from "./subscriptionRoster";
import QuotaAccountNote from "./QuotaAccountNote.vue";

type Challenge = { loginId: string; userCode?: string; verificationUrl: string; expiresAt: number };
type Result = { state: "waiting" | "connected" | "cancelled"; username?: string };

const props = defineProps<{ initial?: LoginProvider; accountId?: string; signIn?: boolean; forSwitch?: boolean }>();
const emit = defineEmits<{ close: []; changed: [provider: LoginProvider, removed: boolean]; authorized: [id: string] }>();
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const provider = ref(props.initial ?? platformList[0].id);
const platform = computed(() => loginPlatforms[provider.value]);
const platformSearch = ref("");
const accountSearch = ref("");
const showDetail = ref(Boolean(props.initial));
const platforms = computed(() => filterPlatforms(platformList, platformSearch.value || ""));
const roster = ref<Roster>();
const target = ref(props.accountId);
const removing = ref<Account>();
const loading = ref(false);
const pending = ref("");
const readFailed = ref(false);
const unconfirmed = ref(new Set<LoginProvider>());
const needsReadback = computed(() => readFailed.value || unconfirmed.value.has(provider.value));
const error = ref("");
const status = ref("");
const challenge = ref<Challenge>();
const controller = new AbortController();
const loginPath = "/api/model-services/subscription-login";
const path = () => "/api/model-services/" + platform.value.accounts;
const accountName = (account: Account) => account.username || label("账号 ", "Account ") + account.id.slice(0, 6);
const selectedAccount = computed(() => roster.value?.accounts.find(account => account.id === target.value));
const renewalAccount = computed(() => provider.value === "codex" && roster.value?.writable ? selectedAccount.value : undefined);
const dialogTitle = computed(() => {
  const account = selectedAccount.value;
  const renew = props.forSwitch ? label("授权并切换", "Authorize and switch") : label("重新登录", "Sign in again");
  if (account) return renew + " · " + accountName(account);
  return target.value && target.value === props.accountId ? renew : label("添加账号", "Add account");
});
const visibleAccounts = computed(() => {
  const term = accountSearch.value?.trim().toLowerCase();
  return roster.value?.accounts.filter(a => !term || accountName(a).toLowerCase().includes(term)) ?? [];
});
const desktopOnly = computed(() => roster.value?.desktop?.filter(profile =>
  !roster.value?.accounts.some(account => account.id === profile.id)) ?? []);
const desktopFor = (account: Account) => roster.value?.desktop?.find(profile => profile.id === account.id);
const desktopState = (state?: DesktopProfile['state']) => state === 'signed-in'
  ? label('桌面已登录', 'Signed in on desktop') : state === 'expired'
  ? label('桌面登录已过期', 'Desktop login expired') : label('检测到桌面账号', 'Desktop account detected');
let timer: ReturnType<typeof setTimeout> | undefined;
let scanning = false;

// Bound both the request and its response body. A late transport cannot own the next read.
async function readRoster(timeoutMs: number): Promise<Roster> {
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
  const result = await readWithSignal(signal, current =>
    requestApiModel<Roster>(path(), { signal: current, cache: "no-store" }));
  if (!Array.isArray(result?.accounts) || !Array.isArray(result.available) ||
      (result.desktop !== undefined && !Array.isArray(result.desktop)) ||
      typeof result.writable !== "boolean" || !result.identity?.applicationGenerationId ||
      !result.identity.managerInstanceId) throw new Error("MODEL_SERVICE_MANAGER_CHANGED");
  return result;
}

function invalidAccess(cause: unknown) {
  const status = (cause as { status?: number } | undefined)?.status;
  const code = cause instanceof Error ? cause.message : "";
  return status === 401 || status === 403 || code === "MODEL_SERVICE_MANAGER_CHANGED" || code === "MODEL_SERVICE_ACCESS_DENIED" ||
    ((status === 404 || status === 409) && !code.startsWith("MODEL_SERVICE_"));
}

function invalidateRoster() {
  roster.value = undefined;
  removing.value = undefined;
  accountSearch.value = status.value = "";
  readFailed.value = true;
}

// A background scan may invalidate access but cannot override a newer foreground result.
async function refreshDesktop() {
  const before = roster.value;
  const busy = () => loading.value || pending.value || challenge.value || removing.value || needsReadback.value;
  if (!platform.value.desktop || document.hidden || !before || busy() || scanning) return;
  scanning = true;
  try {
    const result = await readRoster(6000);
    if (controller.signal.aborted || before !== roster.value || busy()) return;
    const active = (data: Roster) => data.accounts.find(a => a.active)?.id;
    if (active(before) !== active(result) || JSON.stringify(before.desktop) !== JSON.stringify(result.desktop)) {
      status.value = "";
      emit("changed", "workbuddy", false);
    }
    roster.value = result;
  } catch (cause) {
    if (controller.signal.aborted || before !== roster.value || pending.value || challenge.value || !invalidAccess(cause)) return;
    invalidateRoster();
    error.value = message(cause);
  }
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
  const status = (cause as { status?: number } | undefined)?.status;
  const code = status === 403 ? "MODEL_SERVICE_ACCESS_DENIED" : status === 401 ? "HTTP_401" :
    cause instanceof Error ? cause.message : "";
  return copy[code] || codexProxyMessage(code, label) || label("操作结果暂未确认，请刷新列表。", "Could not confirm the result. Refresh the list.");
}

function selectPlatform(next: LoginProvider) {
  showDetail.value = true;
  if (provider.value !== next || !roster.value || needsReadback.value) void load(next);
}

async function load(next = provider.value) {
  if (controller.signal.aborted || loading.value || pending.value || challenge.value) return;
  if (provider.value !== next) {
    provider.value = next;
    target.value = undefined;
    invalidateRoster();
  }
  removing.value = undefined;
  loading.value = true;
  error.value = "";
  try {
    const result = await readRoster(15_000);
    if (controller.signal.aborted) return;
    roster.value = result;
    readFailed.value = false;
    if (unconfirmed.value.delete(next) && !props.forSwitch) emit("changed", next, true);
  } catch (cause) {
    if (controller.signal.aborted) return;
    readFailed.value = true;
    status.value = "";
    const invalid = invalidAccess(cause);
    if (invalid) invalidateRoster();
    error.value = invalid ? message(cause) : label("账号列表暂时无法读取，请刷新列表。", "Could not load accounts. Refresh the list.");
  } finally { loading.value = false; }
}

function write<T>(url: string, action: object | "DELETE", closing = false) {
  return requestApiModel<T>(url, subscriptionWriteOptions(roster.value!.identity, controller.signal, action, closing));
}

async function update(account: Account, action: "activate" | "add" | "remove") {
  if (!roster.value?.writable || pending.value || loading.value || challenge.value || needsReadback.value) return;
  pending.value = account.id;
  error.value = status.value = "";
  try {
    const remove = action === "remove";
    const updated = provider.value === "workbuddy" ? await write<Roster>(path(), { action, id: account.id })
      : remove ? await write<Roster>(path() + "/" + account.id, "DELETE") : await write<Roster>(path(), { id: account.id });
    if (controller.signal.aborted) return;
    roster.value = updated;
    if (remove && target.value === account.id) target.value = undefined;
    removing.value = undefined;
    status.value = (remove ? label("已移除 ", "Removed ") : label("已连接 ", "Connected ")) + accountName(account);
    emit("changed", provider.value, remove);
  } catch (cause) {
    if (controller.signal.aborted) return;
    unconfirmed.value.add(provider.value);
    if (invalidAccess(cause)) invalidateRoster();
    error.value = message(cause);
  } finally { pending.value = ""; }
}

function stopLogin() {
  clearTimeout(timer);
  const loginId = challenge.value?.loginId;
  challenge.value = undefined;
  if (loginId) void write(loginPath, { action: "cancel", provider: provider.value, loginId }, true).catch(() => {});
}

async function poll(current: Challenge, retry = 0) {
  if (challenge.value !== current || controller.signal.aborted) return;
  try {
    const result = await write<Result>(loginPath, { action: "poll", provider: provider.value, loginId: current.loginId });
    if (controller.signal.aborted || challenge.value !== current) return;
    if (result.state === "connected") {
      challenge.value = undefined;
      if (props.forSwitch) {
        if (provider.value === "codex" && target.value && target.value === props.accountId) emit("authorized", target.value);
        else error.value = message(new Error("MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_MISMATCH"));
        return;
      }
      target.value = undefined;
      status.value = label("已连接 ", "Connected ") + (result.username || platform.value.name);
      emit("changed", provider.value, false);
      await load();
      return;
    }
    if (result.state === "cancelled") { stopLogin(); return; }
    timer = setTimeout(() => poll(current), 2000);
  } catch (cause) {
    if (controller.signal.aborted || challenge.value !== current) return;
    if (invalidAccess(cause)) {
      clearTimeout(timer);
      challenge.value = undefined;
      invalidateRoster();
      error.value = message(cause);
      return;
    }
    if (retry < 2 && !(cause instanceof Error && cause.message.startsWith("MODEL_SERVICE_"))) {
      timer = setTimeout(() => poll(current, retry + 1), 2400);
      return;
    }
    stopLogin();
    unconfirmed.value.add(provider.value);
    error.value = message(cause);
  }
}

// Reserve a tab during the click, before starting the CLI. If the browser
// blocks it, the same challenge can still be opened from the dialog.
function reserveTab() {
  let tab: Window | null = null;
  try {
    tab = window.open("about:blank", "_blank");
    if (tab) {
      tab.opener = null;
      tab.document.title = "ChatGPT";
      tab.document.body.textContent = label("正在打开 ChatGPT 授权页…", "Opening ChatGPT sign-in…");
    }
    return tab;
  } catch {
    tab?.close();
    return null;
  }
}

async function start(accountId?: string, mode: "browser" | "device" = "browser") {
  if (loading.value || pending.value || challenge.value || needsReadback.value) return;
  if (props.forSwitch && (!accountId || accountId !== props.accountId || provider.value !== "codex")) return;
  showDetail.value = true;
  const codex = provider.value === "codex";
  const tab = codex && mode === "browser" ? reserveTab() : null;
  if (!roster.value) await load();
  if (!roster.value?.writable || controller.signal.aborted) {
    tab?.close();
    return;
  }
  error.value = status.value = "";
  removing.value = undefined;
  target.value = accountId;
  if (codex && accountId && !renewalAccount.value) {
    tab?.close();
    error.value = message(new Error("MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_NOT_FOUND"));
    return;
  }
  pending.value = mode === "device" ? "device" : "start";
  try {
    const next = await write<Challenge>(loginPath, { action: "start", provider: provider.value, accountId, ...(codex && { mode }) });
    if (controller.signal.aborted) { tab?.close(); return; }
    challenge.value = next;
    const current = challenge.value;
    timer = setTimeout(() => poll(current), 1800);
    if (tab && !tab.closed) {
      try {
        if (next.userCode) tab.close();
        else tab.location.replace(next.verificationUrl);
      } catch { /* The link below is still usable. */ }
    }
  } catch (cause) {
    tab?.close();
    if (controller.signal.aborted) return;
    if (invalidAccess(cause)) invalidateRoster();
    else if (!(cause instanceof Error && cause.message.startsWith("MODEL_SERVICE_")) ||
        cause.message === "MODEL_SERVICE_LOGIN_SAVE_FAILED") readFailed.value = true;
    error.value = message(cause);
  }
  finally { pending.value = ""; }
}
onMounted(() => {
  if (props.signIn && provider.value === "codex") void start(target.value);
  else void load();
  window.addEventListener("focus", refreshDesktop);
  document.addEventListener("visibilitychange", refreshDesktop);
});
onBeforeUnmount(() => {
  window.removeEventListener("focus", refreshDesktop);
  document.removeEventListener("visibilitychange", refreshDesktop);
  stopLogin();
  controller.abort();
});
</script>

<template>
  <v-dialog class="account-selector" :model-value="true" :persistent="Boolean(pending)" :max-width="forSwitch ? 600 : 828" scrollable
    :height="forSwitch ? undefined : 'min(var(--account-panel-height, 620px), calc(100dvh - 48px))'"
    :class="{ 'short-picker': !showDetail && platformList.length <= 4 }"
    :aria-label="dialogTitle" @update:model-value="open => { if (!open && !pending) emit('close') }">
    <v-card class="account-dialog">
      <v-card-title class="dialog-heading">
        <span>{{ dialogTitle }}</span>
        <v-btn icon="mdi-close" variant="text" size="small" :aria-label="label('关闭', 'Close')"
          :disabled="Boolean(pending)" @click="emit('close')" />
      </v-card-title>
      <v-card-text class="account-layout" :class="{ 'show-detail': showDetail }">
        <nav v-if="!forSwitch" class="providers" :aria-label="label('登录平台', 'Sign-in platforms')">
          <v-text-field v-model="platformSearch" :placeholder="label('搜索平台', 'Search platforms')"
            :aria-label="label('搜索平台', 'Search platforms')" density="compact" variant="outlined"
            hide-details clearable prepend-inner-icon="mdi-magnify" :disabled="Boolean(pending || challenge)"
            @keydown.enter.prevent="platforms.length === 1 && !loading && selectPlatform(platforms[0].id)" />
          <div class="platform-list">
            <v-btn v-for="item in platforms" :key="item.id" color="primary" class="platform-option" block
              :title="item.name" :aria-pressed="provider === item.id" :variant="provider === item.id ? 'tonal' : 'text'"
              :disabled="loading || Boolean(pending || challenge)" @click="selectPlatform(item.id)">
              <v-icon :icon="item.icon" size="18" />
              <span>{{ item.name }}</span>
              <v-icon icon="mdi-chevron-right" size="16" />
            </v-btn>
            <p v-if="!platforms.length" class="note" role="status">{{ label('没有匹配的平台', 'No matching platforms') }}</p>
          </div>
        </nav>
        <div class="accounts" :key="provider">
        <div v-if="!forSwitch" class="platform-heading">
          <v-btn class="back" variant="text" size="small" prepend-icon="mdi-chevron-left"
            :disabled="Boolean(pending || challenge)" @click="showDetail = false">{{ label('平台', 'Platforms') }}</v-btn>
          <h3>{{ platform.name }}</h3>
        </div>
        <v-progress-linear v-if="loading" indeterminate color="primary" />
        <v-alert v-if="error" type="error" density="compact" variant="tonal">
          {{ error }}
          <v-btn size="small" variant="text" @click="load()">{{ label('刷新列表', 'Refresh list') }}</v-btn>
        </v-alert>
        <v-alert v-if="status" type="success" density="compact" variant="tonal" role="status">{{ status }}</v-alert>
        <template v-if="roster">
          <section v-if="renewalAccount" class="renewal-account">
            <div class="note">{{ challenge || pending === 'start' || pending === 'device'
              ? label('正在重新登录', 'Signing in again as') : label('重新登录账号', 'Account to renew') }}</div>
            <QuotaAccountNote :key="renewalAccount.id" :account-id="renewalAccount.id"
              :name="accountName(renewalAccount)" readonly />
          </section>
          <section v-if="platform.desktop && desktopOnly.length && !challenge" class="desktop-status">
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
            <template v-else-if="provider === 'codex'">
              <p v-if="forSwitch">{{ label('请用上方账号登录 ChatGPT。授权成功后，确认切换才会重启 Codex。', 'Sign in to ChatGPT with the account above. Codex restarts only after you confirm the switch.') }}</p>
              <p v-else-if="selectedAccount">{{ label('请在模型服务电脑上用此账号登录 ChatGPT，确认后将更新授权。', 'Sign in to ChatGPT with this account on the model host to renew access.') }}</p>
              <p v-else>{{ label('请在模型服务电脑上确认 ChatGPT 登录，账号会自动加入列表。', 'Confirm ChatGPT sign-in on the model host. Your account will appear here automatically.') }}</p>
              <p class="note">{{ label('在其他设备上操作？取消后选择「跨设备登录」。', 'On a different device? Cancel and choose “Use a device code”.') }}</p>
            </template>
            <p v-else>{{ label('在授权页确认登录，完成后这里会自动更新。', 'Confirm sign-in in your browser. This list will update automatically.') }}</p>
            <div class="row">
              <v-btn color="primary" variant="flat" append-icon="mdi-open-in-new" :href="challenge.verificationUrl"
                target="_blank" rel="noopener noreferrer">{{ label('打开授权页', 'Open sign-in page') }}</v-btn>
              <v-btn variant="text" @click="stopLogin">{{ label('取消登录', 'Cancel sign-in') }}</v-btn>
            </div>
          </section>
          <section v-else class="signin" :class="{ 'add-other': platform.desktop && roster.desktop?.length && !target }">
            <p class="note" v-if="target">{{ label('请登录原账号，完成后将更新它的授权。', 'Sign in to the original account to renew access.') }}</p>
            <p v-else-if="provider === 'codex'" class="note">{{ label('使用 ChatGPT 账号授权，当前 Codex 客户端的登录保持不变。', 'Sign in with ChatGPT. Your current Codex session stays signed in.') }}</p>
            <p v-else-if="platform.desktop && !roster.desktop?.length" class="note">{{ label('未检测到 WorkBuddy 桌面登录。可直接登录国内版，或在桌面客户端登录后返回。', 'No desktop sign-in detected. Sign in to WorkBuddy China here or return after signing in on the desktop.') }}</p>
            <div class="row">
            <v-btn color="primary" :variant="platform.desktop && roster.desktop?.length && !target ? 'tonal' : 'flat'"
              prepend-icon="mdi-login" :loading="pending === 'start' && !desktopOnly.some(p => p.id === target)"
              :disabled="Boolean(pending) || loading || needsReadback" @click="start(target)">
              {{ platform.desktop && target ? label('重新授权', 'Renew access')
                : platform.desktop && roster.desktop?.length ? label('添加其他国内版账号', 'Add another China account') : label(...platform.signIn) }}
            </v-btn>
            <v-btn v-if="platform.deviceCode" variant="text" size="small" :loading="pending === 'device'"
              :disabled="Boolean(pending) || loading || needsReadback" @click="start(target, 'device')">
              {{ label('跨设备登录', 'Use a device code') }}
            </v-btn>
            </div>
            <v-btn v-if="target && !forSwitch" variant="text" size="small" :disabled="Boolean(pending)" @click="target = undefined">{{ label('改为添加新账号', 'Add a different account') }}</v-btn>
          </section>
          <template v-if="!challenge && !forSwitch">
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
            <v-text-field v-if="roster.accounts.length > 5" v-model="accountSearch" :placeholder="label('搜索账号', 'Search accounts')"
              :aria-label="label('搜索账号', 'Search accounts')" :disabled="Boolean(removing)" prepend-inner-icon="mdi-magnify"
              variant="outlined" density="compact" clearable hide-details />
            <p v-if="!roster.accounts.length" class="note">{{ label('授权成功后，账号会自动出现在这里。', 'Accounts appear here after sign-in.') }}</p>
            <p v-else-if="!visibleAccounts.length" class="note" role="status">{{ label('没有匹配的账号', 'No matching accounts') }}</p>
            <ul v-else class="account-list">
              <li v-for="account in visibleAccounts" :key="account.id">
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
        </div>
      </v-card-text>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.accounts, .signin, .desktop-status { display: grid; gap: 12px; align-content: start; overflow-wrap: anywhere; }
.dialog-heading, .platform-heading { display: flex; align-items: center; gap: 8px; }
.dialog-heading { justify-content: space-between; border-bottom: 1px solid var(--rr-border); padding: 12px 16px 12px 22px; }
.dialog-heading > span { min-width: 0; white-space: normal; overflow-wrap: anywhere; }
.platform-heading { min-height: 40px; }
.platform-heading .back { display: none; }
.account-selector { container: subscription-picker / inline-size; }
.v-card.account-dialog > .v-card-text.account-layout { display: grid; grid-template-columns: 228px minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); padding: 0; overflow: hidden; }
.accounts { overflow-y: auto; padding: 16px 22px 22px; grid-template-columns: minmax(0, 1fr); grid-auto-rows: max-content; }
.accounts:only-child { grid-column: 1 / -1; }
.providers { min-height: 0; display: grid; grid-template-rows: auto minmax(0, 1fr); gap: 12px; border-inline-end: 1px solid var(--rr-border); padding: 16px 14px; }
.platform-list { overflow-y: auto; display: grid; align-content: start; gap: 4px; }
.platform-option { height: 44px; padding: 0 12px; }
.platform-option :deep(.v-btn__content) { display: grid; grid-template-columns: auto 1fr auto; gap: 10px; width: 100%; text-align: start; }
.platform-option span { overflow: hidden; text-overflow: ellipsis; }
@container subscription-picker (max-width: 720px) {
  .short-picker :deep(.v-overlay__content) { --account-panel-height: 348px; }
  .v-card.account-dialog > .v-card-text.account-layout { grid-template-columns: minmax(0, 1fr); }
  .account-layout:not(.show-detail) .accounts, .show-detail .providers { display: none; }
  .platform-heading .back { display: inline-grid; margin-inline-start: -8px; }
  .providers { border: 0; }
  .accounts { padding: 10px 14px 16px; }
}
.desktop-status, .note, small { color: var(--rr-muted); font-size: var(--rr-text-sm); }
.desktop-status { padding: 12px 16px; border-radius: var(--rr-radius-m); background: var(--rr-subtle); }
.desktop-status strong { color: var(--rr-text); font-size: var(--rr-text-md); }
.desktop-title { display: flex; gap: 6px; align-items: center; }
.desktop-status .row + .row { padding-block-start: 10px; border-top: 1px solid var(--rr-border); }
.signin.add-other { background: none; padding: 0; }
.renewal-account { min-width: 0; padding-inline-start: 12px; border-inline-start: 3px solid var(--rr-accent); }
.renewal-account > .note { margin-bottom: 4px; }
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

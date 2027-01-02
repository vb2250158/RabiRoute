<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { readWithSignal } from "../readWithinDeadline";
import { useI18n } from "../i18n/index";
import { peerManagerPath } from "../peerManagerTarget";
import { useCodexDesktopAccount } from "./codexDesktopAccount";
import { useCodexAccountRemoval } from "./codexAccountRemoval";
import { isMediaQuotaSource, type ModelQuotaSource } from "./modelLibraryPresentation";

import MediaQuotaCredentials from "./MediaQuotaCredentials.vue";
import ModelQuotaReadings from "./ModelQuotaReadings.vue";
import SubscriptionAccounts from "./SubscriptionAccounts.vue";
import PelicanBatch from "./PelicanBatch.vue";
import { deletePelicanHistory } from "./pelicanHistory";
import CodexDesktopAutoSwitch from "./CodexDesktopAutoSwitch.vue";
import CodexAccountSync from "./CodexAccountSync.vue";
import { codexProxyMessage, groupQuotaAccounts, type AccountStatus, type QuotaAccount, type QuotaBucket } from "./modelQuotaPresentation";

const props = defineProps<{ serviceName?: string; source?: "codex" | ModelQuotaSource; connectionId?: string; deviceId?: string; fallbackUrl?: string }>();
const emit = defineEmits<{ accounts: [provider: "codex" | "workbuddy", accountId?: string]; codexRemoved: [empty: boolean] }>();
const canManage = computed(() => !props.deviceId && (props.source === "codex-subscription" || props.source === "workbuddy-http"));
const canSync = computed(() => canManage.value && props.source === "codex-subscription" && typeof window !== "undefined" &&
  ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname) && !/relay|rabilink/i.test(window.location.pathname));
const syncOpen = ref(false);
function manage(id?: string) {
  if (!canManage.value || removing.value) return;
  detailsOpen.value = false;
  emit("accounts", props.source === "workbuddy-http" ? "workbuddy" : "codex", id);
}
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const locale = computed(() => isEnglish.value ? "en" : "zh-CN");
const quotaClock = ref(Date.now());
const percent = computed(() => new Intl.NumberFormat(locale.value, { style: "percent", maximumFractionDigits: 1 }));
const accountQuota = computed(() => !!props.source && props.source !== "codex");
const buckets = ref<QuotaBucket[]>([]);
const accounts = ref<QuotaAccount[]>([]);
const quotaLoaded = ref(false);
const switchedSource = ref<QuotaAccount>();
const loading = ref(false);
const failed = ref(false);
const proxyFailure = ref("");
const configurationRequired = ref(false);
const unsupportedHost = ref(false);
const canConfigure = ref(false);
const credentialSource = ref<"none" | "environment" | "saved">("none");
const proxyState = ref("");
const proxyRequests = ref<number>();
const proxyStatus = computed(() => {
  switch (proxyState.value) {
    case "offline": return label("额度来源电脑离线", "Quota host offline");
    case "sign-in": return label("来源电脑需重新登录", "Sign in on the source computer");
    case "unknown": return label("无法匹配上游账号", "Upstream account not found");
    default: return label("暂时无法读取上游额度", "Upstream quota unavailable");
  }
});
function reloadCredentials() {
  request?.abort();
  request = undefined;
  accounts.value = [];
  configurationRequired.value = false;
  void load();
}
const detailsOpen = ref(false);
const desktopVisible = computed(() => canManage.value && props.source === "codex-subscription" &&
  (detailsOpen.value || accounts.value.length === 1));
const { desktop, refreshDesktop, requestSwitch, authorization, authorized } = useCodexDesktopAccount(desktopVisible, label, accounts);
const filter = ref<AccountStatus>();
const groups = computed(() => groupQuotaAccounts(accounts.value, props.source === "codex-subscription"));
const statusLabels = computed<Record<AccountStatus, string>>(() => ({
  remaining: label("有余量", "Remaining"),
  empty: label("已用完", "Exhausted"),
  stale: label("上次记录", "Last known"),
  auth: label("需登录", "Sign in"),
  failed: label("读取失败", "Failed"),
  unknown: label("无数据", "No data"),
}));
const counts = computed<{ key: AccountStatus; count: number; label: string }[]>(() => (Object.keys(groups.value) as AccountStatus[])
  .filter(key => groups.value[key].length)
  .map(key => ({ key, count: groups.value[key].length, label: statusLabels.value[key] })));
const visibleAccounts = computed(() => filter.value && groups.value[filter.value].length
  ? groups.value[filter.value] : accounts.value);
const { removing, remove, removalNotice } = useCodexAccountRemoval(
  account => desktopVisible.value && !desktop.value?.busy && !loading.value && visibleAccounts.value.includes(account),
  id => {
    void deletePelicanHistory(id).catch(() => { /* The roster still excludes the removed account. */ });
    accounts.value = accounts.value.filter(account => account.id !== id);
    if (filter.value && !groups.value[filter.value].length) filter.value = undefined;
    if (accounts.value.length < 2) detailsOpen.value = false;
    if (desktopVisible.value) void refreshDesktop();
    emit("codexRemoved", !accounts.value.length);
  },
  label,
);
const detailsTitle = computed(() => [props.serviceName, label("账号额度", "Account quotas")].filter(Boolean).join(" · "));
const showQuotaLink = computed(() => props.source !== "codex" && isMediaQuotaSource(props.source) && props.fallbackUrl &&
  (configurationRequired.value || failed.value || accounts.value.some(account => account.authorizationRequired || account.unavailable)));
function markQuotaStale(id: string) {
  const account = accounts.value.find(item => item.id === id);
  if (!account) return;
  account.stale = true;
  switchedSource.value = account;
  if (filter.value && !groups.value[filter.value].length) filter.value = undefined;
}
const refreshLabel = computed(() => switchedSource.value && accounts.value.includes(switchedSource.value)
  ? label("需刷新额度", "Refresh quota")
  : failed.value || accounts.value.some(account => account.unavailable || account.stale)
  ? label("重试", "Retry") : label("刷新额度", "Refresh quota"));
let request: AbortController | undefined;
let clockTimer: ReturnType<typeof setTimeout> | undefined;

function updateQuotaClock() {
  clearTimeout(clockTimer);
  if (document.hidden) return;
  quotaClock.value = Date.now();
  clockTimer = setTimeout(updateQuotaClock, 60_000);
}

function resetCountdown(resetsAt: string, expires = false) {
  const reset = Date.parse(resetsAt);
  if (!Number.isFinite(reset)) return expires ? label("到期时间未知", "Expiry time unknown") : label("重置时间未知", "Reset time unknown");
  const remaining = reset - quotaClock.value;
  if (remaining <= 0) return expires ? label("已到期", "Expired") : label("重置时间已到", "Reset time reached");
  const totalMinutes = Math.ceil(remaining / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const parts = [
    days ? label(`${days} 天`, `${days}d`) : "",
    days || hours ? label(`${hours} 小时`, `${hours}h`) : "",
    label(`${minutes} 分钟`, `${minutes}m`),
  ];
  return parts.filter(Boolean).join(" ") + (expires ? label(" 后到期", " until expiry") : label(" 后重置", " until reset"));
}

async function load(preload = false, afterLogin = false) {
  if (afterLogin) {
    request?.abort();
    request = undefined;
  }
  if (!props.source || request || removing.value) return;
  removalNotice.value = undefined;
  if (!preload && !afterLogin) void refreshDesktop();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort("timeout"), 45_000);
  request = controller;
  loading.value = true;
  failed.value = false;
  proxyFailure.value = "";
  unsupportedHost.value = false;
  try {
    const subscription = accountQuota.value;
    let path = "/api/agent/providers/codex/quota";
    if (props.source === "codex-subscription") path = "/api/model-services/codex-subscription-quota";
    else if (subscription) {
      const query = new URLSearchParams({ provider: props.source });
      if (props.connectionId) query.set("connectionId", props.connectionId);
      path = "/api/model-services/provider-quota?" + query;
    }
    const read = (url: string) => readWithSignal(controller.signal, signal =>
      fetch(peerManagerPath(props.deviceId ?? "", url), { cache: "no-store", signal }));
    const decode = (response: Response) => readWithSignal(controller.signal, () => response.json());
    async function previewQuota() {
      try {
        const preview = await read(path + (path.includes("?") ? "&" : "?") + "view=preview");
        if (preview.ok) {
          const body = await decode(preview);
          if (request === controller && !controller.signal.aborted && body.code === 0 && Array.isArray(body.data?.accounts)) {
            accounts.value = body.data.accounts.map((account: QuotaAccount) => ({ ...account, stale: true }));
          }
        }
      } catch { /* The live read can still succeed. */ }
    }
    if (subscription && preload && props.source !== "peer-proxy") void previewQuota();
    const response = await read(path);
    if (request !== controller || controller.signal.aborted) return;
    unsupportedHost.value = response.status === 404 && Boolean(props.deviceId) && props.source !== "codex" && isMediaQuotaSource(props.source);
    if ([401, 403, 404].includes(response.status)) {
      accounts.value = [];
      buckets.value = [];
      switchedSource.value = undefined;
      configurationRequired.value = false;
      canConfigure.value = false;
      proxyRequests.value = undefined;
      throw new Error("QUOTA_ACCESS_UNAVAILABLE");
    }
    const body = await decode(response.ok ? response : response.clone());
    if (request !== controller || controller.signal.aborted) return;
    if (!response.ok || body.code !== 0 || !Array.isArray(subscription ? body.data?.accounts : body.data?.buckets)) {
      if (props.source === "codex-subscription") proxyFailure.value = codexProxyMessage(body.message, label);
      if (body.message === "MODEL_SERVICE_NOT_FOUND" || body.message === "MODEL_SERVICE_LLM_UNAVAILABLE") {
        accounts.value = [];
        configurationRequired.value = false;
      }
      throw new Error("CODEX_QUOTA_UNAVAILABLE");
    }
    updateQuotaClock();
    if (subscription) {
      accounts.value = body.data.accounts;
      switchedSource.value = undefined;
      configurationRequired.value = body.data.configurationRequired === true;
      canConfigure.value = !props.deviceId && body.data.canConfigure === true;
      credentialSource.value = ["environment", "saved"].includes(body.data.credentialSource) ? body.data.credentialSource : "none";
      proxyState.value = body.data.proxyState ?? "";
      proxyRequests.value = Number.isSafeInteger(body.data.requests) ? body.data.requests : undefined;
    }
    else buckets.value = body.data.buckets;
  } catch {
    if (request === controller && (!controller.signal.aborted || controller.signal.reason === "timeout")) {
      failed.value = true;
      accounts.value = accounts.value.map(account => ({ ...account, stale: true }));
    }
  } finally {
    clearTimeout(timeout);
    controller.abort();
    if (request === controller) {
      if (filter.value && !groups.value[filter.value].length) filter.value = undefined;
      if (accounts.value.length < 2) detailsOpen.value = false;
      loading.value = false;
      quotaLoaded.value = true;
      request = undefined;
    }
  }
}

// A reused row may now belong to a different computer or provider.
let pendingSourceRead = false;
watch([() => props.deviceId || "", () => props.source, () => props.connectionId || ""], () => {
  request?.abort();
  request = undefined;
  accounts.value = [];
  buckets.value = [];
  filter.value = undefined;
  switchedSource.value = undefined;
  detailsOpen.value = false;
  syncOpen.value = false;
  proxyFailure.value = "";
  credentialSource.value = "none";
  proxyRequests.value = undefined;
  proxyState.value = "";
  for (const flag of [canConfigure, quotaLoaded, loading, failed, configurationRequired, unsupportedHost]) flag.value = false;
  pendingSourceRead = accountQuota.value && !!removing.value;
  if (accountQuota.value && !pendingSourceRead) void load(true);
});
watch(removing, busy => {
  if (busy || !pendingSourceRead) return;
  pendingSourceRead = false;
  void load(true);
});

async function refreshAfterSync() {
  if (!canSync.value || request || removing.value) return false;
  window.dispatchEvent(new Event("rabi:codex-notes-synced"));
  await load();
  return !failed.value;
}

async function reloadAfterLogin() {
  await load(false, true);
  return !failed.value && !loading.value && !removing.value;
}

function handleToggle(event: Event) {
  if ((event.currentTarget as HTMLDetailsElement).open) void load();
}

function windowName(minutes: number | null): string {
  if (!minutes) return label("额度周期", "Quota window");
  if (minutes % 1440 === 0) return label(`${minutes / 1440} 天`, `${minutes / 1440}d`);
  if (minutes % 60 === 0) return label(`${minutes / 60} 小时`, `${minutes / 60}h`);
  return label(`${minutes} 分钟`, `${minutes}m`);
}

onMounted(() => {
  if (!props.source) return;
  updateQuotaClock();
  document.addEventListener("visibilitychange", updateQuotaClock);
  if (accountQuota.value) void load(true);
});
onBeforeUnmount(() => {
  request?.abort();
  clearTimeout(clockTimer);
  document.removeEventListener("visibilitychange", updateQuotaClock);
});
</script>

<template>
  <div v-if="accountQuota" class="model-quota-summary" :aria-busy="loading">
    <p v-if="loading && !accounts.length" role="status">{{ label("正在查询额度…", "Checking quota…") }}</p>
    <p v-else-if="unsupportedHost" role="status">{{ label("所选电脑还未支持额度查询", "The selected computer does not support quota reads yet") }}</p>
    <p v-else-if="failed && !accounts.length" role="status">{{ proxyFailure || label("暂时无法读取额度", "Could not read quota") }}</p>
    <p v-else-if="configurationRequired" role="status">{{ !canConfigure ? label("请在模型服务电脑上配置额度查询", "Configure quota on the model host")
      : source === "autodl-comfyui" ? label("查询余额需开发者 Token", "Developer token required for balance")
      : label("查询余额和语音包需 AK / SK", "Access keys required for balance and speech packages") }}</p>
    <p v-else-if="source === 'peer-proxy' && !accounts.length" role="status">{{ proxyStatus }}</p>
    <p v-else-if="!accounts.length" role="status">{{ label("没有可查询的账号", "No account available") }}</p>
    <template v-else-if="accounts.length > 1">
      <div class="quota-counts">
        <span v-for="item in counts" :key="item.key" :data-status="item.key">
          {{ item.label }} <b>{{ item.count }}</b>
        </span>
      </div>
      <v-dialog v-model="detailsOpen" :persistent="!!removing" scrollable :max-width="desktop ? 864 : 760"
        :aria-label="detailsTitle" @after-leave="filter = undefined; removalNotice = undefined">
        <template #activator="{ props: activator }">
          <div class="account-links">
          <v-btn v-bind="activator" color="primary" size="small" variant="text" class="quota-details" append-icon="mdi-chevron-right">
            {{ label(`查看 ${accounts.length} 个账号`, `View ${accounts.length} accounts`) }}
          </v-btn>
          <v-btn v-if="canManage" size="small" color="primary" variant="text" prepend-icon="mdi-account-plus-outline" @click="manage()">{{ label("添加账号", "Add account") }}</v-btn>
          <v-btn v-if="canSync" size="small" color="primary" variant="text" prepend-icon="mdi-sync"
            :disabled="loading || !!removing || desktop?.busy" @click="syncOpen = true">{{ label("同步账号", "Sync accounts") }}</v-btn>
          </div>
        </template>
        <v-card :title="detailsTitle">
          <v-alert v-if="proxyFailure" type="warning" variant="tonal" density="compact">{{ proxyFailure }}</v-alert>
          <div class="quota-filters" :inert="!!removing" role="group" :aria-label="label('按额度状态筛选', 'Filter by quota status')">
            <v-btn size="small" :variant="!filter ? 'tonal' : 'text'" :aria-pressed="!filter" color="primary" @click="filter = undefined">
              {{ label("全部", "All") }} {{ accounts.length }}
            </v-btn>
            <v-btn v-for="item in counts" :key="item.key" size="small" color="primary" :aria-pressed="filter === item.key"
              :variant="filter === item.key ? 'tonal' : 'text'" @click="filter = item.key">
              {{ item.label }} {{ item.count }}
            </v-btn>
          </div>
          <v-alert v-if="removalNotice" :type="removalNotice.type" variant="tonal" density="compact" closable
            @click:close="removalNotice = undefined">{{ removalNotice.message }}</v-alert>
          <v-card-text :key="filter" class="quota-scroll">
            <ModelQuotaReadings :accounts="visibleAccounts" :now="quotaClock" :codex="source === 'codex-subscription'" detailed :can-manage="canManage"
              :loading="loading" :removing="removing" @remove="remove"
              :desktop="desktop" @switch="requestSwitch" @signin="manage" @refresh-desktop="refreshDesktop" />
          </v-card-text>
          <v-card-actions class="flex-wrap" :inert="!!removing">
            <v-btn prepend-icon="mdi-refresh" :loading="loading" @click="load()">{{ refreshLabel }}</v-btn>
            <v-btn v-if="canManage" color="primary" prepend-icon="mdi-account-plus-outline" @click="manage()">{{ label("添加账号", "Add account") }}</v-btn>
            <v-btn v-if="canSync" color="primary" prepend-icon="mdi-sync" :disabled="loading || desktop?.busy"
              @click="syncOpen = true">{{ label("同步账号", "Sync accounts") }}</v-btn>
            <PelicanBatch v-if="canManage && source === 'codex-subscription'" :accounts="accounts" :quota-loading="loading" @refresh-quota="load()"
              :desktop="desktop" @switch="requestSwitch" @signin="manage" @refresh-desktop="refreshDesktop" />
            <CodexDesktopAutoSwitch v-if="canManage && source === 'codex-subscription'" :accounts="accounts"
              @quota-stale="markQuotaStale"
              :current-id="desktop?.currentId" :busy="desktop?.busy || !!removing" @refresh-desktop="refreshDesktop()" />
            <v-spacer />
            <v-btn @click="detailsOpen = false">{{ label("关闭", "Close") }}</v-btn>
          </v-card-actions>
        </v-card>
      </v-dialog>
    </template>
    <ModelQuotaReadings v-else :accounts="accounts" :now="quotaClock" :codex="source === 'codex-subscription'" :can-manage="canManage"
      :loading="loading" :removing="removing" @remove="remove"
      :desktop="desktop" @switch="requestSwitch" @signin="manage" @refresh-desktop="refreshDesktop" />
    <v-alert v-if="accounts.length <= 1 && removalNotice" :type="removalNotice.type" variant="tonal" density="compact" closable
      @click:close="removalNotice = undefined">{{ removalNotice.message }}</v-alert>
    <v-btn v-if="canManage && accounts.length <= 1" :disabled="!!removing" class="quota-details" color="primary" size="small" variant="text"
      prepend-icon="mdi-account-plus-outline" @click="manage()">{{ label("添加账号", "Add account") }}</v-btn>
    <v-btn v-if="canSync && accounts.length <= 1" class="quota-details" color="primary" size="small" variant="text"
      prepend-icon="mdi-sync" :disabled="loading || !!removing || desktop?.busy" @click="syncOpen = true">{{ label("同步账号", "Sync accounts") }}</v-btn>
    <SubscriptionAccounts v-if="authorization" initial="codex" :account-id="authorization.id" sign-in for-switch
      @close="authorization = undefined" @authorized="authorized($event, reloadAfterLogin)" />
    <CodexAccountSync v-if="canSync" v-model="syncOpen" :accounts="accounts" :refresh="refreshAfterSync"
      :disabled="loading || !!removing || desktop?.busy" />
    <PelicanBatch v-if="canManage && source === 'codex-subscription' && accounts.length === 1"
      :accounts="accounts" :quota-loading="loading" :desktop="desktop" :disabled="!!removing"
      @refresh-quota="load()" @switch="requestSwitch" @signin="manage" @refresh-desktop="refreshDesktop" />
    <CodexDesktopAutoSwitch v-if="quotaLoaded && canManage && source === 'codex-subscription' && accounts.length <= 1"
      @quota-stale="markQuotaStale"
      :accounts="accounts" :current-id="desktop?.currentId" :busy="desktop?.busy || !!removing" @refresh-desktop="refreshDesktop()" />
    <p v-if="proxyFailure && accounts.length" role="status" class="text-warning">{{ proxyFailure }}</p>
    <p v-if="source === 'peer-proxy' && proxyRequests !== undefined" class="quota-proxy-note">
      <span v-if="proxyState === 'opencode-go'">OpenCode Go · </span>{{ label("本机累计调用", "Calls recorded locally") }} <strong>{{ proxyRequests.toLocaleString(locale) }}</strong>{{ label(" 次", "") }}
    </p>
    <div v-if="showQuotaLink || canConfigure" class="account-links ga-2">
      <MediaQuotaCredentials v-if="canConfigure && !deviceId && connectionId && (source === 'autodl-comfyui' || source === 'volcengine')"
        :key="source + connectionId" :provider="source" :connection-id="connectionId" :credential-source="credentialSource" @saved="reloadCredentials" />
      <a v-if="showQuotaLink" :href="fallbackUrl" target="_blank" rel="noreferrer" class="model-quota-link">
        {{ label("查看用量", "Check usage") }} <v-icon size="12">mdi-open-in-new</v-icon>
      </a>
    </div>
    <v-btn variant="text" size="small" icon="mdi-refresh" :disabled="!!removing" :loading="loading" class="model-quota-refresh"
      :title="refreshLabel" :aria-label="[serviceName, refreshLabel].filter(Boolean).join(' · ')" @click="load()" />
  </div>
  <details v-else class="model-quota" @toggle="handleToggle">
    <summary>{{ label("额度", "Quota") }}</summary>
    <div class="model-quota-content">
      <p v-if="!source">{{ label("暂无可查询的额度和刷新时间。", "Quota and reset times are unavailable for this service.") }}</p>
      <template v-else>
        <p v-if="loading" role="status">{{ label("正在查询额度…", "Checking quota…") }}</p>
        <div v-else-if="failed" class="d-flex flex-wrap align-center ga-2">
          <p role="status">{{ label("暂时无法读取额度。", "Could not read quota.") }}</p>
          <v-btn variant="text" density="compact" size="small" @click="load()">{{ label("重试", "Retry") }}</v-btn>
        </div>
        <p v-else-if="!buckets.length" role="status">{{ label("当前账号暂无可查询的额度。", "No quota is available for this account.") }}</p>
        <template v-else>
          <p class="model-quota-note">{{ label("Codex CLI 当前登录账号", "Signed-in Codex CLI account") }}</p>
          <section v-for="bucket in buckets" :key="bucket.id" class="model-quota-bucket">
            <h3 v-if="buckets.length > 1 || bucket.name">{{ bucket.name || (bucket.id === "codex" ? "Codex" : bucket.id) }}</h3>
            <dl v-for="(window, index) in bucket.windows" :key="index" class="model-quota-window">
              <div><dt>{{ label("周期", "Window") }}</dt><dd>{{ windowName(window.durationMinutes) }}</dd></div>
              <div><dt>{{ label("剩余", "Remaining") }}</dt><dd>{{ percent.format(window.remainingPercent / 100) }}</dd></div>
              <div><dt>{{ label("下次刷新", "Next reset") }}</dt><dd>
                <time v-if="window.resetsAt" :datetime="window.resetsAt">{{ resetCountdown(window.resetsAt) }}</time>
                <span v-else>{{ label("未知", "Unknown") }}</span>
              </dd></div>
            </dl>
          </section>
        </template>
      </template>
    </div>
  </details>
</template>

<style scoped>
.model-quota summary { width: fit-content; cursor: pointer; font-weight: 600; }
.model-quota-content, .model-quota-bucket { display: grid; gap: 8px; }
.model-quota-content { margin-block-start: 8px; }
.model-quota p, .model-quota h3, .model-quota dl, .model-quota dd { margin: 0; }
.model-quota h3 { font-size: 14px; }
.model-quota-window { display: flex; flex-wrap: wrap; gap: 8px 20px; padding: 8px 10px; background: var(--rr-input); border-radius: 6px; }
.model-quota-window dt, .model-quota-note { font-size: 12px; color: var(--rr-muted-soft); }
.model-quota-window dd { font-weight: 600; font-variant-numeric: tabular-nums; }
.model-quota-summary { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 8px; align-items: center; }
.model-quota-summary > :not(.model-quota-refresh) { grid-column: 1; }
.model-quota-summary p { margin: 0; }
.account-links { display: flex; align-items: center; flex-wrap: wrap; }
.quota-counts, .quota-filters { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 14px; }
.quota-counts span { white-space: nowrap; }
.quota-counts b { font-size: var(--rr-text-md); font-variant-numeric: tabular-nums; color: var(--rr-heading); }
.quota-counts [data-status="remaining"] b { color: var(--rr-accent-text); }
.quota-counts [data-status="failed"] b, .quota-counts [data-status="auth"] b { color: var(--rr-error-text); }
.quota-counts [data-status="stale"] b { color: var(--rr-warning-text); }
.quota-details { justify-self: start; margin-inline-start: -10px; }
.quota-filters { padding: 4px 16px 12px; gap: 4px; border-bottom: 1px solid var(--rr-border); }
.v-dialog .v-card > .v-card-text.quota-scroll { overscroll-behavior: contain; padding-block: 0; }
.quota-proxy-note { color: var(--rr-muted); }
.quota-proxy-note strong { color: var(--rr-accent-text); }
.model-quota-link { justify-self: start; color: var(--rr-accent); text-decoration: none; }
.model-quota-link:hover, .model-quota-link:focus-visible { text-decoration: underline; }
.model-quota-refresh { grid-column: 2; grid-row: 1 / span 2; justify-self: end; }
</style>

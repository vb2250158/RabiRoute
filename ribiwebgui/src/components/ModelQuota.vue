<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "../i18n/index";
import { peerManagerPath } from "../peerManagerTarget";
import { isMediaQuotaSource, type ModelQuotaSource } from "./modelLibraryPresentation";

type QuotaWindow = { remainingPercent: number; durationMinutes: number | null; resetsAt: string | null };
type QuotaBucket = { id: string; name: string | null; windows: QuotaWindow[] };
type QuotaCredit = { remaining: number; resetsAt: string | null; expiresAt?: string; unit?: "cny" | "characters" };
type QuotaAccount = { number: number; id?: string; username?: string | null; buckets: QuotaBucket[]; credits?: QuotaCredit[]; unavailable?: boolean;
  stale?: boolean; authorizationRequired?: boolean };

const props = defineProps<{ source?: "codex" | ModelQuotaSource; connectionId?: string; deviceId?: string; fallbackUrl?: string }>();
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const locale = computed(() => isEnglish.value ? "en" : "zh-CN");
const quotaClock = ref(Date.now());
const percent = computed(() => new Intl.NumberFormat(locale.value, { style: "percent", maximumFractionDigits: 1 }));
const points = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 }));
const cny = computed(() => new Intl.NumberFormat(locale.value, { style: "currency", currency: "CNY", maximumFractionDigits: 3 }));
const accountQuota = computed(() => !!props.source && props.source !== "codex");
const buckets = ref<QuotaBucket[]>([]);
const accounts = ref<QuotaAccount[]>([]);
const loading = ref(false);
const failed = ref(false);
const configurationRequired = ref(false);
const unsupportedHost = ref(false);
const showQuotaLink = computed(() => props.source !== "codex" && isMediaQuotaSource(props.source) && props.fallbackUrl &&
  (configurationRequired.value || failed.value || accounts.value.some(account => account.authorizationRequired || account.unavailable)));
const refreshLabel = computed(() => failed.value || accounts.value.some(account => account.unavailable || account.stale)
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

async function load(preload = false) {
  if (!props.source || request) return;
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  failed.value = false;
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
    const read = (url: string) => fetch(peerManagerPath(props.deviceId ?? "", url), { cache: "no-store", signal: controller.signal });
    if (subscription && preload) {
      try {
        const preview = await read(path + (path.includes("?") ? "&" : "?") + "view=preview");
        if (preview.ok) {
          const body = await preview.json();
          if (body.code === 0 && Array.isArray(body.data?.accounts) && !controller.signal.aborted) accounts.value = body.data.accounts;
        }
      } catch { /* The live read can still succeed. */ }
    }
    const response = await read(path);
    if ([401, 403, 404].includes(response.status)) { accounts.value = []; configurationRequired.value = false; }
    unsupportedHost.value = response.status === 404 && Boolean(props.deviceId) && props.source !== "codex" && isMediaQuotaSource(props.source);
    const body = await response.json();
    if (!response.ok || body.code !== 0 || !Array.isArray(subscription ? body.data?.accounts : body.data?.buckets)) {
      if (body.message === "MODEL_SERVICE_NOT_FOUND" || body.message === "MODEL_SERVICE_LLM_UNAVAILABLE") accounts.value = [];
      throw new Error("CODEX_QUOTA_UNAVAILABLE");
    }
    if (controller.signal.aborted) return;
    updateQuotaClock();
    if (subscription) {
      accounts.value = body.data.accounts;
      configurationRequired.value = body.data.configurationRequired === true;
    }
    else buckets.value = body.data.buckets;
  } catch {
    if (!controller.signal.aborted) {
      failed.value = true;
      accounts.value = accounts.value.map(account => ({ ...account, stale: true }));
    }
  } finally {
    if (request === controller) {
      loading.value = false;
      request = undefined;
    }
  }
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

function quotaTone(remainingPercent: number): "empty" | "low" | "normal" {
  if (remainingPercent <= 0) return "empty";
  if (remainingPercent <= 15) return "low";
  return "normal";
}

function abbreviate(value: string, first: number, last: number): string {
  const characters = Array.from(value);
  if (characters.length <= first + last) return value;
  return characters.slice(0, first).join("") + "…" + characters.slice(-last).join("");
}

function accountDisplayName(username: string): string {
  const [local, domain, extra] = username.split("@");
  if (local && domain && extra === undefined) return abbreviate(local, 3, 2) + "@" + abbreviate(domain, 2, 2);
  return abbreviate(username, 3, 3);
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
    <p v-else-if="failed && !accounts.length" role="status">{{ label("暂时无法读取额度", "Could not read quota") }}</p>
    <p v-else-if="configurationRequired" role="status">{{ label("模型服务电脑未配置额度查询凭据", "Quota credentials are missing on the model host") }}</p>
    <p v-else-if="!accounts.length" role="status">{{ label("没有可查询的账号", "No account available") }}</p>
    <section v-for="account in accounts" :key="account.id ?? account.number" class="model-quota-account">
      <strong v-if="source === 'codex-subscription'" class="model-quota-account-name">{{ account.username ? accountDisplayName(account.username) : label("用户名未提供", "Username unavailable") }}</strong>
      <strong v-else-if="accounts.length > 1" class="model-quota-account-name">{{ label(`订阅账号 ${account.number}`, `Account ${account.number}`) }}</strong>
      <p v-if="account.authorizationRequired" class="model-quota-unavailable">{{ label("需要重新登录或检查密钥", "Sign in again or check the key") }}</p>
      <p v-else-if="account.unavailable" class="model-quota-unavailable">{{ label("暂时无法读取", "Unavailable") }}</p>
      <p v-else-if="!account.buckets.length && !account.credits?.length">{{ label("暂无可查询的额度", "No quota data") }}</p>
      <p v-else-if="account.stale" class="model-quota-note model-quota-stale">{{ label("上次读取的额度", "Last known quota") }}</p>
      <p v-for="(credit, index) in account.credits" :key="index" class="model-quota-reading">
        <span v-if="credit.unit === 'cny'">{{ label("账户余额", "Account balance") }} <strong class="model-quota-credit">{{ cny.format(credit.remaining) }}</strong></span>
        <span v-else-if="credit.unit === 'characters'">{{ label("资源包剩余", "Package remaining") }} <strong class="model-quota-credit">{{ points.format(credit.remaining) }}</strong> {{ label("字符", "characters") }}</span>
        <span v-else-if="isEnglish"><strong class="model-quota-credit">{{ points.format(credit.remaining) }}</strong> credits left</span>
        <span v-else>剩余 <strong class="model-quota-credit">{{ points.format(credit.remaining) }}</strong> 积分</span>
        <time v-if="credit.resetsAt" class="model-quota-reset" :datetime="credit.resetsAt">
          {{ resetCountdown(credit.resetsAt) }}
        </time>
        <time v-else-if="credit.expiresAt" class="model-quota-reset" :datetime="credit.expiresAt">
          {{ resetCountdown(credit.expiresAt, true) }}
        </time>
      </p>
      <div v-for="bucket in account.buckets" :key="bucket.id">
        <p v-if="bucket.name">{{ bucket.name }}</p>
        <p v-for="(window, index) in bucket.windows" :key="index" class="model-quota-period" :data-tone="quotaTone(window.remainingPercent)">
          <span class="model-quota-reading">
            <span class="model-quota-balance">{{ windowName(window.durationMinutes) }}
              {{ label("剩余", "left") }} <strong class="model-quota-percent">{{ percent.format(window.remainingPercent / 100) }}</strong>
            </span>
            <time v-if="window.resetsAt" class="model-quota-reset" :datetime="window.resetsAt">
              {{ resetCountdown(window.resetsAt) }}
            </time>
          </span>
          <meter min="0" max="100" :value="window.remainingPercent"
            :aria-label="windowName(window.durationMinutes) + ' · ' + label('剩余额度', 'Quota remaining')" />
        </p>
      </div>
    </section>
    <a v-if="showQuotaLink" :href="fallbackUrl" target="_blank" rel="noreferrer" class="model-quota-link">
      {{ label("查看用量", "Check usage") }} <v-icon size="12">mdi-open-in-new</v-icon>
    </a>
    <v-btn variant="text" density="compact" size="small" prepend-icon="mdi-refresh" :loading="loading" class="model-quota-refresh" @click="load()">
      {{ refreshLabel }}
    </v-btn>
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
.model-quota-summary { display: grid; gap: 6px; }
.model-quota-summary p { margin: 0; }
.model-quota-account { min-width: 0; }
.model-quota-account-name { color: var(--rr-text); overflow-wrap: anywhere; }
.model-quota-stale { color: var(--rr-warning-text); }
.model-quota-unavailable { color: var(--rr-warning-text); }
.model-quota-reading {
  display: flex; flex-wrap: wrap; gap: 0 8px; font-variant-numeric: tabular-nums;
}
.model-quota-period {
  --quota-fill: var(--rr-accent);
  --quota-number: var(--rr-text);
  display: grid; justify-items: start; gap: 2px; padding-block-end: 4px;
}
.model-quota-period[data-tone="low"] { --quota-fill: var(--rr-warning-text); --quota-number: var(--rr-warning-text); }
.model-quota-period[data-tone="empty"] { --quota-number: var(--rr-error-text); }
.model-quota-percent { color: var(--quota-number); }
.model-quota-balance { white-space: nowrap; }
.model-quota-period meter { appearance: none; inline-size: min(100%, 20rem); block-size: 4px; margin: 0; }
.model-quota-period meter::-webkit-meter-bar { background: var(--rr-border); border: none; border-radius: 4px; }
.model-quota-period meter::-webkit-meter-optimum-value { background: var(--quota-fill); border-radius: 4px; }
.model-quota-period meter::-moz-meter-bar { background: var(--quota-fill); border-radius: 4px; }
.model-quota-reset { color: var(--rr-muted-soft); }
.model-quota-credit { color: var(--rr-text); }
.model-quota-link { justify-self: start; color: var(--rr-accent); text-decoration: none; }
.model-quota-link:hover, .model-quota-link:focus-visible { text-decoration: underline; }
.model-quota-refresh { justify-self: start; margin-inline-start: -8px; }
</style>

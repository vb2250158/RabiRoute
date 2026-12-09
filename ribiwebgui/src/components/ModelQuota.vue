<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "../i18n/index";
import type { ModelQuotaSource } from "./modelLibraryPresentation";

type QuotaWindow = { remainingPercent: number; durationMinutes: number | null; resetsAt: string | null };
type QuotaBucket = { id: string; name: string | null; windows: QuotaWindow[] };
type QuotaCredit = { remaining: number; resetsAt: string | null };
type QuotaAccount = { number: number; id?: string; username?: string | null; buckets: QuotaBucket[]; credits?: QuotaCredit[]; unavailable?: boolean;
  stale?: boolean; authorizationRequired?: boolean };

const props = defineProps<{ source?: "codex" | ModelQuotaSource; connectionId?: string }>();
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const locale = computed(() => isEnglish.value ? "en" : "zh-CN");
const dateTime = computed(() => new Intl.DateTimeFormat(locale.value, {
  year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short"
}));
const shortDateTime = computed(() => new Intl.DateTimeFormat(locale.value, {
  month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit"
}));
const percent = computed(() => new Intl.NumberFormat(locale.value, { style: "percent", maximumFractionDigits: 1 }));
const points = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 }));
const accountQuota = computed(() => !!props.source && props.source !== "codex");
const buckets = ref<QuotaBucket[]>([]);
const accounts = ref<QuotaAccount[]>([]);
const loading = ref(false);
const failed = ref(false);
const refreshLabel = computed(() => failed.value || accounts.value.some(account => account.unavailable || account.stale)
  ? label("重试", "Retry") : label("刷新额度", "Refresh quota"));
let request: AbortController | undefined;

async function load(preload = false) {
  if (!props.source || request) return;
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  failed.value = false;
  try {
    const subscription = accountQuota.value;
    let path = "/api/agent/providers/codex/quota";
    if (props.source === "codex-subscription") path = "/api/model-services/codex-subscription-quota";
    else if (subscription) {
      const query = new URLSearchParams({ provider: props.source });
      if (props.connectionId) query.set("connectionId", props.connectionId);
      path = "/api/model-services/provider-quota?" + query;
    }
    const read = (url: string) => fetch(url, { cache: "no-store", signal: controller.signal });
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
    if ([401, 403, 404].includes(response.status)) accounts.value = [];
    const body = await response.json();
    if (!response.ok || body.code !== 0 || !Array.isArray(subscription ? body.data?.accounts : body.data?.buckets)) {
      if (body.message === "MODEL_SERVICE_NOT_FOUND" || body.message === "MODEL_SERVICE_LLM_UNAVAILABLE") accounts.value = [];
      throw new Error("CODEX_QUOTA_UNAVAILABLE");
    }
    if (controller.signal.aborted) return;
    if (subscription) accounts.value = body.data.accounts;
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

onMounted(() => { if (accountQuota.value) void load(true); });
onBeforeUnmount(() => request?.abort());
</script>

<template>
  <div v-if="accountQuota" class="model-quota-summary" :aria-busy="loading">
    <p v-if="loading && !accounts.length" role="status">{{ label("正在查询额度…", "Checking quota…") }}</p>
    <p v-else-if="failed && !accounts.length" role="status">{{ label("暂时无法读取额度", "Could not read quota") }}</p>
    <p v-else-if="!accounts.length" role="status">{{ label("没有可查询的账号", "No account available") }}</p>
    <section v-for="account in accounts" :key="account.id ?? account.number" class="model-quota-account">
      <strong v-if="source === 'codex-subscription'" class="model-quota-account-name">{{ account.username ? accountDisplayName(account.username) : label("用户名未提供", "Username unavailable") }}</strong>
      <strong v-else-if="accounts.length > 1" class="model-quota-account-name">{{ label(`订阅账号 ${account.number}`, `Account ${account.number}`) }}</strong>
      <p v-if="account.authorizationRequired" class="model-quota-unavailable">{{ label("需要重新登录或检查密钥", "Sign in again or check the key") }}</p>
      <p v-else-if="account.unavailable" class="model-quota-unavailable">{{ label("暂时无法读取", "Unavailable") }}</p>
      <p v-else-if="!account.buckets.length && !account.credits?.length">{{ label("暂无可查询的额度", "No quota data") }}</p>
      <p v-else-if="account.stale" class="model-quota-note model-quota-stale">{{ label("上次读取的额度", "Last known quota") }}</p>
      <p v-for="(credit, index) in account.credits" :key="index" class="model-quota-reading">
        <span v-if="isEnglish"><strong class="model-quota-credit">{{ points.format(credit.remaining) }}</strong> credits left</span>
        <span v-else>剩余 <strong class="model-quota-credit">{{ points.format(credit.remaining) }}</strong> 积分</span>
        <time v-if="credit.resetsAt" class="model-quota-reset" :datetime="credit.resetsAt" :title="dateTime.format(new Date(credit.resetsAt))">
          {{ label("重置", "Resets") }} {{ shortDateTime.format(new Date(credit.resetsAt)) }}
        </time>
      </p>
      <div v-for="bucket in account.buckets" :key="bucket.id">
        <p v-if="bucket.name">{{ bucket.name }}</p>
        <p v-for="(window, index) in bucket.windows" :key="index" class="model-quota-reading" :data-tone="quotaTone(window.remainingPercent)">
          <span>{{ windowName(window.durationMinutes) }} <span class="model-quota-balance">
            {{ label("剩余", "left") }} <strong class="model-quota-percent">{{ percent.format(window.remainingPercent / 100) }}</strong>
            <meter min="0" max="100" :value="window.remainingPercent"
              :aria-label="windowName(window.durationMinutes) + ' · ' + label('剩余额度', 'Quota remaining')" />
          </span></span>
          <time v-if="window.resetsAt" class="model-quota-reset" :datetime="window.resetsAt" :title="dateTime.format(new Date(window.resetsAt))">
            {{ label("重置", "Resets") }} {{ shortDateTime.format(new Date(window.resetsAt)) }}
          </time>
        </p>
      </div>
    </section>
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
              <div><dt>{{ label("下次刷新", "Next reset") }}</dt><dd>{{ window.resetsAt ? dateTime.format(new Date(window.resetsAt)) : label("未知", "Unknown") }}</dd></div>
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
.model-quota-summary { display: grid; justify-items: start; gap: 6px; }
.model-quota-summary p { margin: 0; }
.model-quota-account { min-width: 0; }
.model-quota-account-name { color: var(--rr-text); overflow-wrap: anywhere; }
.model-quota-stale { color: var(--rr-warning-text); }
.model-quota-unavailable { color: var(--rr-warning-text); }
.model-quota-reading {
  --quota-fill: var(--rr-accent);
  --quota-number: var(--rr-text);
  display: flex; flex-wrap: wrap; gap: 0 8px; font-variant-numeric: tabular-nums;
}
.model-quota-reading[data-tone="low"] { --quota-fill: var(--rr-warning-text); --quota-number: var(--rr-warning-text); }
.model-quota-reading[data-tone="empty"] { --quota-number: var(--rr-error-text); }
.model-quota-percent { color: var(--quota-number); }
.model-quota-balance { position: relative; display: inline-block; white-space: nowrap; }
.model-quota-balance meter { appearance: none; position: absolute; inset-inline: 0; inset-block-end: 0; width: 100%; height: 3px; }
.model-quota-balance meter::-webkit-meter-bar { background: var(--rr-border); border: none; border-radius: 4px; }
.model-quota-balance meter::-webkit-meter-optimum-value { background: var(--quota-fill); border-radius: 4px; }
.model-quota-balance meter::-moz-meter-bar { background: var(--quota-fill); border-radius: 4px; }
.model-quota-reset { color: var(--rr-muted-soft); }
.model-quota-credit { color: var(--rr-text); }
.model-quota-refresh { margin-inline-start: -8px; }
</style>

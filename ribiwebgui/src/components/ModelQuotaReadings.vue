<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "../i18n/index";
import type { QuotaAccount } from "./modelQuotaPresentation";
import type { DesktopAccountView } from "./codexDesktopAccount";
import RrStatusBadge from "./ui/RrStatusBadge.vue";

const props = defineProps<{ accounts: QuotaAccount[]; now: number; codex: boolean; detailed?: boolean; canManage?: boolean; desktop?: DesktopAccountView }>();
const emit = defineEmits<{ signin: [id?: string]; switch: [account: QuotaAccount] }>();
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const accountName = (account: QuotaAccount) => account.username || label("账号 ", "Account ") + account.number;
const orderedAccounts = computed(() => {
  const id = props.desktop?.currentId;
  const current = id && props.accounts.find(account => account.id === id);
  return current ? [current, ...props.accounts.filter(account => account !== current)] : props.accounts;
});
const locale = computed(() => isEnglish.value ? "en" : "zh-CN");
const percent = computed(() => new Intl.NumberFormat(locale.value, { style: "percent", maximumFractionDigits: 1 }));
const points = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 }));
const cny = computed(() => new Intl.NumberFormat(locale.value, { style: "currency", currency: "CNY", maximumFractionDigits: 3 }));
function resetCountdown(resetsAt: string, expires = false) {
  const reset = Date.parse(resetsAt);
  if (!Number.isFinite(reset)) return expires ? label("到期时间未知", "Expiry time unknown") : label("重置时间未知", "Reset time unknown");
  const remaining = reset - props.now;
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

</script>

<template>
  <div class="quota-readings" :class="{ 'quota-detail': detailed, 'quota-with-desktop': desktop?.supported || desktop?.currentId }">
    <div v-if="desktop?.message" role="status" class="desktop-notice" :class="{ 'text-warning': desktop.error }">
      <v-progress-circular v-if="desktop.busy" indeterminate size="16" width="2" color="primary" />
      <span>{{ desktop.message }}</span>
      <v-btn v-if="desktop.retryLogin" size="small" color="primary" variant="text" @click="emit('signin', desktop.retryLogin)">
        {{ label("重新登录", "Sign in again") }}
      </v-btn>
    </div>
    <section v-for="account in orderedAccounts" :key="account.id ?? account.number" class="model-quota-account">
      <strong v-if="codex" class="model-quota-account-name">{{ accountName(account) }}</strong>
      <strong v-else-if="detailed" class="model-quota-account-name">{{ label(`订阅账号 ${account.number}`, `Account ${account.number}`) }}</strong>
      <div class="account-windows">
        <p v-if="account.authorizationRequired" class="model-quota-unavailable">
          {{ codex ? label("该账号需要重新授权", "Authorization required") : label("需要重新登录或检查密钥", "Sign in again or check the key") }}
          <v-btn v-if="canManage" variant="text" size="small" color="primary" @click="emit('signin', account.id)">
            {{ label("重新登录", "Sign in again") }}
          </v-btn>
        </p>
        <p v-else-if="account.unavailable" class="model-quota-unavailable">{{ label("读取失败，请重试", "Could not read quota. Retry") }}</p>
        <p v-else-if="!account.buckets.length && !account.credits?.length">{{ label("暂无可查询的额度", "No quota data") }}</p>
        <p v-else-if="account.stale" class="model-quota-stale">{{ label("上次记录", "Last known quota") }}</p>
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
      </div>
      <div v-if="desktop && account.id && (desktop.supported || account.id === desktop.currentId)" class="quota-desktop-action">
        <RrStatusBadge v-if="account.id === desktop.currentId && !desktop.busy" tone="success" :label="label('当前使用', 'In use')" />
        <v-btn v-else-if="desktop.supported && !account.authorizationRequired && account.id !== desktop.retryLogin" size="small" color="secondary" variant="tonal" prepend-icon="mdi-swap-horizontal"
          :aria-label="label('切换到 ', 'Switch to ') + accountName(account)"
          :disabled="desktop.busy" :loading="desktop.pending === account.id" @click="emit('switch', account)">
          {{ label("切换", "Switch") }}
        </v-btn>
      </div>
    </section>
  </div>
</template>

<style scoped>
.quota-readings p { margin: 0; }
.quota-readings { font-size: var(--rr-text-sm); color: var(--rr-muted); }
.quota-detail { container-type: inline-size; }
.quota-detail .model-quota-account {
  display: grid;
  grid-template-columns: minmax(0, 3fr) minmax(0, 4fr);
  align-items: center;
  gap: 6px 16px;
  padding-block: 12px;
}
.quota-detail .model-quota-account + .model-quota-account { border-top: 1px solid var(--rr-border); }
.desktop-notice { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; padding-block: 8px; overflow-wrap: anywhere; }
.quota-detail .desktop-notice { position: sticky; top: 0; z-index: 1; background: var(--rr-surface); }
.quota-detail.quota-with-desktop .model-quota-account { grid-template-columns: minmax(0, 3fr) minmax(0, 4fr) 108px; }
.quota-desktop-action { display: flex; justify-content: flex-end; }
.quota-readings:not(.quota-detail) .quota-desktop-action { margin-top: 6px; justify-content: flex-start; }
@container (max-width: 580px) {
  .quota-detail.quota-with-desktop .model-quota-account { grid-template-columns: minmax(0, 1fr) auto; }
  .quota-with-desktop .quota-desktop-action { grid-column: 2; grid-row: 1; }
  .quota-with-desktop .account-windows { grid-column: 1 / -1; }
}
@container (max-width: 510px) {
  .quota-detail .model-quota-account { grid-template-columns: minmax(0, 1fr); }
}
.account-windows { display:grid; gap:8px; min-width:0; }
.quota-detail .model-quota-period meter { inline-size: 100%; }
.quota-detail .model-quota-reading { justify-content: space-between; }
.model-quota-account { min-width: 0; }
.model-quota-account-name { color: var(--rr-text); word-break: break-all; text-wrap: balance; }
.model-quota-stale { display:inline-block; width:fit-content; max-width:100%; padding:2px 6px; border-radius:var(--rr-radius-s); color:var(--rr-warning-text); background:var(--rr-warning-surface); }
.model-quota-unavailable { color: var(--rr-warning-text); }
.model-quota-reading {
  width:100%; display:flex; align-items:baseline; justify-content:space-between; flex-wrap:wrap; gap:2px 8px; font-variant-numeric:tabular-nums;
}
.model-quota-period {
  --quota-fill: var(--rr-accent);
  --quota-number: var(--rr-accent-text);
  display:grid; grid-template-columns:minmax(0,1fr); justify-items:start; gap:5px; padding-block:3px;
}
.model-quota-period[data-tone="low"] { --quota-fill: var(--rr-warning-text); --quota-number: var(--rr-warning-text); }
.model-quota-period[data-tone="empty"] { --quota-fill:var(--rr-error-text); --quota-number:var(--rr-error-text); }
.model-quota-percent { color:var(--quota-number); font-size:15px; font-weight:650; }
.model-quota-balance { overflow-wrap:anywhere; }
.model-quota-period meter { appearance: none; inline-size: 100%; block-size: 6px; margin: 0; }
.model-quota-period meter::-webkit-meter-bar { background: var(--rr-border); border: none; border-radius: var(--rr-radius-s); }
.model-quota-period meter::-webkit-meter-optimum-value { background: var(--quota-fill); border-radius: var(--rr-radius-s); }
.model-quota-period meter::-moz-meter-bar { background: var(--quota-fill); border-radius: var(--rr-radius-s); }
.model-quota-reset { color:var(--rr-muted); font-size:12px; }
.model-quota-credit { color: var(--rr-text); }
</style>

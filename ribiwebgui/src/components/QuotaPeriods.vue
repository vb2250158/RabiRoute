<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "../i18n/index";
import { quotaCountdown, quotaTone, quotaWindowName, type QuotaBucket } from "./modelQuotaPresentation";

defineProps<{ windows: QuotaBucket["windows"]; now: number }>();
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const percent = computed(() => new Intl.NumberFormat(isEnglish.value ? "en" : "zh-CN", { style: "percent", maximumFractionDigits: 1 }));
</script>

<template>
  <p v-for="(window, index) in windows" :key="index" class="model-quota-period" :data-tone="quotaTone(window.remainingPercent)">
    <span class="model-quota-reading">
      <span class="model-quota-balance">{{ quotaWindowName(window.durationMinutes, label) }}
        {{ label("剩余", "left") }} <strong class="model-quota-percent">{{ percent.format(window.remainingPercent / 100) }}</strong>
      </span>
      <time v-if="window.resetsAt" class="model-quota-reset" :datetime="window.resetsAt">
        {{ quotaCountdown(window.resetsAt, now, label) }}
      </time>
      <span v-else class="model-quota-reset">{{ label("重置时间未知", "Reset time unknown") }}</span>
    </span>
    <meter min="0" max="100" :value="window.remainingPercent"
      :aria-label="quotaWindowName(window.durationMinutes, label) + ' · ' + label('剩余额度', 'Quota remaining')" />
  </p>
</template>

<style scoped>
.model-quota-reading {
  width:100%; display:flex; align-items:baseline; justify-content:space-between; flex-wrap:wrap; gap:2px 8px; font-variant-numeric:tabular-nums;
}
.model-quota-period {
  --quota-fill: var(--rr-accent);
  --quota-number: var(--rr-accent-text);
  margin:0; color:var(--rr-muted); font-size:var(--rr-text-sm);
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
</style>

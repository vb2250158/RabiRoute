<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "../i18n/index";
import { codexQuotaWindows, quotaTone, quotaWindowName, type QuotaAccount } from "./modelQuotaPresentation";

const props = defineProps<{ account?: QuotaAccount }>();
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const windows = computed(() => codexQuotaWindows(props.account));
const percent = computed(() => new Intl.NumberFormat(isEnglish.value ? "en" : "zh-CN", { style: "percent", maximumFractionDigits: 1 }));
</script>

<template>
  <span class="codex-quota">
    <template v-if="windows.length">
      <span :class="{ 'text-warning': account?.stale }">{{ account?.stale ? label("上次额度", "Last known") : label("剩余额度", "Quota left") }}</span>
      <span v-for="(item, index) in windows" :key="index" class="quota-value">
        <span v-if="item.durationMinutes">{{ quotaWindowName(item.durationMinutes, label) }}</span>
        <b :data-tone="quotaTone(item.remainingPercent)">{{ percent.format(item.remainingPercent / 100) }}</b>
      </span>
    </template>
    <template v-else>{{ label("额度未知", "Quota unknown") }}</template>
  </span>
</template>

<style scoped>
.codex-quota { display:inline-flex; flex-wrap:wrap; align-items:baseline; gap:2px 8px; color:var(--rr-muted); font-size:var(--rr-text-sm); }
.quota-value { display:inline-flex; gap:4px; align-items:baseline; white-space:nowrap; font-variant-numeric:tabular-nums; }
.quota-value b { color:var(--rr-accent-text); }
.quota-value b[data-tone="low"] { color:var(--rr-warning-text); }
.quota-value b[data-tone="empty"] { color:var(--rr-error-text); }
</style>

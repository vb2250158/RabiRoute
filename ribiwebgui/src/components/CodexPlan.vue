<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "../i18n/index";
import type { QuotaAccount } from "./modelQuotaPresentation";
const props = defineProps<{ account?: QuotaAccount }>();
const { isEnglish } = useI18n();
const saved = computed(() => props.account?.planFromLogin || props.account?.stale);
const title = computed(() => {
  const plan = props.account?.plan?.trim();
  if (!plan) return isEnglish.value ? "Unknown" : "未知";
  if (/^pro[ _-]?max$/i.test(plan)) return "Pro Max";
  return plan.replace(/[_-]/g, " ").replace(/\b[a-z]/g, c => c.toUpperCase());
});
</script>
<template>
  <span class="tier" :data-plan="title.toLowerCase()" :title="saved ? (isEnglish ? 'Last known plan' : '上次记录的会员类型') : title">
    <v-icon v-if="title==='Pro Max'" icon="mdi-crown-outline" size="14" />
    <v-icon v-else-if="title==='Pro'" icon="mdi-star-four-points" size="12" />
    <v-icon v-else-if="title==='Plus'" icon="mdi-plus-circle-outline" size="13" />
    {{ title }}{{ saved && account?.plan ? (isEnglish ? ' · saved' : ' · 上次') : '' }}
  </span>
</template>
<style scoped>
.tier { display:inline-flex; align-items:center; justify-content:center; gap:4px; padding:2px 8px; font-size:11px; line-height:16px; font-weight:700; border:1px solid var(--rr-border); color:var(--rr-muted); background:rgba(var(--v-theme-on-surface),.04); border-radius:6px; white-space:nowrap; width:fit-content; }
.tier[data-plan="plus"] { --tier-color: var(--v-theme-info); }
.tier[data-plan="pro"] { --tier-color: var(--v-theme-secondary); }
.tier[data-plan="pro max"] { --tier-color: var(--v-theme-warning); }
.tier:is([data-plan="team"],[data-plan="business"],[data-plan="enterprise"]) { --tier-color: var(--v-theme-success); }
.tier:is([data-plan="plus"],[data-plan="pro"],[data-plan="pro max"],[data-plan="team"],[data-plan="business"],[data-plan="enterprise"]) {
  color:color-mix(in srgb, rgb(var(--v-theme-on-surface)) 65%, rgb(var(--tier-color)));
  background:rgba(var(--tier-color),.12);
  border-color:rgba(var(--tier-color),.36);
}
.tier[data-plan="pro max"] {
  background:linear-gradient(110deg,rgba(var(--v-theme-secondary),.12),rgba(var(--tier-color),.22));
}
</style>

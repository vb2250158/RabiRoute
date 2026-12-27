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
.tier[data-plan="plus"] { color:#1558a8; background:#eaf3ff; border-color:#bedaff; }
.tier[data-plan="pro"] { color:#5e36b6; background:#f2edff; border-color:#d9ccfa; }
.tier[data-plan="pro max"] { color:#ffe2a2; background:linear-gradient(110deg,#30273d,#543d30); border-color:#806343; }
.tier:is([data-plan="team"],[data-plan="business"],[data-plan="enterprise"]) { color:#07655c; background:#ddf8f0; border-color:#a5e2d4; }
</style>

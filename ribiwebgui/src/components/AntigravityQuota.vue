<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from "vue";
import { useI18n } from "../i18n/index";
import { pageRefreshEvent } from "../pageRefreshEvent";
import { antigravityQuota, quotaWindows, quotaGroupName } from "./antigravityQuotaState";
import QuotaPeriods from "./QuotaPeriods.vue";
import { useQuotaClock } from "./useQuotaClock";

const { groups, loading, failed, subscribe, refresh } = antigravityQuota;
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const { quotaClock } = useQuotaClock();
const refreshLabel = computed(() => failed.value ? label("重试", "Retry") : label("刷新额度", "Refresh quota"));
let unsubscribe: (() => void) | undefined;
onMounted(() => {
  unsubscribe = subscribe();
  window.addEventListener(pageRefreshEvent, refresh);
});
onBeforeUnmount(() => {
  window.removeEventListener(pageRefreshEvent, refresh);
  unsubscribe?.();
});
</script>

<template>
  <div class="antigravity-quota" :aria-busy="loading">
    <p v-if="loading && !groups.length" role="status">{{ label("正在查询额度…", "Checking quota…") }}</p>
    <p v-else-if="failed" role="status">{{ label("暂时无法读取额度", "Could not read quota") }}</p>
    <p v-else-if="!groups.length" role="status">{{ label("当前账号暂无可查询的额度", "No quota available for this account") }}</p>
    <div v-else class="quota-groups">
      <section v-for="group in groups" :key="group.name" class="quota-group" :aria-label="group.name">
        <span class="quota-name" :title="group.name">{{ quotaGroupName(group.name, isEnglish) }}</span>
        <QuotaPeriods :windows="quotaWindows(group)" :now="quotaClock" />
      </section>
    </div>
    <v-btn variant="text" size="small" icon="mdi-refresh" :loading="loading" :title="refreshLabel"
      :aria-label="'Antigravity · ' + refreshLabel" @click="refresh" />
  </div>
</template>

<style scoped>
.antigravity-quota {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  color: var(--rr-muted);
  font-size: var(--rr-text-sm);
}
.antigravity-quota p { margin: 0; }
.quota-groups { display:grid; gap:8px; overflow-wrap:anywhere; }
.quota-group { min-width:0; }
.quota-name { display:block; color:var(--rr-text); font-weight:var(--rr-weight-strong); }
</style>

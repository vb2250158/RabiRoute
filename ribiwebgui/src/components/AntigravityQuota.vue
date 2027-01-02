<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from "vue";
import { useI18n } from "../i18n/index";
import { pageRefreshEvent } from "../pageRefreshEvent";
import { antigravityQuota, quotaFormats, quotaGroupName } from "./antigravityQuotaState";
import { quotaTone, quotaWindowName } from "./modelQuotaPresentation";

const { groups, loading, failed, subscribe, refresh } = antigravityQuota;
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const formats = computed(() => quotaFormats(isEnglish.value));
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
        <div class="quota-windows">
          <div v-for="bucket in group.buckets" :key="bucket.windowMinutes" class="quota-window"
            :data-tone="quotaTone(bucket.remainingFraction * 100)">
            <div class="quota-value">
              <span>{{ quotaWindowName(bucket.windowMinutes, label) }} {{ label("剩余", "left") }}</span>
              <strong>{{ formats.percent.format(bucket.remainingFraction) }}</strong>
            </div>
            <meter min="0" max="1" :value="bucket.remainingFraction"
              :aria-label="[group.name, quotaWindowName(bucket.windowMinutes, label), label('剩余额度', 'Quota remaining')].join(' · ')" />
            <time v-if="bucket.resetsAt" :datetime="bucket.resetsAt" :title="formats.full.format(Date.parse(bucket.resetsAt))">
              {{ formats.reset.format(Date.parse(bucket.resetsAt)) }} {{ label("重置", "reset") }}
            </time>
            <span v-else>{{ label("重置时间未知", "Reset time unknown") }}</span>
          </div>
        </div>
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
.quota-groups { display: grid; gap: 10px; container-type: inline-size; overflow-wrap: anywhere; }
.quota-group { display: grid; grid-template-columns: 26% minmax(0, 1fr); align-items: center; gap: 8px; }
.quota-name { color: var(--rr-text); font-weight: var(--rr-weight-strong); }
.quota-windows { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 16px; }
.quota-window {
  --quota-fill: var(--rr-accent);
  --quota-number: var(--rr-accent-text);
  display: grid;
  gap: 3px;
  font-size: var(--rr-text-xs);
  font-variant-numeric: tabular-nums;
}
.quota-window[data-tone="low"] { --quota-fill: var(--rr-warning-text); --quota-number: var(--rr-warning-text); }
.quota-window[data-tone="empty"] { --quota-fill: var(--rr-error-text); --quota-number: var(--rr-error-text); }
.quota-value { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0 4px; }
.quota-value strong { color: var(--quota-number); font-size: 15px; font-weight: 650; }
meter { appearance: none; inline-size: 100%; block-size: 6px; margin: 0; }
meter::-webkit-meter-bar { background: var(--rr-border); border: none; border-radius: var(--rr-radius-s); }
meter::-webkit-meter-optimum-value { background: var(--quota-fill); border-radius: var(--rr-radius-s); }
meter::-moz-meter-bar { background: var(--quota-fill); border-radius: var(--rr-radius-s); }
@container (max-width: 380px) {
  .quota-group { grid-template-columns: minmax(0, 1fr); gap: 2px; }
}
@container (max-width: 225px) {
  .quota-windows { grid-template-columns: minmax(0, 1fr); }
}
</style>

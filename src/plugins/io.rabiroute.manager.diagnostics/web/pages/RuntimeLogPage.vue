<script setup lang="ts">
import { computed, onActivated, onDeactivated, onMounted, ref, shallowRef, watch } from "vue";
import { useRoute } from "vue-router";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { pluginCatalogStore } from "../../../../../ribiwebgui/src/pluginCatalogStore";
import { webRenderersAt } from "../../../../../ribiwebgui/src/pluginRenderers";
import TrustedWebRendererHost from "../../../../../ribiwebgui/src/components/TrustedWebRendererHost.vue";
import RrEmptyState from "../../../../../ribiwebgui/src/components/ui/RrEmptyState.vue";
import RrSkeleton from "../../../../../ribiwebgui/src/components/ui/RrSkeleton.vue";
import RrStatusBadge from "../../../../../ribiwebgui/src/components/ui/RrStatusBadge.vue";
import DiagnosticsTabs from "../../../../../ribiwebgui/src/components/DiagnosticsTabs.vue";
import AgentCallHistoryTab from "../components/AgentCallHistoryTab.vue";
import { filterRuntimeLogs, napcatPlugin, parseRuntimeLog, runtimeLogPlaceholder, unmarkedPlugin, type RuntimeLogScope } from "../runtimeLog";

const store = useGatewayStore();
const route = useRoute();
const { t } = useI18n();
const performanceRenderers = computed(() => webRenderersAt(pluginCatalogStore.statusRenderers.value, "diagnostics.performance"));
const activeTab = computed(() => {
  const tab = route.query.tab;
  if (tab === "calls" || (tab === "performance" && performanceRenderers.value.length)) return tab;
  return "runtime";
});
const performanceContext = { embedded: true };
const gateway = computed(() => store.selectedGateway);
const logSource = computed(() => gateway.value ? store.configNameFor(gateway.value) : "");
const selectedModules = ref<string[]>([]);
const selectedPlugins = ref<string[]>([]);
const logList = ref<HTMLOListElement | null>(null);
const napcatNames = computed(() => new Set((store.selectedRuntime.napcatInstances ?? gateway.value?.napcatInstances ?? [])
  .flatMap(({ name }) => name ? [name] : [])));
const pluginTitles = computed(() => {
  const titles = new Map([[napcatPlugin, "NapCat / OneBot"]]);
  for (const renderer of pluginCatalogStore.settingsRenderers.value) {
    const title = renderer.catalog?.title ?? renderer.agentCatalog?.title;
    if (title) titles.set(renderer.pluginId, title);
  }
  return titles;
});
const pluginIds = computed(() => new Set(pluginTitles.value.keys()));
const pluginTitle = (id: string) => id === unmarkedPlugin ? t(id) : t(pluginTitles.value.get(id) ?? id);
const logs = computed(() => {
  const occurrences = new Map<string, number>();
  return (store.selectedRuntime.log ?? []).map(raw => {
    const occurrence = occurrences.get(raw) ?? 0;
    occurrences.set(raw, occurrence + 1);
    return { ...parseRuntimeLog(raw, napcatNames.value, pluginIds.value), raw, key: occurrence + ":" + raw };
  }).reverse();
});
const moduleOptions = computed(() => [...new Set([
  ...logs.value.map(log => log.module),
  ...selectedModules.value
])].map(value => ({ title: value === "其他" ? t(value) : value, value }))
  .sort((first, second) => first.title.localeCompare(second.title)));
const pluginOptions = computed(() => [...new Set([
  ...logs.value.map(log => log.pluginId),
  ...selectedPlugins.value
])].map(value => ({ title: pluginTitle(value), value }))
  .sort((first, second) => first.title.localeCompare(second.title)));
const query = ref("");
const scope = ref<RuntimeLogScope>("all");
const showFilters = ref(false);
const scopes = computed(() => [
  { value: "all", label: t("全部") },
  { value: "attention", label: t("待处理") },
  { value: "normal", label: t("正常") },
] as const);
const filterCount = computed(() => selectedModules.value.length + selectedPlugins.value.length);
const visibleLogs = computed(() => filterRuntimeLogs(
  logs.value, selectedModules.value, selectedPlugins.value, scope.value, query.value, pluginTitle,
));
const hasFilters = computed(() => filterCount.value > 0 || !!query.value.trim() || scope.value !== "all");
const placeholder = computed(() => runtimeLogPlaceholder({
  total: logs.value.length, hasFilters: hasFilters.value,
  loading: store.diagnosticsLoading, error: store.managerError,
}));
const copied = ref("");
const failedCopy = ref("");
async function copyLog(log: { key: string; raw: string }) {
  copied.value = "";
  failedCopy.value = "";
  try { await navigator.clipboard.writeText(log.raw); copied.value = log.key; }
  catch { failedCopy.value = log.key; }
}

function exportLogs() {
  if (!visibleLogs.value.length) return;
  const content = visibleLogs.value.map(log => log.raw).join("\n");
  const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "rabiroute-runtime-" + new Date().toISOString().slice(0, 10) + ".log";
  try { link.click(); }
  finally { URL.revokeObjectURL(url); }
}

const topbar = shallowRef<HTMLElement | null>(null);
const active = ref(true);
function activate() {
  active.value = true;
  topbar.value = document.getElementById("page-topbar-controls");
}
onActivated(activate);
onMounted(activate);
onDeactivated(() => { active.value = false; topbar.value = null; });

function clearFilters() {
  query.value = "";
  scope.value = "all";
  selectedModules.value = [];
  selectedPlugins.value = [];
}

watch(() => gateway.value?.id, () => {
  clearFilters();
  copied.value = failedCopy.value = "";
});
watch([selectedModules, selectedPlugins, query, scope], () => { logList.value?.scrollTo(0, 0); });
</script>

<template>
  <div class="page-shell runtime-page">
    <div v-if="!topbar" class="page-header"><h1 class="page-title">{{ t("日志诊断") }}</h1></div>
    <DiagnosticsTabs :active-tab="activeTab" class="runtime-tabs" />
    <v-card v-if="activeTab === 'runtime'" class="app-card runtime-card rr-panel-enter app-card--flat">
      <div class="runtime-toolbar">
        <v-text-field class="runtime-search" :model-value="query" :placeholder="t('查找事件、模块、回执编号')"
          :aria-label="t('查找事件、模块、回执编号')" prepend-inner-icon="mdi-magnify" clearable
          variant="outlined" density="compact" hide-details @update:model-value="query = $event ?? ''" />
        <v-btn variant="text" prepend-icon="mdi-filter-variant" :aria-expanded="showFilters"
          :color="filterCount || showFilters ? 'primary' : undefined"
          aria-controls="runtime-source-filters" @click="showFilters = !showFilters">
          {{ t("筛选") }}<span v-if="filterCount" class="ms-1">{{ filterCount }}</span>
        </v-btn>
        <div class="runtime-scopes" role="group" :aria-label="t('日志状态')">
          <button v-for="item in scopes" :key="item.value" type="button"
            :aria-pressed="scope === item.value" @click="scope = item.value">{{ item.label }}</button>
        </div>
        <Teleport v-if="active" :to="topbar || 'body'" :disabled="!topbar">
          <v-btn variant="outlined" prepend-icon="mdi-download-outline" :disabled="!visibleLogs.length"
            :title="t('导出当前筛选的日志')" @click="exportLogs">{{ t("导出记录") }}</v-btn>
        </Teleport>
        <v-btn v-if="!topbar" variant="text" icon="mdi-refresh" :aria-label="t('刷新')" :loading="store.diagnosticsLoading"
          @click="store.ensureDiagnostics(true, true)" />
      </div>
      <div v-show="showFilters" id="runtime-source-filters" class="runtime-actions">
        <v-autocomplete
          v-model="selectedModules"
          :items="moduleOptions"
          :label="t('模块')"
          :placeholder="t('全部模块')"
          :no-data-text="t('没有匹配的模块')"
          class="runtime-filter"
          variant="outlined"
          density="compact"
          multiple
          chips
          closable-chips
          clear-on-select
          clearable
          persistent-placeholder
          hide-details
        />
        <v-autocomplete
          v-model="selectedPlugins"
          :items="pluginOptions"
          :label="t('插件')"
          :placeholder="t('全部插件')"
          :no-data-text="t('没有匹配的插件')"
          class="runtime-filter"
          variant="outlined"
          density="compact"
          multiple
          chips
          closable-chips
          clear-on-select
          clearable
          persistent-placeholder
          hide-details
        />
      </div>
      <div class="runtime-status">
        <div class="runtime-count" role="status">
          <span v-if="logSource" data-no-i18n>{{ logSource }}</span>
          <span>{{ t("显示条数") }} {{ visibleLogs.length }} / {{ logs.length }}</span>
          <v-btn v-if="hasFilters" variant="text" size="small" color="primary" @click="clearFilters">{{ t("清除筛选") }}</v-btn>
        </div>
        <div v-if="store.managerError && !store.diagnosticsLoading" class="runtime-error" role="alert">
          <span>{{ t("运行诊断读取失败") }}</span>
          <span data-no-i18n>{{ store.managerError }}</span>
          <v-btn v-if="topbar" size="small" variant="text" color="primary" prepend-icon="mdi-refresh"
            @click="store.ensureDiagnostics(true, true)">{{ t("刷新") }}</v-btn>
        </div>
      </div>
      <!-- Keep the open row stable as the rolling log buffer advances. -->
      <ol v-if="visibleLogs.length" ref="logList" class="runtime-list" :aria-label="t('运行日志')">
        <li v-for="log in visibleLogs" :key="log.key" class="runtime-row"
          :class="{ 'runtime-row-error': log.isError, 'runtime-row-warning': log.isWarning }">
          <details class="runtime-details">
            <summary>
              <span class="runtime-icon">
                <v-icon :icon="log.isError || log.isWarning ? 'mdi-alert-circle-outline' : 'mdi-text-box-check-outline'" size="19" />
              </span>
              <span class="runtime-summary">
                <strong data-no-i18n>{{ log.summary }}</strong>
                <span class="runtime-meta">
                  <span class="runtime-time" data-no-i18n>{{ log.time || "—" }}</span>
                  <span v-if="log.pluginId === unmarkedPlugin || log.sourceName !== log.pluginId" data-no-i18n>
                    {{ log.sourceName || (log.module === "其他" ? t(log.module) : log.module) }}
                  </span>
                  <span v-if="log.pluginId !== unmarkedPlugin" :title="log.pluginId" data-no-i18n>{{ pluginTitle(log.pluginId) }}</span>
                </span>
              </span>
              <RrStatusBadge :label="t(log.isError ? '错误' : log.isWarning ? '警告' : '正常')"
                :tone="log.isError ? 'error' : log.isWarning ? 'warning' : 'success'" :icon="false" size="small" />
              <v-icon icon="mdi-chevron-right" size="18" class="runtime-chevron" aria-hidden="true" />
            </summary>
            <div class="runtime-detail">
              <pre class="runtime-body" data-no-i18n>{{ log.raw }}</pre>
              <v-btn size="small" variant="text" :prepend-icon="copied === log.key ? 'mdi-check' : 'mdi-content-copy'"
                @click="copyLog(log)">{{ t(copied === log.key ? "已复制" : "复制") }}</v-btn>
              <span v-if="failedCopy === log.key" class="runtime-error" role="alert">{{ t("无法访问剪贴板，请手动复制日志。") }}</span>
            </div>
          </details>
        </li>
      </ol>
      <RrSkeleton v-else-if="placeholder === 'loading'" variant="list" :lines="6" />
      <RrEmptyState v-else-if="placeholder === 'filtered'" icon="mdi-filter-off-outline" :title="t('当前筛选条件下暂无日志')">
        <template #actions>
          <v-btn variant="text" color="primary" @click="clearFilters">{{ t('清除筛选') }}</v-btn>
        </template>
      </RrEmptyState>
      <RrEmptyState v-else-if="placeholder === 'empty'" icon="mdi-text-box-outline" :title="t('暂无日志')" />
    </v-card>
    <AgentCallHistoryTab v-else-if="activeTab === 'calls'" class="rr-panel-enter" />
    <KeepAlive>
      <TrustedWebRendererHost v-if="activeTab === 'performance'" :renderers="performanceRenderers" :context="performanceContext" />
    </KeepAlive>
  </div>
</template>

<style scoped>
.runtime-page { min-width: 0; gap: 24px; }
.runtime-tabs { border-bottom: 1px solid var(--rr-border); }
.runtime-card { container: runtime-card / inline-size; padding: clamp(12px, 2vw, 20px); }
.runtime-toolbar,
.runtime-actions,
.runtime-status,
.runtime-count,
.runtime-error,
.runtime-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; }
.runtime-search { min-width: 0; flex: 1 1 240px; max-width: 430px; }
.runtime-scopes {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  border-radius: var(--rr-radius-m);
  background: var(--rr-subtle);
  padding: 3px;
  gap: 2px;
  margin-inline-start: auto;
}
.runtime-scopes button {
  flex: 1 0 auto;
  min-height: 34px;
  padding: 0 12px;
  border-radius: var(--rr-radius-s);
  color: var(--rr-muted);
  font-size: 13px;
}
.runtime-scopes button[aria-pressed="true"] {
  background: var(--rr-accent-surface);
  color: var(--rr-accent-text);
  font-weight: 650;
}
.runtime-actions { margin-block-start: 18px; }
.runtime-filter { flex: 1 1 228px; min-width: 0; }
.runtime-filter :deep(.v-autocomplete__selection) { max-width: 100%; }
.runtime-status {
  justify-content: space-between;
  margin: 10px 0 6px;
  color: var(--rr-muted-soft);
  font-size: var(--rr-text-xs);
  overflow-wrap: anywhere;
}
.runtime-count { min-height: 28px; gap: 4px 10px; font-variant-numeric: tabular-nums; }
.runtime-error { color: var(--rr-error-text); font-size: var(--rr-text-xs); overflow-wrap: anywhere; }
.runtime-list {
  max-height: min(65vh, 720px);
  margin: 0;
  padding: 0;
  overflow: auto;
  list-style: none;
}
.runtime-row + .runtime-row { border-top: 1px solid var(--rr-border); }
.runtime-details > summary {
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr) auto 18px;
  align-items: center;
  gap: 12px;
  min-height: 72px;
  padding: 10px 6px;
  cursor: pointer;
  list-style: none;
  border-radius: var(--rr-radius-m);
}
.runtime-details > summary > :deep(.rr-badge) { justify-self: start; }
.runtime-details > summary::-webkit-details-marker { display: none; }
.runtime-icon {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  color: var(--rr-accent-text);
  background: var(--rr-accent-surface);
  border-radius: var(--rr-radius-m);
}
.runtime-row-error .runtime-icon { color: var(--rr-error-text); background: var(--rr-error-surface); }
.runtime-row-warning .runtime-icon { color: var(--rr-warning-text); background: var(--rr-warning-surface); }
.runtime-summary { display: grid; gap: 5px; min-width: 0; }
.runtime-summary strong {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  color: var(--rr-heading);
  font-size: 14px;
  font-weight: 600;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.runtime-meta {
  font-size: var(--rr-text-xs);
  color: var(--rr-muted);
  gap: 3px 12px;
  overflow-wrap: anywhere;
}
.runtime-time { font-variant-numeric: tabular-nums; }
.runtime-details[open] .runtime-chevron { transform: rotate(90deg); }
.runtime-detail {
  padding: 12px;
  background: var(--rr-subtle);
  border-radius: var(--rr-radius-m);
}
.runtime-body {
  margin: 0;
  color: var(--rr-text);
  font-family: var(--rr-font-mono, monospace);
  font-size: var(--rr-text-xs);
  line-height: 1.7;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.runtime-scopes button:focus-visible,
.runtime-details > summary:focus-visible { outline: 2px solid var(--rr-accent-strong); outline-offset: -2px; }
@media (hover: hover) {
  .runtime-details > summary:hover { background: var(--rr-subtle); }
  .runtime-scopes button:hover { color: var(--rr-accent-text); background: var(--rr-accent-surface); }
}
@media (prefers-reduced-motion: no-preference) {
  .runtime-scopes button, .runtime-details > summary, .runtime-chevron {
    transition: transform var(--rr-duration-base) var(--rr-ease-out), background-color var(--rr-duration-fast);
  }
  .runtime-scopes button:active { transform: scale(var(--rr-motion-scale)); }
}
@container runtime-card (max-width: 680px) {
  .runtime-toolbar { gap: 8px; }
  .runtime-search { flex-basis: 100%; max-width: none; }
  .runtime-scopes { flex: 1 1 auto; }
  .runtime-scopes button { padding: 0 8px; }
}
@container runtime-card (max-width: 440px) {
  .runtime-details > summary { grid-template-columns: minmax(0, 1fr) auto 16px; gap: 6px; padding-inline: 2px; }
  .runtime-icon { display: none; }
  .runtime-meta { gap: 3px 8px; }
}
@container runtime-card (min-width: 760px) {
  .runtime-details > summary {
    grid-template-columns: minmax(86px, auto) minmax(0, 1fr) 18px;
    min-height: 62px;
    border-radius: var(--rr-radius-s);
  }
  .runtime-icon { display: none; }
  .runtime-summary { grid-column: 2; grid-row: 1; grid-template-columns: minmax(0, 1.8fr) minmax(0, 1fr); align-items: center; gap: 16px; }
  .runtime-meta { gap: 2px 10px; }
  .runtime-time { flex-basis: 100%; }
  .runtime-detail { margin: 0 6px 12px; }
}
.runtime-details[open] > summary { color: var(--rr-accent-text); }
.runtime-details[open] .runtime-summary strong { color: inherit; }
</style>

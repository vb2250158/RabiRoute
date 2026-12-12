<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { pluginCatalogStore } from "../../../../../ribiwebgui/src/pluginCatalogStore";
import { webRenderersAt } from "../../../../../ribiwebgui/src/pluginRenderers";
import TrustedWebRendererHost from "../../../../../ribiwebgui/src/components/TrustedWebRendererHost.vue";
import RrEmptyState from "../../../../../ribiwebgui/src/components/ui/RrEmptyState.vue";
import RrSkeleton from "../../../../../ribiwebgui/src/components/ui/RrSkeleton.vue";
import DiagnosticsTabs from "../../../../../ribiwebgui/src/components/DiagnosticsTabs.vue";
import AgentCallHistoryTab from "../components/AgentCallHistoryTab.vue";
import { filterRuntimeLogs, napcatPlugin, parseRuntimeLog, unmarkedPlugin } from "../runtimeLog";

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
const logs = computed(() => (store.selectedRuntime.log ?? []).map((raw, index) => ({
  ...parseRuntimeLog(raw, napcatNames.value, pluginIds.value),
  key: `${index}:${raw}`
})).reverse());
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
const visibleLogs = computed(() => filterRuntimeLogs(logs.value, selectedModules.value, selectedPlugins.value));
const hasFilters = computed(() => selectedModules.value.length > 0 || selectedPlugins.value.length > 0);

function clearFilters() {
  selectedModules.value = [];
  selectedPlugins.value = [];
}

watch(() => gateway.value?.id, clearFilters);
watch([selectedModules, selectedPlugins], () => { logList.value?.scrollTo(0, 0); });
</script>

<template>
  <div class="page-shell">
    <div class="page-header">
      <h1 class="page-title">日志诊断</h1>
    </div>
    <DiagnosticsTabs :active-tab="activeTab" class="mb-4" />
    <v-card v-if="activeTab === 'runtime'" class="app-card runtime-card rr-panel-enter">
      <div class="runtime-toolbar">
        <div>
          <div class="section-title">最近日志</div>
          <div v-if="logSource" class="section-note" data-no-i18n>{{ logSource }}</div>
        </div>
        <div class="runtime-actions">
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
          <v-btn prepend-icon="mdi-refresh" variant="tonal" :loading="store.diagnosticsLoading" @click="store.ensureDiagnostics(true)">刷新</v-btn>
        </div>
      </div>
      <div class="runtime-status">
        <div class="runtime-count" role="status">
          <span>显示条数</span>
          <span data-no-i18n>{{ visibleLogs.length }} / {{ logs.length }}</span>
        </div>
        <div v-if="store.managerError && !store.diagnosticsLoading" class="runtime-error" role="alert">
          <span>运行诊断读取失败</span>
          <span data-no-i18n>{{ store.managerError }}</span>
        </div>
      </div>
      <!-- 日志按高频刷新，不加进场动画，避免打断阅读。 -->
      <ol v-if="visibleLogs.length" ref="logList" class="runtime-list" :aria-label="t('运行日志')">
        <li v-for="log in visibleLogs" :key="log.key" class="runtime-row" :class="{ 'runtime-row-error': log.isError }">
          <div class="runtime-meta">
            <span class="runtime-time" data-no-i18n>{{ log.time || "—" }}</span>
            <span class="runtime-module" data-no-i18n>{{ log.module === "其他" ? t(log.module) : log.module }}</span>
            <span v-if="log.pluginId !== unmarkedPlugin" class="runtime-plugin" :title="log.pluginId" data-no-i18n>{{ pluginTitle(log.pluginId) }}</span>
          </div>
          <details v-if="log.expandable" class="runtime-details">
            <summary>
              <v-icon icon="mdi-chevron-right" size="18" class="runtime-chevron" aria-hidden="true" />
              <span data-no-i18n>{{ log.preview }}</span>
            </summary>
            <pre class="runtime-body" data-no-i18n>{{ log.message }}</pre>
          </details>
          <div v-else class="runtime-body runtime-body-short" data-no-i18n>{{ log.message }}</div>
        </li>
      </ol>
      <RrSkeleton v-else-if="store.diagnosticsLoading" variant="list" :lines="6" />
      <RrEmptyState v-else-if="hasFilters" icon="mdi-filter-off-outline" :title="t('当前筛选条件下暂无日志')">
        <template #actions>
          <v-btn variant="text" color="primary" @click="clearFilters">{{ t('清除筛选') }}</v-btn>
        </template>
      </RrEmptyState>
      <RrEmptyState v-else icon="mdi-text-box-outline" :title="t('暂无日志')" />
    </v-card>
    <AgentCallHistoryTab v-else-if="activeTab === 'calls'" class="rr-panel-enter" />
    <KeepAlive>
      <TrustedWebRendererHost v-if="activeTab === 'performance'" :renderers="performanceRenderers" :context="performanceContext" />
    </KeepAlive>
  </div>
</template>

<style scoped>
.runtime-card {
  padding: clamp(12px, 2vw, 24px);
}

.runtime-toolbar,
.runtime-actions,
.runtime-status,
.runtime-count,
.runtime-error {
  display: flex;
  align-items: center;
  gap: 12px;
}

.runtime-toolbar,
.runtime-status {
  justify-content: space-between;
  flex-wrap: wrap;
}

.runtime-actions {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto;
  flex: 0 1 686px;
  min-width: 0;
  align-self: flex-start;
}

.runtime-filter {
  min-width: 0;
}

.runtime-status {
  margin: 14px 0 8px;
  color: var(--rr-muted-soft);
  font-size: var(--rr-text-xs);
}

.runtime-error {
  flex-wrap: wrap;
  color: var(--rr-error-text);
}

.runtime-list {
  max-height: min(65vh, 720px);
  margin: 0;
  padding: 0;
  overflow: auto;
  list-style: none;
  border: 1px solid var(--rr-border);
  border-radius: var(--rr-radius-m);
  background: var(--rr-canvas);
}

.runtime-row {
  display: grid;
  grid-template-columns: minmax(185px, 0.9fr) minmax(0, 4fr);
  align-items: start;
  gap: 12px;
  padding: 10px 12px;
}

.runtime-row + .runtime-row {
  border-top: 1px solid var(--rr-border-soft);
}

.runtime-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 8px;
  font-size: var(--rr-text-xs);
}

.runtime-time {
  color: var(--rr-muted-soft);
  font-variant-numeric: tabular-nums;
}

.runtime-plugin {
  flex-basis: 100%;
  color: var(--rr-muted-soft);
  overflow-wrap: anywhere;
}

.runtime-module {
  padding: 1px 6px;
  border-radius: var(--rr-radius-s);
  color: var(--rr-accent-text);
  background: var(--rr-accent-surface);
  overflow-wrap: anywhere;
}

.runtime-row-error .runtime-module {
  color: var(--rr-error-text);
  background: var(--rr-error-surface);
}

.runtime-details > summary,
.runtime-body {
  color: var(--rr-text);
  font-family: var(--rr-font-mono, monospace);
  font-size: var(--rr-text-xs);
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.runtime-details > summary {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  cursor: pointer;
  list-style: none;
}

.runtime-details > summary::-webkit-details-marker {
  display: none;
}

.runtime-details > summary:hover,
.runtime-details > summary:focus-visible {
  color: var(--rr-accent-text);
}

.runtime-chevron {
  flex: none;
}

.runtime-details[open] .runtime-chevron {
  transform: rotate(90deg);
}

.runtime-body {
  margin: 8px 0 0;
  padding: 8px 10px;
  border-radius: var(--rr-radius-s);
  background: var(--rr-subtle);
  white-space: pre-wrap;
}

.runtime-body-short {
  margin: 0;
  padding: 0 0 0 24px;
  background: none;
}

@media (max-width: 720px) {
  .runtime-actions {
    grid-template-columns: minmax(0, 1fr) auto;
  }

  .runtime-actions > .runtime-filter:nth-child(2) {
    grid-column: 1;
  }

  .runtime-actions > .v-btn {
    grid-column: 2;
    grid-row: 1;
  }

  .runtime-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 4px;
  }

  .runtime-body-short {
    padding-inline-start: 0;
  }
}
</style>

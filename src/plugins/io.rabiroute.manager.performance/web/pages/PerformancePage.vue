<script setup lang="ts">
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, shallowRef, watch } from "vue";
import PerformanceTimelineChart from "../components/PerformanceTimelineChart.vue";
import { managerEventSource } from "../../../../../ribiwebgui/src/managerApi";
import { updateFrontendPerformanceConfig } from "../../../../../ribiwebgui/src/performance/frontendPerformanceReporter";
import { loadPerformanceConfig, loadPerformanceLogs, loadPerformanceSummary, PerformanceReadError, savePerformanceConfig } from "../performance/performanceClient";
import { previewAccessDenied, readPreview, writePreview } from "../../../../../ribiwebgui/src/readPreviewCache";
import { defaultPerformanceMonitoringConfig, type PerformanceMonitoringConfig, type PerformanceSample, type PerformanceSeriesPoint, type PerformanceSummary } from "@shared/performanceContract";
import { registerPageSaveAction } from "../../../../../ribiwebgui/src/pageSaveAction";
import { pluginCatalogStore } from "../../../../../ribiwebgui/src/pluginCatalogStore";
import TrustedWebRendererHost from "../../../../../ribiwebgui/src/components/TrustedWebRendererHost.vue";
import { webRenderersAt } from "../../../../../ribiwebgui/src/pluginRenderers";
import RrDataTable from "../../../../../ribiwebgui/src/components/ui/RrDataTable.vue";
import RrEmptyState from "../../../../../ribiwebgui/src/components/ui/RrEmptyState.vue";
import RrStatusBadge from "../../../../../ribiwebgui/src/components/ui/RrStatusBadge.vue";

type TableHeader = { key: string; title: string; align?: "start" | "center" | "end" };

type PerformanceChartSeries = {
  id: string;
  name: string;
  color: string;
  values: Array<{ time: string; value: number }>;
};

const props = defineProps<{ context?: { embedded?: boolean } }>();
let active = false;

const { t } = useI18n();
const chartGroups = [
  { id: "all", label: "全部" },
  { id: "resources", label: "CPU 与内存" },
  { id: "latency", label: "响应耗时" }
] as const;
const chartGroup = ref<typeof chartGroups[number]["id"]>("all");
const rangeMs = ref(60 * 60 * 1000);
const summaryKey = (duration: number) => ["performance-summary", duration];
const summary = shallowRef(readPreview<PerformanceSummary>(summaryKey(rangeMs.value)));
const performanceStatusRenderers = computed(() => webRenderersAt(pluginCatalogStore.statusRenderers.value, "global.performance.summary"));
const recentLogs = ref<PerformanceSample[]>([]);
const config = ref<PerformanceMonitoringConfig>(defaultPerformanceMonitoringConfig());
const loading = ref(false);
const saving = ref(false);
const error = ref("");
const saved = ref("");
const configLoaded = ref(false);
const configDirty = ref(false);
const configHydrating = ref(true);
let unregisterPageSaveAction: (() => void) | undefined;
let events: EventSource | undefined;
let refreshTimer: number | undefined;
let refreshRequest: AbortController | undefined;
let configRequest: AbortController | undefined;
let refreshQueued = false;
let liveSummary: PerformanceSummary | undefined;

const rangeOptions = [
  { title: "最近 15 分钟", value: 15 * 60 * 1000 },
  { title: "最近 1 小时", value: 60 * 60 * 1000 },
  { title: "最近 6 小时", value: 6 * 60 * 60 * 1000 },
  { title: "最近 24 小时", value: 24 * 60 * 60 * 1000 }
];
const sourceColors = ["var(--rr-accent-text)", "var(--rr-warning-text)", "var(--rr-error-text)", "var(--rr-info-text)", "var(--rr-heading)", "var(--rr-success-text)"];
const onlineSources = computed(() => summary.value?.sources.filter(item => item.online).length ?? 0);
const totalSources = computed(() => summary.value?.sources.length ?? 0);
const managerSource = computed(() => summary.value?.sources
  .filter(item => item.source.kind === "manager")
  .sort((left, right) => right.lastSeenAt.localeCompare(left.lastSeenAt))[0]);
const latestRequestP95 = computed(() => managerSource.value?.latest?.requestP95Ms ?? 0);
const totalDiskMb = computed(() => (summary.value?.status.diskBytes ?? 0) / 1024 / 1024);
const logText = computed(() => recentLogs.value.slice(-30).reverse().map(item => JSON.stringify(item)).join("\n"));
const performanceStatusContext = computed(() => ({
  onlineSources: onlineSources.value,
  totalSources: totalSources.value,
  managerCpuPercent: managerSource.value?.latest?.cpuPercent ?? 0,
  latestRequestP95: latestRequestP95.value,
  totalDiskMb: totalDiskMb.value,
  logDirectory: summary.value?.status.logDirectory || "data/.runtime/performance"
}));

function sourceLabel(point: { source: { kind: string; id: string } }): string {
  if (point.source.kind === "manager") return "Manager";
  if (point.source.kind === "webgui") {
    const runtimeId = "runtimeId" in point.source ? String(point.source.runtimeId) : "";
    return runtimeId ? `WebGUI · ${runtimeId.slice(0, 6)}` : "WebGUI";
  }
  return `Gateway · ${point.source.id}`;
}

function seriesFor(metric: keyof PerformanceSeriesPoint, transform: (value: number) => number = value => value): PerformanceChartSeries[] {
  const groups = new Map<string, PerformanceSeriesPoint[]>();
  for (const point of summary.value?.points ?? []) {
    const value = point[metric];
    if (typeof value !== "number") continue;
    const key = `${point.source.kind}:${point.source.id}:${point.source.runtimeId}`;
    const list = groups.get(key) ?? [];
    list.push(point);
    groups.set(key, list);
  }
  return [...groups.entries()].map(([key, points], index) => ({
    id: key,
    name: sourceLabel(points[0]),
    color: sourceColors[index % sourceColors.length],
    values: points.map(point => ({ time: point.time, value: transform(Number(point[metric] ?? 0)) }))
  }));
}

const cpuSeries = computed(() => seriesFor("cpuPercent"));
const memorySeries = computed(() => seriesFor("rssBytes", value => value / 1024 / 1024));
const requestSeries = computed(() => seriesFor("requestP95Ms"));
const eventLoopSeries = computed(() => seriesFor("eventLoopP95Ms"));
const hotspotHeaders: TableHeader[] = [
  { key: "operation", title: "阶段" },
  { key: "source", title: "来源" },
  { key: "count", title: "次数", align: "end" },
  { key: "totalMs", title: "总耗时", align: "end" },
  { key: "p95Ms", title: "P95", align: "end" },
  { key: "maxMs", title: "最大", align: "end" }
];
const httpHotspotHeaders: TableHeader[] = [
  { key: "operation", title: "接口" },
  { key: "source", title: "来源" },
  { key: "count", title: "次数", align: "end" },
  { key: "totalMs", title: "总耗时", align: "end" },
  { key: "p95Ms", title: "P95", align: "end" },
  { key: "totalBytes", title: "数据量", align: "end" }
];
const gcSeries = computed(() => seriesFor("gcDurationMs"));
const hotspotRows = computed(() => (summary.value?.hotOperations || []).map(item => ({
  key: `${item.source.runtimeId}:${item.operation}`,
  operation: item.operation,
  source: sourceLabel(item),
  count: item.count,
  totalMs: item.totalMs,
  p95Ms: item.p95Ms,
  maxMs: item.maxMs
})));
const httpHotspotRows = computed(() => (summary.value?.httpOperations || []).map(item => ({
  key: `${item.source.runtimeId}:${item.operation}`,
  operation: item.operation,
  source: sourceLabel(item),
  count: item.count,
  totalMs: item.totalMs,
  p95Ms: item.p95Ms,
  totalBytes: item.totalBytes
})));

function formatBytes(value: unknown): string {
  const bytes = Number(value || 0);
  if (!bytes) return "0 MB";
  return `${(bytes / 1024 / 1024).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} MB`;
}

const msLabel = (value: unknown) => `${Number(value).toFixed(1)} ms`;

function scheduleRefresh(): void {
  if (!active || document.hidden) return;
  refreshQueued = true;
  if (refreshRequest || refreshTimer !== undefined) return;
  refreshTimer = window.setTimeout(() => {
    refreshTimer = undefined;
    void refresh();
  }, 1_000);
}

async function refresh(): Promise<void> {
  if (!active || document.hidden) return;
  if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
  refreshTimer = undefined;
  refreshQueued = false;
  refreshRequest?.abort();
  const controller = refreshRequest = new AbortController();
  const selectedRange = rangeMs.value;
  const key = summaryKey(selectedRange);
  loading.value = true;
  error.value = "";
  function report(loadError: unknown, discard: () => void) {
    if (controller.signal.aborted) return;
    if (loadError instanceof PerformanceReadError && previewAccessDenied(loadError.status)) discard();
    error.value = userFacingError(loadError);
  }
  const summaryRead = loadPerformanceSummary(selectedRange, controller.signal).then(async nextSummary => {
    if (controller.signal.aborted) return;
    summary.value = nextSummary;
    liveSummary = nextSummary;
    if (!configRequest && !configLoaded.value) await hydrateConfig(nextSummary.config);
  }, loadError => report(loadError, () => {
    summary.value = undefined;
    liveSummary = undefined;
    writePreview(key, undefined);
  }));
  const logRead = loadPerformanceLogs(40, controller.signal).then(logs => {
    if (!controller.signal.aborted) recentLogs.value = logs;
  }, loadError => report(loadError, () => { recentLogs.value = []; }));
  await Promise.allSettled([summaryRead, logRead]);
  if (refreshRequest === controller) {
    refreshRequest = undefined;
    loading.value = false;
    if (refreshQueued) scheduleRefresh();
  }
}

async function hydrateConfig(value: PerformanceMonitoringConfig) {
  if (configLoaded.value) return;
  configHydrating.value = true;
  config.value = { ...value };
  configLoaded.value = true;
  await nextTick();
  configHydrating.value = false;
}

async function saveConfig(): Promise<void> {
  if (!configLoaded.value || saving.value) return;
  saving.value = true;
  const submitted = JSON.stringify(config.value);
  error.value = "";
  saved.value = "";
  try {
    const next = await savePerformanceConfig(config.value);
    if (JSON.stringify(config.value) === submitted) {
      configHydrating.value = true;
      config.value = { ...next };
      await nextTick();
      configDirty.value = false;
      configHydrating.value = false;
    }
    updateFrontendPerformanceConfig(next);
    saved.value = next.enabled ? "性能记录已开启" : "性能记录已关闭";
    await refresh();
  } catch (saveError) {
    error.value = userFacingError(saveError);
    throw saveError;
  } finally {
    saving.value = false;
    configHydrating.value = false;
  }
}

watch(config, () => {
  if (configLoaded.value && !configHydrating.value) configDirty.value = true;
}, { deep: true });

watch(rangeMs, value => {
  persistSummary();
  summary.value = readPreview<PerformanceSummary>(summaryKey(value));
  void refresh();
});

function persistSummary() {
  if (!liveSummary) return;
  const { status, ...snapshot } = liveSummary;
  writePreview(summaryKey(liveSummary.rangeMs), {
    ...snapshot,
    status: { ...status, logDirectory: "", lastError: undefined }
  });
  liveSummary = undefined;
}

function connect() {
  if (document.hidden || events) return;
  if (!configLoaded.value && !configRequest) void readConfig();
  events = managerEventSource("/api/performance/events");
  let ready = false;
  events.addEventListener("ready", () => {
    if (ready) scheduleRefresh();
    ready = true;
  });
  events.addEventListener("sample", scheduleRefresh);
  events.addEventListener("status", scheduleRefresh);
  void refresh();
}

function disconnect() {
  events?.close();
  events = undefined;
  refreshRequest?.abort();
  refreshRequest = undefined;
  configRequest?.abort();
  configRequest = undefined;
  loading.value = false;
  refreshQueued = false;
  if (refreshTimer !== undefined) window.clearTimeout(refreshTimer);
  refreshTimer = undefined;
}

function visibilityChanged() {
  if (document.hidden) disconnect();
  else if (active) connect();
}

async function readConfig() {
  const controller = configRequest = new AbortController();
  try {
    const value = await loadPerformanceConfig(controller.signal);
    if (!controller.signal.aborted) await hydrateConfig(value);
  } catch (error) {
    if (!controller.signal.aborted && liveSummary && !(error instanceof PerformanceReadError && previewAccessDenied(error.status))) {
      await hydrateConfig(liveSummary.config);
    }
  } finally {
    if (configRequest === controller) configRequest = undefined;
  }
}

function activate() {
  if (active) return;
  active = true;
  unregisterPageSaveAction = registerPageSaveAction({
    dirty: configDirty,
    ready: configLoaded,
    saving,
    save: saveConfig
  }, 350, computed(() => JSON.stringify(config.value)));
  document.addEventListener("visibilitychange", visibilityChanged);
  window.addEventListener("pagehide", persistSummary);
  connect();
}

function deactivate() {
  active = false;
  document.removeEventListener("visibilitychange", visibilityChanged);
  window.removeEventListener("pagehide", persistSummary);
  persistSummary();
  disconnect();
  unregisterPageSaveAction?.();
  unregisterPageSaveAction = undefined;
}

onMounted(activate);
onActivated(activate);
onDeactivated(deactivate);
onBeforeUnmount(deactivate);
</script>

<template>
  <div class="page-shell performance-page">
    <header v-if="!props.context?.embedded" class="performance-hero">
      <div>
        <p>持续记录 Manager、Gateway 和当前 WebGUI 的近期性能，数据写入独立 JSONL。</p>
      </div>
      <RrStatusBadge
        size="small"
        :label="summary?.status.initialization?.state === 'loading' ? '正在加载历史记录' : summary?.status.collecting ? '记录中' : '未采集'"
        :tone="summary?.status.collecting ? 'success' : summary?.status.initialization?.state === 'loading' ? 'info' : 'neutral'"
        :pulse="summary?.status.collecting === true"
      />
    </header>

    <v-alert v-if="error" type="error" variant="tonal" class="mb-4">{{ error }}</v-alert>
    <v-alert v-if="summary?.status.lastError" type="warning" variant="tonal" class="mb-4">{{ summary.status.lastError }}</v-alert>
    <v-alert v-if="saved" type="success" variant="tonal" class="mb-4">{{ saved }}</v-alert>

    <TrustedWebRendererHost :renderers="performanceStatusRenderers" :context="performanceStatusContext" />

    <details class="performance-config">
      <summary>
        <v-icon icon="mdi-tune-variant" size="19" aria-hidden="true" />
        <strong>{{ t("性能记录设置") }}</strong>
        <span v-if="configLoaded">{{ t("性能采样间隔") }} {{ config.sampleIntervalMs }} ms</span>
        <span v-if="configDirty" class="performance-unsaved">{{ t("尚未保存") }}</span>
        <v-icon class="config-chevron" icon="mdi-chevron-down" size="18" aria-hidden="true" />
      </summary>
      <div class="performance-config-copy">
        <p>关闭后停止新增样本；已有文件保留到设定期限。</p>
      </div>
      <div class="performance-config-fields">
        <v-switch v-model="config.enabled" color="success" inset label="开启性能记录" hide-details />
        <v-text-field v-model.number="config.sampleIntervalMs" type="number" min="1000" max="60000" label="采样间隔（毫秒）" density="compact" />
        <v-text-field v-model.number="config.retentionHours" type="number" min="1" max="720" label="保留时间（小时）" density="compact" />
        <v-text-field v-model.number="config.maxDiskMb" type="number" min="16" max="4096" label="最大空间（MB）" density="compact" />
        <v-text-field v-model.number="config.slowOperationMs" type="number" min="100" max="120000" label="慢操作阈值（毫秒）" density="compact" />
      </div>
    </details>

    <div class="performance-toolbar">
      <div class="chart-groups" role="group" :aria-label="t('筛选图表')">
        <button v-for="group in chartGroups" :key="group.id" type="button" :aria-pressed="chartGroup === group.id"
          @click="chartGroup = group.id">{{ t(group.label) }}</button>
      </div>
      <v-autocomplete v-model="rangeMs" :items="rangeOptions" label="查看范围" density="compact" hide-details />
      <v-btn variant="tonal" prepend-icon="mdi-refresh" :loading="loading && !summary" @click="refresh">刷新</v-btn>
      <span v-if="summary">每 {{ Math.round(summary.bucketMs / 1000) }} 秒一个图表点</span>
    </div>

    <section class="performance-grid performance-charts">
      <PerformanceTimelineChart v-if="chartGroup !== 'latency'" eyebrow="PROCESS LOAD" title="CPU 使用率" unit="%" :series="cpuSeries" />
      <PerformanceTimelineChart v-if="chartGroup !== 'latency'" eyebrow="WORKING SET" title="内存占用" unit="MB" :series="memorySeries" />
      <PerformanceTimelineChart v-if="chartGroup !== 'resources'" eyebrow="REQUEST LATENCY" title="接口 P95" unit="ms" :series="requestSeries" />
      <PerformanceTimelineChart v-if="chartGroup !== 'resources'" eyebrow="EVENT LOOP" title="事件循环 P95" unit="ms" :series="eventLoopSeries" />
      <PerformanceTimelineChart v-if="chartGroup !== 'resources'" eyebrow="GARBAGE COLLECTION" title="垃圾回收耗时" unit="ms" :series="gcSeries" />
    </section>

    <section class="performance-grid performance-hotspots">
      <article class="performance-panel">
        <header><div><span>INTERNAL HOTSPOTS</span><h2>内部阶段热点</h2></div></header>
        <div class="performance-table-wrap">
          <RrDataTable
            :headers="hotspotHeaders"
            :items="hotspotRows"
            :compact-columns="['operation', 'totalMs']" :compact-context="['source']"
            row-key="key"
            empty-title="等待内部阶段样本"
            empty-icon="mdi-chart-timeline-variant"
            max-height="360px"
          >
            <template #cell-totalMs="{ value }">{{ msLabel(value) }}</template>
            <template #cell-p95Ms="{ value }">{{ msLabel(value) }}</template>
            <template #cell-maxMs="{ value }">{{ msLabel(value) }}</template>
          </RrDataTable>
        </div>
      </article>

      <article class="performance-panel">
        <header><div><span>HTTP HOTSPOTS</span><h2>接口热点</h2></div></header>
        <div class="performance-table-wrap">
          <RrDataTable
            :headers="httpHotspotHeaders"
            :items="httpHotspotRows"
            :compact-columns="['operation', 'totalMs']" :compact-context="['source']"
            row-key="key"
            empty-title="等待接口样本"
            empty-icon="mdi-server-network"
            max-height="360px"
          >
            <template #cell-totalMs="{ value }">{{ msLabel(value) }}</template>
            <template #cell-p95Ms="{ value }">{{ msLabel(value) }}</template>
            <template #cell-totalBytes="{ value }">{{ formatBytes(value) }}</template>
          </RrDataTable>
        </div>
      </article>
    </section>

    <section class="performance-panel performance-overhead-panel">
      <header><div><span>RECORDER OVERHEAD</span><h2>记录器自身耗时</h2></div></header>
      <div class="performance-overhead-grid">
        <div><span>追加样本</span><strong>{{ (summary?.status.lastAppendDurationMs ?? 0).toFixed(2) }} ms</strong></div>
        <div><span>生成汇总</span><strong>{{ (summary?.status.lastSummaryDurationMs ?? 0).toFixed(2) }} ms</strong></div>
        <div><span>写入文件</span><strong>{{ (summary?.status.lastFlushDurationMs ?? 0).toFixed(2) }} ms</strong></div>
        <div><span>清理文件</span><strong>{{ (summary?.status.lastCleanupDurationMs ?? 0).toFixed(2) }} ms</strong></div>
        <div><span>汇总缓存命中</span><strong>{{ summary?.status.summaryCacheHits ?? 0 }}</strong></div>
      </div>
    </section>

    <section class="performance-grid performance-bottom">
      <article class="performance-panel">
        <header><div><span>SOURCES</span><h2>采集器状态</h2></div></header>
        <div class="performance-source-list">
          <div v-for="source in summary?.sources || []" :key="`${source.source.kind}:${source.source.id}:${source.source.runtimeId}`">
            <RrStatusBadge size="small" :label="source.online ? '在线' : '离线'" :tone="source.online ? 'success' : 'neutral'" />
            <div><strong>{{ sourceLabel(source) }}</strong><span>{{ source.lastSeenAt }}</span></div>
            <b>{{ formatBytes(source.latest?.rssBytes) }}</b>
          </div>
          <RrEmptyState v-if="!summary?.sources.length" compact icon="mdi-access-point-network-outline" title="等待采集器上报" />
        </div>
      </article>

      <article class="performance-panel slow-panel">
        <header><div><span>SLOW OPERATIONS</span><h2>最近慢操作</h2></div></header>
        <div class="performance-slow-list">
          <div v-for="item in summary?.slowOperations || []" :key="`${item.time}:${item.source.runtimeId}:${item.operation}`">
            <strong>{{ item.durationMs.toFixed(1) }} ms</strong>
            <div><b>{{ item.operation }}</b><span>{{ sourceLabel(item) }} · {{ item.time }}</span></div>
          </div>
          <RrEmptyState v-if="!summary?.slowOperations.length" compact icon="mdi-speedometer-slow" title="当前范围没有慢操作" />
        </div>
      </article>
    </section>

    <section class="performance-panel performance-log-panel">
      <header>
        <div><span>JSONL TAIL</span><h2>最近性能日志</h2></div>
        <b>{{ summary?.status.fileCount || 0 }} 个文件 · {{ summary?.status.retainedRecords || 0 }} 条内存记录</b>
      </header>
      <pre>{{ logText || "等待性能日志" }}</pre>
    </section>
  </div>
</template>

<style scoped>
.performance-page { --perf-ink: var(--rr-text); --perf-teal: var(--rr-accent-strong); --perf-amber: var(--rr-warning-text); display: grid; grid-template-columns:minmax(0,1fr); gap: 14px; color: var(--perf-ink); }
.performance-hero { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 4px 0 12px; color: var(--rr-text); }
.performance-hero > * { position: relative; z-index: 1; }
.performance-kicker, .performance-panel header span, .performance-config-copy > span { font-size: 12px; font-weight: 600; letter-spacing: .17em; }
.performance-kicker { color: var(--rr-accent-text); }
.performance-panel header span, .performance-config-copy > span { color: var(--rr-accent-text); }
.performance-hero h1 { margin: 8px 0 4px; font-family: var(--rr-font-sans); font-size: 22px; line-height: 1; }
.performance-hero p { max-width: 640px; margin: 0; color: var(--rr-muted); font-size: 14px; }
.performance-grid { display: grid; gap: 14px; }
.performance-overview { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.performance-stat { min-width: 0; border: 1px solid var(--rr-border); border-radius: var(--rr-radius-l, 12px); padding: 18px; background: var(--rr-surface); box-shadow: var(--rr-shadow-card); }
.performance-stat.primary { background: linear-gradient(145deg, var(--rr-accent-surface), var(--rr-surface)); }
.performance-stat > span { color: var(--rr-muted); font-size: 12px; font-weight: 600; }
.performance-stat strong { display: block; margin: 5px 0; color: var(--rr-heading); font-family: var(--rr-font-sans); font-size: 34px; line-height: 1; }
.performance-stat strong small { margin-left: 4px; color: var(--rr-muted-soft); font-family: inherit; font-size: 14px; }
.performance-stat p { overflow: hidden; margin: 0; color: var(--rr-muted-faint); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.performance-config { border-block:1px solid var(--rr-border); }
.performance-config summary {
  display:flex; align-items:center; gap:8px 12px; flex-wrap:wrap; padding:10px 2px; cursor:pointer;
  color:var(--rr-heading); font-size:14px; list-style:none;
}
.performance-config summary::-webkit-details-marker { display:none; }
.performance-config summary span { font-size:13px; color:var(--rr-muted); font-variant-numeric:tabular-nums; }
.performance-config summary .performance-unsaved { color:var(--rr-warning-text); }
.config-chevron { margin-inline-start:auto; }
.performance-config[open] .config-chevron { transform:rotate(180deg); }
.performance-config-copy { margin-bottom:14px; }
.chart-groups { display:flex; flex-wrap:wrap; gap:4px; margin-inline-end:auto; }
.chart-groups button {
  min-height:38px; padding:6px 12px; font-size:14px; border-radius:var(--rr-radius-m); color:var(--rr-muted);
}
.chart-groups button:hover, .chart-groups button:focus-visible { color:var(--rr-accent-text); background:var(--rr-subtle); }
.chart-groups button[aria-pressed="true"] { color:var(--rr-accent-text); background:var(--rr-accent-surface); font-weight:600; }
.performance-panel h2 { margin: 4px 0 5px; font-family: var(--rr-font-sans); font-size: 18px; }
.performance-config-copy p { margin: 0; color: var(--rr-muted); font-size: 12px; }
.performance-config-fields { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); align-items: center; gap: 10px; }
.performance-toolbar { display:flex; align-items:center; flex-wrap:wrap; gap:10px; }
.performance-toolbar .v-autocomplete { max-width:220px; flex:1 1 165px; }
.performance-toolbar > span { color: var(--rr-muted-soft); font-size: 12px; }
.performance-charts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.performance-charts > :last-child:nth-child(odd) { grid-column:1/-1; }
.performance-bottom { grid-template-columns: minmax(0, .8fr) minmax(0, 1.2fr); }
.performance-hotspots { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.performance-panel { min-width: 0; border: 1px solid var(--rr-border); border-radius: var(--rr-radius-l, 12px); padding: 16px; background: var(--rr-surface); }
.performance-panel header { display: flex; align-items: flex-start; justify-content: space-between; gap: 14px; margin-bottom: 14px; }
.performance-panel header > b { color: var(--rr-muted); font-size: 12px; }
.performance-source-list, .performance-slow-list { display: grid; gap: 8px; }
.performance-source-list > div { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center; gap: 10px; border-radius: 14px; padding: 11px 12px; background: var(--rr-subtle); }
.performance-source-list div div, .performance-slow-list div div { display: grid; min-width: 0; }
.performance-source-list strong, .performance-slow-list b { overflow: hidden; color: var(--rr-heading); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
.performance-source-list span { color: var(--rr-muted-faint); font-size: 12px; }
.performance-slow-list span { color: var(--rr-muted); font-size: 12px; }
.performance-source-list b { color: var(--rr-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.performance-slow-list { max-height: 310px; overflow: auto; }
.performance-slow-list > div { display: grid; grid-template-columns: 82px minmax(0, 1fr); gap: 12px; border-left: 3px solid var(--rr-error-text); border-radius: 0 12px 12px 0; padding: 10px 12px; background: var(--rr-error-surface); }
.performance-slow-list > div > strong { color: var(--rr-error-text); font-size: 12px; font-variant-numeric: tabular-nums; }
.performance-log-panel pre { max-height: 430px; overflow: auto; border-radius: 16px; padding: 16px; background: var(--rr-subtle); color: var(--rr-text); font: 11px/1.65 Consolas, "Courier New", monospace; white-space: pre-wrap; word-break: break-all; }
.performance-table-wrap { min-width: 0; }
.performance-overhead-grid { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 10px; }
.performance-overhead-grid > div { display: grid; gap: 4px; border-radius: 14px; padding: 12px; background: var(--rr-subtle); }
.performance-overhead-grid span { color: var(--rr-muted); font-size: 12px; }
.performance-overhead-grid strong { color: var(--rr-heading); font-size: 15px; font-variant-numeric: tabular-nums; }
@media (max-width: 1250px) { .performance-overview { grid-template-columns: repeat(2, minmax(0, 1fr)); } .performance-config-fields { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (max-width: 900px) { .performance-hero { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 4px 0 12px; color: var(--rr-text); } .performance-charts, .performance-bottom, .performance-hotspots { grid-template-columns: 1fr; } .performance-config-fields { grid-template-columns: repeat(2, minmax(0, 1fr)); } .performance-overhead-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 620px) { .performance-hero { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 4px 0 12px; color: var(--rr-text); } .performance-overview, .performance-config-fields { grid-template-columns: 1fr; } .performance-toolbar { align-items: stretch; flex-direction: column; } .performance-toolbar .v-autocomplete { max-width:none; flex-basis:auto; } .chart-groups { margin:0; } .chart-groups button { padding:6px; flex:1 1 auto; font-size:13px; } }
</style>

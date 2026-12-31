<script setup lang="ts">
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from "vue";
import { translateText as t, useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { clearPersistentPreviewPrefix, previewAccessDenied, readPersistentPreview, writePersistentPreview } from "../../../../../ribiwebgui/src/readPreviewCache";
import UsageTrendChart from "./UsageTrendChart.vue";
import { createModelUsageReader, uniqueModelCalls, type ModelUsageResult } from "../model-service-usage";
import RrDataTable from "../../../../../ribiwebgui/src/components/ui/RrDataTable.vue";
import RrEmptyState from "../../../../../ribiwebgui/src/components/ui/RrEmptyState.vue";
import RrSkeleton from "../../../../../ribiwebgui/src/components/ui/RrSkeleton.vue";
import RrStatusBadge from "../../../../../ribiwebgui/src/components/ui/RrStatusBadge.vue";
import {
  addCounts, downloadUsageCsv, emptyCounts, rangeLength, readDevices, readSnapshot, shiftDay, uncachedInput, UsageRequestError,
  type Counts, type DateRange, type UsageDevice, type UsageRow, type UsageSnapshot
} from "../usage-client";

type TableHeader = { key: string; title: string; align?: "start" | "center" | "end" };

type DeviceResult = {
  device: UsageDevice;
  state: UsageSnapshot["state"] | "offline" | "unsupported" | "uninstalled";
  snapshot?: UsageSnapshot;
  modelUsage?: ModelUsageResult;
};
type ComputerRow = UsageRow & { deviceId: string; computer: string };

const { locale } = useI18n();
defineProps<{ embedded?: boolean }>();
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const calendar = new Intl.DateTimeFormat("en-CA", {
  timeZone, year: "numeric", month: "2-digit", day: "2-digit"
});
const calendarToday = ref(calendar.format(new Date()));
const range = ref<DateRange>({ from: shiftDay(calendarToday.value, -6), to: calendarToday.value });
let readModelUsage = createModelUsageReader();
let directoryDenied = false;
const from = ref(range.value.from);
const to = ref(range.value.to);
const deviceFilter = ref("");
const agentFilter = ref("");
const modelFilter = ref("");
const chosenDay = ref("");
const page = ref(1);
const usagePreviewKey = () => ["agent-usage", timeZone, range.value.from, range.value.to];
const deviceKey = (device: UsageDevice) => JSON.stringify([device.id, device.instanceId, device.ownerDeviceId, device.local, device.kind]);
let lastCompleteDirectory: Set<string> | undefined;
function previewForRange(): DeviceResult[] {
  if (directoryDenied) return [];
  const saved = readPersistentPreview<DeviceResult[]>(usagePreviewKey());
  if (!Array.isArray(saved)) return [];
  return saved.filter(result => result?.device?.id && (!lastCompleteDirectory || lastCompleteDirectory.has(deviceKey(result.device))));
}
const results = ref<DeviceResult[]>(previewForRange());
const loading = ref(false);
const directoryError = ref(false);
const dateError = ref(false);
const coverageOpen = ref(false);
const pageSize = 15;
let request: AbortController | undefined;
let active = false;

const deviceTitle = (device: UsageDevice) => device.name || device.hostname || (device.local ? t("本机") : device.instanceId || device.id);
const labelModel = (model: unknown) => (typeof model === "string" && model) || t("模型未记录");
const agentLabel = (agent: unknown) => t(typeof agent === "string" ? agent : "");
const total = (counts: Counts) => counts.input + counts.output;
const exact = (value: unknown) => new Intl.NumberFormat(locale.value).format(Number(value));
const compact = (value: number) => new Intl.NumberFormat(locale.value, { notation: "compact", maximumFractionDigits: 2 }).format(value);
const clock = (value: string) => new Intl.DateTimeFormat(locale.value, { dateStyle: "short", timeStyle: "short", timeZone }).format(new Date(value));
const dayCount = computed(() => rangeLength(range.value));
const availableRows = computed<ComputerRow[]>(() => {
  const agents = results.value.flatMap(({ device, snapshot }) => (snapshot?.rows ?? [])
    .map(row => ({ ...row, deviceId: device.id, computer: deviceTitle(device) })));
  const modelCalls = uniqueModelCalls(results.value.flatMap(({ device, modelUsage }) => (modelUsage?.rows ?? [])
    .map(row => ({ ...row, deviceId: device.id, computer: deviceTitle(device) }))));
  return [...agents, ...modelCalls];
});
const byDevice = computed(() => availableRows.value.filter(row => !deviceFilter.value || row.deviceId === deviceFilter.value));
const byAgent = computed(() => byDevice.value.filter(row => !agentFilter.value || row.agent === agentFilter.value));
const filtered = computed(() => byAgent.value.filter(row => !modelFilter.value || (row.model || "\u0000") === modelFilter.value));
const dayFiltered = computed(() => filtered.value.filter(row => !chosenDay.value || row.day === chosenDay.value));
const totals = computed(() => dayFiltered.value.reduce(addCounts, emptyCounts()));

const devices = computed(() => [{ title: t("全部电脑"), value: "" }, ...results.value.map(({ device }) =>
  ({ title: deviceTitle(device), value: device.id }))]);
const agents = computed(() => [{ title: t("全部 Agent 和服务"), value: "" },
  ...[...new Set(byDevice.value.map(row => row.agent))].sort().map(agent => ({ title: t(agent), value: agent }))]);
const models = computed(() => [{ title: t("全部模型"), value: "" },
  ...[...new Set(byAgent.value.map(row => row.model))].sort().map(model => ({ title: labelModel(model), value: model || "\u0000" }))]);

const chart = computed(() => {
  const grouped = new Map<string, Counts>();
  for (const row of filtered.value) {
    const counts = grouped.get(row.day) ?? emptyCounts();
    addCounts(counts, row);
    grouped.set(row.day, counts);
  }
  return Array.from({ length: dayCount.value }, (_, index) => {
    const day = shiftDay(range.value.from, index);
    return { day, ...(grouped.get(day) ?? emptyCounts()) };
  });
});
const detailRows = computed(() => {
  const grouped = new Map<string, ComputerRow>();
  for (const row of dayFiltered.value) {
    const key = JSON.stringify([row.deviceId, row.agent, row.model]);
    const previous = grouped.get(key);
    if (previous) addCounts(previous, row);
    else grouped.set(key, { ...row });
  }
  return [...grouped.entries()].sort(([, a], [, b]) => total(b) - total(a));
});
const pageCount = computed(() => Math.max(1, Math.ceil(detailRows.value.length / pageSize)));
const visibleRows = computed(() => detailRows.value.slice((page.value - 1) * pageSize, page.value * pageSize));
const successful = computed(() => results.value.filter(result => result.snapshot?.indexedAt ||
  result.modelUsage?.state === "ready" || result.modelUsage?.rows.length).length);
const collecting = computed(() => loading.value && !successful.value);
const hasGaps = computed(() => directoryError.value || results.value.some(result =>
  ["offline", "unsupported", "uninstalled", "unavailable"].includes(result.state) ||
  (result.modelUsage && (result.modelUsage.state !== "ready" || result.modelUsage.unreported > 0)) ||
  result.snapshot?.sources.some(source => source.state === "partial" || source.state === "unsupported")));

const statusTone = (status: string): "success" | "warning" | "error" | "info" | "neutral" => {
  switch (status) {
    case "ready": return "success";
    case "partial":
    case "missing":
    case "offline": return "warning";
    case "unavailable": return "error";
    case "collecting": return "info";
    default: return "neutral";
  }
};
const statusText = (status: string) => ({
  ready: t("已读取"), partial: t("已读取部分日志"), empty: t("没有用量记录"),
  missing: t("没有找到日志来源"), offline: t("当前离线"), unsupported: t("轻量节点未接入"),
  uninstalled: t("未安装采集模块"), unavailable: t("读取失败"), collecting: t("正在采集")
})[status] ?? status;

const usageRows = computed(() => visibleRows.value.map(([key, row]) => ({
  key: `${key}-${row.deviceId}-${row.agent}-${row.model}`,
  computer: row.computer,
  agent: row.agent,
  model: row.model,
  total: total(row),
  cached: row.cached,
  uncached: uncachedInput(row),
  output: row.output,
  requests: row.requests
})));
const usageHeaders = computed<TableHeader[]>(() => [
  { key: "computer", title: t("电脑") },
  { key: "agent", title: t("Agent 或服务") },
  { key: "model", title: t("模型") },
  { key: "total", title: t("总 Token"), align: "end" },
  { key: "cached", title: t("缓存输入"), align: "end" },
  { key: "uncached", title: t("未命中缓存输入"), align: "end" },
  { key: "output", title: t("输出 Token"), align: "end" },
  { key: "requests", title: t("请求"), align: "end" }
]);

watch([deviceFilter, agentFilter, modelFilter, chosenDay, range], () => { page.value = 1; });
watch(pageCount, count => { page.value = Math.min(page.value, count); });

async function refresh(force = false) {
  request?.abort();
  calendarToday.value = calendar.format(new Date());
  const current = new AbortController();
  request = current;
  const signal = current.signal;
  const selectedRange = range.value;
  const previewKey = usagePreviewKey();
  loading.value = true;
  let previewsRevoked = false;
  function revokeCachedRanges() {
    if (previewsRevoked) return;
    previewsRevoked = true;
    clearPersistentPreviewPrefix(["agent-usage"]);
  }
  try {
    let devices = results.value.map(result => result.device);
    try {
      const directory = await readDevices(signal);
      if (signal.aborted) return;
      if (!Array.isArray(directory.computers) || directory.computers.some(d => !d || typeof d.id !== "string" || !d.id)) {
        throw new Error("Invalid computer directory");
      }
      directoryDenied = false;
      devices = directory.computers;
      directoryError.value = Boolean(directory.sourceErrors?.length);
      if (!directoryError.value) {
        const visible = new Set(devices.map(deviceKey));
        const prior = lastCompleteDirectory ?? new Set(results.value.map(row => deviceKey(row.device)));
        if ([...prior].some(key => !visible.has(key))) {
          revokeCachedRanges();
          readModelUsage = createModelUsageReader();
          if (deviceFilter.value && !devices.some(device => device.id === deviceFilter.value)) deviceFilter.value = "";
        }
        lastCompleteDirectory = visible;
      }
    } catch (error) {
      if (signal.aborted) return;
      directoryError.value = true;
      if (error instanceof UsageRequestError && previewAccessDenied(error.status)) {
        results.value = [];
        directoryDenied = true;
        lastCompleteDirectory = undefined;
        revokeCachedRanges();
        readModelUsage = createModelUsageReader();
        deviceFilter.value = agentFilter.value = modelFilter.value = chosenDay.value = "";
        return;
      }
      if (directoryDenied) return;
      if (!devices.length) devices = [{ id: "local", instanceId: "local", local: true, status: "online", kind: "host" }];
    }
    if (signal.aborted) return;
    const previous = new Map(results.value.map(result => [deviceKey(result.device), result]));
    results.value = devices.map(device => {
      const saved = previous.get(deviceKey(device));
      if (device.status === "offline") return { device, state: "offline", snapshot: saved?.snapshot, modelUsage: saved?.modelUsage };
      if (device.kind === "node") return { device, state: "unsupported" };
      return { device, state: "collecting", snapshot: saved?.snapshot, modelUsage: saved?.modelUsage };
    });
    const indices = results.value.flatMap((result, index) => result.state === "collecting" ? [index] : []);
    // Give this computer a slot first without changing the order displayed by the directory.
    indices.sort((a, b) => Number(!!devices[b].local) - Number(!!devices[a].local));
    // Four reads per source. Slow model histories must not occupy the other computers' snapshot slots.
    async function collect(read: (index: number, device: UsageDevice, prior: DeviceResult | undefined, recheck: boolean) => Promise<void>) {
      let cursor = 0;
      await Promise.all(Array.from({ length: Math.min(4, indices.length) }, async () => {
        while (cursor < indices.length && !signal.aborted) {
          const index = indices[cursor++];
          const device = devices[index];
          const prior = previous.get(deviceKey(device));
          await read(index, device, prior, force || prior?.state === "offline");
        }
      }));
    }
    await Promise.all([
      collect(async (index, device, _prior, recheck) => {
        const reply = await readSnapshot(device, selectedRange, timeZone, signal, recheck, snapshot => {
          if (!signal.aborted) results.value[index] = { ...results.value[index], snapshot };
        });
        if (signal.aborted) return;
        if (reply.discardPreview) revokeCachedRanges();
        results.value[index] = {
          ...results.value[index], state: reply.state,
          snapshot: reply.snapshot?.indexedAt ? reply.snapshot : reply.discardPreview ? undefined : results.value[index].snapshot
        };
      }),
      collect(async (index, device, prior, recheck) => {
        let modelUsage = await readModelUsage(device, selectedRange, timeZone, signal, recheck);
        if (signal.aborted) return;
        if (modelUsage.accessDenied || modelUsage.state === "uninstalled") revokeCachedRanges();
        const saved = prior?.modelUsage;
        if (saved && modelUsage.state === "unavailable" && !modelUsage.accessDenied && !modelUsage.rows.length) {
          modelUsage = { ...saved, state: "unavailable" };
        }
        results.value[index] = { ...results.value[index], modelUsage };
      })
    ]);
    if (!signal.aborted) {
      const saved = results.value.filter(result => result.snapshot?.indexedAt || result.modelUsage?.rows.length);
      writePersistentPreview(previewKey, saved.length ? saved : undefined);
    }
  } finally {
    if (!signal.aborted) loading.value = false;
  }
}

function applyRange() {
  const next = { from: from.value, to: to.value };
  dateError.value = !rangeLength(next);
  if (dateError.value) return;
  if (next.from !== range.value.from || next.to !== range.value.to) {
    range.value = next;
    results.value = previewForRange();
    chosenDay.value = "";
    agentFilter.value = "";
    modelFilter.value = "";
  }
  void refresh();
}

function preset(days: number) {
  calendarToday.value = calendar.format(new Date());
  from.value = shiftDay(calendarToday.value, 1 - days);
  to.value = calendarToday.value;
  applyRange();
}

function normalizeModelFilter(value: string) {
  modelFilter.value = value || "";
}
function exportCsv() {
  downloadUsageCsv(dayFiltered.value, "rabi-usage-" + range.value.from + "-" + range.value.to + ".csv");
}

function refreshWhenVisible() {
  if (active && !document.hidden && !loading.value) void refresh();
}

function activate() {
  if (active) return;
  active = true;
  document.addEventListener("visibilitychange", refreshWhenVisible);
  refreshWhenVisible();
}

function deactivate() {
  active = false;
  document.removeEventListener("visibilitychange", refreshWhenVisible);
  request?.abort();
  loading.value = false;
}

onMounted(activate);
onActivated(activate);
onDeactivated(deactivate);
onBeforeUnmount(deactivate);
</script>

<template>
  <main class="usage-page" :class="{ 'page-shell': !embedded }">
    <section class="usage-panel usage-filters" :aria-label="t('查询')">
      <form class="range-form" @submit.prevent="applyRange">
        <v-text-field v-model="from" type="date" :label="t('起始日期')" density="compact" variant="outlined" hide-details />
        <v-text-field v-model="to" type="date" :label="t('结束日期')" density="compact" variant="outlined" hide-details />
        <v-btn type="submit" color="primary">{{ t("查询") }}</v-btn>
        <div class="date-presets">
          <v-btn variant="tonal" size="small" @click="preset(7)">{{ t("近 7 天") }}</v-btn>
          <v-btn variant="tonal" size="small" @click="preset(30)">{{ t("近 30 天") }}</v-btn>
          <v-btn icon="mdi-refresh" size="small" variant="text" :loading="collecting"
            :aria-label="t('刷新用量')" :title="t('刷新用量')" @click="refresh(true)" />
        </div>
      </form>
      <p v-if="dateError" role="alert" class="usage-note">{{ t("最多查询 90 天，请检查起止日期。") }}</p>
      <div class="dimension-filters">
        <v-autocomplete v-model="deviceFilter" :items="devices" :label="t('电脑')" variant="outlined" density="compact" hide-details
          @update:model-value="agentFilter = ''; modelFilter = ''" />
        <v-autocomplete v-model="agentFilter" :items="agents" :label="t('Agent 或服务')" variant="outlined" density="compact" hide-details
          @update:model-value="modelFilter = ''" />
        <v-autocomplete :model-value="modelFilter" :items="models" :label="t('模型')" variant="outlined" density="compact" hide-details
          @update:model-value="normalizeModelFilter" />
      </div>
      <div class="filter-footer">
        <span>{{ timeZone }}</span>
      </div>
    </section>

    <div v-if="collecting" class="usage-skeleton" role="status" :aria-label="t('正在读取电脑和日志')">
      <RrSkeleton variant="cards" :lines="4" />
    </div>
    <div v-if="hasGaps" class="usage-note" role="status">
      {{ t("有设备或日志来源未覆盖，当前只显示已读取的用量。") }}
      <v-btn size="small" variant="text" @click="coverageOpen = true">{{ t("采集覆盖") }}</v-btn>
    </div>

    <section class="usage-metrics" aria-live="polite">
      <div class="usage-panel metric metric-primary">
        <div>{{ t("总 Token") }}</div>
        <strong :title="exact(total(totals))">{{ successful ? compact(total(totals)) : "—" }}</strong>
        <small v-if="successful">{{ t("日均 Token") }} {{ compact(Math.round(total(totals) / (chosenDay ? 1 : dayCount))) }}</small>
      </div>
      <div class="usage-panel metric"><div>{{ t("缓存输入") }}</div><strong :title="exact(totals.cached)">{{ successful ? compact(totals.cached) : "—" }}</strong>
        <small v-if="totals.input > (totals.unknownCacheInput ?? 0)">{{ new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format(totals.cached / (totals.input - (totals.unknownCacheInput ?? 0))) }}</small></div>
      <div class="usage-panel metric"><div>{{ t("未命中缓存输入") }}</div><strong :title="exact(uncachedInput(totals))">{{ successful ? compact(uncachedInput(totals)) : "—" }}</strong>
        <small v-if="totals.unknownCacheInput">{{ compact(totals.unknownCacheInput) }} {{ t("输入 Token 缺少缓存记录") }}</small></div>
      <div class="usage-panel metric"><div>{{ t("输出 Token") }}</div><strong :title="exact(totals.output)">{{ successful ? compact(totals.output) : "—" }}</strong>
        <small v-if="successful">{{ exact(totals.requests) }} {{ t("请求") }}</small></div>
    </section>

    <section class="usage-panel usage-trend">
      <header class="section-title">
        <h2>{{ t("每日用量") }}</h2>
        <v-btn v-if="chosenDay" variant="text" size="small" @click="chosenDay = ''">{{ chosenDay }} · {{ t("查看全天") }}</v-btn>
      </header>
      <RrEmptyState
        v-if="!filtered.length"
        compact
        :icon="collecting ? 'mdi-access-point-network-outline' : 'mdi-chart-arc'"
        :title="t(collecting ? '正在读取电脑和日志' : '暂无匹配用量')"
      />
      <UsageTrendChart v-else :days="chart" :selected="chosenDay"
        @select="day => chosenDay = chosenDay === day ? '' : day" />
    </section>

    <section class="usage-panel usage-detail">
      <header class="section-title">
        <h2>{{ t("用量明细") }}</h2>
        <v-btn variant="outlined" size="small" prepend-icon="mdi-download-outline" :disabled="!dayFiltered.length" @click="exportCsv">
          {{ t("导出 CSV") }}
        </v-btn>
      </header>
      <RrEmptyState
        v-if="!detailRows.length"
        compact
        :icon="collecting ? 'mdi-access-point-network-outline' : 'mdi-table-off'"
        :title="t(collecting ? '正在读取电脑和日志' : '暂无匹配用量')"
      />
      <div v-else class="table-scroll">
        <RrDataTable :headers="usageHeaders" :items="usageRows" row-key="key" :compact-columns="['computer', 'total']" :compact-context="['agent', 'model']">
          <template #cell-agent="{ value }">{{ agentLabel(value) }}</template>
          <template #cell-model="{ value }">{{ labelModel(value) }}</template>
          <template #cell-total="{ value }"><strong>{{ exact(value) }}</strong></template>
          <template #cell-cached="{ value }">{{ exact(value) }}</template>
          <template #cell-uncached="{ value }">{{ exact(value) }}</template>
          <template #cell-output="{ value }">{{ exact(value) }}</template>
          <template #cell-requests="{ value }">{{ exact(value) }}</template>
        </RrDataTable>
      </div>
      <div v-if="pageCount > 1" class="usage-pagination">
        <v-btn icon="mdi-chevron-left" size="small" variant="text" :aria-label="t('上一页')" :disabled="page === 1" @click="page--" />
        <span>{{ page }} / {{ pageCount }}</span>
        <v-btn icon="mdi-chevron-right" size="small" variant="text" :aria-label="t('下一页')" :disabled="page === pageCount" @click="page++" />
      </div>
    </section>

    <details class="usage-panel usage-coverage" :open="coverageOpen" @toggle="coverageOpen = ($event.target as HTMLDetailsElement).open">
      <summary><strong>{{ t("采集覆盖") }}</strong><span>{{ successful }} / {{ results.length }} {{ t("电脑") }}</span></summary>
      <p v-if="directoryError" class="usage-note">{{ t("读取设备列表失败") }}</p>
      <div v-for="result in results" :key="result.device.id" class="coverage-row">
        <div>
          <strong>{{ deviceTitle(result.device) }}</strong>
          <small v-if="result.snapshot?.indexedAt">{{ clock(result.snapshot.indexedAt) }}</small>
        </div>
        <RrStatusBadge size="small" :label="statusText(result.state)" :tone="statusTone(result.state)" />
        <ul v-if="result.snapshot?.sources.length || result.modelUsage" class="coverage-sources">
          <li v-if="result.modelUsage">
            <span>{{ t("Rabi 模型服务") }}</span> <span>{{ statusText(result.modelUsage.state) }}</span>
            <span v-if="result.modelUsage.unreported"> · {{ result.modelUsage.unreported }} {{ t("次模型调用未报告 Token") }}</span>
          </li>
          <li v-for="source in result.snapshot?.sources ?? []" :key="source.agent">
            <span>{{ source.agent }}</span> <span>{{ source.state === "unsupported" ? t("暂无采集器") : statusText(source.state) }}</span>
          </li>
        </ul>
      </div>
    </details>
    <p class="usage-footnote">{{ t("仅统计日志记录的模型请求。缓存输入已包含在总量里。") }}</p>
  </main>
</template>

<style scoped>
.usage-page { display: grid; grid-template-columns:minmax(0,1fr); gap:14px; min-width:0; padding-block:24px 36px; }
.usage-page:not(.page-shell) { padding: 0; }
.section-title, .filter-footer, .usage-coverage summary {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
}
.usage-footnote, .usage-note, .filter-footer, .metric small, .coverage-row small { color: var(--rr-muted); }
.usage-panel {
  min-width: 0; padding: 18px; background: var(--rr-surface); color: var(--rr-text);
  border: 1px solid var(--rr-border); border-radius: var(--rr-radius-l);
}
.usage-filters { display: grid; gap: 12px; }
.range-form { display: grid; grid-template-columns: minmax(140px, 1fr) minmax(140px, 1fr) auto auto; gap: 10px; align-items: center; }
.date-presets { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.dimension-filters { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
.filter-footer, .usage-footnote, .metric small, .coverage-row small { font-size: .82rem; }
.usage-metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.metric { display:grid; align-content:start; gap:4px; padding:16px 18px; overflow-wrap:anywhere; }
.metric > div { font-size:14px; font-weight:500; color:var(--rr-muted); }
.metric strong { font-size:clamp(1.25rem,2.5vw,1.6rem); font-weight:650; font-variant-numeric:tabular-nums; line-height:1.3; }
.metric-primary { background:var(--rr-accent-surface); border-color:var(--rr-accent-border); }
.metric-primary strong, .metric-primary > div { color:var(--rr-accent-text); }
.section-title h2 { margin: 0; font-size: 1.05rem; font-weight: 650; }
.table-scroll { overflow-x:auto; margin-top:10px; }
.usage-detail .rr-table--adaptive { border:0; box-shadow:none; }
.table-scroll :deep(.rr-table__table) { min-width: 760px; }
.usage-note {
  display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin:0; padding:10px 14px;
  background:var(--rr-warning-surface); color:var(--rr-warning-text); border-radius:var(--rr-radius-m);
}
.usage-note .v-btn { margin-inline-start:auto; }
.range-form > *, .dimension-filters > * { min-width:0; }
.coverage-row > div { min-width:0; overflow-wrap:anywhere; }
.usage-skeleton { margin: 4px 0; }
.usage-pagination { display: flex; justify-content: end; align-items: center; gap: 8px; margin-top: 8px; }
.usage-coverage summary { cursor: pointer; }
.coverage-row { display: flex; gap: 8px 16px; align-items: baseline; flex-wrap: wrap; padding: 12px 0 0; }
.coverage-row > div { display: flex; gap: 8px; flex-wrap: wrap; }
.coverage-sources { display: flex; flex: 0 0 100%; flex-wrap: wrap; gap: 4px 14px; list-style: none; padding: 0; color: var(--rr-muted); font-size: .84rem; }
@media (max-width: 800px) { .usage-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .range-form { grid-template-columns: 1fr 1fr auto; } .date-presets { grid-column: 1 / -1; } }
@media (max-width: 520px) { .usage-panel { padding: 12px; } .usage-metrics {gap:8px;} .metric > div {font-size:13px;} .dimension-filters { grid-template-columns: 1fr; }
  .range-form { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } }
</style>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import type { AgentAdapterManifest } from "@shared/agentAdapterCapabilities";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { pluginCatalogClient, type WebPluginCatalog } from "../../../../../ribiwebgui/src/pluginCatalogClient";
import { declaredAdapters, type ModuleDeclaration } from "../declaredAdapters";
import { enhancementDetail } from "../agentEnhancements";
import { publishedDisplay } from "../agentDisplay";
import { hasManualChat, stateReportingScope } from "../agentSessionSupport";
import AgentAvatar from "../../../../../ribiwebgui/src/components/AgentAvatar.vue";

const { t } = useI18n();
const open = ref(false);
const loading = ref(false);
const failed = ref(false);
const partial = ref(false);
const unavailable = shallowRef<string[]>([]);
const descriptors = import.meta.glob<ModuleDeclaration>("../../../*/agent-adapter.json", { eager: true, import: "default" });
const versions = import.meta.glob<string>("../../../*/rabi.plugin.json", { eager: true, import: "version" });
const selection = shallowRef<{ adapter: AdapterRow; tag: Enhancement } | null>(null);
let detailTrigger: HTMLElement | undefined;

function showDetail(adapter: AdapterRow, tag: Enhancement, event: MouseEvent) {
  detailTrigger = event.currentTarget as HTMLElement;
  selection.value = { adapter, tag };
}

function restoreDetailFocus() {
  if (selection.value) return;
  if (open.value && detailTrigger?.isConnected) detailTrigger.focus({ preventScroll: true });
  detailTrigger = undefined;
}

defineProps<{ canConfigure?: boolean }>();
const emit = defineEmits<{ configure: [type: string] }>();
const hookTab = ref("events");
const activeStage = ref(0);
function selectStage(index: number, e: MouseEvent) {
  activeStage.value = index;
  const button = e.currentTarget as HTMLElement;
  requestAnimationFrame(() => {
    const container = button.closest(".hook-guide");
    if (!container) return;
    if (getComputedStyle(container).display === "grid") container.scrollTop = 0;
    else container.scrollTop += button.getBoundingClientRect().top - container.getBoundingClientRect().top;
  });
}
watch(selection, () => { hookTab.value = "events"; activeStage.value = 0; });
const detail = computed(() => selection.value && enhancementDetail(selection.value.adapter.manifest.type, selection.value.tag.id));

const columns = [
  { feature: "listSessions", label: "会话列表" },
  { feature: "readMessageHistory", label: "消息历史" },
  { feature: "sendMessages", label: "发送消息" },
  { feature: "viewRunningState", label: "运行状态" },
  { feature: "desktopQuestions", label: "桌面待答" },
  { feature: "usageStatistics", label: "用量统计" },
] as const;
type Feature = (typeof columns)[number]["feature"];
type PublishedManifest = AgentAdapterManifest & {
  capabilities: {
    agentServices?: Partial<Record<Feature, true>>;
    rabiEnhancements?: unknown;
    turnDelivery?: {
      readonly insert?: boolean;
      readonly queue?: boolean;
      readonly followsAgentSetting?: boolean;
      readonly note?: string;
    };
  };
  /** 顶层声明：该端会上报运行时状态，供「Agent 运行状态」插件汇总。 */
  agentStateReporting?: boolean;
};
type Enhancement = { id: string; label: string };
type AdapterRow = { key: string; manifest: PublishedManifest; enhancements: Enhancement[] };
/** 单元格三态：✓ 完全支持 / ○ 部分支持 / — 未接入。`text` 是单元格里可见的短词。 */
type CellStatus = { kind: "full" | "partial" | "none"; icon: string; text: string; label: string; title: string };
const inlineEnhancementLimit = 3;
const adapters = shallowRef<AdapterRow[]>([]);
const search = ref<string | null>("");
const filterText = computed(() => search.value?.trim().toLowerCase() ?? "");
const filteredAdapters = computed(() => {
  const query = filterText.value;
  if (!query) return adapters.value;
  return adapters.value.filter(adapter => {
    const { manifest, enhancements } = adapter;
    const matches = (label: string) => label.toLowerCase().includes(query);
    return [manifest.label, manifest.type, ...enhancements.map(tag => t(tag.label))].some(matches)
      || columns.some(column => {
        const status = statusOf(adapter, column.feature);
        return status.kind !== "none" && [t(column.label), status.text].some(matches);
      });
  });
});

/**
 * 单元格状态的唯一判定处。
 *
 * 「发送消息」不能只看布尔：能不能**指定**插入还是排队，各端差得很远。只有 insert 与 queue
 * 都为真才打钩；能选但只支持其中一种、或端方由自己的编辑器设置决定，都显示圆圈并在
 * tooltip 里说明，避免把「部分支持」画成「完全支持」。
 */
function statusOf(adapter: AdapterRow, feature: Feature): CellStatus {
  if (feature === "desktopQuestions") {
    const mode = adapter.manifest.capabilities.desktopQuestions;
    if (mode !== "async" && mode !== "server") {
      return { kind: "none", icon: "—", text: "", label: t("未声明"), title: t("未声明") };
    }
    const title = mode === "async" ? t("仅支持本机桌面会话的异步提问") : t("需配置本机问题服务端口");
    return { kind: "partial", icon: "○", text: mode === "async" ? t("异步提问") : t("本地服务"), label: title, title };
  }
  if (feature === "viewRunningState") {
    const scope = stateReportingScope(adapter.manifest);
    if (scope === "none") {
      return { kind: "none", icon: "—", text: "", label: t("未声明"), title: t("未声明") };
    }
    if (scope === "handoff") {
      const title = t("仅显示交接状态，无法确认原端是否开始执行。");
      return { kind: "partial", icon: "○", text: t("交接状态"), label: title, title };
    }
    if (scope === "delivery") {
      const title = t("显示消息投递和受理情况。请到原会话查看执行结果。");
      return { kind: "partial", icon: "○", text: t("投递状态"), label: title, title };
    }
    return { kind: "full", icon: "✓", text: t("实时"), label: t("可查看运行状态"), title: t("可查看运行状态") };
  }

  if (feature === "sendMessages" && hasManualChat(adapter.manifest)) {
    const title = t("可在这里复制草稿，请在原会话粘贴并发送。");
    return { kind: "partial", icon: "○", text: t("手动复制"), label: title, title };
  }
  const services = adapter.manifest.capabilities.agentServices;
  const supported = services?.[feature] === true;
  if (!supported) return { kind: "none", icon: "—", text: "", label: t("未声明"), title: t("未声明") };
  if (feature !== "sendMessages") return { kind: "full", icon: "✓", text: "", label: t("已接入"), title: t("已接入") };

  const delivery = adapter.manifest.capabilities.turnDelivery;
  const insert = delivery?.insert === true;
  const queue = delivery?.queue === true;
  const note = delivery?.note?.trim();
  const modes = insert && queue ? `${t("插入消息")} · ${t("排队消息")}`
    : insert ? t("插入消息")
      : queue ? t("排队消息") : "";

  if (!insert && !queue) {
    if (adapter.manifest.transport?.protocol === "process" && !delivery?.followsAgentSetting) {
      const title = t("可发送到原会话，无法指定插入或排队。");
      return { kind: "partial", icon: "○", text: t("续接会话"), label: title, title: note || title };
    }
    // 端方不提供发送方式选择：不是「不支持发消息」，所以不打钩也不画破折号。
    const reason = t("跟随 Agent 编辑器设置");
    return { kind: "partial", icon: "○", text: t("跟随设置"), label: reason,
      title: note ? `${reason}（${note}）` : reason };
  }
  if (insert && queue) {
    return { kind: "full", icon: "✓", text: t("插入 · 排队"), label: `${t("完全支持")} · ${modes}`,
      title: note ? `${modes}（${note}）` : modes };
  }
  const short = insert ? t("仅插入") : t("仅排队");
  const summary = `${t("部分支持")} · ${modes}`;
  return { kind: "partial", icon: "○", text: short, label: summary, title: note ? `${summary}（${note}）` : summary };
}

function enhancementsFrom(value: unknown): Enhancement[] {
  const enhancements = new Map<string, Enhancement>();
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!item || typeof item.id !== "string" || typeof item.label !== "string") continue;
      const id = item.id.trim();
      const label = item.label.trim();
      if (id && label && !enhancements.has(id)) enhancements.set(id, { id, label });
    }
  }
  return [...enhancements.values()];
}

function adapterRows(catalog: WebPluginCatalog) {
  const rows = new Map<string, AdapterRow>();
  const result = declaredAdapters(catalog, descriptors, versions);
  for (const item of result.declarations) {
    const { instanceId, type, pluginId, version, capability } = item;
    const manifest = item.manifest as PublishedManifest;
    const key = `${instanceId}:${type}`;
    const display = publishedDisplay(manifest, pluginId, version, capability);
    const enhancements = enhancementsFrom(display.capabilities.rabiEnhancements);
    // 「查看子 Agent」不是必需能力，不单独占一列：支持它的端在增强列里出一个标签即可。
    if (manifest.capabilities.agentServices?.viewSubagents === true && !enhancements.some(tag => tag.id === "subagents")) {
      enhancements.push({ id: "subagents", label: "子 Agent" });
    }
    rows.set(key, { key, manifest: display, enhancements });
  }
  return { rows: [...rows.values()].sort((a, b) => a.manifest.label.localeCompare(b.manifest.label)), unavailable: result.unavailable };
}

const reload = ref(0);
watch([open, reload], async ([visible], _, onCleanup) => {
  if (!visible) {
    search.value = "";
    selection.value = null;
    return;
  }
  let current = true;
  onCleanup(() => { current = false; });
  loading.value = true;
  failed.value = false;
  try {
    const catalog = await pluginCatalogClient.readWeb();
    if (!current) return;
    const result = adapterRows(catalog);
    adapters.value = result.rows;
    unavailable.value = result.unavailable;
    partial.value = catalog.partial === true || result.unavailable.length > 0;
  } catch {
    if (current) failed.value = true;
  } finally {
    if (current) loading.value = false;
  }
}, { flush: "sync" });
</script>

<template>
  <v-dialog v-model="open" :persistent="selection !== null" no-click-animation max-width="1120" height="720" aria-labelledby="agent-capabilities-title">
    <template #activator="{ props: activator }">
      <v-btn
        v-bind="activator"
        variant="text"
        rounded="pill"
        size="small"
        class="agent-capabilities-trigger"
        prepend-icon="mdi-format-list-checks"
        :aria-label="t('Agent 能力支持列表')"
        :title="t('Agent 能力支持列表')"
      >
        {{ t('Agent 能力支持列表') }}
      </v-btn>
    </template>
    <v-card class="agent-capabilities-card">
      <div class="agent-capabilities-heading">
        <v-card-title id="agent-capabilities-title" class="text-wrap">{{ t('Agent 能力支持列表') }}</v-card-title>
        <v-btn icon="mdi-close" variant="text" size="small" :aria-label="t('关闭')" @click="open = false" />
      </div>
      <v-card-subtitle class="agent-capabilities-caption">
        {{ t('按 Rabi 的 Agent 插件声明列出支持的功能。✓ 完全支持，○ 部分支持，— 未声明。点击增强标签查看详情。') }}
      </v-card-subtitle>
      <v-text-field
        v-if="adapters.length && !failed"
        v-model="search"
        class="agent-capabilities-search"
        :label="t('搜索')"
        :placeholder="t('搜索 Agent、功能或增强标签')"
        prepend-inner-icon="mdi-magnify"
        variant="outlined"
        density="compact"
        clearable
        hide-details
      />
      <v-card-text class="agent-capabilities-content">
        <v-progress-linear v-if="loading" indeterminate color="primary" :aria-label="t('正在读取 Agent 能力')" />
        <v-alert v-else-if="failed" type="error" variant="tonal">
          {{ t('暂时无法读取 Agent 能力。') }}
          <template #append><v-btn variant="text" @click="reload++">{{ t('重试') }}</v-btn></template>
        </v-alert>
        <template v-else>
          <v-alert v-if="partial" type="warning" variant="tonal" class="mb-3">{{ t('部分适配器信息暂不可用。') }} {{ unavailable.join('、') }}</v-alert>
          <p v-if="!adapters.length">{{ t('当前服务没有可显示的 Agent 适配器。') }}</p>
          <p v-else-if="!filteredAdapters.length" role="status">{{ t('没有匹配的 Agent 端') }}</p>
          <v-table v-else fixed-header density="compact" class="agent-capabilities-table" :aria-label="t('Agent 能力支持列表')">
            <thead>
              <tr>
                <th scope="col">{{ t('Agent 插件') }}</th>
                <th v-for="column in columns" :key="column.feature" scope="col">{{ t(column.label) }}</th>
                <th scope="col" class="agent-enhancements-heading">{{ t('Rabi 集成增强') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="adapter in filteredAdapters" :key="adapter.key">
                <th scope="row">
                  <span class="agent-capabilities-adapter">
                    <AgentAvatar :provider="adapter.manifest.type" :size="24" aria-hidden="true" />
                    {{ adapter.manifest.label }}
                  </span>
                </th>
                <td v-for="column in columns" :key="column.feature">
                  <span class="agent-capabilities-feature" aria-hidden="true">{{ t(column.label) }}</span>
                  <span
                    class="agent-capabilities-status"
                    :class="`is-${statusOf(adapter, column.feature).kind}`"
                    :title="statusOf(adapter, column.feature).title"
                  >
                    <span class="agent-capabilities-status-icon" aria-hidden="true">{{ statusOf(adapter, column.feature).icon }}</span>
                    <span v-if="statusOf(adapter, column.feature).text" class="agent-capabilities-status-text">
                      {{ statusOf(adapter, column.feature).text }}
                    </span>
                    <span class="agent-capabilities-status-label">{{ statusOf(adapter, column.feature).label }}</span>
                  </span>
                </td>
                <td class="agent-enhancements-cell">
                  <span class="agent-capabilities-feature" aria-hidden="true">{{ t('Rabi 集成增强') }}</span>
                  <div v-if="adapter.enhancements.length" class="agent-enhancements-inline">
                    <v-btn
                      v-for="tag in filterText ? adapter.enhancements : adapter.enhancements.slice(0, inlineEnhancementLimit)"
                      :key="tag.id" size="x-small" rounded="pill" variant="tonal"
                      class="agent-enhancements-chip"
                      :aria-label="`${adapter.manifest.label} · ${t(tag.label)}`"
                      aria-haspopup="dialog"
                      @click="showDetail(adapter, tag, $event)"
                    >{{ t(tag.label) }}</v-btn>
                    <v-btn v-if="!filterText && adapter.enhancements.length > inlineEnhancementLimit"
                      variant="tonal" size="x-small" rounded="pill" aria-haspopup="dialog"
                      :aria-label="`${t('查看全部增强标签')} · ${adapter.manifest.label}`"
                      @click="showDetail(adapter, adapter.enhancements[inlineEnhancementLimit]!, $event)"
                    >…</v-btn>
                  </div>
                  <span v-else :aria-label="t('暂无 Rabi 集成增强')">—</span>
                </td>
              </tr>
            </tbody>
          </v-table>
        </template>
      </v-card-text>
    </v-card>
    <v-dialog :model-value="!!selection" :max-width="detail?.steps.length ? 880 : 640" scrollable aria-labelledby="enhancement-title"
      @update:model-value="value => { if (!value) selection = null; }" @after-leave="restoreDetailFocus">
      <v-card v-if="selection && detail" :class="{ 'hook-card': detail.steps.length }">
        <div class="agent-capabilities-heading">
          <v-card-title id="enhancement-title" class="text-wrap d-flex align-center ga-2">
            <AgentAvatar :provider="selection.adapter.manifest.type" :size="24" aria-hidden="true" />
            {{ selection.adapter.manifest.label }} · {{ t(selection.tag.label) }}</v-card-title>
          <v-btn icon="mdi-close" variant="text" size="small" :aria-label="t('关闭')" @click="selection = null" />
        </div>
        <div v-if="selection.adapter.enhancements.length > 1" class="agent-enhancements-all flex-shrink-0 px-6 pb-2">
          <v-btn v-for="tag in selection.adapter.enhancements" :key="tag.id" size="small" rounded="pill"
            :aria-pressed="selection.tag.id === tag.id" variant="tonal"
            :color="selection.tag.id === tag.id ? 'primary' : undefined"
            @click="selection = { adapter: selection.adapter, tag }">{{ t(tag.label) }}</v-btn>
        </div>
        <v-tabs v-if="detail.steps.length" v-model="hookTab" color="primary" density="compact" class="flex-shrink-0 px-4 hook-tabs">
          <v-tab value="events">{{ t('触发与注入') }}</v-tab>
          <v-tab value="automation">{{ t('自动化与扩展') }}</v-tab>
        </v-tabs>
        <v-card-text v-if="!detail.steps.length" class="pt-3">{{ t(detail.summary) }}</v-card-text>
        <template v-else>
          <v-card-text v-if="hookTab === 'events'" class="hook-guide pa-0" :style="{ '--stage-count': detail.steps.length }">
            <div v-for="(step, index) in detail.steps" :key="step.event" class="hook-stage">
              <button type="button" class="hook-stage-button" :aria-pressed="index === activeStage"
                :style="{ gridRow: index + 1 }" @click="selectStage(index, $event)">
                <v-icon :icon="step.icon" size="20" />
                <span><strong>{{ t(step.title) }}</strong><small>{{ t(step.hint) }}</small></span>
                <v-icon icon="mdi-chevron-right" size="18" class="hook-chevron" />
              </button>
              <article v-if="index === activeStage" :key="step.event" class="hook-stage-body" aria-live="polite">
                <div class="hook-stage-title"><strong>{{ t(step.title) }}</strong><code>{{ step.event }}</code></div>
                <section>
                  <h4><v-icon icon="mdi-magnify" />{{ t('匹配依据') }}</h4>
                  <p>{{ t(step.basis) }}</p>
                </section>
                <section>
                  <h4><v-icon icon="mdi-cog-outline" />{{ t(step.action) }}</h4>
                  <p>{{ t(step.body) }}</p>
                </section>
                <section class="hook-options">
                  <h4><v-icon icon="mdi-tune-variant" />{{ t('用户可设置') }}</h4>
                  <div v-for="setting in step.settings" :key="setting.title">
                    <strong>{{ t(setting.title) }}</strong>
                    <p>{{ t(setting.body) }}</p>
                  </div>
                </section>
                <details v-if="step.injectsContext">
                  <summary>{{ t('查看注入方式') }}</summary>
                  <p>{{ t(detail.summary) }}</p>
                  <p>{{ t(detail.scope) }}</p>
                </details>
                <details v-for="note in step.injectsContext ? detail.notes : detail.notes.slice(0, 1)" :key="note.title">
                  <summary>{{ t(note.title) }}</summary>
                  <p v-for="line in note.lines" :key="line">{{ t(line) }}</p>
                </details>
              </article>
            </div>
          </v-card-text>
          <v-card-text v-else class="hook-rules">
            <div class="hook-options">
              <h4><v-icon icon="mdi-tune-variant" />{{ t('用户可设置') }}</h4>
              <p>{{ t('选择 Agent 后打开「触发与上下文」，设置会话、工具、完成通知和自动追问。') }}</p>
              <p>{{ t('先在对应 Agent 端安装 Hook。这里展示可用功能，当前开关状态请在规则页查看。') }}</p>
            </div>
            <section v-for="item in detail.automation" :key="item.title">
              <h4>{{ t(item.title) }}</h4>
              <p v-for="line in item.lines" :key="line">{{ t(line) }}</p>
            </section>
          </v-card-text>
          <div v-if="canConfigure" class="hook-footer">
            <span>{{ t('自动化 → Agent 规则') }}</span>
            <v-btn color="primary" variant="tonal" append-icon="mdi-arrow-right" class="text-none"
              @click="emit('configure', selection.adapter.manifest.type)">{{ t('打开 Agent 规则') }}</v-btn>
          </div>
        </template>
      </v-card>
    </v-dialog>
  </v-dialog>
</template>

<style scoped>
.hook-card { container: hook-card / inline-size; }
/* A quiet outlined pill: a secondary action that only takes the accent when it is used. */
.agent-capabilities-trigger {
  flex: none;
  border: 1px solid var(--rr-border);
  font-weight: 500;
  letter-spacing: 0;
  color: rgba(var(--v-theme-on-surface), .72);
  transition: border-color var(--rr-duration-fast) var(--rr-ease-out), background-color var(--rr-duration-fast) var(--rr-ease-out), color var(--rr-duration-fast) var(--rr-ease-out);
}
.agent-capabilities-trigger:hover,
.agent-capabilities-trigger:focus-visible {
  border-color: var(--rr-accent-border);
  background: var(--rr-accent-surface);
  color: var(--rr-accent-text);
}
@container agent-toolbar (max-width: 560px) {
  .agent-capabilities-trigger.v-btn {
    width: 40px;
    min-width: 40px;
    height: 40px;
    padding: 0;
  }
  .agent-capabilities-trigger :deep(.v-btn__content) { display: none; }
  .agent-capabilities-trigger :deep(.v-btn__prepend) { margin: 0; }
  .agent-capabilities-trigger :deep(.v-icon) { font-size: 20px; }
}
.agent-capabilities-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-inline-end: 12px;
}
.agent-capabilities-caption { white-space: normal; }
.agent-capabilities-card,
.agent-capabilities-content,
.agent-capabilities-table { min-height: 0; }
.agent-capabilities-card.v-card {
  container: agent-capabilities / inline-size;
  max-height: 100%;
  overflow: hidden;
}
.agent-capabilities-content {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.agent-capabilities-search {
  flex: none;
  margin: 12px 24px 0;
}
.agent-capabilities-feature { display: none; }
.agent-capabilities-table { flex: 1 1 auto; }
.agent-capabilities-table :deep(.v-table__wrapper) { overscroll-behavior: contain; }
.agent-capabilities-table :deep(table) { table-layout: fixed; }
.agent-capabilities-table th,
.agent-capabilities-table td { white-space: normal; overflow-wrap: anywhere; }
.agent-capabilities-table.v-table thead tr th {
  font-size: .8125rem;
  letter-spacing: 0;
  text-wrap: balance;
}
.agent-capabilities-table thead th:first-child { width: 17%; }
.agent-capabilities-table .agent-enhancements-heading { width: 22%; }
.agent-capabilities-table.v-table tr > :is(th, td) { padding: 6px; }
.agent-capabilities-table th:not(:first-child),
.agent-capabilities-table td { text-align: center; }
.agent-capabilities-table tbody th { font-weight: 500; }
.agent-capabilities-table .agent-enhancements-heading,
.agent-capabilities-table .agent-enhancements-cell { text-align: start; }
.agent-enhancements-inline,
.agent-enhancements-all {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.agent-enhancements-all { align-content: flex-start; }
.agent-enhancements-chip { max-width: 110px; }
.agent-enhancements-chip { text-transform: none; letter-spacing: normal; min-width: 0; }
.agent-enhancements-all .v-btn { text-transform: none; letter-spacing: normal; }
.hook-card { height: min(740px, 90dvh); }
.hook-tabs { border-bottom: 1px solid var(--rr-border); }
.hook-guide, .hook-rules { line-height: 1.6; overflow-wrap: anywhere; }
.hook-guide {
  display: grid;
  grid-template-columns: 224px minmax(0, 1fr);
  grid-template-rows: repeat(var(--stage-count), max-content) 1fr;
  align-content: start;
  align-items: start;
  background: linear-gradient(to right, var(--rr-surface) 223px, var(--rr-border) 223px 224px, var(--rr-surface) 224px);
}
.hook-stage { display: contents; }
.hook-stage-button {
  grid-column: 1;
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 2px 10px;
  padding: 12px;
  color: var(--rr-text);
  text-align: start;
  border-radius: var(--rr-radius-m);
}
.hook-stage:first-child .hook-stage-button { margin-top: 14px; }
.hook-stage-button small { display: block; font-size: .86em; color: var(--rr-muted); }
.hook-chevron { margin-inline-start: auto; }
.hook-stage-button:hover { background: var(--rr-accent-surface); }
.hook-stage-button[aria-pressed="true"] { background: var(--rr-accent-surface); color: var(--rr-accent-text); }
.hook-stage-button:focus-visible, .hook-guide summary:focus-visible { outline: 2px solid var(--rr-accent-text); }
.hook-stage-body { grid-column: 2; grid-row: 1 / -1; align-self: stretch; overflow-y: auto; padding: 20px 24px; min-width: 0; }
.hook-stage-title, .hook-footer, .hook-card h4 { display: flex; align-items: center; gap: 8px; }
.hook-stage-title { flex-wrap: wrap; font-size: 1.12rem; }
.hook-stage-title code { font-size: .82rem; color: var(--rr-muted); }
.hook-card h4 { font-size: 1em; }
.hook-card h4 .v-icon { font-size: 18px; }
.hook-card p { margin-top: 4px; }
.hook-card section { margin-block: 16px; }
.hook-options { padding: 12px 16px; border-radius: var(--rr-radius-m); background: var(--rr-accent-surface); }
.hook-options h4 { color: var(--rr-accent-text); }
.hook-options > div { margin-top: 8px; }
.hook-guide details { border-top: 1px solid var(--rr-border); }
.hook-guide summary { cursor: pointer; color: var(--rr-muted); padding-block: 9px; }
.hook-guide summary:hover { color: var(--rr-accent-text); }
.hook-guide details[open] { padding-bottom: 12px; }
.hook-rules section + section { border-top: 1px solid var(--rr-border); padding-top: 14px; }
.hook-footer {
  flex-shrink: 0;
  justify-content: space-between;
  padding: 12px 24px;
  color: var(--rr-muted);
  font-size: .85rem;
  border-top: 1px solid var(--rr-border);
}
@container hook-card (max-width: 700px) {
  .hook-guide { display: block; background: var(--rr-surface); }
  .hook-stage-button, .hook-stage:first-child .hook-stage-button {
    margin: 0;
    padding: 12px 16px;
    width: 100%;
    border-radius: 0;
    border-bottom: 1px solid var(--rr-border);
  }
  .hook-stage-button span { flex: 1; }
  .hook-stage-button small { display: none; }
  .hook-stage-button[aria-pressed="true"] .hook-chevron { transform: rotate(90deg); }
  .hook-stage-body { overflow: visible; padding: 12px 16px; }
  .hook-stage-title strong, .hook-footer span { display: none; }
  .hook-footer { justify-content: end; padding: 8px 16px; }
}
.agent-enhancements-chip :deep(.v-btn__content) {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
}
.agent-capabilities-adapter {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  vertical-align: middle;
}
.agent-capabilities-status {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  cursor: help;
  white-space: normal;
}
.agent-capabilities-status-icon { font-size: 14px; line-height: 1; }
.agent-capabilities-status-text { font-size: 11.5px; }
.agent-capabilities-status.is-full { color: var(--rr-success-text); }
.agent-capabilities-status.is-partial { color: var(--rr-warning-text); }
.agent-capabilities-status.is-none { color: var(--rr-muted); }
.agent-capabilities-status-label {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
@container agent-capabilities (max-width: 1000px) {
  .agent-capabilities-heading .v-card-title { font-size: 1.0625rem; }
  .agent-capabilities-search { margin-inline: 16px; }
  .agent-capabilities-card > .agent-capabilities-content.v-card-text { padding: 8px 16px 16px; }
  .agent-capabilities-table :deep(table),
  .agent-capabilities-table tbody { display: block; }
  .agent-capabilities-table.v-table thead {
    display: block;
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
  .agent-capabilities-table tbody tr {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
    padding-block: 12px;
  }
  .agent-capabilities-table tbody tr + tr { border-top: 1px solid var(--rr-border); }
  .agent-capabilities-content .agent-capabilities-table.v-table tbody tr > :is(th, td) {
    height: auto;
    padding: 0;
    border: 0;
    text-align: start;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .agent-capabilities-table th,
  .agent-capabilities-table .agent-enhancements-cell { grid-column: 1 / -1; }
  .agent-capabilities-adapter { font-weight: 600; }
  .agent-capabilities-feature {
    display: block;
    color: var(--rr-muted);
    font-size: .8125rem;
    margin-bottom: 2px;
  }
  .agent-capabilities-status-text { font-size: .8125rem; }
  .agent-enhancements-inline .v-btn { min-height: 32px; }
}
@container agent-capabilities (max-width: 440px) {
  .agent-capabilities-table tbody tr { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-height: 520px) {
  .agent-capabilities-card.v-card { overflow-y: auto; }
  .agent-capabilities-card > .agent-capabilities-content,
  .agent-capabilities-table { flex: none; }
}
</style>

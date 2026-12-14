<script setup lang="ts">
import { computed, ref, shallowRef, watch } from "vue";
import type { AgentAdapterManifest } from "@shared/agentAdapterCapabilities";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { pluginCatalogClient, type WebPluginCatalog } from "../../../../../ribiwebgui/src/pluginCatalogClient";
import { readAgentEndSetup } from "../../../../../ribiwebgui/src/agentAdapters/agentEndSetup";
import { managerAccessToken } from "../../../../../ribiwebgui/src/managerApi";
import { loadDirectory, localPreview } from "../agentEndPreview";
import { publishedDisplay } from "../agentDisplay";
import AgentAvatar from "../../../../../ribiwebgui/src/components/AgentAvatar.vue";

const { t } = useI18n();
const open = ref(false);
const loading = ref(false);
const failed = ref(false);
const partial = ref(false);
const usageEnabled = ref(false);
/** 「Agent 运行状态」插件是否启用：端上报了也要有人汇总才看得见。 */
const stateControlEnabled = ref(false);
const expandedAdapter = ref<string | null>(null);

const columns = [
  { feature: "listSessions", label: "会话列表" },
  { feature: "readMessageHistory", label: "消息历史" },
  { feature: "sendMessages", label: "发送消息" },
  { feature: "viewRunningState", label: "运行状态" },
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
const installed = shallowRef<ReadonlySet<string>>();
const installedOnly = ref(false);
const setupUnavailable = ref(false);
const visibleAdapters = computed(() => installedOnly.value && installed.value
  ? adapters.value.filter(row => installed.value?.has(row.manifest.type)) : adapters.value);

/**
 * 单元格状态的唯一判定处。
 *
 * 「发送消息」不能只看布尔：能不能**指定**插入还是排队，各端差得很远。只有 insert 与 queue
 * 都为真才打钩；能选但只支持其中一种、或端方由自己的编辑器设置决定，都显示圆圈并在
 * tooltip 里说明，避免把「部分支持」画成「完全支持」。
 */
function statusOf(adapter: AdapterRow, feature: Feature): CellStatus {
  // 「运行状态」不在 agentServices 里：它是端的上报能力 + 系统侧插件是否启用的合取。
  if (feature === "viewRunningState") {
    if (adapter.manifest.agentStateReporting !== true) {
      return { kind: "none", icon: "—", text: "", label: t("不上报运行状态"), title: t("该端不向 Manager 上报运行状态") };
    }
    if (!stateControlEnabled.value) {
      return { kind: "partial", icon: "○", text: t("待启用"), label: t("需启用 Agent 运行状态"),
        title: t("该端会上报状态，但「Agent 运行状态」插件未启用，界面拿不到") };
    }
    return { kind: "full", icon: "✓", text: t("实时"), label: t("可查看运行状态"), title: t("可查看运行状态") };
  }

  const services = adapter.manifest.capabilities.agentServices;
  const supported = services?.[feature] === true && (feature !== "usageStatistics" || usageEnabled.value);
  if (!supported) return { kind: "none", icon: "—", text: "", label: t("未接入"), title: t("未接入") };
  if (feature !== "sendMessages") return { kind: "full", icon: "✓", text: "", label: t("已接入"), title: t("已接入") };

  const delivery = adapter.manifest.capabilities.turnDelivery;
  const insert = delivery?.insert === true;
  const queue = delivery?.queue === true;
  const note = delivery?.note?.trim();
  const modes = insert && queue ? `${t("插入消息")} · ${t("排队消息")}`
    : insert ? t("插入消息")
      : queue ? t("排队消息") : "";

  if (!insert && !queue) {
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
  const active = new Map(catalog.plugins.filter(plugin => plugin.status === "active").map(plugin => [plugin.instanceId, plugin]));
  const rows = new Map<string, AdapterRow>();
  for (const value of catalog.contributions) {
    if (!value || typeof value !== "object") continue;
    const { kind, instanceId, pluginId, type, capability, manifest } = value as {
      kind?: string; instanceId?: string; pluginId?: string; type?: string;
      capability?: string; manifest?: PublishedManifest;
    };
    if (kind !== "agent-adapter" || !instanceId || !type || !capability || manifest?.type !== type
      || typeof manifest.label !== "string" || !manifest.capabilities || typeof manifest.capabilities !== "object") continue;
    const owner = active.get(instanceId);
    if (!owner || owner.pluginId !== pluginId || !owner.manifest.capabilities.includes(capability)) continue;
    const key = `${instanceId}:${type}`;
    const display = publishedDisplay(manifest, owner.pluginId, owner.manifest.version, capability);
    const enhancements = enhancementsFrom(display.capabilities.rabiEnhancements);
    // 「查看子 Agent」不是必需能力，不单独占一列：支持它的端在增强列里出一个标签即可。
    if (manifest.capabilities.agentServices?.viewSubagents === true && !enhancements.some(tag => tag.id === "subagents")) {
      enhancements.push({ id: "subagents", label: "子 Agent" });
    }
    rows.set(key, { key, manifest: display, enhancements });
  }
  return [...rows.values()].sort((a, b) => a.manifest.label.localeCompare(b.manifest.label));
}

const reload = ref(0);
watch([open, reload], async ([visible], _, onCleanup) => {
  if (!visible) {
    expandedAdapter.value = null;
    return;
  }
  let current = true;
  const controller = new AbortController();
  onCleanup(() => { current = false; controller.abort(); });
  const previous = localPreview(loadDirectory());
  installed.value = previous ? new Set(previous.agents.map(agent => agent.provider)) : undefined;
  installedOnly.value = false;
  setupUnavailable.value = false;
  const token = managerAccessToken();
  const headers: Record<string, string> = token ? { "x-rabiroute-webgui-token": token } : {};
  void (async () => {
    const cached = await readAgentEndSetup(fetch, "", headers, controller.signal, true);
    if (!current) return;
    if (cached.status === "ready" && cached.hasPresence && cached.installed.size) installed.value = cached.installed;
    // The directory already refreshes the local snapshot. Only scan on a cold or standalone view.
    const result = cached.status === "denied" || (previous && cached.status === "ready" && cached.installed.size)
      ? cached : await readAgentEndSetup(fetch, "", headers, controller.signal);
    if (!current) return;
    if (result.status === "ready" && result.hasPresence) installed.value = result.installed;
    else if (result.status === "denied" || !installed.value) {
      installed.value = undefined;
      installedOnly.value = false;
      setupUnavailable.value = true;
    }
  })().catch(() => { /* Closing cancels only the optional local filter. */ });
  loading.value = true;
  failed.value = false;
  try {
    const catalog = await pluginCatalogClient.readWeb();
    if (!current) return;
    adapters.value = adapterRows(catalog);
    usageEnabled.value = catalog.plugins.some(plugin => plugin.status === "active"
      && plugin.manifest.capabilities.includes("manager.agent-usage@1"));
    stateControlEnabled.value = catalog.plugins.some(plugin => plugin.status === "active"
      && plugin.manifest.capabilities.includes("manager.agent-state-control@1"));
    partial.value = catalog.partial === true;
  } catch {
    if (current) failed.value = true;
  } finally {
    if (current) loading.value = false;
  }
}, { flush: "sync" });
</script>

<template>
  <v-dialog v-model="open" :persistent="expandedAdapter !== null" no-click-animation max-width="1120" aria-labelledby="agent-capabilities-title">
    <template #activator="{ props: activator }">
      <v-btn v-bind="activator" variant="text" rounded="pill" size="small" class="agent-capabilities-trigger" prepend-icon="mdi-format-list-checks">
        {{ t('Agent 能力支持列表') }}
      </v-btn>
    </template>
    <v-card class="agent-capabilities-card">
      <div class="agent-capabilities-heading">
        <v-card-title id="agent-capabilities-title">{{ t('Agent 能力支持列表') }}</v-card-title>
        <v-btn icon="mdi-close" variant="text" size="small" :aria-label="t('关闭')" @click="open = false" />
      </div>
      <v-card-subtitle class="agent-capabilities-caption">
        {{ t('这里列出本机已启用的适配器。勾选「仅看本机已安装」可与端列表对照。✓ 完全支持，○ 部分支持，— 未接入。增强标签表示支持的功能，安装状态请看端列表。') }}
      </v-card-subtitle>
      <v-card-text class="agent-capabilities-content">
        <v-progress-linear v-if="loading" indeterminate color="primary" :aria-label="t('正在读取 Agent 能力')" />
        <v-alert v-else-if="failed" type="error" variant="tonal">
          {{ t('暂时无法读取 Agent 能力。') }}
          <template #append><v-btn variant="text" @click="reload++">{{ t('重试') }}</v-btn></template>
        </v-alert>
        <template v-else>
          <v-alert v-if="partial" type="warning" variant="tonal" class="mb-3">{{ t('部分适配器信息暂不可用。') }}</v-alert>
          <v-checkbox v-if="installed" v-model="installedOnly" density="compact" hide-details :label="t('仅看本机已安装')" />
          <v-alert v-else-if="setupUnavailable" density="compact" type="warning" variant="tonal">
            {{ t('无法核实此电脑的 Agent 安装情况。') }}
            <v-btn size="small" variant="text" @click="reload++">{{ t('重试') }}</v-btn>
          </v-alert>
          <p v-if="!adapters.length">{{ t('当前服务没有可显示的 Agent 适配器。') }}</p>
          <p v-else-if="!visibleAdapters.length">{{ t('本机暂无已确认安装的 Agent。') }}</p>
          <v-table v-else fixed-header density="compact" class="agent-capabilities-table" :aria-label="t('Agent 能力支持列表')">
            <thead>
              <tr>
                <th scope="col">{{ t('适配器') }}</th>
                <th v-for="column in columns" :key="column.feature" scope="col">{{ t(column.label) }}</th>
                <th scope="col" class="agent-enhancements-heading">{{ t('Rabi 集成增强') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="adapter in visibleAdapters" :key="adapter.key">
                <th scope="row">
                  <span class="agent-capabilities-adapter">
                    <AgentAvatar :provider="adapter.manifest.type" :size="24" aria-hidden="true" />
                    {{ adapter.manifest.label }}
                  </span>
                </th>
                <td v-for="column in columns" :key="column.feature">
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
                  <div v-if="adapter.enhancements.length" class="agent-enhancements-inline">
                    <v-chip
                      v-for="tag in adapter.enhancements.slice(0, inlineEnhancementLimit)"
                      :key="tag.id"
                      size="small"
                      variant="tonal"
                      class="agent-enhancements-chip"
                      :title="t(tag.label)"
                      :text="t(tag.label)"
                    />
                    <v-dialog
                      v-if="adapter.enhancements.length > inlineEnhancementLimit"
                      :model-value="expandedAdapter === adapter.key"
                      max-width="440"
                      scrollable
                      :aria-label="`${adapter.manifest.label} · ${t('Rabi 集成增强')}`"
                      @update:model-value="value => expandedAdapter = value ? adapter.key : null"
                    >
                      <template #activator="{ props: showAll }">
                        <v-btn
                          v-bind="showAll"
                          variant="tonal"
                          size="x-small"
                          rounded="pill"
                          :aria-label="`${t('查看全部增强标签')} · ${adapter.manifest.label}`"
                        >…</v-btn>
                      </template>
                      <template #default="{ isActive }">
                        <v-card>
                          <div class="agent-capabilities-heading">
                            <v-card-title>{{ t('Rabi 集成增强') }}</v-card-title>
                            <v-btn icon="mdi-close" variant="text" size="small" :aria-label="t('关闭')" @click="isActive.value = false" />
                          </div>
                          <v-card-subtitle>{{ adapter.manifest.label }}</v-card-subtitle>
                          <v-card-text class="agent-enhancements-all">
                            <v-chip v-for="tag in adapter.enhancements" :key="tag.id" variant="tonal" :text="t(tag.label)" />
                          </v-card-text>
                        </v-card>
                      </template>
                    </v-dialog>
                  </div>
                  <span v-else :aria-label="t('暂无 Rabi 集成增强')">—</span>
                </td>
              </tr>
            </tbody>
          </v-table>
        </template>
      </v-card-text>
    </v-card>
  </v-dialog>
</template>

<style scoped>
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
  max-height: 100%;
  overflow: hidden;
}
.agent-capabilities-content {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.agent-capabilities-table { max-height: 60dvh; }
.agent-capabilities-table :deep(.v-table__wrapper) { overscroll-behavior: contain; }
.agent-capabilities-table th,
.agent-capabilities-table td { white-space: nowrap; }
.agent-capabilities-table th:not(:first-child),
.agent-capabilities-table td { text-align: center; }
.agent-capabilities-table tbody th { font-weight: 500; }
.agent-capabilities-table .agent-enhancements-heading,
.agent-capabilities-table .agent-enhancements-cell { text-align: start; }
.agent-enhancements-inline,
.agent-enhancements-all {
  display: flex;
  align-items: center;
  gap: 6px;
}
.agent-enhancements-all {
  align-content: flex-start;
  flex-wrap: wrap;
}
.agent-enhancements-chip { max-width: 110px; }
.agent-enhancements-chip :deep(.v-chip__content) {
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
  white-space: nowrap;
}
.agent-capabilities-status-icon { font-size: 14px; line-height: 1; }
.agent-capabilities-status-text { font-size: 11.5px; }
.agent-capabilities-status.is-full { color: rgb(var(--v-theme-success)); }
.agent-capabilities-status.is-partial { color: rgb(var(--v-theme-warning)); }
.agent-capabilities-status.is-none { color: var(--rr-muted); }
.agent-capabilities-status-label {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>

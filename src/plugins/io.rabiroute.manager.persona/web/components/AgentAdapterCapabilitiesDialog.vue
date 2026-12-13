<script setup lang="ts">
import { ref, shallowRef, watch } from "vue";
import type { AgentAdapterManifest } from "@shared/agentAdapterCapabilities";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { pluginCatalogClient, type WebPluginCatalog } from "../../../../../ribiwebgui/src/pluginCatalogClient";
import AgentAvatar from "../../../../../ribiwebgui/src/components/AgentAvatar.vue";

const { t } = useI18n();
const open = ref(false);
const loading = ref(false);
const failed = ref(false);
const partial = ref(false);
const usageEnabled = ref(false);
const expandedAdapter = ref<string | null>(null);

const columns = [
  { feature: "listSessions", label: "会话列表" },
  { feature: "readMessageHistory", label: "消息历史" },
  { feature: "sendMessages", label: "发送消息" },
  { feature: "viewSubagents", label: "查看子 Agent" },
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
};
type Enhancement = { id: string; label: string };
type AdapterRow = { key: string; manifest: PublishedManifest; enhancements: Enhancement[] };
/** 单元格三态：✓ 完全支持 / ○ 部分支持 / — 未接入。 */
type CellStatus = { kind: "full" | "partial" | "none"; icon: string; label: string; title: string };
const inlineEnhancementLimit = 3;
const adapters = shallowRef<AdapterRow[]>([]);

/**
 * 单元格状态的唯一判定处。
 *
 * 「发送消息」不能只看布尔：能不能**指定**插入还是排队，各端差得很远。只有 insert 与 queue
 * 都为真才打钩；能选但只支持其中一种、或端方由自己的编辑器设置决定，都显示圆圈并在
 * tooltip 里说明，避免把「部分支持」画成「完全支持」。
 */
function statusOf(adapter: AdapterRow, feature: Feature): CellStatus {
  const services = adapter.manifest.capabilities.agentServices;
  const supported = services?.[feature] === true && (feature !== "usageStatistics" || usageEnabled.value);
  if (!supported) return { kind: "none", icon: "—", label: t("未接入"), title: t("未接入") };
  if (feature !== "sendMessages") return { kind: "full", icon: "✓", label: t("已接入"), title: t("已接入") };

  const delivery = adapter.manifest.capabilities.turnDelivery;
  const insert = delivery?.insert === true;
  const queue = delivery?.queue === true;
  const follows = delivery?.followsAgentSetting === true;
  const modes = insert && queue ? `${t("插入消息")} · ${t("排队消息")}`
    : insert ? t("插入消息")
      : queue ? t("排队消息") : "";
  const note = delivery?.note?.trim();

  if (!insert && !queue) {
    // 端方不提供发送方式选择：不是「不支持发消息」，所以不打钩也不画破折号。
    const reason = follows || !delivery ? t("跟随 Agent 编辑器设置") : t("该端不提供投递方式选择");
    return { kind: "partial", icon: "○", label: reason, title: note ? `${reason}（${note}）` : reason };
  }
  if (insert && queue) {
    return { kind: "full", icon: "✓", label: `${t("完全支持")} · ${modes}`, title: note ? `${modes}（${note}）` : modes };
  }
  const summary = `${t("部分支持")} · ${modes}`;
  return { kind: "partial", icon: "○", label: summary, title: note ? `${summary}（${note}）` : summary };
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
    rows.set(key, { key, manifest, enhancements: enhancementsFrom(manifest.capabilities.rabiEnhancements) });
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
  onCleanup(() => { current = false; });
  loading.value = true;
  failed.value = false;
  try {
    const catalog = await pluginCatalogClient.readWeb();
    if (!current) return;
    adapters.value = adapterRows(catalog);
    usageEnabled.value = catalog.plugins.some(plugin => plugin.status === "active"
      && plugin.manifest.capabilities.includes("manager.agent-usage@1"));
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
      <v-btn v-bind="activator" color="primary" variant="tonal" size="small" class="agent-capabilities-trigger">
        {{ t('Agent 能力支持列表') }}
      </v-btn>
    </template>
    <v-card class="agent-capabilities-card">
      <div class="agent-capabilities-heading">
        <v-card-title id="agent-capabilities-title">{{ t('Agent 能力支持列表') }}</v-card-title>
        <v-btn icon="mdi-close" variant="text" size="small" :aria-label="t('关闭')" @click="open = false" />
      </div>
      <v-card-subtitle class="agent-capabilities-caption">
        {{ t('已启用适配器在「Agent 服务」中的功能。✓ 完全支持，○ 部分支持（悬停看说明），— 未接入。会话需连接 Agent，用量需有采集记录。') }}
      </v-card-subtitle>
      <v-card-text class="agent-capabilities-content">
        <v-progress-linear v-if="loading" indeterminate color="primary" :aria-label="t('正在读取 Agent 能力')" />
        <v-alert v-else-if="failed" type="error" variant="tonal">
          {{ t('暂时无法读取 Agent 能力。') }}
          <template #append><v-btn variant="text" @click="reload++">{{ t('重试') }}</v-btn></template>
        </v-alert>
        <template v-else>
          <v-alert v-if="partial" type="warning" variant="tonal" class="mb-3">{{ t('部分适配器信息暂不可用。') }}</v-alert>
          <p v-if="!adapters.length">{{ t('当前服务没有可显示的 Agent 适配器。') }}</p>
          <v-table v-else fixed-header density="compact" class="agent-capabilities-table" :aria-label="t('Agent 能力支持列表')">
            <thead>
              <tr>
                <th scope="col">{{ t('适配器') }}</th>
                <th v-for="column in columns" :key="column.feature" scope="col">{{ t(column.label) }}</th>
                <th scope="col" class="agent-enhancements-heading">{{ t('Rabi 集成增强') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="adapter in adapters" :key="adapter.key">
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
                    <span aria-hidden="true">{{ statusOf(adapter, column.feature).icon }}</span>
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
.agent-capabilities-trigger { flex: none; }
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
  align-items: center;
  gap: 4px;
  cursor: help;
}
.agent-capabilities-status.is-full { color: rgb(var(--v-theme-success)); }
.agent-capabilities-status.is-partial { color: rgb(var(--v-theme-warning)); }
.agent-capabilities-status.is-none { color: rgb(var(--v-theme-on-surface-variant)); opacity: .6; }
.agent-capabilities-status-label {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>

<script setup lang="ts">
import { ref, shallowRef, watch } from "vue";
import type { AgentAdapterCapabilities, AgentAdapterManifest } from "@shared/agentAdapterCapabilities";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { pluginCatalogClient, type WebPluginCatalog } from "../../../../../ribiwebgui/src/pluginCatalogClient";

const { t } = useI18n();
const open = ref(false);
const loading = ref(false);
const failed = ref(false);
const partial = ref(false);
const adapters = shallowRef<Array<{ key: string; manifest: AgentAdapterManifest }>>([]);

const columns: Array<{ label: string; supports: (capabilities: AgentAdapterCapabilities) => boolean }> = [
  { label: "会话管理", supports: c => Boolean(c.managedTasks?.agentThreads || c.sessionOperations || c.nativeThreadOperations) },
  { label: "新建会话", supports: c => c.sessionOperations?.create === "with-initial-message" },
  { label: "消息处理", supports: c => c.managedTasks?.messageProcessingAgent === true },
  { label: "计划助手", supports: c => c.managedTasks?.planAssistantSessions === true },
  { label: "记忆整理", supports: c => c.managedTasks?.memoryConsolidationAgent === true },
  { label: "生命周期 Hook", supports: c => c.managedTasks?.hooks === true },
  { label: "图片附件", supports: c => c.managedTasks?.imageAttachments === true },
  { label: "跟踪投递", supports: c => c.sessionOperations?.observeDelivery === true },
  { label: "回执恢复", supports: c => c.managedTasks?.deliveryReceiptRecovery === true },
];

function adapterRows(catalog: WebPluginCatalog) {
  const active = new Map(catalog.plugins.filter(plugin => plugin.status === "active").map(plugin => [plugin.instanceId, plugin]));
  const rows = new Map<string, { key: string; manifest: AgentAdapterManifest }>();
  for (const value of catalog.contributions) {
    if (!value || typeof value !== "object") continue;
    const { kind, instanceId, pluginId, type, capability, manifest } = value as {
      kind?: string; instanceId?: string; pluginId?: string; type?: string;
      capability?: string; manifest?: AgentAdapterManifest;
    };
    if (kind !== "agent-adapter" || !instanceId || !type || !capability || manifest?.type !== type
      || typeof manifest.label !== "string" || !manifest.capabilities || typeof manifest.capabilities !== "object") continue;
    const owner = active.get(instanceId);
    if (!owner || owner.pluginId !== pluginId || !owner.manifest.capabilities.includes(capability)) continue;
    const key = `${instanceId}:${type}`;
    rows.set(key, { key, manifest });
  }
  return [...rows.values()].sort((a, b) => a.manifest.label.localeCompare(b.manifest.label));
}

const reload = ref(0);
watch([open, reload], async ([visible], _, onCleanup) => {
  if (!visible) return;
  let current = true;
  onCleanup(() => { current = false; });
  loading.value = true;
  failed.value = false;
  try {
    const catalog = await pluginCatalogClient.readWeb();
    if (!current) return;
    adapters.value = adapterRows(catalog);
    partial.value = catalog.partial === true;
  } catch {
    if (current) failed.value = true;
  } finally {
    if (current) loading.value = false;
  }
}, { flush: "sync" });
</script>

<template>
  <v-dialog v-model="open" max-width="1120" aria-labelledby="agent-capabilities-title">
    <template #activator="{ props: activator }">
      <v-btn v-bind="activator" color="primary" variant="tonal" size="small" class="agent-capabilities-trigger">
        {{ t('Agent 能力支持列表') }}
      </v-btn>
    </template>
    <v-card>
      <div class="agent-capabilities-heading">
        <v-card-title id="agent-capabilities-title">{{ t('Agent 能力支持列表') }}</v-card-title>
        <v-btn icon="mdi-close" variant="text" size="small" :aria-label="t('关闭')" @click="open = false" />
      </div>
      <v-card-subtitle class="agent-capabilities-caption">
        {{ t('当前服务已启用的适配器。✓ 表示已声明支持，— 表示未声明。') }}
      </v-card-subtitle>
      <v-card-text>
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
                <th v-for="column in columns" :key="column.label" scope="col">{{ t(column.label) }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="adapter in adapters" :key="adapter.key">
                <th scope="row">{{ adapter.manifest.label }}</th>
                <td v-for="column in columns" :key="column.label">
                  <template v-if="column.supports(adapter.manifest.capabilities)">
                    <span class="agent-capabilities-supported" aria-hidden="true">✓</span>
                    <span class="agent-capabilities-status-label">{{ t('已声明支持') }}</span>
                  </template>
                  <template v-else>
                    <span aria-hidden="true">—</span>
                    <span class="agent-capabilities-status-label">{{ t('未声明') }}</span>
                  </template>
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
.agent-capabilities-table :deep(.v-table__wrapper) { max-height: 60dvh; }
.agent-capabilities-table th,
.agent-capabilities-table td { white-space: nowrap; }
.agent-capabilities-table th:not(:first-child),
.agent-capabilities-table td { text-align: center; }
.agent-capabilities-table tbody th { font-weight: 500; }
.agent-capabilities-supported { color: rgb(var(--v-theme-success)); }
.agent-capabilities-status-label {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
</style>

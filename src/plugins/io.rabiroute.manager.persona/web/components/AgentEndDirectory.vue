<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef } from "vue";
import { agentInstanceDisplayName } from "@shared/agentInstance";
import { remoteAgentTargetKey } from "@shared/routeAgentTargets";
import { agentEndMachineKey, agentEndProvider, agentEndSelectionKey, readAgentEndDirectory, type AgentEndMachine } from "../../../../../ribiwebgui/src/agentAdapters/agentEndDirectory";
import AgentEndSettings from "../../../../../ribiwebgui/src/agentAdapters/AgentEndSettings.vue";
import { type AgentDirectoryDiagnostic } from "../../../../../ribiwebgui/src/connectedAgentInstances";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { managerAccessToken, pageRefreshEvent } from "../../../../../ribiwebgui/src/managerApi";
import { pluginCatalogStore } from "../../../../../ribiwebgui/src/pluginCatalogStore";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";

const props = defineProps<{ selectedAgent?: string }>();
const emit = defineEmits<{ selectAgent: [key: string | undefined] }>();
const { t } = useI18n();
const query = ref<string | null>("");
const loading = ref(true);
const instances = shallowRef<AgentEndMachine[]>([]);
const diagnostics = shallowRef<AgentDirectoryDiagnostic[]>([]);
const error = ref("");
let controller: AbortController | undefined;

const statusPresentation = {
  online: { label: "在线", color: "success", icon: "mdi-check-circle-outline" },
  offline: { label: "离线", color: "warning", icon: "mdi-cloud-off-outline" },
  unknown: { label: "状态未知", color: undefined, icon: "mdi-help-circle-outline" },
  unprobed: { label: "未探测", color: undefined, icon: "mdi-circle-outline" }
} as const;

type ObservedAgentStatus = Exclude<keyof typeof statusPresentation, "unprobed">;
const observations = shallowRef(new Map<string, ObservedAgentStatus>());
function recordObservation(key: string, status: ObservedAgentStatus) {
  observations.value = new Map(observations.value).set(key, status);
}

const definitions = computed(() => new Map(pluginCatalogStore.agentAdapters.value.map(entry => [entry.type as string, entry])));
const machineRows = computed(() => instances.value.map(instance => ({
  instance,
  key: agentEndMachineKey(instance),
  name: agentInstanceDisplayName(instance),
  status: statusPresentation[instance.status],
  icon: instance.kind === "device" ? "mdi-devices" : instance.local ? "mdi-monitor" : "mdi-laptop",
  rows: instance.agents.map(agent => {
    const provider = agentEndProvider(agent.provider);
    const definition = definitions.value.get(provider);
    const key = agentEndSelectionKey(instance, agent);
    return {
      instance, agent, key, name: agent.name || definition?.title || agent.provider,
      provider: definition?.title || agent.provider, icon: definition?.icon || "mdi-robot-outline", status: statusPresentation[observations.value.get(key) ?? "unprobed"]
    };
  })
})));
const selected = computed(() => {
  const requested = props.selectedAgent;
  if (!requested) return;
  const rows = machineRows.value.flatMap(machine => machine.rows);
  return rows.find(row => row.key === requested) ?? rows.find(({ instance, agent }) => instance.kind === 'host'
    && !!instance.ownerDeviceId && agent.legacyRouteAgentIds?.some(agentId => requested === remoteAgentTargetKey({
      ownerDeviceId: instance.ownerDeviceId, instanceId: instance.instanceId, agentId
    })));
});
const keyword = computed(() => (query.value ?? "").trim().toLowerCase());
function matches(fields: Array<string | undefined>) {
  const text = fields.filter(Boolean).join(" ").toLowerCase();
  return keyword.value.split(/\s+/).every(word => text.includes(word));
}
const filteredMachines = computed(() => {
  if (!keyword.value) return machineRows.value;
  return machineRows.value.flatMap(machine => {
    const machineFields = [machine.name, machine.instance.hostname, machine.instance.local ? t("本机") : undefined];
    if (matches(machineFields)) return [machine];
    const rows = machine.rows.filter(row => matches([...machineFields, row.name, row.provider, row.agent.provider]));
    return rows.length ? [{ ...machine, rows }] : [];
  });
});
const globalDiagnostics = computed(() => diagnostics.value.filter(item => !item.ownerDeviceId
  || !machineRows.value.some(machine => machine.instance.ownerDeviceId === item.ownerDeviceId)));
const diagnosticsByOwner = computed(() => {
  const byOwner = new Map<string, AgentDirectoryDiagnostic[]>();
  for (const item of diagnostics.value) {
    if (!item.ownerDeviceId) continue;
    const entries = byOwner.get(item.ownerDeviceId) || [];
    entries.push(item);
    byOwner.set(item.ownerDeviceId, entries);
  }
  return byOwner;
});

async function refresh() {
  if (controller) return;
  const request = new AbortController();
  controller = request;
  loading.value = true;
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]);
    const access = await fetch("/api/webgui-access", { signal });
    if (!access.ok) {
      if (request.signal.aborted) return;
      if (access.status === 401 || access.status === 403) {
        observations.value = new Map();
        instances.value = [];
        diagnostics.value = [];
        error.value = t("Agent 目录访问被拒绝。");
        return;
      }
      throw new Error(t("无法读取 Agent 端列表。"));
    }
    const body = await access.json();
    const token = body.data?.token || managerAccessToken();
    const headers: Record<string, string> = token ? { "x-rabiroute-webgui-token": token } : {};
    const directory = await readAgentEndDirectory(fetch, headers, signal, local => {
      if (signal.aborted || instances.value.length) return;
      instances.value = local.instances;
      diagnostics.value = local.diagnostics;
      error.value = "";
    });
    if (request.signal.aborted) return;
    if (signal.aborted) throw signal.reason;
    const observableKeys = new Set(directory.instances.flatMap(machine => machine.status === "online"
      ? machine.agents.map(agent => agentEndSelectionKey(machine, agent)) : []));
    observations.value = new Map([...observations.value].filter(([key]) => observableKeys.has(key)));
    instances.value = directory.instances;
    diagnostics.value = directory.diagnostics;
    error.value = "";
  } catch (failure) {
    if (!request.signal.aborted) {
      observations.value = new Map();
      error.value = userFacingError(failure) || t("无法读取 Agent 端列表。");
    }
  } finally {
    if (controller === request) {
      controller = undefined;
      loading.value = false;
    }
  }
}

onMounted(() => {
  window.addEventListener(pageRefreshEvent, refresh);
  void refresh();
});
onScopeDispose(() => {
  window.removeEventListener(pageRefreshEvent, refresh);
  controller?.abort();
});
</script>

<template>
  <div class="agent-end-directory" :aria-busy="loading">
    <div class="agent-end-directory__toolbar">
      <v-text-field v-model="query" :label="t('搜索 Agent 或电脑')" variant="outlined" density="compact"
        hide-details clearable prepend-inner-icon="mdi-magnify" />
      <v-btn variant="text" prepend-icon="mdi-refresh" :loading="loading" @click="refresh">{{ t('刷新 Agent 端') }}</v-btn>
    </div>
    <v-progress-linear v-if="loading" indeterminate color="primary" :aria-label="t('正在读取 Agent 端列表…')" />
    <v-alert v-if="error" :type="instances.length ? 'warning' : 'error'" variant="tonal" density="compact">{{ error }}</v-alert>
    <v-alert v-if="globalDiagnostics.length" type="warning" variant="tonal" density="compact">
      <details>
        <summary>{{ t('部分 Agent 端信息未能读取。') }}</summary>
        <ul class="agent-end-directory__diagnostics">
          <li v-for="item in globalDiagnostics" :key="`${item.source}:${item.ownerDeviceId || ''}:${item.message}`">{{ item.message }}</li>
        </ul>
      </details>
    </v-alert>
    <v-card v-for="machine in filteredMachines" :key="machine.key" variant="outlined" class="agent-end-directory__machine"
      tag="section" :aria-label="machine.name">
      <div class="agent-end-directory__machine-heading">
        <v-icon :icon="machine.icon" aria-hidden="true" />
        <div class="agent-end-directory__identity">
          <h2 data-no-i18n>{{ machine.name }}</h2>
          <span v-if="machine.instance.local">{{ t('本机') }}</span>
        </div>
        <v-chip size="small" variant="tonal" :color="error ? undefined : machine.status.color"
          :prepend-icon="error ? statusPresentation.unknown.icon : machine.status.icon">
          {{ t(error ? statusPresentation.unknown.label : machine.status.label) }}
        </v-chip>
      </div>
      <v-alert v-if="machine.instance.ownerDeviceId && diagnosticsByOwner.has(machine.instance.ownerDeviceId)"
        type="warning" variant="tonal" density="compact" class="agent-end-directory__machine-warning">
        <details>
          <summary>{{ t('部分 Agent 端信息未能读取。') }}</summary>
          <ul class="agent-end-directory__diagnostics">
            <li v-for="item in diagnosticsByOwner.get(machine.instance.ownerDeviceId)" :key="`${item.source}:${item.message}`">{{ item.message }}</li>
          </ul>
        </details>
      </v-alert>
      <v-list v-if="machine.rows.length" bg-color="transparent" class="agent-end-directory__rows" :aria-label="t('Agent端列表')">
        <v-list-item v-for="row in machine.rows" :key="row.key" class="agent-end-directory__row">
          <template #prepend><v-icon :icon="row.icon" aria-hidden="true" /></template>
          <div class="agent-end-directory__identity">
            <v-list-item-title data-no-i18n>{{ row.name }}</v-list-item-title>
            <v-list-item-subtitle v-if="row.provider !== row.name" data-no-i18n>{{ row.provider }}</v-list-item-subtitle>
          </div>
          <template #append>
            <div class="agent-end-directory__row-actions">
              <v-chip size="small" variant="tonal" :color="error ? undefined : row.status.color"
                :prepend-icon="error ? statusPresentation.unknown.icon : row.status.icon">
                {{ t(error ? statusPresentation.unknown.label : row.status.label) }}
              </v-chip>
              <v-btn variant="text" size="small" prepend-icon="mdi-cog-outline" :disabled="!!error"
                :aria-label="`${t('设置')} · ${machine.name} · ${row.name}`" @click="emit('selectAgent', row.key)">{{ t('设置') }}</v-btn>
            </div>
          </template>
        </v-list-item>
      </v-list>
      <p v-else class="agent-end-directory__empty">{{ t('此电脑暂无可显示的 Agent 端。') }}</p>
    </v-card>
    <p v-if="!loading && !error && !filteredMachines.length && (keyword || !diagnostics.length)" class="agent-end-directory__empty">
      {{ t(keyword ? '没有匹配的 Agent 或电脑。' : '暂无可显示的电脑。') }}
    </p>
    <v-dialog :model-value="!!selectedAgent" max-width="800" aria-labelledby="agent-end-settings-title"
      @update:model-value="open => { if (!open) emit('selectAgent', undefined); }">
      <v-card>
        <v-card-item>
          <v-card-title id="agent-end-settings-title">{{ t('Agent 端设置') }}</v-card-title>
          <v-card-subtitle v-if="selected" data-no-i18n>{{ agentInstanceDisplayName(selected.instance) }} · {{ selected.name }}</v-card-subtitle>
          <template #append>
            <v-btn variant="text" icon="mdi-close" :aria-label="t('关闭')" @click="emit('selectAgent', undefined)" />
          </template>
        </v-card-item>
        <v-card-text>
          <AgentEndSettings v-if="selected && !error" :key="selected.key" :instance="selected.instance" :agent="selected.agent" @saved="refresh" @observed="recordObservation" />
          <v-progress-linear v-else-if="loading" indeterminate color="primary" :aria-label="t('正在读取 Agent 端列表…')" />
          <v-alert v-else type="warning" variant="tonal" density="compact">
            {{ t('暂时找不到这个 Agent 端。请刷新列表或确认所属电脑仍可访问。') }}
            <v-btn variant="text" @click="refresh">{{ t('重试') }}</v-btn>
          </v-alert>
        </v-card-text>
      </v-card>
    </v-dialog>
  </div>
</template>

<style scoped>
.agent-end-directory { display: grid; gap: 12px; min-width: 0; }
.agent-end-directory__toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.agent-end-directory__toolbar > .v-text-field { flex: 1 1 16rem; min-width: 0; }
.agent-end-directory__machine { min-width: 0; }
.agent-end-directory__machine-heading { display: flex; align-items: center; gap: 12px; padding: 12px 16px; }
.agent-end-directory__machine-heading > .v-icon, .agent-end-directory__row :deep(.v-list-item__prepend > .v-icon) { color: var(--rr-muted); }
.agent-end-directory__machine-heading > .v-chip { margin-inline-start: auto; }
.agent-end-directory__identity { min-width: 0; }
.agent-end-directory__identity h2, .agent-end-directory__identity :deep(.v-list-item-title) { color: var(--rr-heading); font-size: 1rem; font-weight: 600; overflow-wrap: anywhere; white-space: normal; }
.agent-end-directory__identity span, .agent-end-directory__empty { color: var(--rr-muted); font-size: .875rem; }
.agent-end-directory__rows { padding-block: 0 4px; }
.agent-end-directory__row { border-block-start: 1px solid rgba(var(--v-border-color), var(--v-border-opacity)); }
.agent-end-directory__row-actions { display: flex; align-items: center; gap: 4px; margin-inline-start: 8px; }
.agent-end-directory__row :deep(.v-list-item__prepend > .v-icon) { margin-inline-end: 12px; }
.agent-end-directory__machine-warning { margin: 0 12px 8px; }
.agent-end-directory__diagnostics { padding-inline-start: 20px; margin-block-start: 4px; overflow-wrap: anywhere; }
.agent-end-directory__empty { padding: 12px 16px; margin: 0; }
@media (max-width: 430px) {
  .agent-end-directory__row { padding-inline: 12px; }
  .agent-end-directory__row-actions { flex-direction: column; align-items: end; margin-inline-start: 4px; }
  .agent-end-directory__row :deep(.v-list-item__prepend > .v-icon) { margin-inline-end: 8px; }
}
</style>

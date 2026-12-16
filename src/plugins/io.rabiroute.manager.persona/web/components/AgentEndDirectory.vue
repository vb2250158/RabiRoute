<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef } from "vue";
import { agentInstanceDisplayName } from "@shared/agentInstance";
import { remoteAgentTargetKey } from "@shared/routeAgentTargets";
import { agentEndMachineKey, agentEndProvider, agentEndSelectionKey, readAgentEndDirectory, type AgentEndMachine } from "../../../../../ribiwebgui/src/agentAdapters/agentEndDirectory";
import AgentEndSettings from "../../../../../ribiwebgui/src/agentAdapters/AgentEndSettings.vue";
import AgentAvatar from "../../../../../ribiwebgui/src/components/AgentAvatar.vue";
import { agentSetupKinds, agentSetupLabel, installAgentEndSetup, installableAgentSetup, readAgentEndSetup } from "../../../../../ribiwebgui/src/agentAdapters/agentEndSetup";
import { inspectSkills, installIntegration, type SkillStatus } from "../agentEndActions";
import { publishedDisplay } from "../agentDisplay";
import { pluginCatalogClient } from "../../../../../ribiwebgui/src/pluginCatalogClient";
import { localPreview, loadDirectory, saveDirectory, mergeDirectory, previewRows, type DisplayMachine } from "../agentEndPreview";
import { applyLocalSetupReadback } from "../agentEndReadback";
import { type AgentDirectoryDiagnostic } from "../../../../../ribiwebgui/src/connectedAgentInstances";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { managerAccessToken, pageRefreshEvent } from "../../../../../ribiwebgui/src/managerApi";
import { pluginCatalogStore } from "../../../../../ribiwebgui/src/pluginCatalogStore";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";


const props = defineProps<{ selectedAgent?: string }>();
const emit = defineEmits<{ selectAgent: [key: string | undefined] }>();
const { t } = useI18n();
const query = ref<string | null>("");
const loading = ref(false);
const refreshing = ref(false);
const instances = shallowRef<DisplayMachine[]>(loadDirectory());
const diagnostics = shallowRef<AgentDirectoryDiagnostic[]>([]);
const error = ref("");
let controller: AbortController | undefined;

const statusPresentation = {
  online: { label: "在线", color: "success", icon: "mdi-check-circle-outline" },
  offline: { label: "离线", color: "warning", icon: "mdi-cloud-off-outline" },
  unknown: { label: "无法读取电脑状态", color: "warning", icon: "mdi-alert-circle-outline" }
} as const;

const unconfirmedSetup = ref(false);
const setupKindLabels = { hooks: "Hook", mcp: "MCP", quota: "额度统计" } as const;
let setupRequest: AbortController | undefined;
let setupHeaders: Record<string, string> = {};
const installing = ref("");
const previousSkills = shallowRef(localPreview(instances.value)?.skillPreview);
const skillStates = ref(new Map<string, SkillStatus>());
const installKind = ref("");
const skillLabels = { ready: "已安装", missing: "未安装", stale: "待更新", failed: "检查失败", unsupported: "未提供检查" };
async function checkSkills(host: AgentEndMachine, signal: AbortSignal) {
  const catalog = await pluginCatalogClient.readWeb();
  if (signal.aborted) return;
  const active = new Map(catalog.plugins.filter(p => p.status === "active").map(p => [p.instanceId, p]));
  const candidates = new Set<string>();
  for (const raw of catalog.contributions) {
    const c = raw as { kind?: string; type?: string; instanceId: string; pluginId: string; capability: string;
      manifest?: { type: string; capabilities: { rabiEnhancements?: unknown } } };
    if (c?.kind !== "agent-adapter" || !c.type || c.manifest?.type !== c.type || !c.manifest.capabilities) continue;
    const owner = active.get(c.instanceId);
    if (!owner || owner.pluginId !== c.pluginId || !owner.manifest.capabilities.includes(c.capability)) continue;
    const tags = publishedDisplay(c.manifest, c.pluginId, owner.manifest.version, c.capability).capabilities.rabiEnhancements;
    if (Array.isArray(tags) && tags.some(tag => tag?.id === "skills") && host.agents.some(a => a.provider === c.type)) candidates.add(c.type);
  }
  const queue = [...candidates];
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
    while (queue.length && !signal.aborted) {
      const provider = queue.shift()!;
      const status = await inspectSkills(fetch, provider, setupHeaders, signal);
      if (!signal.aborted) skillStates.value.set(provider, status);
    }
  }));
  if (!signal.aborted) saveDirectory(instances.value, skillStates.value);
}
const installNotice = ref<{ key: string; label: string }>();

function emptyMachineLabel(machine: AgentEndMachine) {
  if (machine.status === "offline") return "电脑离线";
  if (machine.status === "unknown") return "无法读取电脑状态";
  const setup = machine.setup;
  if (setup?.status === "denied") return "无权检查";
  if (setup?.status === "timeout") return "检查超时";
  if (setup?.status === "failed") return "无法核实此电脑的 Agent 安装情况。";
  if (setup?.status === "unavailable" || (setup?.status === "ready" && !setup.hasPresence)) return "此电脑版本未提供安装检查。";
  return "此电脑暂无可显示的 Agent 端。";
}

const definitions = computed(() => new Map(pluginCatalogStore.agentAdapters.value.map(entry => [entry.type as string, entry])));
const machineRows = computed(() => instances.value.map(instance => ({
  instance,
  key: agentEndMachineKey(instance),
  name: agentInstanceDisplayName(instance),
  status: instance.preview ? { label: "上次结果", color: undefined, icon: "mdi-history" } : statusPresentation[instance.status],
  icon: instance.kind === "device" ? "mdi-devices" : instance.local ? "mdi-monitor" : "mdi-laptop",
  rows: instance.agents.map(agent => {
    const provider = agentEndProvider(agent.provider);
    const definition = definitions.value.get(provider);
    const key = agentEndSelectionKey(instance, agent);
    const source = instance.setup;
    const setup = source?.status === "ready" ? source.agents.get(provider) : undefined;
    const local = instance.local && !instance.ownerDeviceId && instance.kind === "host";
    const writable = local && !instance.preview && !error.value && instance.status === "online" && source?.status === "ready" && source.installed.has(provider);
    const skills = local && !instance.preview ? skillStates.value.get(provider) : undefined;
    return {
      skills: skills ?? (local ? previousSkills.value?.[provider] : undefined), hookAction: writable && (setup?.hooks?.state === "missing" ? "安装 Hook" : setup?.hooks?.reason === "script_mismatch" ? "更新 Hook" : undefined),
      skillAction: writable && (skills === "missing" ? "安装 Skill" : skills === "stale" ? "更新 Skill" : undefined),
      instance, agent, key, providerType: provider, name: agent.name || definition?.title || agent.provider,
      provider: definition?.title || agent.provider,
      setup: agentSetupKinds.map(kind => ({ kind, label: agentSetupLabel(kind, setup?.[kind], source, error.value ? "unknown" : instance.status, instance.kind === "host"), state: setup?.[kind]?.state })),
      installable: !instance.preview && !error.value && instance.local && !instance.ownerDeviceId && instance.kind === "host" && instance.status === "online" ? installableAgentSetup(setup) : []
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
    const rows = machine.rows.filter(row => matches([...machineFields, row.name, row.provider, row.providerType, row.agent.provider]));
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

async function installMissing(row: NonNullable<typeof selected.value>, action: "hooks" | "skills" | "mcp" = "mcp") {
  const request = setupRequest;
  if (!request || request.signal.aborted || row.instance.preview || installing.value || !row.instance.local || row.instance.ownerDeviceId
    || row.instance.kind !== "host" || row.instance.status !== "online" || error.value) return;
  if (!instances.value.includes(row.instance) || !(action === "hooks" ? row.hookAction : action === "skills" ? row.skillAction : row.installable.length)) return;
  // Peer discovery may still be running. Do not let a late result replace this readback.
  controller?.abort();
  controller = undefined;
  refreshing.value = false;
  installKind.value = action;
  unconfirmedSetup.value = false;
  installing.value = row.key;
  installNotice.value = undefined;
  try {
    let acknowledged = false;
    try {
      acknowledged = action === "mcp"
        ? await installAgentEndSetup(fetch, row.providerType, row.installable, setupHeaders)
        : await installIntegration(fetch, row.providerType, action, setupHeaders);
    }
    catch { /* A lost reply does not authorize a retry. Read the owning computer again. */ }
    if (request.signal.aborted || setupRequest !== request) return;
    if (action === "skills") {
      const state = await inspectSkills(fetch, row.providerType, setupHeaders, request.signal);
      if (request.signal.aborted) return;
      skillStates.value.set(row.providerType, state);
      saveDirectory(instances.value, skillStates.value);
      installNotice.value = { key: row.key, label: state === "ready" ? "Skill 已安装" : "安装结果未确认，请检查状态后再操作" };
      return;
    }
    const checked = await readAgentEndSetup(fetch, "", setupHeaders, request.signal);
    if (request.signal.aborted || setupRequest !== request) return;
    if (checked.status !== "ready" || !checked.hasPresence) {
      unconfirmedSetup.value = true;
      instances.value = previewRows(instances.value);
      return;
    }
    const updated = applyLocalSetupReadback(row.instance, checked);
    instances.value = instances.value.map(instance => instance === row.instance ? updated : instance);
    if (!updated.agents.includes(row.agent)) {
      unconfirmedSetup.value = true;
      return;
    }
    const status = checked.status === "ready" ? checked.agents.get(row.providerType) : undefined;
    saveDirectory(instances.value, skillStates.value);
    const targets = action === "hooks" ? ["hooks" as const] : row.installable;
    const complete = targets.every(kind => status?.[kind]?.state === "ready");
    const needsAction = targets.some(kind => status?.[kind]?.state === "approval_required" || status?.[kind]?.state === "restart_required");
    installNotice.value = { key: row.key, label: complete ? action === "hooks" ? "Hook 已安装，请在新会话中确认是否需要批准。" : "缺失项已补齐" : needsAction ? "请按状态提示完成剩余步骤" : acknowledged ? "部分项目尚未补齐，请查看检查结果" : "安装结果未确认，请检查状态后再操作" };
  } catch {
    if (!request.signal.aborted) installNotice.value = { key: row.key, label: "安装结果未确认，请检查状态后再操作" };
  } finally {
    installing.value = "";
  }
}

async function refresh() {
  if (controller || installing.value) return;
  const request = new AbortController();
  controller = request;
  setupRequest?.abort();
  const checks = new AbortController();
  setupRequest = checks;
  installNotice.value = undefined;
  unconfirmedSetup.value = false;
  previousSkills.value = localPreview(loadDirectory())?.skillPreview;
  instances.value = previewRows(instances.value);
  skillStates.value = new Map();
  diagnostics.value = [];
  error.value = "";
  refreshing.value = true;
  loading.value = false;
  try {
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]);
    const access = await fetch("/api/webgui-access", { signal });
    if (!access.ok) {
      if (request.signal.aborted) return;
      if (access.status === 401 || access.status === 403) {
        checks.abort();
        saveDirectory([]);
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
    setupHeaders = headers;
    let received = false;
    let skillsStarted = false;
    const accept = (rows: AgentEndMachine[], partial: boolean) => {
      received = true;
      loading.value = false;
      instances.value = mergeDirectory(instances.value, rows, partial);
      const local = instances.value.find(row => !row.preview && row.kind === "host" && row.local && row.setup?.status === "ready");
      if (local) {
        if (!partial || !skillsStarted) saveDirectory(instances.value, new Map([...Object.entries(previousSkills.value ?? {}), ...skillStates.value]));
        if (!skillsStarted) {
          skillsStarted = true;
          skillStates.value = new Map();
          void checkSkills(local, checks.signal).catch(() => { /* The directory remains usable without Skill status. */ });
        }
      }
    };
    const directory = await readAgentEndDirectory(fetch, headers, signal, progressive => {
      if (signal.aborted) return;
      accept(progressive.instances, true);
      diagnostics.value = progressive.diagnostics;
      error.value = "";
    }, instances.value.length ? undefined : preview => {
      if (signal.aborted || received || instances.value.length) return;
      instances.value = previewRows(preview);
      loading.value = !preview.length;
    });
    if (request.signal.aborted) return;
    if (signal.aborted) throw signal.reason;
    accept(directory.instances, directory.diagnostics.length > 0);
    diagnostics.value = directory.diagnostics;
    error.value = "";
  } catch (failure) {
    if (!request.signal.aborted) {
      checks.abort();
      error.value = userFacingError(failure) || t("无法读取 Agent 端列表。");
    }
  } finally {
    if (controller === request) {
      controller = undefined;
      refreshing.value = false;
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
  setupRequest?.abort();
});
</script>

<template>
  <div class="agent-end-directory" :aria-busy="loading">
    <div class="agent-end-directory__toolbar">
      <v-text-field v-model="query" :label="t('搜索 Agent 或电脑')" variant="outlined" density="compact"
        hide-details clearable prepend-inner-icon="mdi-magnify" />
      <v-btn variant="text" prepend-icon="mdi-refresh" :disabled="refreshing || !!installing" @click="refresh">{{ t('刷新 Agent 端') }}</v-btn>
    </div>
    <p class="text-caption text-medium-emphasis">{{ t('只列出已确认安装的 Agent。— 表示未提供这项检查。用量统计与剩余额度分开检查。') }}</p>
    <p v-if="!refreshing && instances.some(row => row.preview)" class="text-caption text-medium-emphasis">{{ t('部分检查未完成，已保留上次结果。') }}</p>
    <v-progress-linear v-if="loading" indeterminate color="primary" :aria-label="t('正在读取 Agent 端列表…')" />
    <v-alert v-if="error" :type="instances.length ? 'warning' : 'error'" variant="tonal" density="compact">{{ error }}</v-alert>
    <v-alert v-if="unconfirmedSetup" type="warning" variant="tonal" density="compact" role="status">
      {{ t('安装结果未确认，请检查状态后再操作') }}
    </v-alert>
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
          <template #prepend><AgentAvatar :provider="row.providerType" :size="30" class="me-3" aria-hidden="true" /></template>
          <div class="agent-end-directory__row-layout">
            <div class="agent-end-directory__identity">
              <v-list-item-title data-no-i18n>{{ row.name }}</v-list-item-title>
            </div>
            <dl class="agent-end-directory__setup">
              <div v-for="item in row.setup" :key="item.kind">
                <dt>{{ t(setupKindLabels[item.kind]) }}</dt>
                <dd><span v-if="item.label === '未提供检查'" class="text-medium-emphasis" :aria-label="t(item.label)" :title="t(item.label)">—</span>
                  <v-chip v-else size="small" variant="tonal" :color="item.state === 'ready' ? 'success' : item.state === 'failed' ? 'error' : item.state === 'missing' || item.state === 'approval_required' ? 'warning' : undefined">{{ t(item.label) }}</v-chip></dd>
              </div>
              <div v-if="row.instance.local && row.instance.kind === 'host'">
                <dt>Skill</dt>
                <dd>
                  <v-chip v-if="row.skills && row.skills !== 'unsupported'" size="small" variant="tonal"
                    :color="row.skills === 'ready' ? 'success' : row.skills === 'failed' ? 'error' : 'warning'">{{ t(skillLabels[row.skills]) }}</v-chip>
                  <span v-else class="text-medium-emphasis" :title="t('未提供检查')">—</span>
                </dd>
              </div>
            </dl>
            <div class="agent-end-directory__row-actions">
              <v-btn v-if="row.hookAction" color="primary" variant="tonal" size="small" :disabled="!!installing"
                :loading="installing === row.key && installKind === 'hooks'" :aria-label="t(row.hookAction) + ' · ' + row.name"
                @click="installMissing(row, 'hooks')">{{ t(row.hookAction) }}</v-btn>
              <v-btn v-if="row.skillAction" color="primary" variant="tonal" size="small" :disabled="!!installing"
                :loading="installing === row.key && installKind === 'skills'" :aria-label="t(row.skillAction) + ' · ' + row.name"
                @click="installMissing(row, 'skills')">{{ t(row.skillAction) }}</v-btn>
              <v-btn v-if="row.installable.length" variant="tonal" size="small" :loading="installing === row.key && installKind === 'mcp'" :disabled="loading || !!installing"
                :aria-label="`${t('配置 MCP')} · ${row.name}`" @click="installMissing(row)">{{ t('配置 MCP') }}</v-btn>
              <v-btn variant="text" size="small" prepend-icon="mdi-cog-outline" :disabled="!!error || row.instance.preview"
                :aria-label="`${t('设置')} · ${machine.name} · ${row.name}`" @click="emit('selectAgent', row.key)">{{ t('设置') }}</v-btn>
            </div>
            <p v-if="installNotice?.key === row.key" class="agent-end-directory__install-result" role="status">{{ t(installNotice.label) }}</p>
          </div>
        </v-list-item>
      </v-list>
      <p v-else-if="machine.instance.status === 'online'" class="agent-end-directory__empty">{{ t(emptyMachineLabel(machine.instance)) }}</p>
    </v-card>
    <p v-if="!refreshing && !error && !filteredMachines.length && (keyword || !diagnostics.length)" class="agent-end-directory__empty">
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
          <AgentEndSettings v-if="selected && !selected.instance.preview && !error" :key="selected.key" :instance="selected.instance" :agent="selected.agent" @saved="refresh" />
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
.agent-end-directory { container: agent-directory / inline-size; }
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
.agent-end-directory__row-layout { display: grid; grid-template-columns: minmax(8rem, 1fr) minmax(0, 2.4fr) minmax(12rem, 1.15fr); align-items: center; gap: 8px 16px; }
.agent-end-directory__setup { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin: 0; }
.agent-end-directory__setup dt { color: var(--rr-muted); font-size: .75rem; margin-block-end: 2px; }
.agent-end-directory__setup dd { margin: 0; }
.agent-end-directory__setup :deep(.v-chip) { max-width: 100%; height: auto; min-height: 24px; white-space: normal; }
.agent-end-directory__row-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: end; gap: 4px; }
.agent-end-directory__install-result { grid-column: 1 / -1; margin: 0; font-size: .875rem; color: var(--rr-muted); }
@container agent-directory (max-width: 960px) {
  .agent-end-directory__row-layout { grid-template-columns: minmax(0, 1fr) auto; }
  .agent-end-directory__setup { grid-column: 1 / -1; grid-row: 2; }
}
.agent-end-directory__row :deep(.v-list-item__prepend > .v-icon) { margin-inline-end: 12px; }
.agent-end-directory__machine-warning { margin: 0 12px 8px; }
.agent-end-directory__diagnostics { padding-inline-start: 20px; margin-block-start: 4px; overflow-wrap: anywhere; }
.agent-end-directory__empty { padding: 12px 16px; margin: 0; }
@container agent-directory (max-width: 430px) {
  .agent-end-directory__row { padding-inline: 12px; }
  .agent-end-directory__setup { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .agent-end-directory__row-actions { flex-direction: column; align-items: end; margin-inline-start: 4px; }
  .agent-end-directory__row :deep(.v-list-item__prepend > .v-icon) { margin-inline-end: 8px; }
}
</style>

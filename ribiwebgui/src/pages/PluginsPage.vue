<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "../i18n/index";
import { userFacingError } from "../userFacingError";
import { filterManagedPlugins, pluginDisplayName, readPluginManagementCatalog, updateManagedPlugin, readAvailablePluginPackages, inspectPluginPackageUrl, importPluginPackageUrl, installManagedPlugin, uninstallManagedPlugin, type AvailablePluginPackage, type ManagedPlugin, type RemovedPluginInstance } from "../pluginManagementClient";
import { browserUuid } from "../browserUuid";
import { readMarketIndex, marketRows, type MarketPackage } from "../pluginMarket";
import { pluginCatalogStore } from "../pluginCatalogStore";
import { refreshWebPluginCatalog } from "../pluginModuleBootstrap";
import { previewAccessDenied, readPersistentPreview, writePersistentPreview } from "../readPreviewCache";
import RrAnimatedNumber from "../components/ui/RrAnimatedNumber.vue";
import RrEmptyState from "../components/ui/RrEmptyState.vue";
import RrStatusBadge from "../components/ui/RrStatusBadge.vue";
import { summary as updateSummary } from "../updates/client";
import AgentAvatar from "../components/AgentAvatar.vue";
import MessageEndpointIcon from "../messageEndpoints/MessageEndpointIcon.vue";
import PluginLibraryToolbar from "../components/PluginLibraryToolbar.vue";
import { pluginFamily, pluginMatches, type PluginEnabledFilter, type PluginFamily } from "../pluginLibraryView";

const UpdateCenter = defineAsyncComponent(() => import("../updates/UpdateCenter.vue"));

const { t, locale } = useI18n();
const route = useRoute();
const router = useRouter();
const pluginPreviewKey = ["installed-plugins"];
const pluginPreview = readPersistentPreview<readonly ManagedPlugin[]>(pluginPreviewKey);
const plugins = ref<readonly ManagedPlugin[]>(pluginPreview ?? []);
const packages = ref<readonly AvailablePluginPackage[]>([]);
const removedInstances = ref<readonly RemovedPluginInstance[]>([]);
const versionChoice = ref("");
const packageError = ref("");
const packageNotice = ref("");
const tab = computed({
  get: () => ["updates", "market"].includes(String(route.query.tab)) && !route.query.instance ? String(route.query.tab) : "installed",
  set: value => { void router.replace({ path: "/plugins", query: value === "installed" ? {} : { tab: value } }); }
});
function showUpdates(instance: string) {
  void router.push({ path: "/plugins", query: { tab: "updates", plugin: instance } });
}
const marketQuery = ref("");
const onlinePackages = ref<MarketPackage[]>([]);
const marketLoading = ref(false);
const marketError = ref("");
const marketBusy = ref(new Set<string>());
const market = computed(() => marketRows([...packages.value, ...onlinePackages.value], plugins.value));
const visibleMarket = computed(() => {
  const term = (marketQuery.value || "").trim().toLocaleLowerCase();
  return market.value.filter(({ pack }) => [pack.pluginId, t(pack.manifest.displayName || ""), t(pack.manifest.description || "")]
    .some(value => value.toLocaleLowerCase().includes(term)));
});
async function loadMarket() {
  if (marketLoading.value) return;
  marketLoading.value = true;
  marketError.value = "";
  try { onlinePackages.value = await readMarketIndex(); }
  catch (cause) { marketError.value = userFacingError(cause); }
  finally { marketLoading.value = false; }
}
watch(tab, (value, previous) => {
  if (value === "market") void loadMarket();
  if (previous === "updates") void refresh();
});
const installing = ref(new Set<string>());
const query = ref("");
const status = ref("all");
const loading = ref(false);
const loaded = ref(false);
const packagesReady = ref(false);
const toolbarKey = ref(0);
let instanceEpoch = 0;
let packageEpoch = 0;
let packageRequest = 0;
const hasPluginList = ref(pluginPreview !== undefined);
const error = ref("");
const revision = ref("");
const saving = ref(new Set<string>());
const rowErrors = ref<Record<string, string>>({});
let controller: AbortController | undefined;
let live = true;
let readSequence = 0;
let refreshQueued = false;
let saveQueue: Promise<void> = Promise.resolve();
const selected = computed(() => plugins.value.find(plugin => plugin.instanceId === route.query.instance));
const otherVersions = computed(() => {
  const plugin = selected.value;
  if (!plugin) return [];
  return packages.value.filter(pack => pack.pluginId === plugin.pluginId
    && (pack.version !== plugin.manifest.version || plugin.error && pack.version !== plugin.runningVersion)).map(pack => pack.version);
});
const family = ref<PluginFamily | "all">("all");
const enabled = ref<PluginEnabledFilter>("all");
const families = [
  { value: "all", label: "全部" }, { value: "agent", label: "Agent 端" },
  { value: "endpoint", label: "消息端" }, { value: "service", label: "系统服务" },
] as const;
const enabledOptions = [
  { value: "all", label: "全部" }, { value: "enabled", label: "已启用" }, { value: "disabled", label: "已停用" },
] as const;
function familyLabel(plugin: ManagedPlugin) {
  const type = pluginFamily(plugin);
  return t(families.find(item => item.value === type)!.label);
}
const agentTypes = computed(() => new Map(pluginCatalogStore.agentAdapters.value
  .map(entry => [entry.renderer.pluginId, entry.type])));
const endpointTypes = computed(() => new Map(pluginCatalogStore.settingsRenderers.value
  .flatMap(entry => entry.endpointType ? [[entry.pluginId, entry.endpointType] as const] : [])));
function endpointType(plugin: ManagedPlugin): string {
  return endpointTypes.value.get(plugin.pluginId) || plugin.pluginId.replace(/^io\.rabiroute\.endpoint\./, "");
}
const filtering = computed(() => !!query.value?.trim() || status.value !== "all" || family.value !== "all" || enabled.value !== "all");
const visiblePlugins = computed(() => {
  const rows = filterManagedPlugins(plugins.value, query.value || "", status.value);
  return family.value === "all" && enabled.value === "all"
    ? rows : rows.filter(plugin => pluginMatches(plugin, family.value, enabled.value));
});
function clearFilters() {
  query.value = "";
  status.value = "all";
  family.value = "all";
  enabled.value = "all";
}
const activeCount = computed(() => plugins.value.filter(plugin => plugin.status === "active").length);
const statusLabels: Record<string, string> = {
  initializing: "初始化中", preparing: "准备中", stopping: "正在停止", retiring: "正在停止", active: "运行中", inactive: "未运行", failed: "启动失败", waiting_dependency: "等待依赖", activating: "启动中", settings_error: "配置错误", retirement_unconfirmed: "停止未确认"
};
const statusOptions = computed(() => [{ title: t("全部状态"), value: "all" }, ...Object.entries(statusLabels).map(([value, title]) => ({ title: t(title), value }))]);
function statusLabel(plugin: ManagedPlugin): string {
  if (plugin.initialization) return t(plugin.status === "active" && plugin.runningVersion !== plugin.initialization.identity.version ? "更新初始化中" : "初始化中");
  return t(plugin.status === "disabled" ? "未启用" : statusLabels[plugin.status] || plugin.status); }
type PluginStatusTone = "success" | "warning" | "error" | "info" | "running" | "neutral";
function statusTone(plugin: ManagedPlugin): PluginStatusTone {
  if (plugin.initialization || plugin.status === "initializing") return "info";
  if (plugin.status === "active") return "running";
  if (["failed", "settings_error", "retirement_unconfirmed"].includes(plugin.status)) return "error";
  if (plugin.status === "waiting_dependency") return "warning";
  if (["preparing", "activating", "stopping", "retiring"].includes(plugin.status)) return "info";
  return "neutral";
}
function statusPulse(plugin: ManagedPlugin): boolean { return plugin.status === "active" && !plugin.initialization; }
function selectPlugin(plugin?: ManagedPlugin): void {
  void router.push({ path: "/plugins", query: plugin ? { instance: plugin.instanceId } : {} });
}
function errorText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "message" in value) return String(value.message);
  return JSON.stringify(value, null, 2) || "";
}
function pluginNotice(plugin: ManagedPlugin): string {
  return rowErrors.value[plugin.instanceId] || (plugin.error ? errorText(plugin.error) : "")
    || (plugin.retiringActivations?.length ? t("旧运行实例正在停止") : "");
}
function accessGuard(withPackages = false) {
  const instances = instanceEpoch;
  const available = packageEpoch;
  return () => live && loaded.value && instances === instanceEpoch &&
    (!withPackages || (packagesReady.value && available === packageEpoch));
}

function denied(cause: unknown, write = false): boolean {
  const status = (cause as { status?: number })?.status;
  return write ? status === 401 || status === 403 : previewAccessDenied(status);
}

function clearPackages(): void {
  packageRequest++;
  packageEpoch++;
  toolbarKey.value++;
  packagesReady.value = false;
  packages.value = [];
  versionChoice.value = "";
  packageNotice.value = "";
}

function refuseInstances(cause: unknown): void {
  instanceEpoch++;
  loaded.value = false;
  error.value = userFacingError(cause);
  if (!denied(cause)) return;
  readSequence++;
  refreshQueued = false;
  controller?.abort();
  clearPackages();
  plugins.value = [];
  removedInstances.value = [];
  revision.value = "";
  rowErrors.value = {};
  packageError.value = "";
  hasPluginList.value = false;
  writePersistentPreview(pluginPreviewKey, undefined);
}

function refusePackages(cause: unknown): void {
  if (denied(cause)) clearPackages();
  else {
    packageEpoch++;
    packagesReady.value = false;
  }
  packageError.value = userFacingError(cause);
}

async function loadPackages(signal?: AbortSignal): Promise<void> {
  const request = ++packageRequest;
  const current = () => live && !signal?.aborted && request === packageRequest;
  try {
    const available = await readAvailablePluginPackages(signal);
    if (!current()) return;
    packages.value = available;
    packagesReady.value = true;
    packageError.value = "";
  } catch (cause) {
    if (current()) refusePackages(cause);
  }
}

async function refresh(): Promise<void> {
  if (loading.value) { refreshQueued = true; return; }
  controller = new AbortController();
  const signal = controller.signal;
  loading.value = true;
  error.value = "";
  const sequence = ++readSequence;
  try {
    await Promise.all([
      readPluginManagementCatalog(signal, "inline").then(catalog => {
        if (live && !signal.aborted && sequence === readSequence) acceptCatalog(catalog, true);
      }).catch(cause => {
        if (live && !signal.aborted && (sequence === readSequence || denied(cause))) refuseInstances(cause);
      }),
      loadPackages(signal)
    ]);
  } finally { loading.value = false; if (refreshQueued && live) { refreshQueued = false; void refresh(); } }
}

// A response can be lost after the owner commits. Read once, never repeat the write.
async function readAfterMutation(current: () => boolean, awaitingInstance?: string) {
  if (!current()) return;
  try {
    const catalog = await readPluginManagementCatalog(undefined, "inline");
    if (!current()) return;
    acceptCatalog(catalog);
    return catalog;
  } catch (cause) {
    if (!current()) return;
    if (denied(cause)) refuseInstances(cause);
    else {
      // Preserve the row's operation error, but no further writes with an unverified revision.
      readSequence++;
      instanceEpoch++;
      loaded.value = false;
      if (awaitingInstance) rowErrors.value[awaitingInstance] = t("插件状态未确认，请刷新后查看。");
    }
  }
}
async function togglePlugin(plugin: ManagedPlugin, change: boolean | { version: string }): Promise<void> {
  const current = accessGuard(typeof change !== "boolean");
  if (!current() || saving.value.has(plugin.instanceId) || !plugin.installed) return;
  saving.value = new Set([...saving.value, plugin.instanceId]);
  delete rowErrors.value[plugin.instanceId];
  // The profile revision is shared. Invalidate queued intent if the confirmed list is lost.
  saveQueue = saveQueue.then(async () => {
    try {
      if (!current()) return;
      try {
        await updateManagedPlugin(plugin.instanceId, revision.value, change);
      } catch (cause) {
        if (!current()) return;
        if (denied(cause, true)) return refuseInstances(cause);
        rowErrors.value[plugin.instanceId] = userFacingError(cause);
        await readAfterMutation(current);
        return;
      }
      if (!current()) return;
      const catalog = await readAfterMutation(current, plugin.instanceId);
      if (!catalog || !current()) return;
      const instance = catalog.plugins.find(item => item.instanceId === plugin.instanceId);
      const matches = typeof change === "boolean" ? instance?.enabled === change : instance?.manifest.version === change.version;
      if (!matches) rowErrors.value[plugin.instanceId] = t("插件状态未确认，请刷新后查看。");
      void refreshWebPluginCatalog(true);
    } finally {
      saving.value = new Set([...saving.value].filter(id => id !== plugin.instanceId));
    }
  });
  await saveQueue;
}
function packageKey(plugin: Pick<AvailablePluginPackage, "pluginId" | "version">): string { return `${plugin.pluginId}@${plugin.version}`; }
function acceptCatalog(catalog: Awaited<ReturnType<typeof readPluginManagementCatalog>>, fromRefresh = false): void {
  if (!fromRefresh) readSequence++;
  plugins.value = catalog.plugins; removedInstances.value = catalog.removedInstances; revision.value = catalog.revision; loaded.value = true;
  hasPluginList.value = true;
  writePersistentPreview(pluginPreviewKey, catalog.plugins.map(({ instanceId, pluginId, enabled, installed, status, manifest, runningVersion, missingCapabilities }) =>
    ({ instanceId, pluginId, enabled, installed, status, manifest, runningVersion, missingCapabilities })));
}
async function selectVersion(plugin: ManagedPlugin): Promise<void> {
  const version = versionChoice.value;
  if (!otherVersions.value.includes(version)) return;
  versionChoice.value = "";
  await togglePlugin(plugin, { version });
}
async function refreshResources(): Promise<void> {
  const current = accessGuard();
  await loadPackages();
  if (current()) void refreshWebPluginCatalog(true);
}
async function applyMarketPackage(pack: MarketPackage): Promise<void> {
  const current = accessGuard(true);
  if (!current() || marketBusy.value.has(pack.pluginId)) return;
  const installed = plugins.value.find(item => item.installed && item.pluginId === pack.pluginId);
  if (installed && pack.release) return showUpdates(installed.instanceId);
  marketBusy.value = new Set([...marketBusy.value, pack.pluginId]);
  packageError.value = ""; packageNotice.value = "";
  try {
    if (pack.release) {
      const archive = await inspectPluginPackageUrl(pack.release.archive);
      if (!current()) return;
      const entry = archive.packages.find(item => item.id === pack.pluginId && item.version === pack.version && item.runnable);
      if (!entry || archive.archiveSha256 !== pack.release.sha256) throw new Error(t("发布包与市场索引不匹配"));
      const imported = await importPluginPackageUrl(pack.release.archive, pack.release.sha256, entry.packagePath);
      if (!current()) return;
      packageRequest++;
      packages.value = imported;
      if (!packages.value.some(item => item.pluginId === pack.pluginId && item.version === pack.version)) throw new Error(t("发布包与市场索引不匹配"));
    }
    const row = marketRows([pack], plugins.value)[0];
    if (row.action === "install") {
      const original = removedInstances.value.find(item => item.pluginId === pack.pluginId);
      await installPackage(pack, original?.instanceId);
    } else {
      for (const instance of row.outdated) {
        await togglePlugin(instance, { version: pack.version });
        if (!current()) return;
        if (rowErrors.value[instance.instanceId]) throw new Error(rowErrors.value[instance.instanceId]);
      }
    }
  } catch (cause) {
    if (current()) {
      if (denied(cause, true)) refusePackages(cause);
      else packageError.value = userFacingError(cause);
    }
  } finally { marketBusy.value = new Set([...marketBusy.value].filter(id => id !== pack.pluginId)); }
}
async function installPackage(plugin: AvailablePluginPackage, originalInstanceId?: string): Promise<void> {
  const key = originalInstanceId ?? packageKey(plugin);
  const current = accessGuard(true);
  if (!current() || installing.value.has(key)) return;
  const instanceId = originalInstanceId ?? `plugin:${browserUuid()}`;
  installing.value = new Set([...installing.value, key]); packageError.value = ""; packageNotice.value = "";
  saveQueue = saveQueue.then(async () => {
    try {
      if (!current()) return;
      const catalog = await installManagedPlugin(plugin, revision.value, instanceId);
      if (!current()) return;
      acceptCatalog(catalog);
      packageNotice.value = t("插件已安装，初始化状态见列表。"); await refreshResources();
    } catch (cause) {
      if (!current()) return;
      if (denied(cause, true)) return refuseInstances(cause);
      packageError.value = userFacingError(cause);
      const catalog = await readAfterMutation(current);
      if (current() && catalog?.plugins.some(item => item.instanceId === instanceId && item.installed)) {
        packageNotice.value = t("已读取到该安装实例，请查看其运行状态。");
      }
    } finally { installing.value = new Set([...installing.value].filter(id => id !== key)); }
  });
  await saveQueue;
}
async function uninstallPlugin(plugin: ManagedPlugin): Promise<void> {
  const current = accessGuard();
  if (!current()) return;
  if (saving.value.has(plugin.instanceId) || !plugin.installed) return;
  saving.value = new Set([...saving.value, plugin.instanceId]); delete rowErrors.value[plugin.instanceId]; packageNotice.value = "";
  saveQueue = saveQueue.then(async () => {
    try {
      if (!current()) return;
      const catalog = await uninstallManagedPlugin(plugin.instanceId, revision.value);
      if (!current()) return;
      acceptCatalog(catalog);
      const remaining = plugins.value.find(item => item.instanceId === plugin.instanceId);
      if (remaining?.installed === false) packageNotice.value = t("配置已移除，正在停止原运行实例。");
      else if (remaining) rowErrors.value[plugin.instanceId] = t("卸载结果待确认，请刷新查看。");
      else { packageNotice.value = t("插件已卸载，设置和用户数据已保留。"); if (route.query.instance === plugin.instanceId) selectPlugin(); }
      await refreshResources();
    } catch (cause) {
      if (!current()) return;
      if (denied(cause, true)) return refuseInstances(cause);
      rowErrors.value[plugin.instanceId] = userFacingError(cause);
      const catalog = await readAfterMutation(current);
      if (!current() || !catalog) return;
      const remaining = catalog.plugins.find(item => item.instanceId === plugin.instanceId);
      if (!remaining) { packageNotice.value = t("插件已卸载，设置和用户数据已保留。"); if (route.query.instance === plugin.instanceId) selectPlugin(); }
      else if (!remaining.installed) packageNotice.value = t("配置已移除，正在停止原运行实例。");
    } finally { saving.value = new Set([...saving.value].filter(id => id !== plugin.instanceId)); }
  });
  await saveQueue;
}
async function refreshFromToolbar() {
  if (tab.value === "updates") return;
  if (tab.value === "market") void loadMarket();
  const before = readSequence;
  // Join the shell's catalog request. Its contributions watcher normally refreshes
  // the instance list. Retry that read here only if the catalog did not change.
  await refreshWebPluginCatalog();
  if (live && before === readSequence && (!loading.value || error.value) && route.query.tab !== "updates") await refresh();
}
function acceptLocalPackages(available: readonly AvailablePluginPackage[]) {
  if (!live || !loaded.value || !packagesReady.value) return;
  packageRequest++;
  packages.value = available;
  packageError.value = "";
  packageNotice.value = "";
  if (loading.value) refreshQueued = true;
}
// Reuse the shell's existing plugin catalog event refresh, without another timer or EventSource.
watch(() => pluginCatalogStore.contributions.value, () => { if (live && tab.value !== "updates") void refresh(); });
watch(() => selected.value?.instanceId, () => { versionChoice.value = ""; });
onMounted(() => {
  if (tab.value !== "updates") void refresh();
  if (tab.value === "market") void loadMarket();
});
onBeforeUnmount(() => { live = false; controller?.abort(); });
</script>

<template>
  <div class="page-shell plugins-page">
    <header class="plugins-toolbar">
      <v-btn v-if="selected" variant="text" size="small" prepend-icon="mdi-chevron-left" @click="selectPlugin()">{{ t("返回插件") }}</v-btn>
      <v-tabs v-else v-model="tab" class="plugin-tabs" color="primary" show-arrows :aria-label="t('插件')">
        <v-tab value="installed">{{ locale === "ja" ? "導入済み" : t("已安装") }}</v-tab>
        <v-tab value="updates">{{ t("更新") }}<span v-if="updateSummary.count" class="update-count">{{ updateSummary.count }}</span></v-tab>
        <v-tab value="market">{{ locale === "ja" ? "ストア" : locale === "en" ? "Market" : t("插件市场") }}</v-tab>
      </v-tabs>
      <PluginLibraryToolbar v-if="tab !== 'updates'" :key="toolbarKey" :show-actions="!selected" :plugins="plugins" :packages="packages"
        :removed="removedInstances" :ready="loaded && packagesReady && !loading && !error && !saving.size && !installing.size && !marketBusy.size"
        :activate="togglePlugin" :install="installPackage" :package-error="packageError" :row-errors="rowErrors"
        @refresh="refreshFromToolbar" @imported="acceptLocalPackages" @market="tab = 'market'" />
      <div v-else id="update-tools" />
    </header>
    <div v-if="!selected && tab !== 'updates'" class="plugin-library">
      <div v-if="tab === 'installed'" class="plugin-filter-row">
        <div class="plugin-segments" :class="{ 'plugin-segments--long': locale !== 'zh-CN' }" role="group" :aria-label="t('插件类型')">
          <button v-for="item in families" :key="item.value" type="button"
            :aria-pressed="family === item.value" @click="family = item.value">{{ t(item.label) }}</button>
        </div>
        <div class="plugin-segments" role="group" :aria-label="t('启用状态')">
          <button v-for="item in enabledOptions" :key="item.value" type="button"
            :aria-pressed="enabled === item.value" @click="enabled = item.value">{{ t(item.label) }}</button>
        </div>
      </div>
      <div class="plugin-filters">
        <template v-if="tab === 'installed'">
          <v-text-field v-model="query" class="plugin-search" :placeholder="t('查找插件、标识或能力')" :aria-label="t('搜索插件')"
            prepend-inner-icon="mdi-magnify" variant="outlined" density="compact" hide-details clearable />
          <v-autocomplete v-model="status" :items="statusOptions" :label="t('运行状态')" variant="outlined"
            density="compact" hide-details class="plugin-status-filter" />
          <v-btn v-if="filtering" variant="text" size="small" color="primary" @click="clearFilters">{{ t("清除筛选") }}</v-btn>
          <div v-if="hasPluginList" class="plugin-list-heading" role="status">
            <span>{{ locale === "ja" ? "導入済み" : t("已安装") }} <span v-if="filtering">{{ visiblePlugins.length }} / </span><RrAnimatedNumber :value="plugins.length" /></span>
            <RrStatusBadge :label="t('运行中') + ' ' + activeCount" tone="running" size="small" />
          </div>
        </template>
        <v-text-field v-else v-model="marketQuery" class="plugin-search" :placeholder="t('搜索插件')" :aria-label="t('搜索插件')"
          prepend-inner-icon="mdi-magnify" variant="outlined" density="compact" hide-details clearable />
      </div>
    </div>

    <UpdateCenter v-if="tab === 'updates'" />
    <v-alert v-if="tab !== 'updates' && error" type="error" variant="tonal" class="mb-5" role="alert">{{ error }}</v-alert>
    <v-progress-linear v-if="tab !== 'updates' && loading && !error && !hasPluginList" indeterminate color="primary" :aria-label="t('正在读取插件')" />

    <template v-if="selected">
      <section class="plugin-detail-header">
        <div class="plugin-icon plugin-icon-large"><v-icon :icon="selected.manifest.icon || 'mdi-puzzle-outline'" size="30" /></div>
        <div class="plugin-detail-title">
          <div class="plugin-name-line"><h1 class="page-title">{{ t(pluginDisplayName(selected)) }}</h1><v-chip v-if="selected.manifest.version" size="small" variant="tonal">v{{ selected.manifest.version }}</v-chip></div>
          <code class="plugin-identifier">{{ selected.pluginId }}</code>
          <p v-if="selected.manifest.description" class="page-subtitle">{{ t(selected.manifest.description) }}</p>
        </div>
        <div class="plugin-row-state"><RrStatusBadge :label="statusLabel(selected)" :tone="statusTone(selected)" :pulse="statusPulse(selected)" size="small" /><v-switch :model-value="selected.enabled" :aria-label="`${t('启用插件')} ${pluginDisplayName(selected)}`" color="primary" hide-details density="compact" :loading="saving.has(selected.instanceId)" :disabled="!loaded || saving.has(selected.instanceId)" @update:model-value="togglePlugin(selected, $event === true)" /></div>
      </section>
      <v-alert v-if="rowErrors[selected.instanceId]" type="error" variant="tonal" class="mb-5">{{ rowErrors[selected.instanceId] }}</v-alert>
      <v-alert v-if="selected.error" :type="selected.status === 'active' ? 'warning' : 'error'" variant="tonal" class="mb-5"><pre class="plugin-error">{{ errorText(selected.error) }}</pre></v-alert>
      <v-alert v-if="selected.missingCapabilities.length" type="warning" variant="tonal" class="mb-5">
        {{ t("缺少依赖") }}: {{ selected.missingCapabilities.join(", ") }}
      </v-alert>
      <section v-if="loaded" class="plugin-detail-section">
        <v-btn v-if="selected.installed" prepend-icon="mdi-cloud-download-outline" class="me-3" variant="tonal" color="primary" @click="showUpdates(selected.instanceId)">{{ t("版本与依赖") }}</v-btn>
        <form v-if="selected.installed && otherVersions.length" class="plugin-import" @submit.prevent="selectVersion(selected)">
          <v-autocomplete v-model="versionChoice" :items="otherVersions" :label="t('已导入版本')" variant="outlined" density="compact" hide-details />
          <v-btn type="submit" variant="tonal" :loading="saving.has(selected.instanceId)" :disabled="!packagesReady || !versionChoice || saving.has(selected.instanceId)">{{ t("切换版本") }}</v-btn>
        </form>
        <v-btn v-if="selected.installed" variant="outlined" color="error" :loading="saving.has(selected.instanceId)" :disabled="saving.has(selected.instanceId)" @click="uninstallPlugin(selected)">{{ t("卸载插件") }}</v-btn>
        <p class="section-note">{{ t("卸载保留设置和用户数据，之后可以重新安装。") }}</p>
      </section>
      <section class="plugin-detail-section">
        <h2>{{ t("插件信息") }}</h2>
        <dl class="plugin-facts">
          <div><dt>{{ t("配置版本") }}</dt><dd>{{ selected.manifest.version || "—" }}</dd></div>
          <div><dt>{{ t("运行版本") }}</dt><dd>{{ selected.runningVersion || "—" }}</dd></div>
          <div><dt>{{ t("实例") }}</dt><dd><code>{{ selected.instanceId }}</code></dd></div>
          <div><dt>{{ t("运行位置") }}</dt><dd>{{ selected.manifest.hosts.join(" · ") || "—" }}</dd></div>
          <div><dt>{{ t("运行状态") }}</dt><dd>{{ statusLabel(selected) }}</dd></div>
        </dl>
      </section>
      <section v-if="selected.retiringActivations?.length" class="plugin-detail-section">
        <h2>{{ t("旧运行实例") }}</h2>
        <p v-for="activation in selected.retiringActivations" :key="activation.identity.activationId" class="section-note">v{{ activation.identity.version }} · {{ t(activation.status === 'retirement_unconfirmed' ? '停止未确认' : '正在停止') }}</p>
      </section>
      <section class="plugin-detail-section">
        <h2>{{ t("提供的能力") }} <span class="plugin-count">{{ selected.manifest.capabilities.length }}</span></h2>
        <div v-if="selected.manifest.capabilities.length" class="plugin-capabilities"><v-chip v-for="capability in selected.manifest.capabilities" :key="capability" variant="tonal" size="small">{{ capability }}</v-chip></div>
        <p v-else class="text-medium-emphasis">{{ t("未声明能力") }}</p>
      </section>
    </template>

    <template v-else-if="hasPluginList && tab === 'installed'">
      <ul class="plugin-list plugin-list--installed">
        <li v-for="plugin in visiblePlugins" :key="plugin.instanceId" class="plugin-list-row">
          <div class="card-heading">
            <button class="plugin-open" type="button" :aria-label="t('查看插件') + ' ' + pluginDisplayName(plugin)" @click="selectPlugin(plugin)">
              <AgentAvatar v-if="agentTypes.has(plugin.pluginId)" :provider="agentTypes.get(plugin.pluginId)" :size="32" />
              <MessageEndpointIcon v-else-if="pluginFamily(plugin) === 'endpoint'" :endpoint="endpointType(plugin)"
                :fallback="plugin.manifest.icon || 'mdi-message-outline'" :size="32" />
              <span v-else class="plugin-icon"><v-icon :icon="plugin.manifest.icon || 'mdi-puzzle-outline'" size="22" /></span>
              <span class="plugin-row-copy">
                <strong class="plugin-name">{{ t(pluginDisplayName(plugin)) }}</strong>
                <span class="plugin-version" :title="t('配置版本') + ' ' + plugin.manifest.version + ' · ' + t('运行版本') + ' ' + (plugin.runningVersion || '—')">
                  {{ familyLabel(plugin) }} · {{ plugin.manifest.version || "—" }}
                </span>
              </span>
            </button>
            <RrStatusBadge :label="statusLabel(plugin)" :tone="statusTone(plugin)" :pulse="statusPulse(plugin)" size="small" />
          </div>
          <div class="plugin-summary">
            <p class="card-description" :title="t(plugin.manifest.description || '')">{{ t(plugin.manifest.description || "") }}</p>
            <p v-if="pluginNotice(plugin)" class="plugin-notice" :class="{ 'plugin-notice--error': rowErrors[plugin.instanceId] || statusTone(plugin) === 'error' }">
              {{ pluginNotice(plugin).split("\n", 1)[0] }}
            </p>
          </div>
          <div class="card-footer">
            <button class="plugin-details" type="button" @click="selectPlugin(plugin)"
              :aria-label="t('查看详情') + ' ' + pluginDisplayName(plugin)"
              :title="pluginNotice(plugin)">
              <v-icon v-if="rowErrors[plugin.instanceId] || plugin.error || plugin.retiringActivations?.length"
                class="card-warning" icon="mdi-alert-circle-outline" size="16" />
              {{ t("查看详情") }} <v-icon icon="mdi-chevron-right" size="15" />
            </button>
            <v-switch :model-value="plugin.enabled" :aria-label="`${t('启用插件')} ${pluginDisplayName(plugin)}`" color="primary" inset hide-details density="compact" :loading="saving.has(plugin.instanceId)" :disabled="!loaded || saving.has(plugin.instanceId) || !plugin.installed" @update:model-value="togglePlugin(plugin, $event === true)" />
          </div>
        </li>
      </ul>
      <RrEmptyState v-if="!visiblePlugins.length" icon="mdi-puzzle-outline" :illustration="filtering ? 'search' : 'inbox'" :title="t(filtering ? '没有匹配的插件' : '没有可用的插件记录')" />
    </template>
    <v-alert v-if="packageNotice" type="success" variant="tonal" class="mt-4" role="status">{{ packageNotice }}</v-alert>
    <v-alert v-if="packageError" type="error" variant="tonal" class="mt-4" role="alert">{{ packageError }}</v-alert>
    <section v-if="!selected && hasPluginList && tab === 'market'" :aria-label="t('插件市场')">
      <div class="plugin-list-heading"><strong>{{ t("插件市场") }} <b>{{ visibleMarket.length }}</b></strong></div>
      <v-progress-linear v-if="marketLoading" indeterminate :aria-label="t('正在读取插件')" />
      <v-alert v-if="marketError" type="warning" variant="tonal" class="mb-4">{{ t("开源索引读取失败") }} · {{ marketError }}</v-alert>
      <ul class="plugin-list">
        <li v-for="{ pack, action } in visibleMarket" :key="pack.pluginId" class="plugin-list-row">
          <div class="market-heading"><span class="plugin-icon"><v-icon :icon="pack.manifest.icon || 'mdi-puzzle-outline'" /></span>
            <span class="plugin-row-copy"><strong class="plugin-name">{{ t(pack.manifest.displayName || pack.pluginId) }}</strong>
              <span class="plugin-identifier">{{ pack.pluginId }}</span></span></div>
          <p class="card-description" :title="t(pack.manifest.description || '')">{{ t(pack.manifest.description || '') }}</p>
          <a v-if="pack.release" :href="pack.release.repository" target="_blank" rel="noopener noreferrer">{{ t("源码仓库") }}</a>
          <div class="market-footer"><span class="plugin-version">v{{ pack.version }}</span>
            <v-btn v-if="action" variant="tonal" color="primary" size="small" :disabled="!loaded || !packagesReady || marketBusy.has(pack.pluginId) || !!error" :loading="marketBusy.has(pack.pluginId)" @click="applyMarketPackage(pack)">{{ t(action === 'install' ? '安装' : '更新') }}</v-btn>
            <span v-else class="plugin-description">{{ t("已是最新版") }}</span>
          </div>
        </li>
      </ul>
      <RrEmptyState v-if="!visibleMarket.length && !marketLoading" icon="mdi-storefront-outline" illustration="search" :title="t('没有匹配的插件')" />
    </section>
  </div>
</template>

<style scoped>
.plugin-import { display:flex; align-items:center; gap:12px; margin-block:16px; }
.plugins-page { width: 100%; min-width: 0; max-width: 1480px; margin-inline: auto; container-type: inline-size; gap: 0; }
.plugins-toolbar, .plugin-filters, .card-heading, .market-heading, .card-footer, .market-footer, .plugin-open, .plugin-list-heading, .plugin-name-line, .plugin-row-state { display: flex; align-items: center; }
.plugins-toolbar { justify-content: space-between; flex-wrap: wrap; gap: 12px 24px; border-bottom: 1px solid var(--rr-border); }
.plugin-tabs { flex: 0 1 auto; min-width: 0; max-width: 100%; }
.plugin-tabs :deep(.v-tab) { font-weight: 500; text-transform: none; }
.plugin-tabs :deep(.v-tab--selected) { color: var(--rr-accent-text); font-weight: 600; }
.update-count { margin-inline-start: 6px; padding-inline: 6px; border-radius: var(--rr-radius-m); background: var(--rr-accent-surface); color: var(--rr-accent-text); font-size: .75rem; }
.plugin-library { display: grid; gap: 18px; margin: 24px 0 18px; }
.plugin-filter-row, .plugin-segments { display: flex; flex-wrap: wrap; align-items: center; }
.plugin-filter-row { justify-content: space-between; gap: 12px; }
.plugin-segments { padding: 3px; gap: 2px; background: var(--rr-subtle); border-radius: var(--rr-radius-m); }
.plugin-segments button {
  flex: 1 0 auto;
  padding: 0 12px;
  min-height: 34px;
  color: var(--rr-muted);
  font-size: 13px;
  border-radius: var(--rr-radius-s);
}
.plugin-segments button[aria-pressed="true"] {
  background: var(--rr-surface);
  color: var(--rr-accent-text);
  font-weight: 600;
  box-shadow: var(--rr-shadow-card);
}
.plugin-filters { flex-wrap: wrap; min-width: 0; gap: 12px; }
.plugin-search { flex: 1 1 240px; min-width: 0; max-width: 430px; }
.plugin-status-filter { flex: 0 1 184px; min-width: 0; }
.plugin-list-heading { gap: 12px; margin-block: 0 10px; font-size: .8rem; color: var(--rr-muted); font-variant-numeric: tabular-nums; }
.plugin-filters .plugin-list-heading { margin: 0 0 0 auto; }
.plugin-list { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 20px; padding: 0; list-style: none; }
.plugin-list-row {
  min-width: 0;
  display: flex;
  flex-direction: column;
  padding: 18px 20px 14px;
  border: 1px solid var(--rr-border);
  border-radius: var(--rr-radius-l);
  background: var(--rr-surface);
}
.plugin-list-row:focus-within { border-color: var(--rr-accent-border); }
.card-heading, .market-heading { gap: 10px; min-height: 42px; }
.card-heading :deep(.rr-badge) { flex: 0 1 auto; max-width: 44%; min-width: 0; }
.card-heading :deep(.rr-badge__label) { white-space: normal; text-align: start; overflow-wrap: anywhere; }
.plugin-open { flex: 1; min-width: 0; text-align: start; gap: 10px; border-radius: var(--rr-radius-m); }
.plugin-open:hover .plugin-name { color: var(--rr-accent-text); }
.plugin-open:focus-visible, .plugin-details:focus-visible, .plugin-segments button:focus-visible {
  outline: 2px solid var(--rr-accent-strong);
  outline-offset: 2px;
}
.plugin-icon { display: inline-grid; place-items: center; flex: 0 0 34px; height: 34px; border-radius: var(--rr-radius-m); color: var(--rr-accent-text); background: var(--rr-accent-surface); }
.plugin-icon-large { flex-basis: 56px; height: 56px; border-radius: var(--rr-radius-l); }
.plugin-name { color: var(--rr-heading); font-size: .94rem; font-weight: 650; line-height: 1.35; overflow-wrap: anywhere; }
.plugin-row-copy { display: grid; gap: 4px; min-width: 0; }
.card-description {
  margin: 14px 0 10px;
  min-height: 3.25em;
  line-height: 1.625;
  font-size: .875rem;
  color: var(--rr-muted);
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.card-footer, .market-footer { margin-top: auto; min-height: 36px; gap: 10px; font-size: .8rem; }
.plugin-details { display: inline-flex; align-items: center; min-height: 36px; gap: 4px; color: var(--rr-accent-text); font-weight: 600; }
.plugin-version, .plugin-identifier, .plugin-description, .plugin-count { font-size: .75rem; color: var(--rr-muted); }
.plugin-version, .plugin-identifier { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.card-footer .v-switch, .market-footer > :last-child { flex: none; margin-inline-start: auto; }
.card-warning { color: var(--rr-warning-text); }
.plugin-row-state { gap: 14px; }
.plugin-name-line { gap: 12px; }
@media (hover: hover) {
  .plugin-segments button:hover { background: var(--rr-accent-surface); color: var(--rr-accent-text); }
  .plugin-list-row:hover { box-shadow: var(--rr-shadow-card); border-color: var(--rr-accent-border); }
}
@media (prefers-reduced-motion: no-preference) {
  .plugin-list-row, .plugin-segments button, .plugin-details .v-icon {
    transition: background-color var(--rr-duration-fast), border-color var(--rr-duration-fast), box-shadow var(--rr-duration-base),
      transform var(--rr-duration-base) var(--rr-ease-out);
  }
  .plugin-segments button:active { transform: scale(var(--rr-motion-scale)); }
  .plugin-details:hover .v-icon:last-child { transform: translateX(3px); }
}
@container (max-width: 960px) { .plugin-list { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; } }
@container (max-width: 620px) {
  .plugin-list { grid-template-columns: minmax(0, 1fr); }
  .plugin-list-row { padding: 14px 16px 10px; }
  .plugin-search { flex-basis: 100%; max-width: none; }
  .plugin-status-filter { flex: 1 1 180px; }
  .plugins-toolbar { gap: 10px; }
  .plugin-segments { flex: 1 1 100%; }
  .plugin-segments button { padding-inline: 8px; }
  .plugin-tabs :deep(.v-tab) { min-width: 0; padding-inline: 10px; }
  .card-heading .plugin-version { white-space: normal; overflow-wrap: anywhere; }
}
@container (max-width: 440px) {
  .plugin-segments--long { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.plugin-detail-header { display: flex; align-items: flex-start; gap: 20px; margin-block: 14px 40px; }
.plugin-detail-title { flex: 1; min-width: 0; }
.plugin-name-line { justify-content: flex-start; flex-wrap: wrap; margin-bottom: 10px; }
.plugin-detail-title .page-title { overflow-wrap: anywhere; }
.plugin-detail-title .page-subtitle { margin-top: 12px; }
.plugin-detail-section { margin-bottom: 36px; }
.plugin-detail-section h2 { margin-bottom: 20px; }
.plugin-facts > div { display: flex; justify-content: space-between; gap: 20px; border-bottom: 1px solid rgba(var(--v-theme-on-surface), .12); padding-block: 18px; }
.plugin-facts dt { color: rgba(var(--v-theme-on-surface), .65); flex-shrink: 0; }
.plugin-facts dd { margin: 0; text-align: end; overflow-wrap: anywhere; }
.plugin-capabilities { display: flex; flex-wrap: wrap; gap: 8px; }
.plugin-count { margin-left: 8px; }
.plugin-error { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
@media (max-width: 600px) {
  .plugin-import { flex-direction: column; align-items: stretch; }



  .plugin-detail-header { flex-wrap: wrap; gap: 12px; }
  .plugin-detail-title { flex-basis: calc(100% - 80px); }
}
.plugin-list.plugin-list--installed { grid-template-columns: minmax(0, 1fr); gap: 0; }
.plugin-list--installed .plugin-list-row {
  display: grid;
  grid-template-columns: minmax(245px, .95fr) minmax(0, 1.3fr) auto;
  gap: 20px;
  align-items: center;
  padding: 14px 8px;
  border: 0;
  border-bottom: 1px solid var(--rr-border);
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}
.plugin-list--installed .plugin-list-row:is(:hover, :focus-within) { background: var(--rr-subtle); }
.plugin-summary { min-width: 0; }
.plugin-summary .card-description { margin: 0; min-height: 0; line-height: 1.5; }
.plugin-notice { font-size: .8125rem; color: var(--rr-warning-text); margin: 4px 0 0; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.plugin-notice--error { color: var(--rr-error-text); }
.plugin-list--installed .card-footer { margin-top: 0; gap: 16px; }
@container (max-width: 800px) {
  .plugin-list--installed .plugin-list-row { grid-template-columns: minmax(0, 1fr) auto; gap: 6px 16px; }
  .plugin-list--installed .plugin-summary { grid-column: 1 / -1; grid-row: 2; }
}
@container (max-width: 510px) {
  .plugin-list--installed .plugin-list-row { grid-template-columns: minmax(0, 1fr); padding-inline: 2px; }
}
</style>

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
const visiblePlugins = computed(() => filterManagedPlugins(plugins.value, query.value || "", status.value));
const activeCount = computed(() => plugins.value.filter(plugin => plugin.status === "active").length);
const statusLabels: Record<string, string> = {
  initializing: "初始化中", preparing: "准备中", stopping: "正在停止", retiring: "正在停止", active: "运行中", inactive: "未运行", failed: "启动失败", waiting_dependency: "等待依赖", activating: "启动中", settings_error: "配置错误", retirement_unconfirmed: "停止未确认"
};
const statusOptions = computed(() => [{ title: t("全部状态"), value: "all" }, { title: t("未启用"), value: "disabled" }, ...Object.entries(statusLabels).map(([value, title]) => ({ title: t(title), value }))]);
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
async function refresh(): Promise<void> {
  if (loading.value) { refreshQueued = true; return; }
  controller = new AbortController();
  const signal = controller.signal;
  loading.value = true;
  error.value = "";
  const sequence = ++readSequence;
  const current = () => live && sequence === readSequence && !signal.aborted;
  try {
    await Promise.all([
      readPluginManagementCatalog(signal).then(catalog => {
        if (current()) acceptCatalog(catalog, true);
      }).catch(cause => {
        if (!current()) return;
        if (previewAccessDenied((cause as { status?: number })?.status)) {
          readSequence++;
          plugins.value = [];
          packages.value = [];
          removedInstances.value = [];
          loaded.value = false;
          hasPluginList.value = false;
          writePersistentPreview(pluginPreviewKey, undefined);
        }
        error.value = userFacingError(cause);
      }),
      readAvailablePluginPackages(signal).then(available => {
        if (current()) { packages.value = available; packageError.value = ""; }
      }).catch(cause => {
        if (current()) packageError.value = userFacingError(cause);
      })
    ]);
  } finally { loading.value = false; if (refreshQueued && live) { refreshQueued = false; void refresh(); } }
}
async function togglePlugin(plugin: ManagedPlugin, change: boolean | { version: string }): Promise<void> {
  if (!loaded.value || saving.value.has(plugin.instanceId) || !plugin.installed) return;
  saving.value = new Set([...saving.value, plugin.instanceId]);
  delete rowErrors.value[plugin.instanceId];
  // A profile has one revision. Queue this page's writes so independent rows can
  // remain usable without manufacturing conflicts between its own operations.
  saveQueue = saveQueue.then(async () => {
    if (!live) return;
    try {
      await updateManagedPlugin(plugin.instanceId, revision.value, change);
      const catalog = await readPluginManagementCatalog();
      if (!live) return;
      acceptCatalog(catalog);
      const instance = catalog.plugins.find(item => item.instanceId === plugin.instanceId);
      const matches = typeof change === "boolean" ? instance?.enabled === change : instance?.manifest.version === change.version;
      if (!matches) {
        rowErrors.value[plugin.instanceId] = t("插件状态未确认，请刷新后查看。");
      }
      void refreshWebPluginCatalog(true);
    } catch (cause) {
      if (live) {
        rowErrors.value[plugin.instanceId] = userFacingError(cause);
        // A failed response does not prove that the owner rejected the write.
        // Read its original state without replaying the mutation.
        try {
          const catalog = await readPluginManagementCatalog();
          if (live) acceptCatalog(catalog);
        } catch { /* Keep the original operation error and the last confirmed list. */ }
      }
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
  try { packages.value = await readAvailablePluginPackages(); } catch (cause) { packageError.value = userFacingError(cause); }
  void refreshWebPluginCatalog(true);
}
async function applyMarketPackage(pack: MarketPackage): Promise<void> {
  if (marketBusy.value.has(pack.pluginId)) return;
  const installed = plugins.value.find(item => item.installed && item.pluginId === pack.pluginId);
  if (installed && pack.release) return showUpdates(installed.instanceId);
  marketBusy.value = new Set([...marketBusy.value, pack.pluginId]);
  packageError.value = ""; packageNotice.value = "";
  try {
    if (pack.release) {
      const archive = await inspectPluginPackageUrl(pack.release.archive);
      const entry = archive.packages.find(item => item.id === pack.pluginId && item.version === pack.version && item.runnable);
      if (!entry || archive.archiveSha256 !== pack.release.sha256) throw new Error(t("发布包与市场索引不匹配"));
      packages.value = await importPluginPackageUrl(pack.release.archive, pack.release.sha256, entry.packagePath);
      if (!packages.value.some(item => item.pluginId === pack.pluginId && item.version === pack.version)) throw new Error(t("发布包与市场索引不匹配"));
    }
    const row = marketRows([pack], plugins.value)[0];
    if (row.action === "install") {
      const original = removedInstances.value.find(item => item.pluginId === pack.pluginId);
      await installPackage(pack, original?.instanceId);
    } else {
      for (const instance of row.outdated) {
        await togglePlugin(instance, { version: pack.version });
        if (rowErrors.value[instance.instanceId]) throw new Error(rowErrors.value[instance.instanceId]);
      }
    }
  } catch (cause) { packageError.value = userFacingError(cause); }
  finally { marketBusy.value = new Set([...marketBusy.value].filter(id => id !== pack.pluginId)); }
}
async function installPackage(plugin: AvailablePluginPackage, originalInstanceId?: string): Promise<void> {
  const key = originalInstanceId ?? packageKey(plugin);
  if (installing.value.has(key)) return;
  const instanceId = originalInstanceId ?? `plugin:${browserUuid()}`;
  installing.value = new Set([...installing.value, key]); packageError.value = ""; packageNotice.value = "";
  saveQueue = saveQueue.then(async () => {
    if (!live) return;
    try {
      const catalog = await installManagedPlugin(plugin, revision.value, instanceId);
      if (!live) return; acceptCatalog(catalog);
      packageNotice.value = t("插件已安装，初始化状态见列表。"); await refreshResources();
    } catch (cause) {
      if (live) {
        packageError.value = userFacingError(cause);
        try {
          const catalog = await readPluginManagementCatalog(); if (!live) return; acceptCatalog(catalog);
          if (catalog.plugins.some(item => item.instanceId === instanceId && item.installed)) packageNotice.value = t("已读取到该安装实例，请查看其运行状态。");
        } catch { /* Reread only, never replay an uncertain install. */ }
      }
    } finally { installing.value = new Set([...installing.value].filter(id => id !== key)); }
  });
  await saveQueue;
}
async function uninstallPlugin(plugin: ManagedPlugin): Promise<void> {
  if (!loaded.value) return;
  if (saving.value.has(plugin.instanceId) || !plugin.installed) return;
  saving.value = new Set([...saving.value, plugin.instanceId]); delete rowErrors.value[plugin.instanceId]; packageNotice.value = "";
  saveQueue = saveQueue.then(async () => {
    if (!live) return;
    try {
      const catalog = await uninstallManagedPlugin(plugin.instanceId, revision.value);
      if (!live) return; acceptCatalog(catalog);
      const remaining = plugins.value.find(item => item.instanceId === plugin.instanceId);
      if (remaining?.installed === false) packageNotice.value = t("配置已移除，正在停止原运行实例。");
      else if (remaining) rowErrors.value[plugin.instanceId] = t("卸载结果待确认，请刷新查看。");
      else { packageNotice.value = t("插件已卸载，设置和用户数据已保留。"); if (route.query.instance === plugin.instanceId) selectPlugin(); }
      await refreshResources();
    } catch (cause) {
      if (live) {
        rowErrors.value[plugin.instanceId] = userFacingError(cause);
        try {
          const catalog = await readPluginManagementCatalog(); if (!live) return; acceptCatalog(catalog);
          const remaining = catalog.plugins.find(item => item.instanceId === plugin.instanceId);
          if (!remaining) { packageNotice.value = t("插件已卸载，设置和用户数据已保留。"); if (route.query.instance === plugin.instanceId) selectPlugin(); }
          else if (!remaining.installed) packageNotice.value = t("配置已移除，正在停止原运行实例。");
        } catch { /* Keep the original result. */ }
      }
    } finally { saving.value = new Set([...saving.value].filter(id => id !== plugin.instanceId)); }
  });
  await saveQueue;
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
      <v-tabs v-else v-model="tab" class="plugin-tabs" height="38" hide-slider>
        <v-tab value="installed" prepend-icon="mdi-puzzle-outline">{{ locale === "ja" ? "導入済み" : t("已安装") }}</v-tab>
        <v-tab value="updates" prepend-icon="mdi-cloud-download-outline">{{ t("更新") }}<span v-if="updateSummary.count" class="update-count">{{ updateSummary.count }}</span></v-tab>
        <v-tab value="market" prepend-icon="mdi-storefront-outline">{{ locale === "ja" ? "ストア" : locale === "en" ? "Market" : t("插件市场") }}</v-tab>
      </v-tabs>
      <div v-if="tab !== 'updates'" class="plugin-filters">
        <template v-if="!selected">
          <v-text-field v-if="tab === 'installed'" v-model="query" :label="t('搜索插件')" prepend-inner-icon="mdi-magnify" variant="outlined" density="compact" hide-details clearable />
          <v-text-field v-else v-model="marketQuery" :label="t('搜索插件')" prepend-inner-icon="mdi-magnify" variant="outlined" density="compact" hide-details clearable />
          <v-autocomplete v-if="tab === 'installed'" v-model="status" :items="statusOptions" :label="t('运行状态')" variant="outlined" density="compact" hide-details class="plugin-status-filter" />
        </template>
        <v-btn variant="text" icon="mdi-refresh" density="comfortable" :aria-label="t('刷新')" :title="t('刷新')" @click="refresh(); if (tab === 'market') loadMarket()" />
      </div>
      <div v-else id="update-tools" />
    </header>

    <UpdateCenter v-if="tab === 'updates'" />
    <v-alert v-if="tab !== 'updates' && error" type="error" variant="tonal" class="mb-5" role="alert">{{ error }}</v-alert>
    <v-progress-linear v-if="tab !== 'updates' && loading && !hasPluginList" indeterminate color="primary" :aria-label="t('正在读取插件')" />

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
          <v-btn type="submit" variant="tonal" :loading="saving.has(selected.instanceId)" :disabled="!versionChoice || saving.has(selected.instanceId)">{{ t("切换版本") }}</v-btn>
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
      <div class="plugin-list-heading"><strong>{{ t("已安装") }} <b><RrAnimatedNumber :value="plugins.length" /></b></strong><RrStatusBadge :label="`${t('运行中')} ${activeCount}`" tone="running" pulse size="small" /></div>
      <ul class="plugin-list">
        <li v-for="plugin in visiblePlugins" :key="plugin.instanceId" class="plugin-list-row">
          <div class="card-heading">
            <button class="plugin-open" type="button" :aria-label="`${t('查看插件')} ${pluginDisplayName(plugin)}`" @click="selectPlugin(plugin)">
              <span class="plugin-icon"><v-icon :icon="plugin.manifest.icon || 'mdi-puzzle-outline'" size="22" /></span>
              <strong class="plugin-name">{{ t(pluginDisplayName(plugin)) }}</strong>
            </button>
            <v-switch :model-value="plugin.enabled" :aria-label="`${t('启用插件')} ${pluginDisplayName(plugin)}`" color="success" hide-details density="compact" :loading="saving.has(plugin.instanceId)" :disabled="!loaded || saving.has(plugin.instanceId) || !plugin.installed" @update:model-value="togglePlugin(plugin, $event === true)" />
          </div>
          <p class="card-description" :title="t(plugin.manifest.description || '')">{{ t(plugin.manifest.description || "") }}</p>
          <div class="card-footer">
            <RrStatusBadge :label="statusLabel(plugin)" :tone="statusTone(plugin)" :pulse="statusPulse(plugin)" size="small" />
            <button v-if="rowErrors[plugin.instanceId] || plugin.error || plugin.retiringActivations?.length" class="card-warning" type="button" :title="rowErrors[plugin.instanceId] || errorText(plugin.error) || t('旧运行实例正在停止')" @click="selectPlugin(plugin)">
              <v-icon icon="mdi-alert-circle-outline" size="15" />{{ t("查看详情") }}
            </button>
            <span class="plugin-version" :title="`${t('配置版本')} ${plugin.manifest.version} · ${t('运行版本')} ${plugin.runningVersion || '—'}`">v{{ plugin.manifest.version }}</span>
          </div>
        </li>
      </ul>
      <RrEmptyState v-if="!visiblePlugins.length" icon="mdi-puzzle-outline" :illustration="query || status !== 'all' ? 'search' : 'inbox'" :title="t(query || status !== 'all' ? '没有匹配的插件' : '没有可用的插件记录')" />
    </template>
    <v-alert v-if="packageNotice" type="success" variant="tonal" class="mt-4" role="status">{{ packageNotice }}</v-alert>
    <v-alert v-if="packageError" type="error" variant="tonal" class="mt-4" role="alert">{{ packageError }}</v-alert>
    <section v-if="!selected && loaded && tab === 'market'" :aria-label="t('插件市场')">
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
            <v-btn v-if="action" variant="tonal" color="primary" size="small" :disabled="marketBusy.has(pack.pluginId) || !!error" :loading="marketBusy.has(pack.pluginId)" @click="applyMarketPackage(pack)">{{ t(action === 'install' ? '安装' : '更新') }}</v-btn>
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
.plugins-toolbar { justify-content: space-between; flex-wrap: wrap; gap: 12px 24px; padding-block: 4px 16px; border-bottom: 1px solid var(--rr-border-soft); }
.plugin-tabs { flex: none; padding: 3px; height: auto; background: var(--rr-subtle); border-radius: 10px; }
.plugin-tabs :deep(.v-tab) { border-radius: 7px; font-weight: 600; }
.plugin-tabs :deep(.v-tab--selected) { color: var(--rr-accent-text); background: var(--rr-accent-surface); }
.update-count { margin-inline-start: 6px; padding-inline: 6px; border-radius: 10px; background: var(--rr-accent-surface); color: var(--rr-accent-text); font-size: .75rem; }
@container (max-width: 490px) {
  .plugin-tabs { width: 100%; min-width: 0; }
  .plugin-tabs :deep(.v-tab) { flex: 1; min-width: 0; padding-inline: 6px; }
  .plugin-tabs :deep(.v-btn__prepend) { display: none; }
}
.plugin-filters { flex: 1 1 330px; max-width: 520px; min-width: 0; gap: 10px; }
.plugin-filters > :last-child { margin-left: auto; }
.plugin-status-filter { flex: 0 1 150px; }
.plugin-list-heading { gap: 14px; margin: 18px 0 12px; font-size: .84rem; color: var(--rr-muted-soft); }
.plugin-list-heading strong { color: var(--rr-heading); font-weight: 600; }
.plugin-list-heading b { margin-left: 4px; font-variant-numeric: tabular-nums; }
.plugin-list { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; padding: 0; list-style: none; }
.plugin-list-row { min-width: 0; display: flex; flex-direction: column; padding: 15px 17px 10px; border: 1px solid var(--rr-border-soft); border-radius: 12px; background: var(--rr-surface); }
.plugin-list-row:focus-within { border-color: var(--rr-accent-border); }
.card-heading, .market-heading { gap: 10px; min-height: 36px; }
.plugin-open { flex: 1; min-width: 0; text-align: start; gap: 11px; border-radius: 7px; }
.plugin-open:hover .plugin-name { color: var(--rr-accent-text); }
.plugin-open:focus-visible, .card-warning:focus-visible { outline: 2px solid var(--rr-accent); outline-offset: 3px; }
.plugin-icon { display: inline-grid; place-items: center; flex: 0 0 36px; height: 36px; border-radius: 9px; color: var(--rr-accent-text); background: var(--rr-accent-surface); }
.plugin-icon-large { flex-basis: 56px; height: 56px; border-radius: 14px; }
.plugin-name { color: var(--rr-heading); font-size: 1rem; font-weight: 650; line-height: 1.35; overflow-wrap: anywhere; }
.plugin-row-copy { display: grid; gap: 2px; min-width: 0; }
.card-heading .v-switch { flex: none; margin-left: auto; }
.card-description { margin: 9px 0 12px; line-height: 1.5; font-size: .875rem; color: var(--rr-muted); display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
.card-footer, .market-footer { margin-top: auto; min-height: 29px; gap: 10px; padding-top: 7px; border-top: 1px solid var(--rr-border-faint); font-size: .75rem; }
.plugin-version, .plugin-identifier, .plugin-description, .plugin-count { font-size: .75rem; color: var(--rr-muted-faint); }
.plugin-version, .plugin-identifier { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.card-footer .plugin-version, .market-footer > :last-child { margin-left: auto; }
.card-warning { flex: none; }
.card-warning { display: inline-flex; align-items: center; gap: 4px; color: var(--rr-warning-text); }
.plugin-row-state { gap: 14px; }
.plugin-name-line { gap: 12px; }
@container (max-width: 860px) { .plugin-list { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@container (max-width: 620px) {
  .plugin-list { grid-template-columns: minmax(0, 1fr); }
  .plugin-filters { flex-basis: 100%; max-width: none; }
  .plugin-status-filter { flex-basis: 115px; }
  .plugins-toolbar { gap: 10px; }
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
</style>

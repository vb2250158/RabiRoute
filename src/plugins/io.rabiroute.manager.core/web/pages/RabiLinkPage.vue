<script setup lang="ts">
import { computed, defineAsyncComponent, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { managerAccessToken, managerEventSource } from "../../../../../ribiwebgui/src/managerApi";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { rabiLinkManagementUrl, rabiLinkTab, rabiLinkTabs } from "../../../../../ribiwebgui/src/rabiLinkPresentation";
import { createRabiLinkRefreshFence } from "../../../../../ribiwebgui/src/rabiLinkRefreshFence";
import { previewAccessDenied } from "../../../../../ribiwebgui/src/readPreviewCache";
import {
  readRabiLinkHome,
  saveRabiLinkDeviceLabels,
  rabiLinkCapabilities,
  rabiLinkDeviceDisplayName,
  rabiLinkDeviceKind,
  rabiLinkDeviceVersionLabel,
  type RabiLinkHomeData
} from "../../../../../ribiwebgui/src/rabiLinkHomeClient";
import { createRabiLinkHomeLoader, rabiLinkPreviewScope, transientDirectoryError, type RabiLinkHomeState } from "../../../../../ribiwebgui/src/rabiLinkHomeState";
import ComputerControlPage from "../computer/ComputerControlPage.vue";
import { ComputerControlClient, ComputerControlRequestError } from "../computer/computerControlClient";
import type { RegisteredComputerHost } from "../computer/computerControlPresentation";
import DeviceInstructionCatalog from "../computer/DeviceInstructionCatalog.vue";
import { phoneDeepLink } from "../computer/phoneDevice";
import LanAgentsPage from "../../../../../ribiwebgui/src/pages/LanAgentsPage.vue";
import RabiLinkSettings from "../components/RabiLinkSettings.vue";
const DeviceControlHistory = defineAsyncComponent(() => import("../computer/DeviceControlHistory.vue"));
const route = useRoute();
const router = useRouter();
const store = useGatewayStore();
const { t, locale } = useI18n();
const nodes = ref<{ openEnrollment: () => void }>();
async function enroll() {
  // Start at this Manager. A previously opened phone or peer must not select a different host.
  await router.push({ path: "/device-link", query: { tab: "agents" } });
  await nextTick();
  if (tab.value === "agents") nodes.value?.openEnrollment();
}
const tab = computed(() => rabiLinkTab(route.query.tab));
watch(() => [route.path, route.query.tab], ([path, value]) => {
  if (path === "/rabilink" || (path === "/device-link" && value === "home")) {
    void router.replace({ path: "/device-link", query: { ...route.query, tab: tab.value }, hash: route.hash });
  }
}, { immediate: true });
const showConnectionActions = computed(() => tab.value === "agents" || tab.value === "config");
const ready = ref(false);
const computerActive = computed(() => tab.value === "computer");
const computerVisited = ref(computerActive.value);
watch(computerActive, value => { if (value) computerVisited.value = true; });
const settingsVisited = ref(showConnectionActions.value);
watch(showConnectionActions, value => { if (value) settingsVisited.value = true; });
const saving = ref(false);
const refreshing = ref(false);
const error = ref("");
const refreshFence = createRabiLinkRefreshFence();
const runtime = computed(() => store.meta.rabiLinkRelayRuntime);
const connected = computed(() => runtime.value?.state === "online");
const managementUrl = computed(() => rabiLinkManagementUrl(store.meta.rabiLinkRelay?.url));
const home = ref<RabiLinkHomeState<RabiLinkHomeData>>({ phase: "idle" });
let previewDenied = false;
const homeLoader = createRabiLinkHomeLoader(readRabiLinkHome, value => {
  home.value = value;
  if (value.phase === "ready") {
    // Even an empty authoritative list supersedes a cached preview that is still in flight.
    previewDenied = false;
    clearPreview();
  }
}, reason => {
  labelDevice.value = undefined;
  if (!transientDirectoryError(reason)) {
    previewDenied = true;
    clearPreview();
  }
  return t("暂时无法读取已连接设备，请检查服务器连接后重试。");
});
// Previous names are informational only. Never pass stale rows to a control or an editor.
const homeNotice = computed(() => {
  const value = home.value;
  if (value.phase !== "error") return "";
  const earlier = value.previous?.devices.map(device => device.labels?.alias || rabiLinkDeviceDisplayName(device));
  return earlier?.length ? [value.error, t("上次读取的设备"), earlier.join(locale.value === "en" ? ", " : "、")].join(" ") : value.error;
});
const devices = computed(() => home.value.phase === "ready" ? home.value.data.devices.map(device => {
  const kind = rabiLinkDeviceKind(device);
  return {
    ...device,
    kind,
    displayName: device.labels?.alias || rabiLinkDeviceDisplayName(device),
    versionLabel: rabiLinkDeviceVersionLabel(device, t),
    services: rabiLinkCapabilities(device.capabilities, kind)
  };
}) : []);
const devicesById = computed(() => new Map(devices.value.map(device => [device.id, device])));
const glasses = computed(() => devices.value.filter(device => device.kind === "glasses"));
type DirectoryDevice = typeof devices.value[number];
const labelDevice = ref<DirectoryDevice>();
const phones = computed(() => devices.value.filter(device => device.kind === "phone"));
const profile = inject<{ accountId?: string | null } | null>("rr-chat-profile", null);
const previewSources = [
  () => profile?.accountId, () => store.meta.rabiGuid,
  () => store.meta.rabiLinkRelay?.url, () => store.meta.rabiLinkRelay?.deviceId,
  () => store.meta.applicationGenerationId, () => store.meta.managerInstanceId
];
const computerRevision = ref(0);
const previewManagerId = ref(rabiLinkPreviewScope(store, previewSources.map(read => read())));
const previewHosts = ref<RegisteredComputerHost[]>([]);
const hosts = computed(() => home.value.phase === "ready"
  ? devices.value.filter(device => device.kind === "desktop") : previewHosts.value);
// The Manager file is checked against the effective account (or legacy credential)
// before and after reading. /meta cannot establish that scope for a browser copy.
const previewLoader = createRabiLinkHomeLoader<RegisteredComputerHost[]>(
  signal => new ComputerControlClient(undefined, managerAccessToken()).readRegisteredHostPreview(signal),
  state => { if (state.phase === "ready") previewHosts.value = state.data; },
  reason => {
    if (reason instanceof ComputerControlRequestError && previewAccessDenied(reason.status)) previewHosts.value = [];
    return "";
  }
);
function clearPreview() {
  previewLoader.invalidate();
  previewHosts.value = [];
}
function refreshPreview() {
  if (!disposed && !saving.value && !previewDenied && computerActive.value && home.value.phase !== "ready" &&
      !(home.value.phase === "error" && home.value.previous)) void previewLoader.refresh("ensure");
}
function retireDeviceOwner() {
  ++computerRevision.value;
  if (!computerActive.value) computerVisited.value = false;
  previewDenied = false;
  previewManagerId.value = rabiLinkPreviewScope(store, previewSources.map(read => read()), true);
  labelDevice.value = undefined;
  alias.value = tags.value = labelError.value = "";
  savingLabels.value = false;
  homeLoader.invalidate();
  clearPreview();
}
const selectedPhoneId = computed(() => phoneDeepLink(route.query));
const alias = ref("");
const tags = ref("");
const labelError = ref("");
const savingLabels = ref(false);
function showDetails(id: string) {
  const device = devicesById.value.get(id);
  if (!device) return;
  labelDevice.value = device;
  alias.value = device.labels?.alias ?? "";
  tags.value = device.labels?.tags.join("、") ?? "";
  labelError.value = "";
}
async function saveLabels() {
  const device = labelDevice.value;
  if (!device?.labelRevision || savingLabels.value) return;
  const values = tags.value.split(/[,，、\n]+/u).map(tag => tag.trim()).filter(Boolean);
  if (values.length > 20 || values.some(tag => tag.length > 32)) {
    labelError.value = "最多填写 20 个标签，每个标签最多 32 个字符。";
    return;
  }
  const owner = computerRevision.value;
  savingLabels.value = true;
  labelError.value = "";
  try {
    await saveRabiLinkDeviceLabels(device, { alias: alias.value, tags: values });
    if (disposed || owner !== computerRevision.value || labelDevice.value !== device) return;
    labelDevice.value = undefined;
    refreshHome("replace");
  } catch (reason) {
    if (!disposed && owner === computerRevision.value && labelDevice.value === device) {
      labelError.value = reason instanceof Error ? reason.message : "无法保存别名和标签。";
    }
  } finally {
    if (!disposed && owner === computerRevision.value) savingLabels.value = false;
  }
}
let managerEvents: EventSource | undefined;
let disposed = false;
function refreshHome(mode: "ensure" | "changed" | "replace" = "ensure") {
  if (!disposed && ready.value && connected.value && !saving.value && computerActive.value) void homeLoader.refresh(mode);
}
function onSaving(value: boolean) {
  saving.value = value;
  refreshFence.setSaving(value);
  refreshing.value = false;
  homeLoader.invalidate();
  if (value) clearPreview();
  if (!value) void refresh(true);
  if (!value) refreshPreview();
}
watch(computerActive, active => {
  if (active) { refreshPreview(); refreshHome(); }
  else { previewLoader.pause(); homeLoader.pause(); }
}, { flush: "sync" });

watch(previewSources, (next, previous) => {
  // Initial identity hydration need not discard a live local directory.
  if (previous.some((id, index) => id !== next[index] &&
      ((id !== undefined && id !== "") || home.value.phase !== "idle" || previewHosts.value.length))) {
    retireDeviceOwner();
    refreshPreview();
    refreshHome();
  } else {
    previewManagerId.value = rabiLinkPreviewScope(store, next);
  }
}, { flush: "sync" });
watch(connected, () => {
  labelDevice.value = undefined;
  homeLoader.invalidate();
  refreshHome();
}, { flush: "sync" });
async function refresh(fresh = false) {
  const revision = refreshFence.begin();
  if (revision === undefined || disposed) return;
  refreshing.value = true;
  error.value = "";
  try {
    // The shell and this page must agree on the Manager that owns the snapshot.
    const identity = await store.loadMeta(fresh);
    if (disposed || !refreshFence.accepts(revision)) return;
    if (!identity) throw new Error("读取状态失败");
    ready.value = true;
    refreshHome();
  } catch {
    if (!disposed && refreshFence.accepts(revision)) {
      error.value = "无法读取连接状态，请刷新重试。";
      ready.value = false;
      homeLoader.invalidate();
    }
  } finally {
    if (!disposed && refreshFence.accepts(revision)) refreshing.value = false;
  }
}
// A new shell snapshot also recovers a page whose first metadata read failed.
watch(() => store.meta, snapshot => {
  if (disposed || saving.value || refreshing.value || ready.value || !error.value
      || !snapshot.applicationGenerationId || !snapshot.managerInstanceId) return;
  error.value = "";
  ready.value = true;
  refreshHome();
});
onMounted(() => {
  managerEvents = managerEventSource("/api/events");
  managerEvents.addEventListener("rabilink_account_changed", () => {
    if (disposed) return;
    retireDeviceOwner();
    ready.value = false;
    void refresh(true);
    refreshPreview();
  });
  managerEvents.addEventListener("rabilink_devices_changed", () => refreshHome("changed"));
  managerEvents.addEventListener("rabilink_status", raw => {
    if (disposed || saving.value) return;
    try {
      const status = JSON.parse((raw as MessageEvent).data);
      if (!status || !["disabled", "incomplete", "connecting", "online", "error"].includes(status.state)) return;
      if (status.state === runtime.value?.state) {
        store.meta.rabiLinkRelayRuntime = status;
        return;
      }
      // A status event is newer than any in-flight meta snapshot.
      refreshFence.setSaving(false);
      const refreshMeta = refreshing.value || !ready.value;
      refreshing.value = false;
      store.meta.rabiLinkRelayRuntime = status;
      if (refreshMeta) void refresh();
    } catch { /* An invalid event is not a new authoritative snapshot. */ }
  });
  refreshPreview();
  void refresh();
});
onBeforeUnmount(() => { disposed = true; managerEvents?.close(); homeLoader.dispose(); previewLoader.dispose(); });
</script>

<template>
  <div class="page-shell rabilink-page">
    <div class="rabilink-tab-bar" :class="{ 'is-computer': computerActive }">
      <v-tabs :model-value="tab" color="accent" height="42" :show-arrows="computerActive && locale === 'zh-CN' ? 'never' : true" class="rabilink-tabs" :aria-label="t('设备互联')"
        @update:model-value="value => router.replace({ query: { ...route.query, tab: String(value) } })">
        <v-tab v-for="item in rabiLinkTabs" :key="item.id" :value="item.id">{{ t(item.label) }}</v-tab>
      </v-tabs>
      <div v-if="showConnectionActions || (computerActive && managementUrl)" class="rabilink-toolbar-actions">
        <v-btn v-if="showConnectionActions" size="small" prepend-icon="mdi-refresh" variant="text" :aria-label="t('刷新')" :title="t('刷新')"
          :disabled="saving" :loading="refreshing" @click="refresh()">
          <span class="rabilink-action-label">{{ t('刷新') }}</span>
        </v-btn>
        <v-btn v-if="managementUrl" size="small" :href="managementUrl" target="_blank" rel="noopener noreferrer"
          variant="outlined" prepend-icon="mdi-open-in-new" :aria-label="t('服务器管理')" :title="t('服务器管理')">
          <span class="rabilink-action-label">{{ t('服务器管理') }}</span>
        </v-btn>
      </div>
    </div>
    <v-alert v-if="error" type="error" variant="tonal" class="mb-4">{{ error }}</v-alert>
    <v-dialog :model-value="Boolean(labelDevice)" :persistent="savingLabels" max-width="440"
      @update:model-value="value => { if (!value) labelDevice = undefined }">
      <v-card v-if="labelDevice">
        <v-form @submit.prevent="saveLabels">
          <v-card-title data-no-i18n>{{ labelDevice.displayName }}</v-card-title>
          <v-card-subtitle v-if="labelDevice.labels?.alias" data-no-i18n>{{ rabiLinkDeviceDisplayName(labelDevice) }}</v-card-subtitle>
          <v-card-text>
            <div class="d-flex flex-wrap ga-2">
              <span v-if="labelDevice.versionLabel" data-no-i18n>{{ labelDevice.versionLabel }}</span>
              <v-chip v-for="service in labelDevice.services.known" :key="service" size="small" variant="outlined">{{ t(service) }}</v-chip>
            </div>
            <dl class="rabilink-device-details mb-4">
              <dt>{{ t('设备标识') }}</dt><dd data-no-i18n>{{ labelDevice.id }}</dd>
              <dt>GUID</dt><dd data-no-i18n>{{ labelDevice.guid || '—' }}</dd>
              <template v-if="labelDevice.services.advanced.length">
                <dt>{{ t('其他能力标识') }}</dt><dd data-no-i18n>{{ labelDevice.services.advanced.join('、') }}</dd>
              </template>
            </dl>
            <v-text-field v-if="labelDevice.labelRevision" v-model="alias" :label="t('别名')" :maxlength="80" :disabled="savingLabels" />
            <v-text-field v-if="labelDevice.labelRevision" v-model="tags" :label="t('标签')" :hint="t('用逗号或顿号分隔标签')" persistent-hint :disabled="savingLabels" />
            <v-alert v-if="labelError" type="error" variant="tonal" class="mt-3">{{ labelError }}</v-alert>
          </v-card-text>
          <v-card-actions>
            <v-spacer />
            <v-btn :disabled="savingLabels" @click="labelDevice = undefined">{{ t(labelDevice.labelRevision ? '取消' : '关闭') }}</v-btn>
            <v-btn v-if="labelDevice.labelRevision" type="submit" color="primary" :loading="savingLabels">{{ t('保存') }}</v-btn>
          </v-card-actions>
        </v-form>
      </v-card>
    </v-dialog>
    <LanAgentsPage v-if="tab === 'agents'" ref="nodes" />
    <ComputerControlPage v-if="computerVisited" v-show="computerActive" :key="computerRevision" class="rr-panel-enter" :active="computerActive"
      @enroll="enroll" :host-guid="store.meta.rabiGuid" :account-device-id="store.meta.rabiLinkRelay?.deviceId"
      :preview-manager-id="ready && store.meta.managerInstanceId ? previewManagerId : undefined"
      :hosts="hosts" :phones="phones" :glasses="glasses" :phones-loading="home.phase === 'loading' || (!ready && !error)"
      :phones-error="homeNotice" :phone-id="selectedPhoneId" @refresh="ready ? refreshHome() : !refreshing && refresh()">
      <template #management>
        <v-btn v-if="managementUrl" class="device-mobile-manager" size="small" icon="mdi-open-in-new"
          :href="managementUrl" target="_blank" rel="noopener noreferrer" variant="text"
          :aria-label="t('服务器管理')" :title="t('服务器管理')" />
      </template>
      <template #deviceInfo="{ id }">
        <v-btn v-if="devicesById.has(id)" icon="mdi-information-outline" size="x-small" variant="text"
          :title="t('设备信息')" :aria-label="t('设备信息') + ' · ' + devicesById.get(id)?.displayName"
          @click="showDetails(id)" />
      </template>
    </ComputerControlPage>
    <DeviceControlHistory v-if="tab === 'history'" :version="0" />
    <DeviceInstructionCatalog v-if="tab === 'instructions'" />
    <RabiLinkSettings v-if="settingsVisited" v-show="tab === 'config'" class="rr-panel-enter" :ready="ready" :active="tab === 'config'" @saving="onSaving" />
  </div>
</template>

<style scoped>
:deep(.device-history-filter .v-field__input) { flex-wrap: nowrap; }
:deep(.device-history-filter .v-autocomplete__selection) { min-width: 0; }
.rabilink-page { min-width: 0; row-gap: 16px; }
.rabilink-tab-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  border-bottom: 1px solid var(--rr-border);
  container: connection-tabs / inline-size;
  margin-bottom: 8px;
}
.rabilink-tabs :deep(.v-tab.v-btn) { padding-inline: 14px; min-width: auto; font-size: .89rem; }
.rabilink-tabs :deep(.v-tab.v-btn:first-child) { padding-inline-start: 0; }
.rabilink-tabs :deep(.v-tab.v-tab--selected) { color: var(--rr-accent-strong); font-weight: 700; }
.rabilink-tabs :deep(.v-tab__slider) { background-color: var(--rr-accent-strong); }
.rabilink-toolbar-actions :deep(.v-btn) { border-color: var(--rr-border); }
.rabilink-tabs { flex: 1; min-width: 0; }
.rabilink-toolbar-actions { display: flex; align-items: center; gap: 8px; flex: none; }
.rabilink-device-details { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; margin-top: 8px; }
.rabilink-device-details dd { margin: 0; overflow-wrap: anywhere; }
.device-mobile-manager.v-btn { display: none; }
@media (max-width: 760px) {
  .device-mobile-manager.v-btn { display: inline-grid; }
  .rabilink-tab-bar.is-computer .rabilink-toolbar-actions { display: none; }
  .rabilink-tab-bar, .rabilink-toolbar-actions { gap: 4px; }
  .rabilink-tab-bar { margin-bottom: 0; }
  .rabilink-tabs :deep(.v-tab.v-btn) { padding-inline: 10px; }
  .rabilink-action-label { display: none; }
  .rabilink-toolbar-actions :deep(.v-btn) { min-width: 36px; width: 36px; padding: 6px; }
  .rabilink-toolbar-actions :deep(.v-btn__prepend) { margin-inline: 0; }
}
@container connection-tabs (max-width: 445px) {
  .rabilink-tabs :deep(.v-tab.v-btn) { padding-inline: 5px; font-size: .81rem; }
  .rabilink-tabs :deep(.v-tab.v-btn:last-child) { padding-inline-end: 0; }
  .rabilink-tabs :deep(:is(.v-slide-group__prev, .v-slide-group__next)) { min-width: 26px; flex-basis: 26px; }
}
@container connection-tabs (max-width: 339px) {
  .rabilink-tabs :deep(.v-tab.v-btn) { padding-inline: 3px; font-size: .76rem; }
}
@media (max-width: 600px) { .rabilink-device-details { grid-template-columns: 1fr; } }
</style>

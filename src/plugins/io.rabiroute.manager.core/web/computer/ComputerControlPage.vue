<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { useRoute } from "vue-router";
import { createComputerControlEvents } from "./computerControlEvents";
import { managerAccessToken, managerEventSource } from "../../../../../ribiwebgui/src/managerApi";
import { ComputerControlClient } from "./computerControlClient";
import { createComputerControlState } from "./computerControlState";
import { computerDeepLink, filterComputers, orderDeviceCards, withRegisteredComputerHosts, type ComputerTarget, type RegisteredComputerHost } from "./computerControlPresentation";
import { deviceSystemName } from "./deviceSystem";
import { pageRefreshEvent } from "../../../../../ribiwebgui/src/pageRefreshEvent";
import { deviceViewKey, parseDeviceView, updateDevicePin, pinDevicesFirst, deviceMatches } from "./deviceWorkspace";
import DeviceControlCard from "./DeviceControlCard.vue";
import RemoteControlSettings from "./RemoteControlSettings.vue";
import ComputerControlRow from "./ComputerControlRow.vue";
import RabiPhoneControlRow from "./RabiPhoneControlRow.vue";
import AndroidDisplayRow from "./AndroidDisplayRow.vue";
import { readAndroidDisplayDirectory, type AndroidDisplayDirectoryEntry } from "../../../../../ribiwebgui/src/rabiLinkHomeClient";
import { groupPhoneAdbBridges, type PhoneDevice } from "./phoneDevice";

const { t } = useI18n();
const props = defineProps<{ active?: boolean; hosts?: RegisteredComputerHost[]; phones?: PhoneDevice[]; glasses?: PhoneDevice[]; phonesLoading?: boolean; phonesError?: string; phoneId?: string; previewManagerId?: string; hostGuid?: string; accountDeviceId?: string }>();
const emit = defineEmits<{ refresh: []; enroll: [] }>();
const events = createComputerControlEvents(managerEventSource);
const route = useRoute(); const client = new ComputerControlClient(undefined, managerAccessToken());
const controller = createComputerControlState(reactive); const state = controller.state;
const query = ref(""); const kind = ref("all"); const status = ref("all");
const section = ref<HTMLElement>();
const previewRevision = ref(0);
const settingsKey = ref<string>();
const androidDisplays = ref<AndroidDisplayDirectoryEntry[]>([]);
let displayRead: AbortController | undefined;
const displayDenied = ref(false);
const displayLoading = ref(false);
const queriedHosts = reactive(new Map<string, ComputerTarget>());
const hostRequests = new Map<string, AbortController>();
const directoryRows = computed(() => state.accessDenied ? [] : withRegisteredComputerHosts(state.rows, props.hosts ?? [], queriedHosts));
watch(() => state.accessDenied, denied => {
  if (!denied) return;
  clearHostRequests();
  if (settingsKey.value?.startsWith("computer:")) settingsKey.value = undefined;
}, { flush: "sync" });
const rows = computed(() => filterComputers(directoryRows.value, query.value, "all", status.value));
const showComputers = computed(() => kind.value === "all" || kind.value === "computer");
const showPhones = computed(() => kind.value === "all" || kind.value === "phone");
const visibleIds = computed(() => new Set(showComputers.value ? rows.value.map(row => row.id) : []));
const adbGroups = computed(() => groupPhoneAdbBridges(props.phones ?? [], androidDisplays.value));
function phoneStatus(phone: PhoneDevice): "online" | "offline" {
  return phone.online || adbGroups.value.byPhone.get(phone.id)?.some(bridge => bridge.online) ? "online" : "offline";
}
const phones = computed(() => (props.phones ?? []).filter(phone => {
  if (!showPhones.value) return false;
  if (status.value !== "all" && status.value !== phoneStatus(phone)) return false;
  const bridges = adbGroups.value.byPhone.get(phone.id) ?? [];
  const system = deviceSystemName({ deviceKind: "phone", platform: phone.platform, deviceModel: phone.deviceModel, name: phone.displayName, id: phone.id });
  return deviceMatches(query.value, [phone.displayName, phone.name, phone.id, phone.guid, system, phone.deviceModel,
    phone.platform, ...(phone.labels?.tags ?? []), ...bridges.map(bridge => bridge.name)]);
}));
const visibleDisplays = computed(() => adbGroups.value.standalone.filter(entry => showPhones.value &&
  (status.value === "all" || status.value === (entry.online ? "online" : "offline")) &&
  deviceMatches(query.value, [entry.name, "Android", "ADB"])));
const visibleGlasses = computed(() => {
  if (kind.value !== "all" && kind.value !== "glasses") return [];
  return (props.glasses ?? []).filter(device =>
    (status.value === "all" || status.value === (device.online ? "online" : "offline")) &&
    deviceMatches(query.value, [device.displayName, device.name, device.id, device.guid, device.deviceModel, device.platform, ...(device.labels?.tags ?? [])]));
});
const deviceRows = computed(() => {
  const localHost = props.hosts?.find(host => host.isLocal);
  return pinDevicesFirst(orderDeviceCards([
    ...directoryRows.value.map(target => ({ kind: "computer" as const, key: `computer:${target.id}`, target, deviceId: target.kind === "host" ? (target.local ? localHost?.id : target.ownerDeviceId) : undefined, name: target.name, status: target.status,
      lastSeenAt: target.lastSeenAt ?? (target.local ? localHost?.lastSeenAt : undefined) })),
    ...phones.value.map(phone => ({ kind: "phone" as const, key: `phone:${phone.id}`, phone, name: phone.displayName,
      status: phoneStatus(phone), lastSeenAt: phone.lastSeenAt })),
    ...visibleGlasses.value.map(device => ({ kind: "glasses" as const, key: `glasses:${device.id}`, device, name: device.displayName,
      status: device.online ? "online" as const : "offline" as const, lastSeenAt: device.lastSeenAt })),
    ...visibleDisplays.value.map(entry => ({
      kind: "display" as const, key: `display:${JSON.stringify([entry.target.ownerDeviceId, entry.target.bridgeId, entry.target.surfaceId])}`,
      entry, name: entry.name, status: entry.online ? "online" as const : "offline" as const
    }))
  ]), deviceView.value.pins);
});
const totalDevices = computed(() => directoryRows.value.length + (props.phones ?? []).length + (props.glasses?.length ?? 0) + adbGroups.value.standalone.length);
const filteredCount = computed(() => visibleIds.value.size + phones.value.length + visibleDisplays.value.length + visibleGlasses.value.length);
const filtering = computed(() => !!query.value.trim() || kind.value !== "all" || status.value !== "all");
const hasTarget = ref(false);
const viewStoreKey = computed(() => deviceViewKey(props.hostGuid, props.accountDeviceId));
const deviceView = ref(parseDeviceView(null));
const listMode = computed(() => deviceView.value.list);
const pinnedKeys = computed(() => new Set(deviceView.value.pins));
const isPinned = (key: string) => pinnedKeys.value.has(key);
function setView(list: boolean, pins = deviceView.value.pins) {
  deviceView.value = { list, pins };
  try {
    if (viewStoreKey.value) localStorage.setItem(viewStoreKey.value, JSON.stringify(deviceView.value));
  } catch { /* Private windows can still change the layout for this visit. */ }
}
function togglePin(key: string) { setView(listMode.value, updateDevicePin(deviceView.value.pins, key)); }
function readView(key: string | undefined) {
  let raw: string | null = null;
  try { if (key) raw = localStorage.getItem(key); } catch { /* Storage unavailable. */ }
  deviceView.value = parseDeviceView(raw);
}
function syncView(event: StorageEvent) {
  if (event.key === viewStoreKey.value || event.key === null) readView(viewStoreKey.value);
}
watch(viewStoreKey, readView, { immediate: true });
const toggleLabel = computed(() => t(listMode.value ? "切换到卡片视图" : "切换到列表视图"));
const kindItems = computed(() => [
  { title: t('电脑'), value: 'computer' }, { title: t('手机'), value: 'phone' },
  ...(props.glasses?.length || kind.value === "glasses" ? [{ title: t('眼镜'), value: 'glasses' }] : [])
]);
const statusItems = computed(() => [
  { title: t('在线'), value: 'online' }, { title: t('离线'), value: 'offline' },
  ...(directoryRows.value.some(row => row.status === "unknown") || status.value === "unknown"
    ? [{ title: t('状态未知'), value: 'unknown' }] : [])
]);
const deviceLinkKey = computed(() => {
  if (props.phoneId) return JSON.stringify(["phone", props.phoneId]);
  const { deviceId, instanceId, view } = route.query;
  const owner = typeof deviceId === "string" ? deviceId : undefined;
  if (typeof instanceId === "string") return JSON.stringify(["computer", owner || "", instanceId, view === "remote"]);
  if (owner !== undefined) return JSON.stringify(["host", owner]);
});
const linkedDeviceId = computed(() => props.phoneId
  ? props.phones?.find(phone => phone.id === props.phoneId)?.id
  : computerDeepLink(route.query, directoryRows.value));
let openedDeviceLink: string | undefined;
function clearFilters() { query.value = ""; kind.value = "all"; status.value = "all"; }
async function refreshDisplays() {
  displayRead?.abort();
  const current = new AbortController();
  displayRead = current;
  displayLoading.value = true;
  try {
    const signal = AbortSignal.any([current.signal, AbortSignal.timeout(35_000)]);
    const rows = await readAndroidDisplayDirectory(signal, managerAccessToken());
    if (signal.aborted) return;
    androidDisplays.value = rows;
    displayDenied.value = false;
  } catch (reason) {
    if (current.signal.aborted) return;
    const status = (reason as { status?: number } | undefined)?.status;
    if (status === 401 || status === 403) {
      androidDisplays.value = [];
      displayDenied.value = true;
    }
  } finally {
    if (displayRead === current) {
      displayRead = undefined;
      displayLoading.value = false;
    }
  }
}
watch([deviceLinkKey, linkedDeviceId, () => props.active], async ([key, id, active], [previousKey]) => {
  if (key !== previousKey) openedDeviceLink = undefined;
  if (!key || !id || active === false || openedDeviceLink === key) return;
  // Directory updates can replace rows without changing the user's navigation target.
  openedDeviceLink = key;
  const isPhone = !!props.phoneId;
  if (isPhone ? !phones.value.some(phone => phone.id === id) : !visibleIds.value.has(id)) clearFilters();
  const rowKey = `${isPhone ? 'phone' : 'computer'}:${id}`;
  const target = isPhone ? undefined : directoryRows.value.find(row => row.id === id);
  const remote = !isPhone && route.query.view === "remote";
  if (remote) settingsKey.value = undefined;
  else setSettings(rowKey, true, target);
  await nextTick();
  if (props.active === false || deviceLinkKey.value !== key || (!remote && settingsKey.value !== rowKey)) return;
  const attribute = isPhone ? "data-phone-id" : "data-computer-id";
  const element = section.value?.querySelector(`[${attribute}="${CSS.escape(id)}"]`);
  element?.scrollIntoView({ block: "nearest" });
  if (remote) element?.querySelector<HTMLElement>("button[data-remote-control]:enabled")?.focus({ preventScroll: true });
}, { immediate: true });
watch(() => props.active, active => { if (active === false) settingsKey.value = undefined; });
function refreshComputers() {
  clearHostRequests();
  return controller.refresh(signal => client.list(signal), signal => client.list(signal, "local"));
}
async function refresh() {
  emit("refresh");
  await Promise.all([refreshComputers(), refreshDisplays()]);
}
function clearHostRequests() {
  for (const request of hostRequests.values()) request.abort();
  hostRequests.clear();
  queriedHosts.clear();
}
async function readUnresolvedHost(target: ComputerTarget) {
  const owner = target.ownerDeviceId;
  if (state.accessDenied || !owner || target.instanceId || target.status === "offline" || hostRequests.has(owner)) return;
  const request = new AbortController();
  hostRequests.set(owner, request);
  try {
    const host = await client.readPeerHost(owner, request.signal);
    if (host && !request.signal.aborted) queriedHosts.set(owner, host);
  } catch { /* The aggregate read and the existing unresolved row remain available. */ }
  finally { if (hostRequests.get(owner) === request) hostRequests.delete(owner); }
}
function setSettings(key: string, open: boolean, target?: ComputerTarget) {
  if (open) {
    settingsKey.value = key;
    if (target) void readUnresolvedHost(target);
  } else if (settingsKey.value === key) {
    settingsKey.value = undefined;
  }
}
function refreshDevices() {
  if (props.active === false) return;
  previewRevision.value++;
  void refresh();
}
onMounted(() => {
  hasTarget.value = !!document.getElementById("page-topbar-controls");
  window.addEventListener(pageRefreshEvent, refreshDevices);
  window.addEventListener("storage", syncView);
  void refresh();
});
onBeforeUnmount(() => {
  window.removeEventListener(pageRefreshEvent, refreshDevices);
  window.removeEventListener("storage", syncView);
  displayRead?.abort();
  clearHostRequests();
  events.dispose();
  controller.dispose();
});
</script>
<template>
  <section ref="section" class="computer-page" :aria-label="t('设备列表')">
    <Teleport :to="hasTarget ? '#page-topbar-controls' : 'body'" :disabled="!hasTarget">
      <div v-if="props.active !== false" class="device-workspace-actions" :class="{ 'is-inline': !hasTarget }">
        <v-btn :icon="listMode ? 'mdi-view-grid-outline' : 'mdi-view-list-outline'" :aria-label="toggleLabel"
          :title="toggleLabel" variant="text" size="small" @click="setView(!listMode)" />
        <slot name="management" />
        <RemoteControlSettings />
        <v-btn class="device-enroll" variant="flat" prepend-icon="mdi-plus" :aria-label="t('接入节点')"
          @click="emit('enroll')">{{ t('接入节点') }}</v-btn>
        <v-btn v-if="!hasTarget" icon="mdi-refresh" variant="text" :loading="state.loading"
          :aria-label="t('刷新状态')" :title="t('刷新状态')" @click="refreshDevices" />
      </div>
    </Teleport>
    <div class="computer-filters">
      <v-text-field :model-value="query" :placeholder="t('搜索设备名、标签或系统')" :aria-label="t('搜索设备名、标签或系统')"
        prepend-inner-icon="mdi-magnify" clearable hide-details density="compact" variant="outlined"
        @update:model-value="value => { query = value || '' }" />
      <div class="device-filter-segments" role="group" :aria-label="t('筛选设备')">
        <button type="button" :aria-pressed="kind === 'all' && status === 'all'"
          @click="kind = 'all'; status = 'all'">{{ t('全部') }}</button>
        <button v-for="item in kindItems" :key="item.value" type="button" :aria-pressed="kind === item.value"
          @click="kind = kind === item.value ? 'all' : item.value">{{ item.title }}</button>
        <button v-for="item in statusItems" :key="item.value" type="button" :aria-pressed="status === item.value"
          @click="status = status === item.value ? 'all' : item.value">{{ item.title }}</button>
      </div>
    </div>
    <p v-if="filtering" class="computer-filter-count" role="status">
      {{ t('显示的设备') }} {{ filteredCount }} / {{ totalDevices }}
      <v-btn size="x-small" variant="text" color="primary" @click="clearFilters">{{ t('清除筛选') }}</v-btn>
    </p>
    <v-alert v-if="state.accessDenied" type="warning" variant="tonal" :title="t('电脑')">
      {{ t('请检查登录状态和访问权限，然后重试。') }}
      <v-btn size="small" variant="text" :loading="state.loading" @click="refreshComputers">{{ t('重试') }}</v-btn>
    </v-alert>
    <v-alert v-else-if="state.error" type="warning" variant="tonal">
      {{ state.error }}<span v-if="state.rows.length">{{ t(' · 保留最近读取的信息。') }}</span>
    </v-alert>
    <v-alert v-if="displayDenied" type="warning" variant="tonal" :title="t('Android 独立屏')">
      {{ t('请检查登录状态和访问权限，然后重试。') }}
      <v-btn size="small" variant="text" :loading="displayLoading" @click="refreshDisplays">{{ t('重试') }}</v-btn>
    </v-alert>
    <v-alert v-if="props.phonesError" type="warning" variant="tonal">{{ props.phonesError }}</v-alert>
    <v-progress-linear v-if="(props.phonesLoading || state.loading) && !totalDevices" indeterminate :aria-label="t('正在读取已连接设备')" />
    <p v-if="!state.loading && !props.phonesLoading && !filteredCount && !state.error && !props.phonesError && !state.accessDenied && !displayDenied" class="computer-empty" role="status">
      {{ t(kind === 'phone' && !query && status === 'all' ? '暂无已连接的手机' : '没有匹配的设备。') }}
    </p>
    <div class="device-grid" :class="{ 'device-grid--list': listMode }">
      <template v-for="row in deviceRows" :key="row.key">
        <ComputerControlRow v-if="row.kind === 'computer'" v-show="visibleIds.has(row.target.id)" :target="row.target" :latest-version="state.latestVersion" :client="client" :events="events"
          :last-seen-at="row.lastSeenAt" :pinned="isPinned(row.key)" @toggle-pin="togglePin(row.key)"
          :preview-manager-id="props.previewManagerId" :preview-revision="previewRevision"
          :settings-open="settingsKey === row.key" :page-active="props.active !== false"
          :active="props.active !== false && visibleIds.has(row.target.id)" @update:settings-open="setSettings(row.key, $event, row.target)">
          <template #deviceInfo><slot v-if="row.deviceId" name="deviceInfo" :id="row.deviceId" /></template>
        </ComputerControlRow>
        <RabiPhoneControlRow v-else-if="row.kind === 'phone'" :phone="row.phone" :settings-open="settingsKey === row.key"
          :pinned="isPinned(row.key)" @toggle-pin="togglePin(row.key)"
          :adb-bridges="adbGroups.byPhone.get(row.phone.id)" @refresh-adb="refreshDisplays"
          :active="props.active !== false" @update:settings-open="setSettings(row.key, $event)">
          <template #deviceInfo><slot name="deviceInfo" :id="row.phone.id" /></template>
        </RabiPhoneControlRow>
        <DeviceControlCard v-else-if="row.kind === 'glasses'" kind="glasses" icon="mdi-glasses" :name="row.name"
          :system="row.device.deviceModel || t('眼镜')" :status="row.status" :last-seen-at="row.lastSeenAt"
          :pinned="isPinned(row.key)" @toggle-pin="togglePin(row.key)">
          <template #deviceInfo><slot name="deviceInfo" :id="row.device.id" /></template>
        </DeviceControlCard>
        <AndroidDisplayRow v-else :entry="row.entry" :active="props.active !== false" @refresh="refreshDisplays"
          :pinned="isPinned(row.key)" @toggle-pin="togglePin(row.key)" />
      </template>
    </div>
  </section>
</template>
<style scoped>
.computer-page { min-width: 0; container: device-list / inline-size; }
.device-workspace-actions {
  display: flex;
  container: device-toolbar / inline-size;
  width: 100%;
  justify-content: flex-end;
  align-items: center;
  gap: clamp(5px, calc(1vw - 4px), 10px);
  min-width: 0;
  flex-wrap: wrap;
}
.device-workspace-actions.is-inline { margin-block-end: 16px; }
.device-workspace-actions :deep(.v-btn) { min-height: 37px; font-size: .86rem; letter-spacing: normal; }
.device-workspace-actions :deep(.v-btn--variant-outlined) {
  border-color: var(--rr-border);
  color: var(--rr-heading);
  background: var(--rr-surface);
}
.device-workspace-actions :deep(.v-btn--icon) { width: 37px; height: 37px; }
.device-workspace-actions .device-enroll.v-btn {
  background: var(--rr-accent-strong);
  color: var(--rr-on-accent-strong);
  box-shadow: 0 3px 10px color-mix(in srgb, var(--rr-accent) 16%, transparent);
}
.computer-filters {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 18px;
  margin-block: 0 18px;
}
.computer-filters :deep(.v-text-field) { min-width: 0; flex: 1 1 255px; max-width: 430px; }
.computer-filters :deep(.v-field) { background: var(--rr-surface); }
.computer-filters :deep(.v-field__input) { font-size: .89rem; }
.computer-filters :deep(input::placeholder) { color: var(--rr-muted); opacity: 1; }
@container device-toolbar (max-width: 384px) {
  .device-workspace-actions :deep(.v-btn[data-remote-settings] .v-btn__content) { display: none; }
  .device-workspace-actions :deep(.v-btn[data-remote-settings]) { min-width: 38px; width: 38px; }
  .device-workspace-actions :deep(.v-btn[data-remote-settings] .v-btn__prepend) { margin-inline: 0; }
}
.device-filter-segments {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px;
  padding: 4px;
  border-radius: var(--rr-radius-m);
  background: var(--rr-subtle);
}
.device-filter-segments button {
  color: var(--rr-muted);
  padding-inline: 12px;
  min-height: 32px;
  white-space: nowrap;
  line-height: 1.3;
  font-size: .86rem;
  font-weight: 500;
  border-radius: var(--rr-radius-s);
}
.device-filter-segments button:hover { color: var(--rr-heading); }
.device-filter-segments button[aria-pressed="true"] {
  background: var(--rr-accent-surface);
  color: var(--rr-accent-strong);
  font-weight: 650;
}
.device-filter-segments button:focus-visible { outline: 2px solid var(--rr-accent-strong); outline-offset: 1px; }
.computer-filter-count { display: flex; align-items: center; gap: 6px; color: var(--rr-muted); font-size: .82rem; margin: -6px 0 12px; }
.computer-empty { color: var(--rr-muted); font-size: .9rem; padding: 36px 12px; text-align: center; }
.computer-page > :is(.v-alert, .v-progress-linear) { margin-bottom: 14px; }
@media (prefers-reduced-motion: no-preference) {
  .device-filter-segments button { transition: background-color var(--rr-duration-base), color var(--rr-duration-base); }
}
@container device-list (max-width: 690px) {
  .computer-filters :deep(.v-text-field) { flex-basis: 100%; max-width: none; }
  .device-filter-segments { flex: 1 1 100%; }
  .device-filter-segments button { padding-inline: clamp(4px, 1.4cqi, 7px); min-height: 36px; flex: 1 0 auto; }
}
@container device-list (max-width: 399px) {
  .device-filter-segments button { font-size: .8rem; }
  .device-filter-segments:has(> :nth-child(6)) button { flex-basis: calc(33.333% - 2px); }
}
@media (max-width: 650px) {
  .device-workspace-actions { gap: 6px; justify-content: flex-start; }
  .device-workspace-actions :deep(.v-btn:not(.v-btn--icon)) { padding-inline: 9px; font-size: .82rem; }
}
</style>

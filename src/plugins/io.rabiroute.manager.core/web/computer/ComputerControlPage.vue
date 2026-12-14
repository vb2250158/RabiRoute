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
import ComputerControlRow from "./ComputerControlRow.vue";
import RabiPhoneControlRow from "./RabiPhoneControlRow.vue";
import AndroidDisplayRow from "./AndroidDisplayRow.vue";
import { readAndroidDisplayDirectory, type AndroidDisplayDirectoryEntry } from "../../../../../ribiwebgui/src/rabiLinkHomeClient";
import { groupPhoneAdbBridges, type PhoneDevice } from "./phoneDevice";
import { createDeviceCardPreviewQueue } from "./deviceCardPreview";
const { t } = useI18n();
const props = defineProps<{ active?: boolean; hosts?: RegisteredComputerHost[]; phones?: PhoneDevice[]; glasses?: PhoneDevice[]; phonesLoading?: boolean; phonesError?: string; phoneId?: string; previewManagerId?: string }>();
const emit = defineEmits<{ refresh: [] }>();
const events = createComputerControlEvents(managerEventSource);
const route = useRoute(); const client = new ComputerControlClient(undefined, managerAccessToken());
const controller = createComputerControlState(reactive); const state = controller.state;
const query = ref(""); const kind = ref("all"); const status = ref("all");
const section = ref<HTMLElement>();
const settingsKey = ref<string>();
const previewQueue = createDeviceCardPreviewQueue();
function updatePreviewActivity() {
  previewQueue.setActive(props.active !== false && !!props.previewManagerId && !document.hidden);
}
const androidDisplays = ref<AndroidDisplayDirectoryEntry[]>([]);
let displayRead: AbortController | undefined;
const queriedHosts = reactive(new Map<string, ComputerTarget>());
const hostRequests = new Map<string, AbortController>();
const directoryRows = computed(() => withRegisteredComputerHosts(state.rows, props.hosts ?? [], queriedHosts));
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
  const text = query.value.trim().toLocaleLowerCase();
  if (!text) return true;
  const bridges = adbGroups.value.byPhone.get(phone.id) ?? [];
  const system = deviceSystemName({ deviceKind: "phone", platform: phone.platform, deviceModel: phone.deviceModel, name: phone.displayName, id: phone.id });
  return [phone.displayName, phone.id, phone.guid, system, ...bridges.map(bridge => bridge.name)].some(value => value?.toLocaleLowerCase().includes(text));
}));
const visibleDisplays = computed(() => adbGroups.value.standalone.filter(entry => showPhones.value &&
  (status.value === "all" || status.value === (entry.online ? "online" : "offline")) &&
  entry.name.toLocaleLowerCase().includes(query.value.trim().toLocaleLowerCase())));
const visibleGlasses = computed(() => {
  if (kind.value !== "all" && kind.value !== "glasses") return [];
  const text = query.value.trim().toLocaleLowerCase();
  return (props.glasses ?? []).filter(device =>
    (status.value === "all" || status.value === (device.online ? "online" : "offline")) &&
    [device.displayName, device.id, device.guid].some(value => value.toLocaleLowerCase().includes(text)));
});
const deviceRows = computed(() => {
  const localHost = props.hosts?.find(host => host.isLocal);
  return orderDeviceCards([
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
  ]);
});
const totalDevices = computed(() => directoryRows.value.length + (props.phones ?? []).length + (props.glasses?.length ?? 0) + adbGroups.value.standalone.length);
const filteredCount = computed(() => visibleIds.value.size + phones.value.length + visibleDisplays.value.length + visibleGlasses.value.length);
const filtering = computed(() => !!query.value.trim() || kind.value !== "all" || status.value !== "all");
const kindItems = computed(() => [{ title: t('全部'), value: 'all' }, { title: t('电脑'), value: 'computer' }, { title: t('手机'), value: 'phone' }, { title: t('眼镜'), value: 'glasses' }]);
const statusItems = computed(() => [{ title: t('全部'), value: 'all' }, { title: t('在线'), value: 'online' }, { title: t('离线'), value: 'offline' }, { title: t('状态未知'), value: 'unknown' }]);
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
  try {
    const rows = await readAndroidDisplayDirectory(current.signal, managerAccessToken());
    if (!current.signal.aborted) androidDisplays.value = rows;
  } catch { /* The existing computer and phone directories remain usable. */ }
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
async function refresh() {
  emit("refresh");
  clearHostRequests();
  await Promise.all([
    controller.refresh(signal => client.list(signal), signal => client.list(signal, "local")),
    refreshDisplays()
  ]);
}
function clearHostRequests() {
  for (const request of hostRequests.values()) request.abort();
  hostRequests.clear();
  queriedHosts.clear();
}
async function readUnresolvedHost(target: ComputerTarget) {
  const owner = target.ownerDeviceId;
  if (!owner || target.instanceId || target.status === "offline" || hostRequests.has(owner)) return;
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
watch([() => props.active, () => props.previewManagerId], updatePreviewActivity, { flush: "sync" });
onMounted(() => {
  document.addEventListener("visibilitychange", updatePreviewActivity);
  updatePreviewActivity();
  void refresh();
});
onBeforeUnmount(() => {
  document.removeEventListener("visibilitychange", updatePreviewActivity);
  previewQueue.setActive(false);
  displayRead?.abort();
  clearHostRequests();
  events.dispose();
  controller.dispose();
});
</script>
<template>
  <section ref="section" class="computer-page" aria-labelledby="computer-title">
    <header class="computer-heading">
      <h2 id="computer-title">{{ t('设备列表') }}</h2>
      <v-btn prepend-icon="mdi-refresh" variant="text" :loading="state.loading" @click="refresh">{{ t('刷新状态') }}</v-btn>
    </header>
    <div v-if="totalDevices > 2" class="computer-filters">
      <v-text-field v-model="query" :label="t('搜索设备名称')" prepend-inner-icon="mdi-magnify" clearable hide-details density="compact" />
      <v-autocomplete v-model="kind" :label="t('类型')" :items="kindItems" hide-details density="compact" />
      <v-autocomplete v-model="status" :label="t('在线状态')" :items="statusItems" hide-details density="compact" />
    </div>
    <p v-if="filtering && totalDevices > 2" class="computer-filter-count">
      {{ t('显示的设备') }} {{ filteredCount }} / {{ totalDevices }}
      <v-btn size="x-small" variant="text" @click="clearFilters">{{ t('清除筛选') }}</v-btn>
    </p>
    <v-alert v-if="state.error" type="warning" variant="tonal">{{ state.error }}{{ t(' · 保留最近读取的信息。') }}</v-alert>
    <v-alert v-if="props.phonesError" type="warning" variant="tonal">{{ props.phonesError }}</v-alert>
    <v-progress-linear v-if="props.phonesLoading" indeterminate :aria-label="t('正在读取已连接设备')" />
    <p v-if="!state.loading && !filteredCount" class="computer-empty">{{ t('没有匹配的设备。') }}</p>
    <p v-else-if="!state.loading && kind === 'phone' && !phones.length && !visibleDisplays.length" class="computer-empty">{{ t('暂无已连接的手机') }}</p>
    <div class="device-grid">
      <template v-for="row in deviceRows" :key="row.key">
        <ComputerControlRow v-if="row.kind === 'computer'" v-show="visibleIds.has(row.target.id)" :target="row.target" :latest-version="state.latestVersion" :client="client" :events="events"
          :preview-queue="previewQueue" :preview-manager-id="props.previewManagerId"
          :settings-open="settingsKey === row.key" :active="props.active !== false && visibleIds.has(row.target.id)" @update:settings-open="setSettings(row.key, $event, row.target)">
          <template #deviceInfo><slot v-if="row.deviceId" name="deviceInfo" :id="row.deviceId" /></template>
        </ComputerControlRow>
        <RabiPhoneControlRow v-else-if="row.kind === 'phone'" :phone="row.phone" :settings-open="settingsKey === row.key"
          :adb-bridges="adbGroups.byPhone.get(row.phone.id)" @refresh-adb="refreshDisplays"
          :active="props.active !== false" @update:settings-open="setSettings(row.key, $event)">
          <template #deviceInfo><slot name="deviceInfo" :id="row.phone.id" /></template>
        </RabiPhoneControlRow>
        <article v-else-if="row.kind === 'glasses'" class="device-control-card">
          <header class="device-control-card__heading">
            <span class="device-control-card__icon"><v-icon icon="mdi-glasses" size="17" /></span>
            <h3 class="device-control-card__name" :title="row.name">{{ row.name }}</h3>
            <slot name="deviceInfo" :id="row.device.id" />
          </header>
          <div class="device-control-card__meta">{{ t('眼镜') }}</div>
          <div class="device-control-card__tags">
            <v-chip size="x-small" :color="row.device.online ? 'success' : 'default'">{{ t(row.device.online ? '在线' : '离线') }}</v-chip>
          </div>
        </article>
        <AndroidDisplayRow v-else :entry="row.entry" :active="props.active !== false" @refresh="refreshDisplays" />
      </template>
    </div>
  </section>
</template>
<style scoped>
.computer-page { min-width: 0; container: device-list / inline-size; }
.device-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
@container device-list (max-width: 940px) {
  .device-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container device-list (max-width: 600px) {
  .device-grid { grid-template-columns: minmax(0, 1fr); }
}
.computer-heading { display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; margin: 0 0 18px; }
.computer-heading h2 { font-size: 1.15rem; margin: 0; }
.computer-filters { display: grid; grid-template-columns: minmax(200px, 1fr) 160px 160px; gap: 12px; margin-bottom: 12px; }
.computer-filter-count { display: flex; align-items: center; gap: 6px; color: var(--rr-muted); font-size: .82rem; margin: 0 0 14px; }
.computer-empty { color: var(--rr-muted); font-size: .9rem; padding: 36px 12px; text-align: center; }
@media (max-width: 650px) {
  .computer-filters { grid-template-columns: 1fr 1fr; }
  .computer-filters > :first-child { grid-column: 1 / -1; }
  .computer-heading { gap: 8px; }
}
</style>
<style>
.device-control-card {
  --device-card-preview-width: clamp(84px, 44%, 220px);
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  min-height: 152px;
  padding: 12px 14px;
  padding-inline-end: calc(var(--device-card-preview-width) + 22px);
  background: var(--rr-surface);
  border: 1px solid var(--rr-border);
  border-radius: var(--rr-radius-l);
}
.device-control-card__heading {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 32px;
}
.device-control-card__icon {
  display: grid;
  place-items: center;
  flex: 0 0 30px;
  height: 30px;
  border-radius: var(--rr-radius-m);
  background: var(--rr-subtle);
  color: var(--rr-accent-strong);
}
.device-control-card__name {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  margin: 0;
  color: var(--rr-heading);
  font-size: 1.02rem;
  line-height: 1.2;
  overflow-wrap: anywhere;
}
.device-control-card__meta {
  overflow: hidden;
  color: var(--rr-muted);
  font-size: .78rem;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.device-control-card__meta > span + span::before { content: " · "; }
.device-control-card__tags { display: flex; align-items: center; gap: 6px; }
.device-control-card__tags > .v-chip { flex: 0 0 auto; }
.device-control-card__tags > .device-control-card__version { min-width: 0; flex-shrink: 1; }
.device-control-card__version > .v-chip__content { display: block; overflow: hidden; text-overflow: ellipsis; }
.device-control-card__actions {
  display: grid;
  grid-template-columns: minmax(0, max-content) max-content;
  align-items: center;
  gap: 4px 6px;
  margin-top: auto;
}
.device-control-card__actions > .v-btn:not(.device-settings-trigger) { min-inline-size: 0; }
.device-control-card__actions > .v-btn:not(.device-settings-trigger) > .v-btn__content {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
}
.device-control-card__actions > :is(.current-work, .computer-note) { grid-column: 1 / -1; }
</style>

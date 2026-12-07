<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { useRoute } from "vue-router";
import { createComputerControlEvents } from "./computerControlEvents";
import { managerAccessToken, managerEventSource } from "../../../../../ribiwebgui/src/managerApi";
import { ComputerControlClient } from "./computerControlClient";
import { createComputerControlState } from "./computerControlState";
import { computerDeepLink, filterComputers, orderDevicesByLastSeen, withRegisteredComputerHosts, type ComputerTarget, type RegisteredComputerHost } from "./computerControlPresentation";
import { deviceSystemName } from "./deviceSystem";
import ComputerControlRow from "./ComputerControlRow.vue";
import RabiPhoneControlRow from "./RabiPhoneControlRow.vue";
import AndroidDisplayRow from "./AndroidDisplayRow.vue";
import { readAndroidDisplayDirectory, type AndroidDisplayDirectoryEntry } from "../../../../../ribiwebgui/src/rabiLinkHomeClient";
import { groupPhoneAdbBridges, type PhoneDevice } from "./phoneDevice";
const { t } = useI18n();
const props = defineProps<{ active?: boolean; hosts?: RegisteredComputerHost[]; phones?: PhoneDevice[]; phonesLoading?: boolean; phonesError?: string; phoneId?: string }>();
const emit = defineEmits<{ refresh: [] }>();
const events = createComputerControlEvents(managerEventSource);
const route = useRoute(); const client = new ComputerControlClient(undefined, managerAccessToken());
const controller = createComputerControlState(reactive); const state = controller.state;
const query = ref(""); const kind = ref("all"); const status = ref("all");
const section = ref<HTMLElement>();
const expandedPhones = reactive(new Set<string>());
const androidDisplays = ref<AndroidDisplayDirectoryEntry[]>([]);
let displayRead: AbortController | undefined;
const queriedHosts = reactive(new Map<string, ComputerTarget>());
const hostRequests = new Map<string, AbortController>();
const directoryRows = computed(() => withRegisteredComputerHosts(state.rows, props.hosts ?? [], queriedHosts));
const rows = computed(() => filterComputers(directoryRows.value, query.value, "all", status.value));
const showComputers = computed(() => kind.value !== "phone");
const showPhones = computed(() => kind.value !== "computer");
const visibleIds = computed(() => new Set(showComputers.value ? rows.value.map(row => row.id) : []));
const adbGroups = computed(() => groupPhoneAdbBridges(props.phones ?? [], androidDisplays.value));
const phones = computed(() => (props.phones ?? []).filter(phone => {
  if (!showPhones.value) return false;
  const bridges = adbGroups.value.byPhone.get(phone.id) ?? [];
  const online = phone.online || bridges.some(bridge => bridge.online);
  if (status.value !== "all" && status.value !== (online ? "online" : "offline")) return false;
  const text = query.value.trim().toLocaleLowerCase();
  if (!text) return true;
  const system = deviceSystemName({ deviceKind: "phone", platform: phone.platform, deviceModel: phone.deviceModel, name: phone.displayName, id: phone.id });
  return [phone.displayName, phone.id, phone.guid, system, ...bridges.map(bridge => bridge.name)].some(value => value?.toLocaleLowerCase().includes(text));
}));
const visibleDisplays = computed(() => adbGroups.value.standalone.filter(entry => showPhones.value &&
  (status.value === "all" || status.value === (entry.online ? "online" : "offline")) &&
  entry.name.toLocaleLowerCase().includes(query.value.trim().toLocaleLowerCase())));
const deviceRows = computed(() => {
  const localHost = props.hosts?.find(host => host.isLocal);
  return orderDevicesByLastSeen([
    ...directoryRows.value.map(target => ({ kind: "computer" as const, key: `computer:${target.id}`, target,
      lastSeenAt: target.lastSeenAt ?? (target.local ? localHost?.lastSeenAt : undefined) })),
    ...phones.value.map(phone => ({ kind: "phone" as const, key: `phone:${phone.id}`, phone, lastSeenAt: phone.lastSeenAt })),
    ...visibleDisplays.value.map(entry => ({
      kind: "display" as const, key: `display:${JSON.stringify([entry.target.ownerDeviceId, entry.target.bridgeId, entry.target.surfaceId])}`,
      entry, lastSeenAt: undefined
    }))
  ]);
});
const totalDevices = computed(() => directoryRows.value.length + (props.phones ?? []).length + adbGroups.value.standalone.length);
const filteredCount = computed(() => visibleIds.value.size + phones.value.length + visibleDisplays.value.length);
const filtering = computed(() => !!query.value.trim() || kind.value !== "all" || status.value !== "all");
const kindItems = computed(() => [{ title: t('全部'), value: 'all' }, { title: t('电脑'), value: 'computer' }, { title: t('手机'), value: 'phone' }]);
const statusItems = computed(() => [{ title: t('全部'), value: 'all' }, { title: t('在线'), value: 'online' }, { title: t('离线'), value: 'offline' }, { title: t('状态未知'), value: 'unknown' }]);
const deviceLinkKey = computed(() => {
  if (props.phoneId) return JSON.stringify(["phone", props.phoneId]);
  const { deviceId, instanceId } = route.query;
  const owner = typeof deviceId === "string" ? deviceId : undefined;
  if (typeof instanceId === "string") return JSON.stringify(["computer", owner || "", instanceId]);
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
  const expanded = isPhone ? expandedPhones : state.expanded;
  if (isPhone ? !phones.value.some(phone => phone.id === id) : !visibleIds.value.has(id)) clearFilters();
  expanded.add(id);
  if (!isPhone) {
    const target = directoryRows.value.find(row => row.id === id);
    if (target) void readUnresolvedHost(target);
  }
  await nextTick();
  if (props.active === false || deviceLinkKey.value !== key || !expanded.has(id)) return;
  const attribute = isPhone ? "data-phone-id" : "data-computer-id";
  section.value?.querySelector(`[${attribute}="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" });
}, { immediate: true });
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
function toggle(target: ComputerTarget) {
  if (state.expanded.has(target.id)) state.expanded.delete(target.id);
  else { state.expanded.add(target.id); void readUnresolvedHost(target); }
}
function togglePhone(id: string) { if (expandedPhones.has(id)) expandedPhones.delete(id); else expandedPhones.add(id); }
onMounted(() => { void refresh(); }); onBeforeUnmount(() => {displayRead?.abort();clearHostRequests();events.dispose();controller.dispose();});
</script>
<template>
  <section ref="section" class="computer-page" aria-labelledby="computer-title">
    <header class="computer-heading">
      <div class="computer-heading-copy">
        <h2 id="computer-title">{{ t('设备列表') }}</h2>
        <p>{{ t('本机、RabiPC 主机、远端节点与手机会一起展示。展开只读取设置，不开始操作。') }}</p>
      </div>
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
    <template v-for="row in deviceRows" :key="row.key">
      <ComputerControlRow v-if="row.kind === 'computer'" v-show="visibleIds.has(row.target.id)" :target="row.target" :client="client" :events="events"
        :expanded="state.expanded.has(row.target.id)" :active="props.active !== false && visibleIds.has(row.target.id)" @toggle="toggle(row.target)" />
      <RabiPhoneControlRow v-else-if="row.kind === 'phone'" :phone="row.phone" :expanded="expandedPhones.has(row.phone.id)"
        :adb-bridges="adbGroups.byPhone.get(row.phone.id)" @refresh-adb="refreshDisplays"
        :active="props.active !== false" @toggle="togglePhone(row.phone.id)" />
      <AndroidDisplayRow v-else :entry="row.entry" :active="props.active !== false" @refresh="refreshDisplays" />
    </template>
  </section>
</template>
<style scoped>
.computer-page { min-width: 0; }
.computer-heading { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; margin: 0 0 18px; }
.computer-heading-copy { min-width: min(320px, 100%); }
.computer-heading h2 { font-size: 1.15rem; margin: 0; }
.computer-heading p { color: var(--rr-muted); font-size: .875rem; margin-top: 6px; max-width: 76ch; line-height: 1.6; }
.computer-filters { display: grid; grid-template-columns: minmax(200px, 1fr) 160px 160px; gap: 12px; margin-bottom: 12px; }
.computer-filter-count { display: flex; align-items: center; gap: 6px; color: var(--rr-muted); font-size: .82rem; margin: 0 0 14px; }
.computer-empty { color: var(--rr-muted); font-size: .9rem; padding: 36px 12px; text-align: center; }
@media (max-width: 650px) {
  .computer-filters { grid-template-columns: 1fr 1fr; }
  .computer-filters > :first-child { grid-column: 1 / -1; }
  .computer-heading { gap: 8px; }
}
</style>

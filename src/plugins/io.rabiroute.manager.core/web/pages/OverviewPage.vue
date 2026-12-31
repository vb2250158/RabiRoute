<script setup lang="ts">
import { translateText, useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { createImmediateRouteComponent } from "../../../../../ribiwebgui/src/immediateRouteComponent";
import RouteLoadingPage from "../../../../../ribiwebgui/src/components/RouteLoadingPage.vue";
import RouteLoadErrorPage from "../../../../../ribiwebgui/src/components/RouteLoadErrorPage.vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { useRoleStore, type RoleSummary } from "../../../../../ribiwebgui/src/stores/roleStore";
import { readRoleDevices, rememberRoleDevices } from "../../../../../ribiwebgui/src/stores/roleDevicePreview";
import PersonaAvatar from "../../../../../ribiwebgui/src/components/PersonaAvatar.vue";
import AgentAvatar from "../../../../../ribiwebgui/src/components/AgentAvatar.vue";
import MessageConnectorIcon from "../../../io.rabiroute.manager.message-adapter-control/web/components/MessageConnectorIcon.vue";
import { agentAvatarPresentation } from "../../../../../ribiwebgui/src/agentAdapters/agentAvatarPresentation";
import { routeFlow, type RouteFlow } from "../../src/manager/roleRouteFlow";
import type { PeerRoleOverview } from "../../src/manager/peerRoleOverviews";
import { messageEndpointCatalog } from "../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCatalog";
import { registerPageSaveAction } from "../../../../../ribiwebgui/src/pageSaveAction";
import { pluginCatalogStore } from "../../../../../ribiwebgui/src/pluginCatalogStore";
import { isWebPageRouteActive } from "../../../../../ribiwebgui/src/pluginPages";
import { messageServicesPath, roleConfigLocation } from "../../../../../ribiwebgui/src/roleScopedNavigation";
import { routeScopedAdaptersPath } from "../../../../../ribiwebgui/src/routeScopedNavigation";
import { isRoleServicesChatPath, roleServicesChatPath } from "../../../../../ribiwebgui/src/roleServicesNavigation";
import { sortRoleCardsByLastActive } from "../../../../../ribiwebgui/src/roleCatalogOrdering";
import type { GatewayDefinition } from "../../../../../ribiwebgui/src/types";
import { adapterLabel, gatewayAdapterTypes } from "../../../../../ribiwebgui/src/utils/gatewayHelpers";
import { readGatewayRuntimeState } from "../../../../shared/gatewayRuntimeState";
import { personaSourceKey } from "../../../../../ribiwebgui/src/roleClient/personaSourcePresentation";
import { RemotePersonaReadError, remotePersonaClient, type PersonaSourceDevice } from "../../../../../ribiwebgui/src/roleClient/remotePersonaReference";
import { getTimeoutMs } from "../../../../../ribiwebgui/src/timeoutSettingsClient";
import { previewAccessDenied } from "../../../../../ribiwebgui/src/readPreviewCache";
import { roleRequest } from "../../../../../ribiwebgui/src/roleConfigurationClient";
import RrStatusBadge from "../../../../../ribiwebgui/src/components/ui/RrStatusBadge.vue";
import RrEmptyState from "../../../../../ribiwebgui/src/components/ui/RrEmptyState.vue";
import RrSkeleton from "../../../../../ribiwebgui/src/components/ui/RrSkeleton.vue";
import { confirmDialog } from "../../../../../ribiwebgui/src/components/ui/confirmDialog";

import { useRoute } from "vue-router";
import RouteInputSummary from "../components/RouteInputSummary.vue";
import RoleDeviceTag from "../components/RoleDeviceTag.vue";
import { formatRoleChatTime, type RoleChatPreviewTarget } from "../components/roleChatPreview";
import { useRoleChatPreviews } from "../components/useRoleChatPreviews";

const RoleChatWorkspace = createImmediateRouteComponent(
  () => import("../components/RoleChatWorkspace.vue"), RouteLoadingPage, { errorComponent: RouteLoadErrorPage }
);
const route = useRoute();
const chatOpen = computed(() => isRoleServicesChatPath(route.path));

const store = useGatewayStore();
const roles = useRoleStore();
const { t, locale } = useI18n();
// The role API is local to Persona. Core still owns unbound routes and trusted peer views.
const localRoles = computed(() => pluginCatalogStore.hasActivePlugin("io.rabiroute.manager.persona"));
const configPage = computed(() => isWebPageRouteActive(pluginCatalogStore.pages.value, "route.persona"));
const adaptersPage = computed(() => isWebPageRouteActive(pluginCatalogStore.pages.value, "route.adapters"));
const messagePage = computed(() => isWebPageRouteActive(pluginCatalogStore.pages.value, "global.message-accounts")
  ? "/message-accounts"
  : isWebPageRouteActive(pluginCatalogStore.pages.value, "role.message-history") ? messageServicesPath() : "");
const cachedDevices = ref(readRoleDevices());
const devices = ref<PersonaSourceDevice[]>([]);
const devicesLoading = ref(false);
const devicesError = ref("");
const peerOverviews = ref(new Map<string, { routes: Map<string, RouteFlow[]>; stale: boolean }>());
let discovery: AbortController | undefined;
const gatewayActionId = ref("");
const gatewayActionError = ref("");
const deletingGatewayId = ref("");
const transitioningGatewayIds = computed(() => {
  const ids = new Set<string>();
  for (const row of store.managerRows) {
    const state = readGatewayRuntimeState(row);
    if (state?.lifecycleState === "starting" || state?.lifecycleState === "stopping") ids.add(state.id);
  }
  return ids;
});

type RoleCard = { key: string; role?: RoleSummary; routes: GatewayDefinition[]; peerFlows?: readonly RouteFlow[] };

const computers = computed(() => {
  const name = store.meta.rabiName?.trim() || store.meta.computerName?.trim();
  return [
    ...(localRoles.value ? [{ source: "", title: name || t("本机"), unavailable: "", trusted: true, online: true }] : []),
    ...devices.value
      .filter(device => personaSourceKey(store.meta, device.deviceId))
      .map(device => ({
        source: device.deviceId,
        title: device.name,
        trusted: device.trusted,
        online: device.online,
        unavailable: !device.online ? "离线" : !device.trusted ? "未连接" : !device.supported ? "在线 · 需要更新" : ""
      })),
    ...cachedDevices.value
      .filter(device => personaSourceKey(store.meta, device.deviceId))
      .map(device => ({ source: device.deviceId, title: device.name, unavailable: "上次读取", trusted: true, online: false }))
  ];
});

const groups = computed(() => {
  // Chat shares the role directory. Subscribe to route configuration and runtime only on the card tab.
  const withRoutes = !chatOpen.value;
  const computerGroups = computers.value.map(computer => {
    const catalog = roles.catalogFor(computer.source);
    const overview = withRoutes ? peerOverviews.value.get(computer.source) : undefined;
    const routeOverviewReady = withRoutes && (computer.source
      ? overview?.stale === false
      : Boolean(store.routeCatalogRevisionHash && !store.loading && !store.error));
    const cards: RoleCard[] = computer.trusted ? catalog.items.map(role => ({
      key: role.roleId, role, routes: [], peerFlows: overview?.routes.get(role.roleId)
    })) : [];
    return { ...computer, catalog, cards, routeOverviewReady, overviewStale: overview?.stale, byRoleId: withRoutes ? new Map(cards.map(card => [card.key, card])) : undefined };
  });
  const bySource = withRoutes ? new Map(computerGroups.map(group => [group.source, group])) : undefined;
  const otherRoutes: RoleCard[] = [];
  for (const gateway of withRoutes ? store.gateways : []) {
    const source = personaSourceKey(store.meta, gateway.agentRoleDeviceId || "");
    const group = bySource?.get(source);
    const card = group?.byRoleId?.get(gateway.agentRoleId || "");
    if (card) card.routes.push(gateway);
    else if (!gateway.agentRoleId || (group ? group.catalog.loaded || group.catalog.error || group.unavailable : !source || !devicesLoading.value)) {
      otherRoutes.push({ key: gateway.id, routes: [gateway] });
    }
  }
  return [...computerGroups, ...(otherRoutes.length ? [{
    source: null, title: t("其他路由"), unavailable: "", catalog: null, routeOverviewReady: true, overviewStale: false, cards: otherRoutes
  }] : [])].map(group => ({
    ...group,
    cards: group.cards.map(card => {
      const flowEntries = withRoutes ? flowsFor(card) : [];
      return { ...card, flowEntries, routeStatus: withRoutes ? cardRouteStatus(flowEntries, group.routeOverviewReady) : null };
    })
  }));
});

const cards = computed(() => sortRoleCardsByLastActive(groups.value.flatMap(group => group.cards.map(card => ({
  ...card,
  cardKey: JSON.stringify([group.source, card.key]),
  source: group.source,
  device: group.title,
  unavailable: group.unavailable,
  status: group.unavailable || (group.catalog?.cached || group.overviewStale ? "上次读取" : "")
}))), card => [card.device, card.key]));
const chatRoles = computed(() => cards.value.flatMap(card => card.role && !card.role.error ? [{
  key: card.cardKey,
  roleId: card.role.roleId,
  title: card.role.title || card.role.roleId,
  avatarUrl: card.role.avatarUrl,
  source: card.source ?? "",
  device: card.device,
  status: t(card.status),
  unavailable: card.unavailable === "上次读取" ? "" : card.unavailable
}] : []));
const catalogsLoading = computed(() => devicesLoading.value || groups.value.some(group => group.catalog?.loading && !group.unavailable));
const emptyState = computed(() => {
  if (cards.value.length || catalogsLoading.value || devicesError.value) return;
  if (groups.value.some(group => "online" in group && group.online && group.catalog?.error)) return;
  return localRoles.value
    ? { icon: "mdi-account-outline", title: t("暂无角色") }
    : { icon: "mdi-connection", title: t("暂无可显示的连接") };
});
const previewTargets = computed(() => {
  const targets = new Map<string, RoleChatPreviewTarget | null>();
  if (chatOpen.value) return targets;
  for (const card of cards.value) {
    if (!card.role || card.role.error) continue;
    targets.set(card.cardKey, card.unavailable ? null : { source: card.source ?? "", roleId: card.role.roleId });
  }
  return targets;
});
const { previews, now, setVisible, refresh: refreshChatPreviews, reset: resetChatPreviews } = useRoleChatPreviews(previewTargets);
const yesterdayLabel = computed(() => new Intl.RelativeTimeFormat(locale.value, { numeric: "auto" }).format(-1, "day"));
const cardChatTimes = computed(() => new Map([...previews].flatMap(([key, preview]) => preview.latest
  ? [[key, formatRoleChatTime(preview.latest.receivedAt, now.value, yesterdayLabel.value)] as const]
  : [])));

function chatPreviewStatus(key: string, unavailable: string): string {
  const preview = previews.get(key);
  if (unavailable || preview?.failed) return t("聊天记录暂不可用");
  if (!preview) return t("加载中");
  return t(preview.latest ? "聊天消息" : "暂无聊天记录");
}

function chatLink(roleId: string, source: string | null) {
  return { path: roleServicesChatPath(route.path), query: { role: roleId, device: source || undefined } };
}

const endpointCatalog = computed(() => new Map(
  messageEndpointCatalog(pluginCatalogStore.settingsRenderers.value).map(item => [item.type, item])
));
const fallbackIcons: Readonly<Record<string, string>> = {
  automation: "mdi-bell-outline",
  heartbeat: "mdi-clock-outline",
  remoteAgent: "mdi-robot-outline",
  speech: "mdi-microphone-outline",
  wearable: "mdi-watch"
};

function endpointTitle(type: string): string {
  if (type === "automation") return t("自动化");
  return t(endpointCatalog.value.get(type)?.title || adapterLabel(type));
}

function endpointIcon(type: string): string {
  return endpointCatalog.value.get(type)?.icon || fallbackIcons[type] || "mdi-connection";
}

function agentTitle(provider: string): string {
  return agentAvatarPresentation(provider, pluginCatalogStore.agentAdapters.value).label || provider;
}

function compactAgentTitle(provider: string): string {
  if (provider === "dsh") return "DSH";
  if (provider === "codex") return "Codex";
  return agentTitle(provider);
}

/** Each Route on a role card reads as one line: where messages come from → who handles them. */
function flowsFor(card: RoleCard): Array<{ key: string; flow: RouteFlow; gateway?: GatewayDefinition }> {
  return [
    ...card.routes.map(route => ({ key: `local:${route.id}`, flow: routeFlow(route), gateway: route })),
    ...(card.peerFlows ?? []).map(flow => ({ key: `peer:${flow.routeId}`, flow }))
  ];
}

function cardRouteStatus(entries: ReturnType<typeof flowsFor>, overviewReady: boolean) {
  if (!entries.length) {
    return overviewReady
      ? { text: "暂无路由", icon: "mdi-link-variant-off" }
      : { text: "路由状态未同步", icon: "mdi-cloud-outline" };
  }
  if (entries.every(({ flow }) => flow.routeDisabled)) {
    return { text: "路由已停用", icon: "mdi-pause-circle-outline" };
  }
  return null;
}

function agentTooltip(agent: NonNullable<RouteFlow["agent"]>): string {
  return [agentTitle(agent.provider), agent.sessionName, agent.paused ? t("投递已暂停") : ""].filter(Boolean).join(" · ");
}

function flowStatuses(flow: RouteFlow): string[] {
  const statuses: string[] = [];
  if (flow.inputsPaused) statuses.push("入口已暂停");
  if (flow.agent?.paused) statuses.push("投递已暂停");
  return statuses;
}

function flowLabel(flow: RouteFlow): string {
  const from = flow.endpoints.map(item => item.paused ? `${endpointTitle(item.type)} · ${t('已暂停接收')}` : endpointTitle(item.type)).join("、") || t("暂无消息入口");
  const to = flow.agent ? [agentTitle(flow.agent.provider), flow.agent.sessionName].filter(Boolean).join(" · ") : t("未选择 Agent");
  return [`${from} → ${to}`, ...flowStatuses(flow).map(status => t(status))].join(" · ");
}


async function loadPeerOverview(source: string, online: boolean, force: boolean, caller: AbortSignal): Promise<boolean> {
  const endpoint = `/api/rabilink/peer/role-overview/${encodeURIComponent(source)}`;
  const read = async (refresh: boolean) => {
    const timeout = AbortSignal.timeout(getTimeoutMs("webgui.persona.remote", 25000));
    const signal = AbortSignal.any([caller, timeout]);
    const data = await roleRequest<PeerRoleOverview | null>(endpoint + (refresh ? "?refresh=1" : ""), { signal });
    signal.throwIfAborted();
    if (!data) {
      peerOverviews.value.delete(source);
      return data;
    }
    const routes = new Map<string, RouteFlow[]>();
    for (const { roleId, flow } of data.routes) {
      const previous = routes.get(roleId);
      if (previous) previous.push(flow);
      else routes.set(roleId, [flow]);
    }
    peerOverviews.value.set(source, { routes, stale: data.stale });
    return data;
  };
  try {
    const requestedAt = Date.now();
    const preview = await read(false);
    if (online && preview && (preview.stale || (force && preview.fetchedAt < requestedAt))) await read(true);
    return true;
  } catch (error) {
    if (caller.aborted) return false;
    if (previewAccessDenied((error as { status?: number }).status)) {
      peerOverviews.value.delete(source);
      return true;
    }
    const previous = peerOverviews.value.get(source);
    if (previous) peerOverviews.value.set(source, { ...previous, stale: true });
    return false;
  }
}

// Only connection cards show these flows. A cached card can start immediately,
// and a cold catalog need only deliver its first nonempty page.
const overviewWatches = new Map<string, () => void>();
const waitingOverviews = new Set<() => Promise<void>>();
const peerConcurrency = 3;
let activeOverviews = 0;

function pumpOverviews() {
  for (const read of waitingOverviews) {
    if (activeOverviews >= peerConcurrency) break;
    waitingOverviews.delete(read);
    activeOverviews++;
    void read().finally(() => {
      activeOverviews--;
      pumpOverviews();
    });
  }
}

function watchPeerOverview(source: string, online: boolean, force: boolean) {
  overviewWatches.get(source)?.();
  let complete = false;
  let managerId = store.meta.managerInstanceId;
  const current = () => {
    // The first identity can arrive after mounting. Later Managers must establish their own trust.
    managerId ||= store.meta.managerInstanceId;
    return managerId === store.meta.managerInstanceId;
  };
  const stop = watch(() => {
    if (!current()) return "retired";
    if (!roles.catalogFor(source).items.length) return "empty";
    return chatOpen.value ? "chat" : "cards";
  },
    (mode, _previous, onCleanup) => {
      if (mode === "empty") {
        peerOverviews.value.delete(source);
        complete = false;
      }
      if (mode !== "cards" || complete) return;
      const controller = new AbortController();
      const read = async () => {
        if (!current() || controller.signal.aborted) return;
        const loaded = await loadPeerOverview(source, online, force, controller.signal);
        if (!controller.signal.aborted && current()) complete = loaded;
      };
      onCleanup(() => {
        waitingOverviews.delete(read);
        controller.abort();
      });
      waitingOverviews.add(read);
      pumpOverviews();
    }, { immediate: true, flush: "sync" });
  overviewWatches.set(source, stop);
}

function stopDiscovery() {
  discovery?.abort();
  for (const stop of overviewWatches.values()) stop();
  overviewWatches.clear();
}

async function loadComputer(source: string, force: boolean, signal?: AbortSignal, online = true): Promise<void> {
  if (signal?.aborted || (!source && !localRoles.value)) return;
  if (source && !online) {
    roles.restoreCatalogPreview(source);
    watchPeerOverview(source, false, false);
    return;
  }
  const timeout = AbortSignal.timeout(getTimeoutMs("webgui.persona.remote", 25000));
  const remoteSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const options = { signal: source ? remoteSignal : undefined, connect: false };
  const read = force ? roles.loadCatalog(source, options) : roles.ensureCatalog(source, options);
  // Each catalog has its own status and retry. One failure does not affect the other computers.
  if (source) watchPeerOverview(source, online, force);
  await read.catch(() => {});
}

async function loadComputers(force = false): Promise<void> {
  stopDiscovery();
  const controller = new AbortController();
  discovery = controller;
  const { signal } = controller;
  void loadComputer("", force);
  devicesLoading.value = true;
  devicesError.value = "";
  try {
    const peers = await remotePersonaClient.catalogDevices(signal);
    signal.throwIfAborted();
    const trustedPeers = peers.filter(peer => peer.trusted && personaSourceKey(store.meta, peer.deviceId));
    const trustedIds = new Set(trustedPeers.map(peer => peer.deviceId));
    for (const device of [...cachedDevices.value, ...devices.value]) {
      if (!trustedIds.has(device.deviceId)) {
        roles.forgetCatalogPreview(device.deviceId);
        peerOverviews.value.delete(device.deviceId);
      }
    }
    devices.value = peers;
    cachedDevices.value = [];
    rememberRoleDevices(trustedPeers);
  } catch (error) {
    if (!signal.aborted) {
      if (error instanceof RemotePersonaReadError && error.state === "unauthorized") {
        for (const device of [...cachedDevices.value, ...devices.value]) roles.forgetCatalogPreview(device.deviceId);
        cachedDevices.value = [];
        devices.value = [];
        peerOverviews.value.clear();
        rememberRoleDevices(undefined);
      }
      devicesError.value = userFacingError(error);
    }
    return;
  } finally {
    if (!signal.aborted) devicesLoading.value = false;
  }

  const sources = computers.value.filter(computer => computer.source && computer.trusted);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(peerConcurrency, sources.length) }, async () => {
    while (!signal.aborted && next < sources.length) {
      const computer = sources[next++];
      await loadComputer(computer.source, force, signal, computer.online);
    }
  }));
}

if (localRoles.value) roles.restoreCatalogPreview("");
watch(localRoles, active => {
  if (active) void loadComputer("", true);
  else roles.invalidateCatalog("");
}, { flush: "sync" });
for (const device of cachedDevices.value) roles.restoreCatalogPreview(device.deviceId);
onMounted(() => void loadComputers());
watch(() => roles.catalogRefreshRevision, () => {
  void loadComputers(true);
  refreshChatPreviews();
});
watch(() => store.meta.managerInstanceId, (_id, previous) => {
  if (!previous) return;
  devices.value = [];
  cachedDevices.value = [];
  peerOverviews.value.clear();
  resetChatPreviews();
  void loadComputers();
});
onBeforeUnmount(stopDiscovery);

onBeforeUnmount(registerPageSaveAction({
  dirty: computed(() => store.dirty),
  ready: computed(() => !store.loading),
  saving: computed(() => store.saving),
  save: () => store.saveChangedRoutes()
}));

async function runGatewayAction(id: string, action: "start" | "stop" | "restart"): Promise<void> {
  if (!id || gatewayActionId.value || transitioningGatewayIds.value.has(id)) return;
  gatewayActionId.value = `${id}:${action}`;
  gatewayActionError.value = "";
  try {
    await store.actionGateway(id, action);
  } catch (error) {
    gatewayActionError.value = userFacingError(error);
  } finally {
    gatewayActionId.value = "";
  }
}

async function deleteGateway(gateway: GatewayDefinition): Promise<void> {
  if (deletingGatewayId.value) return;
  const name = store.configNameFor(gateway);
  const confirmed = await confirmDialog({
    tone: "danger",
    title: translateText(`删除路由配置「${name}」？`),
    message: translateText("只会删除 adapterConfig.json 并停止该路由，历史消息和日志会保留在路由目录里。"),
    confirmText: translateText("删除"),
    cancelText: translateText("取消")
  });
  if (!confirmed) return;
  deletingGatewayId.value = gateway.id;
  gatewayActionError.value = "";
  try {
    await store.deleteGateway(gateway.id);
  } catch (error) {
    gatewayActionError.value = userFacingError(error);
  } finally {
    deletingGatewayId.value = "";
  }
}

</script>

<template>
  <div class="page-shell role-list-page" :class="{ 'role-chat-page': chatOpen }">
    <RoleChatWorkspace v-if="chatOpen" :roles="chatRoles" :loading="catalogsLoading">
      <template #notice>
        <v-alert v-if="devicesError" type="warning" variant="tonal" density="compact">
          {{ devicesError }}
          <v-btn variant="text" size="small" @click="loadComputers(true)">{{ t("重试") }}</v-btn>
        </v-alert>
        <template v-for="group in groups" :key="group.source ?? 'other-routes'">
          <v-alert v-if="group.catalog?.error && group.online" type="warning" variant="tonal" density="compact">
            <span data-no-i18n>{{ group.title }}</span> · {{ group.catalog.error }}
            <v-btn variant="text" size="small" @click="loadComputer(group.source ?? '', true, discovery?.signal)">{{ t("重试") }}</v-btn>
          </v-alert>
        </template>
      </template>
    </RoleChatWorkspace>
    <template v-else>
      <v-alert v-if="gatewayActionError" type="error" variant="tonal">{{ gatewayActionError }}</v-alert>
      <TransitionGroup v-if="cards.length" name="rr-list" tag="div" class="route-card-grid">
        <v-card v-for="card in cards" :key="card.cardKey" class="app-card glass-card route-card">
          <div class="route-card-head">
            <div class="route-card-identity">
              <PersonaAvatar :role-id="card.role?.roleId || card.routes[0]?.agentRoleId || ''" :avatar-url="card.role?.avatarUrl" :size="40" />
              <div class="route-card-copy">
                <div class="route-card-title">
                  <span class="route-card-name" data-no-i18n :title="card.role?.title || card.role?.roleId || store.configNameFor(card.routes[0])">{{ card.role?.title || card.role?.roleId || store.configNameFor(card.routes[0]) }}</span>
                  <RoleDeviceTag v-if="card.role" :name="card.device" :status="t(card.status)" />
                </div>
                <div v-if="card.role?.error" class="route-card-subtitle" :title="card.role.error">{{ card.role.error }}</div>
                <div v-else-if="card.role && card.role.title !== card.role.roleId" class="route-card-subtitle" data-no-i18n>{{ card.role.roleId }}</div>
                <div v-else-if="!card.role && card.routes[0]?.agentRoleId" class="route-card-subtitle" data-no-i18n>{{ card.routes[0].agentRoleId }}</div>
              </div>
            </div>
            <div v-if="card.routes.length || (configPage && card.role && !card.role.error && !card.unavailable)" class="route-card-tools">
              <v-menu location="bottom end" :close-on-content-click="false">
                <template #activator="{ props }">
                  <v-btn
                    v-bind="props"
                    icon="mdi-dots-horizontal"
                    variant="text"
                    size="small"
                    :title="t('更多操作')"
                    :aria-label="t('更多操作')"
                  />
                </template>
                <v-card class="route-card-menu">
                  <v-list v-if="configPage && card.role && !card.role.error && !card.unavailable" density="compact">
                    <v-list-item prepend-icon="mdi-account-heart-outline" :title="t('角色配置')"
                      :to="roleConfigLocation(card.role.roleId, card.source)" />
                  </v-list>
                  <div v-for="gw in card.routes" :key="gw.id" class="route-card-route">
                    <div class="route-card-subtitle route-card-route-name" data-no-i18n>{{ store.configNameFor(gw) }}</div>
                    <div v-if="gatewayAdapterTypes(gw).length" class="route-card-connectors">
                      <span
                        v-for="type in gatewayAdapterTypes(gw)"
                        :key="type"
                        :title="t(endpointCatalog.get(type)?.title || adapterLabel(type))"
                        :aria-label="t(endpointCatalog.get(type)?.title || adapterLabel(type))"
                        role="img"
                      >
                        <MessageConnectorIcon :endpoint="type" :fallback="endpointCatalog.get(type)?.icon || fallbackIcons[type] || 'mdi-connection'" :size="26" />
                      </span>
                    </div>
                    <div class="route-card-actions">
                      <v-btn
                        icon="mdi-restart"
                        size="small"
                        variant="text"
                        :title="t('重启此路由')"
                        :aria-label="t('重启此路由')"
                        :loading="gatewayActionId === `${gw.id}:restart`"
                        :disabled="Boolean(gatewayActionId) || transitioningGatewayIds.has(gw.id)"
                        @click="runGatewayAction(gw.id, 'restart')"
                      />
                      <v-btn
                        v-if="adaptersPage"
                        icon="mdi-connection"
                        size="small"
                        variant="text"
                        :title="t('打开消息连接器配置')"
                        :aria-label="t('打开消息连接器配置')"
                        :to="routeScopedAdaptersPath(store.configNameFor(gw))"
                      />
                      <v-btn
                        icon="mdi-delete"
                        size="small"
                        variant="text"
                        color="error"
                        :title="t('删除路由配置')"
                        :aria-label="t('删除路由配置')"
                        :loading="deletingGatewayId === gw.id"
                        :disabled="Boolean(deletingGatewayId)"
                        @click="deleteGateway(gw)"
                      />
                    </div>
                  </div>
                </v-card>
              </v-menu>
            </div>
          </div>
          <div v-if="card.routeStatus" class="route-card-flow route-card-state">
            <v-icon :icon="card.routeStatus.icon" size="16" aria-hidden="true" />
            <span>{{ t(card.routeStatus.text) }}</span>
          </div>
          <ul v-else class="route-card-flow route-flow-list" :aria-label="t('消息路线')">
            <template v-for="{ key, flow, gateway } in card.flowEntries" :key="key">
              <li v-if="flow.routeDisabled" class="route-flow-disabled">
                <v-icon icon="mdi-pause-circle-outline" size="16" aria-hidden="true" />
                <span class="route-flow-disabled-name" data-no-i18n :title="flow.routeId">{{ flow.routeId }}</span>
                <span>{{ t("路由已停用") }}</span>
              </li>
              <li
                v-else
                class="route-flow"
                :class="{ 'route-flow--paused': flow.inputsPaused || flow.agent?.paused, 'route-flow--incomplete': !flow.agent || !flow.endpoints.length }"
                :aria-label="flowLabel(flow)"
              >
                <RouteInputSummary v-if="flow.endpoints.length" :flow="flow" :title-for="endpointTitle" :icon-for="endpointIcon" />
                <router-link v-else-if="gateway && messagePage" class="route-add-input" :to="{ path: messagePage, query: { add: '1' } }">
                  <v-icon icon="mdi-plus" size="16" />{{ t("添加消息端") }}
                </router-link>
                <span v-else class="route-flow-empty">{{ t("暂无消息入口") }}</span>
                <span class="route-flow-wire" aria-hidden="true"><v-icon icon="mdi-chevron-right" size="16" /></span>
                <span v-if="flow.agent" class="route-flow-agent" :class="{ 'route-flow-agent--paused': flow.agent.paused }" :title="agentTooltip(flow.agent)">
                  <AgentAvatar :provider="flow.agent.provider" :size="18" />
                  <span class="route-flow-agent-copy">
                    <span class="route-flow-agent-name" data-no-i18n>{{ compactAgentTitle(flow.agent.provider) }}</span>
                    <span v-if="flow.agent.sessionName || flow.agent.remote" class="route-flow-agent-session" data-no-i18n>{{ flow.agent.sessionName || t("远端 Agent") }}</span>
                  </span>
                </span>
                <span v-else class="route-flow-empty route-flow-empty--agent">{{ t("未选择 Agent") }}</span>
                <span v-if="flowStatuses(flow).length" class="route-flow-statuses">
                  <RrStatusBadge v-for="status in flowStatuses(flow)" :key="status" :label="t(status)" tone="warning" size="small" :dot="false" />
                </span>
              </li>
            </template>
          </ul>
          <v-btn v-if="card.role && !card.role.error" v-intersect="(onScreen: boolean) => setVisible(card.cardKey, onScreen)"
            class="route-card-history" :to="chatLink(card.role.roleId, card.source)"
            :rounded="false" variant="text" height="36" size="small" block prepend-icon="mdi-message-text-outline" :aria-label="t('聊天记录')">
            <span v-if="previews.get(card.cardKey)?.latest?.text" class="route-card-preview"
              :title="previews.get(card.cardKey)?.latest?.text" data-no-i18n>{{ previews.get(card.cardKey)?.latest?.text }}</span>
            <span v-else class="route-card-preview route-card-preview--status">{{ chatPreviewStatus(card.cardKey, card.unavailable) }}</span>
            <time v-if="cardChatTimes.get(card.cardKey)" class="route-card-preview-time" data-no-i18n
              :datetime="previews.get(card.cardKey)?.latest?.receivedAt">{{ cardChatTimes.get(card.cardKey) }}</time>
          </v-btn>
        </v-card>
      </TransitionGroup>
      <div v-if="catalogsLoading && !cards.length" role="status" :aria-label="t('加载中')">
        <RrSkeleton variant="cards" :lines="3" />
      </div>
      <RrEmptyState v-else-if="emptyState" compact :icon="emptyState.icon" :title="emptyState.title" />
      <template v-for="group in groups" :key="group.source ?? 'other-routes'">
        <v-alert v-if="group.catalog?.error && group.online" type="warning" variant="tonal" density="compact">
          <span data-no-i18n>{{ group.title }}</span> · {{ group.catalog.error }}
          <v-btn variant="text" size="small" @click="loadComputer(group.source ?? '', true, discovery?.signal)">{{ t("重试") }}</v-btn>
        </v-alert>
      </template>
      <v-alert v-if="devicesError" type="warning" variant="tonal" density="compact">
        {{ devicesError }}
        <v-btn variant="text" size="small" @click="loadComputers(true)">{{ t("重试") }}</v-btn>
      </v-alert>
    </template>
  </div>
</template>

<style scoped>
.role-list-page {
  container-type: inline-size;
}

.route-card-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: start;
  gap: 14px;
}

@container (min-width: 700px) {
  .route-card-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@container (min-width: 1050px) {
  .route-card-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}

.role-chat-page {
  grid-template-rows: minmax(0, 1fr);
  /* The shell measures the entire header, including the page tabs. */
  height: var(--rr-content-height, calc(100dvh - 88px));
  min-height: 0;
  padding-bottom: max(12px, env(safe-area-inset-bottom));
}
@media (max-height: 620px) {
  .role-chat-page { padding-bottom: max(6px, env(safe-area-inset-bottom)); }
}

.route-card-head,
.route-card-identity,
.route-card-tools,
.route-card-connectors,
.route-card-actions {
  display: flex;
  align-items: center;
  min-width: 0;
}

.route-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  container-type: inline-size;
  padding: 14px 16px 6px !important;
  transition: border-color var(--rr-duration-base) var(--rr-ease-out), box-shadow var(--rr-duration-base) var(--rr-ease-out), transform var(--rr-duration-base) var(--rr-ease-out);
}

.route-card:hover {
  border-color: var(--rr-accent-border) !important;
  transform: translateY(-1px);
}

.route-card-head {
  gap: 8px;
  min-height: 40px;
}

.route-card-identity {
  flex: 1;
  gap: 9px;
}

.route-card-name,
.route-card-subtitle {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.route-card-copy {
  flex: 1;
  min-width: 0;
}

.route-card-title {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--rr-heading);
  font-size: 15px;
  font-weight: 600;
  line-height: 20px;
}

.route-card-subtitle {
  margin-top: 1px;
  color: var(--rr-muted-soft);
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
}

.route-card-flow {
  min-height: 32px;
  min-width: 0;
  margin: 0;
  padding: 0;
}

.v-btn.route-card-history {
  grid-template-columns: max-content minmax(0, 1fr) max-content;
  flex: none;
  padding-inline: 0;
  border-top: 1px solid var(--rr-border-faint);
  border-radius: 0;
  color: var(--rr-muted);
  font-size: var(--rr-text-xs);
  font-weight: var(--rr-weight-regular);
  letter-spacing: normal;
}

.route-card-history :deep(.v-btn__content) {
  min-width: 0;
  width: 100%;
  justify-content: space-between;
  gap: 8px;
}

.route-card-preview {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: start;
}

.route-card-preview--status,
.route-card-preview-time {
  color: var(--rr-muted-soft);
}

.route-card-preview-time {
  flex: 0 0 auto;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.route-card-state {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--rr-muted-soft);
  font-size: 12px;
  line-height: 18px;
}

.route-card-tools {
  flex: 0 0 auto;
  gap: 4px;
}

/* One line per Route: message sources → Agent. Mirrors how a message actually travels. */
.route-flow-list {
  display: grid;
  gap: 4px;
  list-style: none;
}

.route-flow {
  display: grid;
  grid-template-columns: minmax(0, max-content) minmax(16px, 1fr) fit-content(40%);
  align-items: center;
  gap: 6px;
  min-height: 32px;
}

.route-add-input {
  display: inline-flex;
  align-items: center;
  min-height: 32px;
  gap: 4px;
  color: var(--rr-accent-text);
  font-size: var(--rr-text-sm);
  text-decoration: none;
}

.route-add-input:hover {
  text-decoration: underline;
}

.route-flow-wire {
  display: flex;
  align-items: center;
  color: var(--rr-muted-faint);
}

.route-flow-wire::before {
  content: "";
  flex: 1;
  border-top: 1px solid var(--rr-border);
}

.route-flow-agent {
  display: flex;
  justify-self: start;
  max-width: 100%;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.route-flow-agent--paused {
  opacity: .55;
  filter: grayscale(1);
}

.route-flow-agent-copy {
  display: flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
  line-height: 1.25;
}

.route-flow-agent-name,
.route-flow-agent-session {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.route-flow-agent-name {
  flex-shrink: 0;
  max-width: 100%;
  color: var(--rr-heading);
  font-size: var(--rr-text-sm);
  font-weight: 600;
}

.route-flow-agent-session {
  color: var(--rr-muted-soft);
  font-size: 11px;
}

@container (max-width: 315px) {
  .route-flow-agent-session { display: none; }
}

.route-flow-agent-session::before {
  content: "·";
  margin-inline-end: 4px;
}

.route-flow-empty {
  color: var(--rr-muted-soft);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.route-flow--incomplete .route-flow-empty--agent {
  color: var(--rr-warning-text);
  font-weight: 600;
}

.route-flow-disabled {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--rr-muted-soft);
  font-size: 11px;
  white-space: nowrap;
}

.route-flow-disabled-name {
  overflow: hidden;
  text-overflow: ellipsis;
}

.route-flow--incomplete .route-flow-wire,
.route-flow--paused .route-flow-wire {
  opacity: .55;
}

.route-flow-statuses {
  display: flex;
  grid-column: 1 / -1;
  flex-wrap: wrap;
  gap: 4px;
}

.route-card-menu {
  width: min(270px, calc(100vw - 32px));
  max-height: 60vh;
  overflow: auto;
}

.route-card-route {
  display: grid;
  gap: 6px;
  padding: 12px;
}

.route-card-route + .route-card-route {
  border-top: 1px solid rgba(var(--v-theme-on-surface), .12);
}

.route-card-route-name {
  white-space: normal;
  overflow-wrap: anywhere;
}

.route-card-connectors {
  gap: 6px;
  flex-wrap: wrap;
}

.route-card-actions {
  gap: 4px;
}
</style>

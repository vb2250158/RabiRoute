<script setup lang="ts">
import { translateText, useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { useRoleStore, type RoleSummary } from "../../../../../ribiwebgui/src/stores/roleStore";
import PersonaAvatar from "../../../../../ribiwebgui/src/components/PersonaAvatar.vue";
import AgentAvatar from "../../../../../ribiwebgui/src/components/AgentAvatar.vue";
import MessageConnectorIcon from "../../../io.rabiroute.manager.message-adapter-control/web/components/MessageConnectorIcon.vue";
import { agentAvatarPresentation } from "../../../../../ribiwebgui/src/agentAdapters/agentAvatarPresentation";
import { routeFlow, type RouteFlow } from "../../src/manager/roleRouteFlow";
import type { PeerRoleOverview } from "../../src/manager/peerRoleOverviews";
import { messageEndpointCatalog } from "../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCatalog";
import { registerPageSaveAction } from "../../../../../ribiwebgui/src/pageSaveAction";
import { pluginCatalogStore } from "../../../../../ribiwebgui/src/pluginCatalogStore";
import { roleConfigPath } from "../../../../../ribiwebgui/src/roleScopedNavigation";
import { routeScopedAdaptersPath } from "../../../../../ribiwebgui/src/routeScopedNavigation";
import type { GatewayDefinition } from "../../../../../ribiwebgui/src/types";
import { adapterLabel, gatewayAdapterTypes } from "../../../../../ribiwebgui/src/utils/gatewayHelpers";
import { personaSourceKey } from "../../../io.rabiroute.manager.persona/web/persona/personaSourcePresentation";
import { RemotePersonaReadError, remotePersonaClient, type PersonaSourceDevice } from "../../../io.rabiroute.manager.persona/web/persona/remotePersonaReference";
import { getTimeoutMs } from "../../../../../ribiwebgui/src/timeoutSettingsClient";
import { previewAccessDenied, readPreview, writePreview } from "../../../../../ribiwebgui/src/readPreviewCache";
import { roleRequest } from "../../../../../ribiwebgui/src/roleConfigurationClient";

const store = useGatewayStore();
const roles = useRoleStore();
const { t } = useI18n();
const devicePreviewKey = ["role-catalog-computers"];
const cachedDevices = ref<Pick<PersonaSourceDevice, "deviceId" | "name">[]>(readPreview(devicePreviewKey) ?? []);
const devices = ref<PersonaSourceDevice[]>([]);
const devicesLoading = ref(false);
const devicesError = ref("");
const peerOverviews = ref(new Map<string, { routes: Map<string, RouteFlow[]>; stale: boolean }>());
let discovery: AbortController | undefined;
const gatewayActionId = ref("");
const gatewayActionError = ref("");
const deletingGatewayId = ref("");

type RoleCard = { key: string; role?: RoleSummary; routes: GatewayDefinition[]; peerFlows?: readonly RouteFlow[] };

const computers = computed(() => {
  const name = store.meta.rabiName?.trim() || store.meta.computerName?.trim();
  return [
    { source: "", title: name ? `${t("本机")} · ${name}` : t("本机"), unavailable: "", trusted: true, online: true },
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
  const computerGroups = computers.value.map(computer => {
    const catalog = roles.catalogFor(computer.source);
    const overview = peerOverviews.value.get(computer.source);
    const routeOverviewReady = computer.source
      ? overview?.stale === false
      : Boolean(store.routeCatalogRevisionHash && !store.loading && !store.error);
    const cards: RoleCard[] = computer.trusted ? catalog.items.map(role => ({
      key: role.roleId, role, routes: [], peerFlows: overview?.routes.get(role.roleId)
    })) : [];
    return { ...computer, catalog, cards, routeOverviewReady, overviewStale: overview?.stale, byRoleId: new Map(cards.map(card => [card.key, card])) };
  });
  const bySource = new Map(computerGroups.map(group => [group.source, group]));
  const otherRoutes: RoleCard[] = [];
  for (const gateway of store.gateways) {
    const source = personaSourceKey(store.meta, gateway.agentRoleDeviceId || "");
    const group = bySource.get(source);
    const card = group?.byRoleId.get(gateway.agentRoleId || "");
    if (card) card.routes.push(gateway);
    else if (!gateway.agentRoleId || (group ? group.catalog.loaded || group.catalog.error || group.unavailable : !devicesLoading.value)) {
      otherRoutes.push({ key: gateway.id, routes: [gateway] });
    }
  }
  return [...computerGroups, ...(otherRoutes.length ? [{
    source: null, title: t("其他路由"), unavailable: "", catalog: null, routeOverviewReady: true, overviewStale: false, cards: otherRoutes
  }] : [])].map(group => ({
    ...group,
    cards: group.cards.map(card => {
      const flowEntries = flowsFor(card);
      return { ...card, flowEntries, routeStatus: cardRouteStatus(flowEntries, group.routeOverviewReady) };
    })
  }));
});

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
function flowsFor(card: RoleCard): Array<{ key: string; flow: RouteFlow }> {
  return [
    ...card.routes.map(route => ({ key: `local:${route.id}`, flow: routeFlow(route) })),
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

function flowInputTooltip(flow: RouteFlow, item: RouteFlow["endpoints"][number]): string {
  const name = endpointTitle(item.type);
  const status = item.paused ? ` · ${t("已暂停接收")}` : "";
  const names = item.type === "automation" ? flow.automationNames : undefined;
  return names?.length ? `${name}${status}\n${names.join("\n")}` : name + status;
}

async function loadPeerOverview(source: string, online: boolean, force: boolean, caller?: AbortSignal): Promise<void> {
  const endpoint = `/api/rabilink/peer/role-overview/${encodeURIComponent(source)}`;
  const read = async (refresh: boolean) => {
    const timeout = AbortSignal.timeout(getTimeoutMs("webgui.persona.remote", 25000));
    const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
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
  } catch (error) {
    if (caller?.aborted) return;
    if (previewAccessDenied((error as { status?: number }).status)) peerOverviews.value.delete(source);
    else {
      const previous = peerOverviews.value.get(source);
      if (previous) peerOverviews.value.set(source, { ...previous, stale: true });
    }
  }
}

async function loadComputer(source: string, force: boolean, signal?: AbortSignal, online = true): Promise<void> {
  if (source && !online) {
    roles.restoreCatalogPreview(source);
    await loadPeerOverview(source, false, false, signal);
    return;
  }
  const timeout = AbortSignal.timeout(getTimeoutMs("webgui.persona.remote", 25000));
  const remoteSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const options = { signal: source ? remoteSignal : undefined, connect: false };
  const read = force ? roles.loadCatalog(source, options) : roles.ensureCatalog(source, options);
  // Each catalog has its own status and retry. One failure does not affect the other computers.
  await Promise.all([read.catch(() => {}), source ? loadPeerOverview(source, online, force, signal) : undefined]);
}

async function loadComputers(force = false): Promise<void> {
  discovery?.abort();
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
    writePreview(devicePreviewKey, trustedPeers.map(({ deviceId, name }) => ({ deviceId, name })));
  } catch (error) {
    if (!signal.aborted) {
      if (error instanceof RemotePersonaReadError && error.state === "unauthorized") {
        for (const device of [...cachedDevices.value, ...devices.value]) roles.forgetCatalogPreview(device.deviceId);
        cachedDevices.value = [];
        devices.value = [];
        peerOverviews.value.clear();
        writePreview(devicePreviewKey, undefined);
      }
      devicesError.value = userFacingError(error);
    }
    return;
  } finally {
    if (!signal.aborted) devicesLoading.value = false;
  }

  const sources = computers.value.filter(computer => computer.source && computer.trusted);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(3, sources.length) }, async () => {
    while (!signal.aborted && next < sources.length) {
      const computer = sources[next++];
      await loadComputer(computer.source, force, signal, computer.online);
    }
  }));
}

roles.restoreCatalogPreview("");
for (const device of cachedDevices.value) roles.restoreCatalogPreview(device.deviceId);
onMounted(() => void loadComputers());
watch(() => roles.catalogRefreshRevision, () => void loadComputers(true));
watch(() => store.meta.managerInstanceId, (_id, previous) => {
  if (!previous) return;
  devices.value = [];
  cachedDevices.value = [];
  peerOverviews.value.clear();
  void loadComputers();
});
onBeforeUnmount(() => discovery?.abort());

onBeforeUnmount(registerPageSaveAction({
  dirty: computed(() => store.dirty),
  ready: computed(() => !store.loading),
  saving: computed(() => store.saving),
  save: () => store.saveChangedRoutes()
}));

async function runGatewayAction(id: string, action: "start" | "stop" | "restart"): Promise<void> {
  if (!id || gatewayActionId.value) return;
  gatewayActionId.value = `${id}:${action}`;
  gatewayActionError.value = "";
  try {
    await store.actionGateway(id, action);
  } catch (error) {
    gatewayActionError.value = userFacingError(error);
  } finally {
    window.setTimeout(() => {
      gatewayActionId.value = "";
    }, action === "restart" ? 1000 : 700);
  }
}

async function deleteGateway(gateway: GatewayDefinition): Promise<void> {
  if (deletingGatewayId.value) return;
  const name = store.configNameFor(gateway);
  const confirmed = window.confirm(translateText(`删除路由配置「${name}」？\n\n只会删除 adapterConfig.json 并停止该路由，历史消息和日志会保留在路由目录里。`));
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
  <div class="page-shell role-list-page">
    <div class="page-header">
      <h1 class="page-title">{{ t("角色列表") }}</h1>
    </div>

    <v-alert v-if="gatewayActionError" type="error" variant="tonal">{{ gatewayActionError }}</v-alert>
    <section v-for="group in groups" :key="group.source ?? 'other-routes'" class="role-computer-group">
        <header class="role-computer-heading">
          <h2 data-no-i18n>{{ group.title }}</h2>
          <span v-if="group.unavailable || group.catalog?.cached || group.overviewStale">{{ t(group.unavailable || "上次读取") }}</span>
        </header>
        <v-progress-linear v-if="group.catalog && !group.cards.length && !group.unavailable && (group.catalog.loading || (!group.catalog.loaded && !group.catalog.error))" indeterminate color="secondary" :aria-label="t('加载中')" />
        <v-alert v-if="group.catalog?.error && group.online !== false" :type="group.catalog.partial ? 'warning' : 'error'" variant="tonal" density="compact">
          {{ group.catalog.error }}
          <v-btn variant="text" size="small" @click="loadComputer(group.source ?? '', true, discovery?.signal)">{{ t("重试") }}</v-btn>
        </v-alert>
        <div v-if="group.catalog?.loaded && !group.cards.length && !group.unavailable" class="role-computer-empty">{{ t("暂无角色") }}</div>
        <div v-if="group.cards.length" class="route-card-grid">
          <v-card
            v-for="card in group.cards"
            :key="card.key"
            class="app-card glass-card route-card"
          >
            <div class="route-card-head">
            <component
              :is="card.role && !card.role.error && !group.unavailable ? 'RouterLink' : 'div'"
              :to="card.role && !card.role.error && !group.unavailable ? { path: roleConfigPath(card.role.roleId), query: group.source ? { source: group.source } : {} } : undefined"
              class="route-card-identity"
            >
              <PersonaAvatar :role-id="card.role?.roleId || card.routes[0]?.agentRoleId || ''" :avatar-url="card.role?.avatarUrl" :size="36" />
              <div class="route-card-copy">
                <div class="route-card-title" data-no-i18n :title="card.role?.title || card.role?.roleId || store.configNameFor(card.routes[0])">{{ card.role?.title || card.role?.roleId || store.configNameFor(card.routes[0]) }}</div>
                <div v-if="card.role?.error" class="route-card-subtitle" :title="card.role.error">{{ card.role.error }}</div>
                <div v-else-if="card.role && card.role.title !== card.role.roleId" class="route-card-subtitle" data-no-i18n>{{ card.role.roleId }}</div>
                <div v-else-if="!card.role && card.routes[0]?.agentRoleId" class="route-card-subtitle" data-no-i18n>{{ card.routes[0].agentRoleId }}</div>
              </div>
              <v-icon v-if="card.role && !card.role.error && !group.unavailable" class="route-card-chevron ms-auto" icon="mdi-chevron-right" size="18" aria-hidden="true" />
            </component>
            <div v-if="card.routes.length" class="route-card-tools">
              <v-menu location="bottom end" :close-on-content-click="false">
                <template #activator="{ props }">
                  <v-btn
                    v-bind="props"
                    icon="mdi-dots-horizontal"
                    variant="text"
                    size="small"
                    :title="t('路由操作')"
                    :aria-label="t('路由操作')"
                  />
                </template>
                <v-card class="route-card-menu">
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
                        :disabled="Boolean(gatewayActionId)"
                        @click="runGatewayAction(gw.id, 'restart')"
                      />
                      <v-btn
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
            <div v-if="card.routeStatus" class="route-card-footer route-card-state">
              <v-icon :icon="card.routeStatus.icon" size="16" aria-hidden="true" />
              <span>{{ t(card.routeStatus.text) }}</span>
            </div>
            <ul v-else class="route-card-footer route-flow-list" :aria-label="t('消息路线')">
              <template v-for="{ key, flow } in card.flowEntries" :key="key">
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
                  <span class="route-flow-sources">
                    <span
                      v-for="item in flow.endpoints"
                      :key="item.type"
                      class="route-flow-source"
                      :class="{ 'route-flow-source--paused': item.paused }"
                      :title="flowInputTooltip(flow, item)"
                    >
                      <MessageConnectorIcon :endpoint="item.type" :fallback="endpointIcon(item.type)" :size="18" />
                      <span v-if="item.type === 'automation' && flow.endpoints.length === 1">{{ endpointTitle(item.type) }}</span>
                    </span>
                    <span v-if="!flow.endpoints.length" class="route-flow-empty">{{ t("暂无消息入口") }}</span>
                  </span>
                  <v-icon class="route-flow-wire" icon="mdi-arrow-right" size="15" aria-hidden="true" />
                  <span v-if="flow.agent" class="route-flow-agent" :class="{ 'route-flow-agent--paused': flow.agent.paused }" :title="agentTooltip(flow.agent)">
                    <AgentAvatar :provider="flow.agent.provider" :size="18" />
                    <span class="route-flow-agent-copy">
                      <span class="route-flow-agent-name" data-no-i18n>{{ compactAgentTitle(flow.agent.provider) }}</span>
                      <span v-if="flow.agent.sessionName || flow.agent.remote" class="route-flow-agent-session" data-no-i18n>{{ flow.agent.sessionName || t("远端 Agent") }}</span>
                    </span>
                  </span>
                  <span v-else class="route-flow-empty route-flow-empty--agent">{{ t("未选择 Agent") }}</span>
                  <span v-if="flowStatuses(flow).length" class="route-flow-statuses">
                    <span v-for="status in flowStatuses(flow)" :key="status" class="route-flow-badge">{{ t(status) }}</span>
                  </span>
                </li>
              </template>
            </ul>
          </v-card>
        </div>
    </section>
    <v-progress-linear v-if="devicesLoading && !devices.length" indeterminate color="secondary" :aria-label="t('加载中')" />
    <v-alert v-if="devicesError" type="warning" variant="tonal" density="compact">
      {{ devicesError }}
      <v-btn variant="text" size="small" @click="loadComputers(true)">{{ t("重试") }}</v-btn>
    </v-alert>
  </div>
</template>

<style scoped>
.role-list-page {
  container-type: inline-size;
}

.route-card-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-auto-rows: 1fr;
  gap: 14px;
}

@container (min-width: 620px) {
  .route-card-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@container (min-width: 940px) {
  .route-card-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}

.role-computer-group {
  display: grid;
  gap: 10px;
}

.role-computer-heading {
  display: flex;
  align-items: baseline;
  gap: 10px;
  color: var(--rr-muted-soft);
  font-size: 12px;
}

.role-computer-heading h2 {
  margin: 0;
  font-size: 16px;
  color: var(--rr-heading);
  overflow-wrap: anywhere;
}

.role-computer-empty {
  color: var(--rr-muted-soft);
  font-size: 13px;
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
  min-height: 98px;
  padding: 10px 14px !important;
  transition: border-color var(--rr-duration-base, .2s) ease, box-shadow var(--rr-duration-base, .2s) ease;
}

.route-card:hover {
  border-color: var(--rr-accent-border) !important;
}

.route-card-head {
  gap: 8px;
  min-height: 40px;
}

.route-card-identity {
  flex: 1 1 0;
  gap: 9px;
  color: inherit;
  text-decoration: none;
}

.route-card-chevron {
  flex: 0 0 auto;
  color: var(--rr-muted-faint);
  transition: transform var(--rr-duration-base, .2s) ease, color var(--rr-duration-base, .2s) ease;
}

a.route-card-identity:hover .route-card-chevron,
a.route-card-identity:focus-visible .route-card-chevron {
  color: var(--rr-accent-text);
  transform: translateX(2px);
}

a.route-card-identity:hover .route-card-title,
a.route-card-identity:focus-visible .route-card-title {
  color: rgb(var(--v-theme-secondary));
}

.route-card-title,
.route-card-subtitle {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.route-card-copy {
  min-width: 0;
}

.route-card-title {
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

.route-card-footer {
  min-height: 28px;
  margin: auto 0 0;
  padding: 3px 8px;
  border: 1px solid var(--rr-border-faint);
  border-radius: var(--rr-radius-m);
  background: var(--rr-subtle);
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
  grid-template-columns: fit-content(58%) 15px minmax(0, 1fr);
  align-items: center;
  gap: 6px;
  min-height: 20px;
}

.route-flow-sources {
  display: flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  flex-wrap: wrap;
}

.route-flow-source {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
  border-radius: 7px;
  color: var(--rr-muted-soft);
  font-size: 11px;
}

.route-flow-source--paused {
  opacity: .4;
  filter: grayscale(1);
}

.route-flow-wire {
  color: var(--rr-muted-soft);
}

.route-flow-agent {
  display: flex;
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
  color: var(--rr-heading);
  font-size: 12px;
  font-weight: 600;
}

.route-flow-agent-session {
  color: var(--rr-muted-soft);
  font-size: 11px;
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

.route-flow--paused .route-flow-sources,
.route-flow--paused .route-flow-agent {
  opacity: .55;
}

.route-flow-badge {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--rr-warning-surface);
  color: var(--rr-warning-text);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.route-flow-statuses {
  display: flex;
  grid-column: 1 / -1;
  flex-wrap: wrap;
  gap: 4px;
}

@media (prefers-reduced-motion: reduce) {
  .route-card-chevron { transition: none; }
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

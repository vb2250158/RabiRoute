<script lang="ts">
import { createAgentObservationCache } from "../../../../../ribiwebgui/src/agentAdapters/routeAgentScanController";
const recentAgentObservations = createAgentObservationCache();
const emptyMessageScan = () => ({
  adapters: {} as Partial<Record<MessageAdapterType, MessageAdapterScanResult>>,
  napcatHealth: {} as Record<string, { instances: Record<string, NapcatHealth> }>,
  diagnosticsState: "" as string,
  loading: false,
  error: "",
  errorRetryable: false,
  overall: null as null | { state: "healthy" | "degraded" | "unknown"; message: string },
  partial: false,
  durationMs: 0,
  checkedAt: ""
});
</script>

<script setup lang="ts">
import SettingsHelp from "../../../../../ribiwebgui/src/components/SettingsHelp.vue";
import { translateText } from "../../../../../ribiwebgui/src/i18n/index";
import { confirmDialog } from "../../../../../ribiwebgui/src/components/ui/confirmDialog";
import { agentDirectoryDiagnosticsForTarget, agentDirectoryFailure, readAgentInstanceDirectory, unassignedAgentDirectoryDiagnostics, type AgentDirectoryDiagnostic, type AgentInstanceDirectory } from "../../../../../ribiwebgui/src/connectedAgentInstances";
import RoleBindingEditor from "../components/RoleBindingEditor.vue";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { registerPageSaveAction } from "../../../../../ribiwebgui/src/pageSaveAction";
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useSpeechStore } from "../../../../../ribiwebgui/src/stores/speechStore";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import AgentAvatar from "../../../../../ribiwebgui/src/components/AgentAvatar.vue";
import PrimaryAgentSelect from "../components/PrimaryAgentSelect.vue";
import InstanceAgentSettings from "../../../../../ribiwebgui/src/components/InstanceAgentSettings.vue";
import MessageConnectorIcon from "../components/MessageConnectorIcon.vue";
import PeerRouteAgentSettings from "../components/PeerRouteAgentSettings.vue";
import PrimaryAgentAdvancedSettings from "../components/PrimaryAgentAdvancedSettings.vue";
import { configuredRouteAgentTarget, isRouteAgentTargetEnabled, localAgentTargetKey, remoteAgentTargetKey, resolvePrimaryAgentTarget, setRouteAgentTargetEnabled } from "@shared/routeAgentTargets";
import { addRouteAgent, applyRouteAgentDraft, removeRouteAgent, routeAgentNeedsPrimarySetup, selectRouteAgent, selectPeerRouteSession } from "../../../../../ribiwebgui/src/routeAgentTargetEditor";
import { postRouteAgentThreadAction } from "../../../../../ribiwebgui/src/routeAgentThreadClient";
import { routeAgentOperationGuard } from "../../../../../ribiwebgui/src/routeAgentOperationGuard";
import { agentInstanceDisplayName, type AgentInstance } from "@shared/agentInstance";
import type { AgentTargetSession, RemoteAgentTarget, RouteAgentTarget } from "@shared/routeAgentTargets";
import { managerAccessToken, managerEventSource } from "../../../../../ribiwebgui/src/managerApi";
import { pageRefreshEvent } from "../../../../../ribiwebgui/src/pageRefreshEvent";
import { previewAccessDenied, readPersistentPreview, readPreview, writePersistentPreview, writePreview } from "../../../../../ribiwebgui/src/readPreviewCache";
import { pluginCatalogStore } from "../../../../../ribiwebgui/src/pluginCatalogStore";
import { isWebPageRouteActive } from "../../../../../ribiwebgui/src/pluginPages";
import { xiaomiHomeAuthClient } from "../../../../../ribiwebgui/src/xiaomiHomeAuthClient";
import { webRenderersAt, type WebRendererContribution } from "../../../../../ribiwebgui/src/pluginRenderers";
import type { MessageAdapterType, MessageEndpointType, AgentAdapterType, AgentDeliveryTestResult, AgentScanResult, GatewayDefinition, MessageAdapterScanResult, RuntimeStatus } from "../../../../../ribiwebgui/src/types";
import { isNonMessageEndpoint, adapterLabel, adapterNeedsGatewayRuntime, applyAdapterDefaults, isAdapterDisabled, setGatewayAdapters, toggleAdapterDisabled } from "../../../../../ribiwebgui/src/utils/gatewayHelpers";
import { DEFAULT_CODEX_MEMORY_CONSOLIDATION_AGENT_MODEL } from "@shared/codexMemoryConsolidationAgent";
import { DEFAULT_CODEX_HOOK_SETTINGS, DEFAULT_MESSAGE_PROCESSING_AGENT_MODEL, DEFAULT_MESSAGE_PROCESSING_AGENT_REASONING_EFFORT, MAX_MESSAGE_PROCESSING_AGENTS } from "@shared/gatewayConfigModel";
import { DEFAULT_CODEX_PLAN_ASSISTANT_MODEL, codexPlanAssistantInitializationPrompt, codexPlanAssistantSessionTitles, normalizeCodexPlanAssistantCount, filterCodexPlanAssistantSessionsForTarget, planAssistantSessionAgentAdapter } from "@shared/codexPlanAssistantSessions";
import { copyTextToClipboard } from "../../../../../ribiwebgui/src/clipboard";
import { routeScopedAdaptersPath, routeScopedPersonaPath } from "../../../../../ribiwebgui/src/routeScopedNavigation";
import { createRouteAgentScanController } from "../../../../../ribiwebgui/src/agentAdapters/routeAgentScanController";
import AgentAdapterCardHost from "../../../../../ribiwebgui/src/agentAdapters/AgentAdapterCardHost.vue";
import { configuredAgentRows, agentLocationLabel } from "../../../../../ribiwebgui/src/agentAdapters/agentAdapterCatalog";
import type { AgentAdapterCardContext } from "../../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext";
import AutomationEndpointSettings from "../../../../../ribiwebgui/src/automation/AutomationEndpointSettings.vue";
import PickerSections, { pickerDialogSize } from "../../../../../ribiwebgui/src/components/PickerSections.vue";
import AutomationDeviceAgentPicker from "../../../../../ribiwebgui/src/automation/AutomationDeviceAgentPicker.vue";
import MessageEndpointCardHost from "../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointCardHost.vue";
import { messageEndpointCatalog, messageEndpointGroups } from "../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCatalog";
import { agentTileStatus, canRefreshMessageConnection, messageEndpointConnection, messageEndpointTileStatus, type ConnectorTileStatus, type MessageEndpointObservation, type NapcatHealth } from "../messageEndpointConnection";
import { createConnectorRecovery } from "../connectorRecovery";
import ConnectorTileStatusControl from "../components/ConnectorTileStatusControl.vue";
import { roleAgentSessionsPath } from "../../../../../ribiwebgui/src/roleScopedNavigation";
import { agentEndForBinding, agentEndMachineKey, agentEndProvider, agentEndSelectionKey, readAgentEndDirectory, type AgentEndMachine } from "../../../../../ribiwebgui/src/agentAdapters/agentEndDirectory";
import { isAgentAdapterType } from "@shared/agentAdapterCapabilities";
import { connectorPreviewPath, isConnectorStatusPreview, type ConnectorStatusPreviews } from "../../src/connectorStatusPreview";

function agentCardContext(type: AgentAdapterType, targetId = localAgentTargetKey(type)): AgentAdapterCardContext {
  const routeId = gateway.value!.id;
  return { routeId, targetId, agentType: type, runtime: runtime.value,
    scanState: { ...agentScan.value, loading: !!agentScanLoading.value[type] }, scanError: agentScanErrors.value[type] || "",
    touch: () => { if (gateway.value?.id === routeId) touch(); },
    refreshScan: async (options = {}) => { if (gateway.value?.id === routeId) await runAgentTypeScan(type, options); },
    loadMoreSessions: async () => {
      const page = agentScan.value.agents[type]?.sessionPage;
      if (gateway.value?.id === routeId && page?.hasMore && page.nextOffset != null)
        await runAgentTypeScan(type, { append: true, offset: page.nextOffset, limit: page.limit });
    }
  };
}

const MessageProcessingBoard = defineAsyncComponent(() => import("../components/MessageProcessingBoard.vue"));
const RrEmptyState = defineAsyncComponent(() => import("../../../../../ribiwebgui/src/components/ui/RrEmptyState.vue"));
const RrDangerZone = defineAsyncComponent(() => import("../../../../../ribiwebgui/src/components/ui/RrDangerZone.vue"));

const props = defineProps<{ embedded?: boolean; connectionId?: string; roleSection?: "primary" | "messages"; messageEndpoint?: string;
  addMessageEndpoint?: boolean; napcatInstanceId?: string; externalMessageEndpointCreation?: boolean }>();
const primaryOnly = computed(() => props.roleSection === "primary");
const connectionsOnly = computed(() => props.roleSection === "messages");
const inspectAgentConnections = computed(() => !props.roleSection && !props.messageEndpoint);

const messageEndpointSettingsRenderers = computed(() => webRenderersAt(
  pluginCatalogStore.settingsRenderers.value,
  "route.adapters.message-endpoint-settings"
));

function settingsRenderersForMessageEndpoint(type: MessageAdapterType) {
  return messageEndpointSettingsRenderers.value.filter(renderer => renderer.slot === type && renderer.endpointType === type);
}

const agentConnectionRenderers = computed(() => webRenderersAt(
  pluginCatalogStore.settingsRenderers.value,
  "route.adapters.agent-connection-settings"
));

function settingsRenderersForAgentConnection(type: AgentAdapterType, owner?: WebRendererContribution) {
  return agentConnectionRenderers.value.filter(renderer => owner && renderer.slot === type
    && renderer.pluginId === owner.pluginId && renderer.instanceId === owner.instanceId);
}

const store = useGatewayStore();

const route = useRoute();

const router = useRouter();

const messageProcessingBoardOpen = ref(false);

const channelCheckDialogOpen = ref(false);

const agentDeliveryTest = ref<{ loading: string | null; result: AgentDeliveryTestResult | null; error: string }>({
  loading: null,
  result: null,
  error: ""
});

const runtime = computed<RuntimeStatus & { lifecycleState?: string; recoveryPending?: boolean }>(() => gateway.value ? store.runtimeFor(gateway.value.id) : store.selectedRuntime);


const configNameError = ref("");

const codexPlanAssistants = ref({ count: 1, loading: false, message: "", error: "" });

const agentScanner = createRouteAgentScanController({ route: () => gateway.value, catalog: () => agentDefs.value,
  cache: recentAgentObservations, runtimeIdentity: () => String(runtime.value.startedAt ?? "") });

const agentScan = agentScanner.state;

const messageAdapterScan = ref(emptyMessageScan());
let messageScanRequest: AbortController | undefined;
let pendingMessageScan: Promise<void> | undefined;

function runMessageAdapterScan(): Promise<void> {
  if (pendingMessageScan && messageScanRequest && !messageScanRequest.signal.aborted) return pendingMessageScan;
  pendingMessageScan = readMessageAdapterScan();
  return pendingMessageScan;
}

async function readMessageAdapterScan(): Promise<void> {
  const id = gateway.value?.id;
  const request = new AbortController();
  messageScanRequest = request;
  const scan = messageAdapterScan.value;
  scan.loading = true;
  let retryableFailure = true;
  try {
    const params = new URLSearchParams();
    if (id) params.set("gatewayId", id);
    const res = await fetch(`/api/scan/message-adapters${params.toString() ? `?${params}` : ""}`, { signal: request.signal });
    if (!request.signal.aborted && gateway.value?.id === id && previewAccessDenied(res.status)) clearConnectorPreview();
    retryableFailure = res.status === 408 || res.status === 429 || res.status >= 500;
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || `消息端扫描失败（HTTP ${res.status}）`);
    if (request.signal.aborted || gateway.value?.id !== id) return;
    scan.adapters = data.adapters ?? {};
    scan.error = "";
    scan.errorRetryable = false;
    scan.napcatHealth = data.napcatHealth ?? {};
    scan.diagnosticsState = data.gatewayPayload?.data?.diagnosticsSnapshot?.state ?? "";
    scan.overall = data.health?.overall ?? null;
    scan.partial = data.scan?.partial === true;
    scan.durationMs = Number(data.scan?.durationMs || 0);
    scan.checkedAt = new Date().toISOString();
    if (data.repair?.changed) {
      await store.load();
    }
  } catch (error) {
    if (request.signal.aborted || gateway.value?.id !== id) return;
    scan.error = userFacingError(error);
    scan.errorRetryable = retryableFailure;
  }
  finally {
    scan.loading = false;
    if (messageScanRequest === request) {
      messageScanRequest = undefined;
      pendingMessageScan = undefined;
    }
  }
}

const agentScanLoading = agentScanner.loading;

const agentScanErrors = agentScanner.errors;
const agentDirectoryChecked = ref(false);

const runAgentTypeScan = agentScanner.scan;

async function runAgentScan(): Promise<void> {
  if (inspectAgentConnections.value) await agentScanner.scanAll(enabledLocalAgentTypes.value);
}

const agentInstances = ref<AgentInstance[]>([]);
const agentEndMachines = shallowRef<AgentEndMachine[]>([]);

const lanAgentLoading = ref(false);

const agentDirectoryDiagnostics = ref<AgentDirectoryDiagnostic[]>([]);
let agentDirectoryRequest: AbortController | undefined;

function directoryDiagnosticTitle(diagnostic: AgentDirectoryDiagnostic): string {
  const titles: Record<AgentDirectoryDiagnostic["source"], string> = {
    access: "Agent 目录访问", "local-instances": "电脑 Agent 目录", "device-agents": "设备 Agent 目录",
    "peer-directory": "已连接电脑目录", "peer-instances": "远端 Agent 实例", "peer-adapters": "远端 Agent 能力目录"
  };
  return `${translateText(titles[diagnostic.source])}${diagnostic.ownerDeviceId ? ` (${diagnostic.ownerDeviceId})` : ""}`;
}

async function refreshLanAgentNodes(): Promise<void> {
  if (lanAgentLoading.value) return;
  const request = new AbortController();
  agentDirectoryRequest = request;
  lanAgentLoading.value = true;
  try {
    const response = await fetch("/api/webgui-access", { signal: request.signal });
    if (response.status === 401 || response.status === 403) {
      if (!request.signal.aborted && agentDirectoryRequest === request) setPrimaryDirectoryLabel(undefined);
      throw new Error(translateText("Agent 目录访问被拒绝。"));
    }
    const access = await response.json();
    const token = access.data?.token || managerAccessToken();
    const headers = { "x-rabiroute-webgui-token": token };
    if (connectionsOnly.value) {
      const directory = await readAgentEndDirectory(fetch, headers, request.signal);
      if (request.signal.aborted || agentDirectoryRequest !== request) return;
      agentEndMachines.value = directory.instances;
      agentInstances.value = directory.instances;
      agentDirectoryDiagnostics.value = directory.diagnostics;
    } else {
      const directory = await readAgentInstanceDirectory(fetch, headers, request.signal);
      if (request.signal.aborted || agentDirectoryRequest !== request) return;
      agentInstances.value = directory.instances;
      agentDirectoryDiagnostics.value = directory.diagnostics;
      updatePrimaryDirectoryLabel(directory);
    }
  } catch (error) {
    if (request.signal.aborted || agentDirectoryRequest !== request) return;
    agentInstances.value = [];
    agentEndMachines.value = [];
    agentDirectoryDiagnostics.value = [agentDirectoryFailure("access", error)];
  } finally {
    if (agentDirectoryRequest === request) {
      agentDirectoryRequest = undefined;
      agentDirectoryChecked.value = true;
      lanAgentLoading.value = false;
    }
  }
}

function scanAgentsOnEntry(): void {
  if (inspectAgentConnections.value && connectionViewVisible()) agentScanner.enter(enabledLocalAgentTypes.value);
}

let connectionEvents: EventSource | undefined;
let connectionRefreshPending = false;
let remoteRefreshPending = false;
let primaryDirectoryVisible = false;
let primaryDirectoryStreamReady = false;
const connectionViewActive = ref(false);

function connectionViewVisible(): boolean {
  return Boolean(!primaryOnly.value && connectionEvents && gateway.value && !document.hidden
    && (!props.embedded || props.messageEndpoint || route.query.tab === "messages"));
}

function flushConnectionRefresh(): void {
  if (!connectionRefreshPending || !connectionViewVisible() || store.loading || store.diagnosticsLoading) return;
  connectionRefreshPending = false;
  void store.ensureDiagnostics(true);
}

function requestConnectionRefresh(refreshMessages = false): void {
  if (!connectionViewVisible()) return;
  if (refreshMessages || (!messageAdapterScan.value.checkedAt && !messageAdapterScan.value.error)) {
    void runMessageAdapterScan();
  }
  connectionRefreshPending = true;
  flushConnectionRefresh();
}

function syncConnectionView(): void {
  if (primaryOnly.value) {
    const visible = Boolean(connectionEvents && gateway.value && !document.hidden);
    const entered = visible && !primaryDirectoryVisible;
    primaryDirectoryVisible = visible;
    if (entered || !agentDirectoryChecked.value) refreshRemoteOnDeviceChange();
    return;
  }
  const previous = connectionViewActive.value;
  connectionViewActive.value = connectionViewVisible();
  if (!connectionViewActive.value) return;
  if (!props.messageEndpoint) {
    if (gateway.value?.remoteAgentTargets?.length && (!previous || !agentDirectoryChecked.value)) void refreshLanAgentNodes();
    if (inspectAgentConnections.value) {
      scanAgentsOnEntry();
      if (!previous) void runAgentScan();
    }
  }
  requestConnectionRefresh(!previous);
  if (!previous) connectorRecovery.wake();
}

function refreshAfterConnectionSignal(event: Event): void {
  if (primaryOnly.value) {
    if (event.type !== "ready" || primaryDirectoryStreamReady) refreshRemoteOnDeviceChange();
    if (event.type === "ready") primaryDirectoryStreamReady = true;
    return;
  }
  if (!connectionViewVisible()) return;
  requestConnectionRefresh();
  connectorRecovery.wake();
}

function refreshConnectorPage(): void {
  if (primaryOnly.value) {
    refreshRemoteOnDeviceChange();
    return;
  }
  if (!connectionViewVisible()) return;
  requestConnectionRefresh(true);
  if (props.messageEndpoint) return;
  if (inspectAgentConnections.value) void runAgentScan();
  if (gateway.value?.remoteAgentTargets?.length) void refreshLanAgentNodes();
}

function refreshRemoteOnDeviceChange(): void {
  const visible = primaryOnly.value ? primaryDirectoryVisible : connectionViewVisible();
  if (props.messageEndpoint || !visible || !remoteAgentItems.value.some(agent => agent.enabled)) return;
  if (lanAgentLoading.value) {
    remoteRefreshPending = true;
    return;
  }
  remoteRefreshPending = false;
  void refreshLanAgentNodes();
}

function onGatewayConnectionChanged(event: MessageEvent<string>): void {
  try {
    if (JSON.parse(event.data)?.gatewayId !== gateway.value?.id || !connectionViewVisible()) return;
    requestConnectionRefresh();
    const scan = messageAdapterScan.value;
    if (!runtime.value.gatewayStatus && !scan.error) {
      void runMessageAdapterScan();
    }
    connectorRecovery.wake("messages");
  } catch { /* A malformed notification does not change the current Route state. */ }
}

onMounted(() => {
  window.addEventListener(pageRefreshEvent, refreshConnectorPage);
  connectionEvents = managerEventSource("/api/events");
  connectionEvents.addEventListener("ready", refreshAfterConnectionSignal);
  connectionEvents.addEventListener("gateway_connection_changed", onGatewayConnectionChanged);
  connectionEvents.addEventListener("rabilink_devices_changed", refreshRemoteOnDeviceChange);
  window.addEventListener("online", refreshAfterConnectionSignal);
  document.addEventListener("visibilitychange", syncConnectionView);
  syncConnectionView();
});

onBeforeUnmount(() => {
  window.removeEventListener(pageRefreshEvent, refreshConnectorPage);
  document.removeEventListener("visibilitychange", syncConnectionView);
  window.removeEventListener("online", refreshAfterConnectionSignal);
  connectionEvents?.close();
  connectionEvents = undefined;
  primaryDirectoryVisible = false;
  connectionRefreshPending = false;
  connectionViewActive.value = false;
  connectorRecovery.clear();
  connectionViewRevision += 1;
  messageScanRequest?.abort();
  agentScanner.dispose();
  agentDirectoryRequest?.abort();
  agentDirectoryRequest = undefined;
  connectorPreviewRequest?.abort();
});

const agentSettingsTarget = ref<string>();

const agentCardOpened = ref<Record<string, boolean>>({});

const openEndpointType = ref<MessageAdapterType>();
const addingEndpoint = ref<MessageEndpointType>();
const endpointLoginRequested = ref(false);
const pendingXiaomiActivation = ref(false);
const endpointSettingsOpen = ref(false);
const endpointDraft = ref<GatewayDefinition>();
let endpointBaseline: GatewayDefinition | undefined;
const endpointDraftDirty = computed(() => Boolean(endpointDraft.value && JSON.stringify(endpointDraft.value) !== JSON.stringify(endpointBaseline)));
const endpointSpeechChanged = ref(false);
const endpointDialogError = ref("");
const endpointPreparing = ref(false);
const changingEndpoint = ref<MessageAdapterType>();
const messageTileError = ref("");

const adapterLifecycleRevision = ref<Record<string, number>>({});

const adapterActionBusy = ref<Record<string, boolean>>({});

const endpointCatalog = computed(() => messageEndpointCatalog(pluginCatalogStore.settingsRenderers.value));

const endpointCards = computed(() => messageEndpointGroups(
  endpointCatalog.value.filter(item => addedAdapters.value.includes(item.type)),
  addedAdapters.value.filter(type => !isNonMessageEndpoint(type))
).flatMap(group => group.choices));
const availableEndpoints = computed(() => endpointCatalog.value.filter(item => !addedAdapters.value.includes(item.type)));
const displayedEndpointCards = computed(() => props.messageEndpoint
  ? endpointCards.value.filter(card => card.type === props.messageEndpoint)
  : endpointCards.value);
const endpointToAdd = computed(() => availableEndpoints.value.find(endpoint => endpoint.type === props.messageEndpoint));
const endpointPickerOpen = ref(false);
const endpointPickerQuery = ref("");
const endpointPickerSearch = ref<{ focus: () => void }>();
let pendingEndpoint: MessageEndpointType | undefined;
const endpointPickerGroups = computed(() => {
  const query = endpointPickerQuery.value.trim().toLocaleLowerCase();
  return messageEndpointGroups(availableEndpoints.value.filter(item =>
    [item.type, translateText(item.title), translateText(item.group.title)]
      .some(value => value.toLocaleLowerCase().includes(query))
  ), []).map(group => ({ ...group, key: group.title, title: translateText(group.title) }));
});
const openEndpoint = computed(() => endpointCards.value.find(card => card.type === openEndpointType.value)
  ?? endpointCatalog.value.find(item => item.type === openEndpointType.value));

/**
 * Instances of the opened type, resolved from the shared instance directory so
 * the dialog answers "who is this type currently using" across every Route.
 * Each row also states whether a role already linked it, because instances stay
 * independent until a role adds the link.
 */
const openEndpointInstances = computed(() => {
  const type = openEndpointType.value;
  if (!type) return [];
  type InstanceRow = { key: string; instanceName: string; routeName: string; account: string; roleName: string; status: ConnectorTileStatus };
  const rows: InstanceRow[] = [];
  for (const route of store.gateways) {
    const adapters = store.gatewayAdapterTypes(route);
    if (!adapters.includes(type as MessageEndpointType)) continue;
    const routeName = route.name || route.configName || route.id;
    const roleName = route.agentRoleId && !route.agentRoleDeviceId ? route.agentRoleId : "";
    const health = messageAdapterScan.value.napcatHealth[route.id]?.instances ?? {};
    if (type === "napcat") {
      const accounts = Object.entries(health);
      if (!accounts.length) {
        rows.push({ key: `${route.id}:legacy`, instanceName: routeName, routeName, account: "", roleName, status: "switch" });
        continue;
      }
      for (const [instanceId, entry] of accounts) {
        rows.push({
          key: `${route.id}:${instanceId}`,
          instanceName: entry.instanceName || instanceId,
          routeName,
          account: entry.loginInfo?.nickname || entry.loginInfo?.userId || "",
          roleName,
          status: entry.enabled === false ? "switch" : entry.ok === true ? "switch"
            : entry.scanState === "timeout" ? "failed" : entry.scanState === "error" ? "failed"
            : entry.needsUserAction ? "login" : "offline"
        });
      }
      continue;
    }
    const scan = messageAdapterScan.value.adapters[type];
    rows.push({
      key: `${route.id}:${type}`,
      instanceName: routeName,
      routeName,
      account: "",
      roleName,
      status: scan?.scan?.state === "error" ? "failed"
        : scan?.health?.state === "needs_login" ? "login"
        : scan?.health?.state === "unconfigured" ? "setup" : "switch"
    });
  }
  return rows.sort((left, right) => left.routeName.localeCompare(right.routeName) || left.instanceName.localeCompare(right.instanceName));
});
// These login flows require the route and its runtime instance before they can start.
const endpointNeedsRouteForLogin = computed(() => addingEndpoint.value === "weixin" || addingEndpoint.value === "napcat");
const endpointSetupReady = computed(() => addingEndpoint.value !== "qqbot" || Boolean(gateway.value?.qqbotAccountId));
const canConnectOpenEndpoint = computed(() => {
  const endpoint = openEndpoint.value;
  if (!endpoint?.available || endpointLoginRequested.value) return false;
  const state = messageEndpointConnection(gateway.value, runtime.value, endpoint.type);
  return state === "disconnected" || state === "issue";
});

const gateway = computed(() => props.connectionId
  ? store.gateways.find(item => item.id === props.connectionId)
  : store.selectedGateway ?? undefined);
const pendingRouteChanges = ref<string[]>([]);
onBeforeUnmount(registerPageSaveAction({
  dirty: computed(() => pendingRouteChanges.value.length > 0),
  ready: computed(() => !store.loading),
  saving: computed(() => store.saving),
  save: async () => {
    const routeId = pendingRouteChanges.value[0];
    pendingRouteChanges.value = pendingRouteChanges.value.slice(1);
    if (!routeId || !store.isGatewayDirty(routeId)) return;
    try {
      await store.save(routeId);
    } catch (error) {
      pendingRouteChanges.value = [routeId, ...pendingRouteChanges.value.filter(id => id !== routeId)];
      throw error;
    }
  }
}, 0, pendingRouteChanges));
function queueRouteChange(routeId: string): void {
  if (!pendingRouteChanges.value.includes(routeId)) pendingRouteChanges.value = [...pendingRouteChanges.value, routeId];
}

const startingGateway = ref(false);
const gatewayConnectionError = ref("");
let connectionViewRevision = 0;
const reconnectingMessages = reactive(new Map<MessageAdapterType, number>());
type RecoveryLane = "manager" | "messages" | "remoteAgents" | `agent:${AgentAdapterType}`;
const automaticRecovery = shallowRef<ReadonlySet<RecoveryLane>>(new Set());
const connectorRecovery = createConnectorRecovery<RecoveryLane>({
  retry: retryConnectorObservation,
  changed: pending => { automaticRecovery.value = pending; }
});

watch([() => gateway.value?.id, () => route.query.tab, () => store.loading], syncConnectionView);
watch(() => store.diagnosticsLoading, flushConnectionRefresh);
watch(lanAgentLoading, busy => { if (!busy && remoteRefreshPending) refreshRemoteOnDeviceChange(); });
watch([() => gateway.value?.id, () => store.meta?.applicationGenerationId, () => store.meta?.managerInstanceId], () => {
  connectionViewRevision += 1;
  startingGateway.value = false;
  gatewayConnectionError.value = "";
  messageScanRequest?.abort();
  messageAdapterScan.value = emptyMessageScan();
  connectorRecovery.clear();
  remoteRefreshPending = false;
}, { flush: "sync" });
watch([() => runtime.value.running, () => runtime.value.startedAt], ([running, startedAt], [wasRunning, previousStart]) => {
  if (running !== true || !(wasRunning === false || (previousStart && startedAt !== previousStart)) || !connectionViewVisible()) return;
  messageScanRequest?.abort();
  messageAdapterScan.value = emptyMessageScan();
  void runMessageAdapterScan();
  void runAgentScan();
});

function gatewayTileStatus(needsRuntime: boolean): ConnectorTileStatus {
  if (store.managerError) return "waiting";
  if (!needsRuntime || gateway.value?.enabled === false) return "switch";
  if (!store.diagnosticsLoaded && !runtime.value.gatewayStatus) return "loading";
  if (startingGateway.value || runtime.value.recoveryPending) return "recovering";
  if (runtime.value.lifecycleState === "starting") return "starting";
  if (runtime.value.lifecycleState === "stopping") return "stopping";
  if (runtime.value.running) return "switch";
  return runtime.value.lifecycleState === "blocked" || runtime.value.lifecycleState === "failed" ? "failed" : "offline";
}

function unavailablePluginTileStatus(): ConnectorTileStatus {
  const status = pluginCatalogStore.status.value;
  return status === "idle" || status === "loading" ? "loading" : "offline";
}

function messageObservation(target: GatewayDefinition, type: MessageAdapterType): MessageEndpointObservation {
  const scan = messageAdapterScan.value;
  return {
    route: target, runtime: runtime.value, type, scan: scan.adapters[type], scanComplete: Boolean(scan.checkedAt),
    scanError: scan.error, scanErrorRetryable: scan.errorRetryable, napcatHealth: scan.napcatHealth[target.id]?.instances
  };
}

function messageTileStatus(type: MessageAdapterType): ConnectorTileStatus {
  const target = gateway.value;
  if (!target || target.enabled === false || isAdapterDisabled(target, type)) return "switch";
  if (reconnectingMessages.get(type) === connectionViewRevision) return "recovering";
  const needsRuntime = adapterNeedsGatewayRuntime(type);
  const lifecycle = gatewayTileStatus(needsRuntime);
  if (lifecycle !== "switch") return lifecycle;
  if (endpointCards.value.some(card => card.type === type && !card.available)) return unavailablePluginTileStatus();
  const scan = messageAdapterScan.value;
  if (needsRuntime && !runtime.value.gatewayStatus && !scan.error) {
    return scan.diagnosticsState === "stale" ? "failed" : "loading";
  }
  const observation = messageObservation(target, type);
  if (automaticRecovery.value.has("messages") && canRefreshMessageConnection(observation)) return "recovering";
  return messageEndpointTileStatus(observation);
}

function localAgentTileStatus(type: AgentAdapterType, enabled: boolean): ConnectorTileStatus {
  if (!enabled || gateway.value?.enabled === false) return "switch";
  const lifecycle = gatewayTileStatus(false);
  if (lifecycle !== "switch") return lifecycle;
  if (!agentDefs.value.some(agent => agent.type === type)) return unavailablePluginTileStatus();
  const scan = agentScanFor(type);
  const error = agentScanner.retryable.value[type] && scan ? "" : agentScanErrors.value[type] || "";
  if (!scan && agentScanner.retryable.value[type] && connectorPreviewStatus(`local:${type}`)) return "unchecked";
  return agentTileStatus({ scan, error });
}

function remoteAgentTileStatus(target: ReturnType<typeof remoteAgentRow>): ConnectorTileStatus {
  if (!target.enabled || gateway.value?.enabled === false) return "switch";
  const lifecycle = gatewayTileStatus(false);
  if (lifecycle !== "switch") return lifecycle;
  if (!agentDirectoryChecked.value) return "unchecked";
  if (target.instance?.connected && target.agent) return "switch";
  if (target.diagnostics.length && connectorPreviewStatus(`remote:${target.id}`)) return "unchecked";
  if (!target.agent && target.instance?.connected && !target.diagnostics.length) return "setup";
  return "offline";
}

function connectorNeedsAction(status: ConnectorTileStatus): boolean {
  return status === "failed" || status === "login" || status === "setup" || status === "offline";
}

async function retryConnectorObservation(key: RecoveryLane): Promise<void> {
  if (key === "manager") {
    await store.ensureDiagnostics(true);
    return;
  }
  if (key === "messages") {
    await runMessageAdapterScan();
    return;
  }
  if (!inspectAgentConnections.value) return;
  if (key === "remoteAgents") {
    await refreshLanAgentNodes();
    return;
  }
  await runAgentTypeScan(key.slice("agent:".length) as AgentAdapterType);
}

async function recoverGatewayConnection(needsRuntime: boolean): Promise<boolean> {
  const target = gateway.value;
  if (!target || startingGateway.value) return false;
  const revision = connectionViewRevision;
  gatewayConnectionError.value = "";
  if (!store.managerError && (!needsRuntime || runtime.value.running)) return true;
  startingGateway.value = true;
  try {
    if (store.managerError) {
      await store.ensureDiagnostics(true);
      if (store.diagnosticsLoaded === false) return false;
    }
    if (connectionViewRevision !== revision || store.managerError || store.managerConnected === false) return false;
    if (needsRuntime && !runtime.value.running && runtime.value.lifecycleState !== "starting") {
      await store.actionGateway(target.id, "start");
      requestConnectionRefresh();
      return false;
    }
    return !needsRuntime || runtime.value.running === true;
  } catch (error) {
    if (connectionViewRevision === revision) gatewayConnectionError.value = userFacingError(error);
    return false;
  } finally {
    if (connectionViewRevision === revision) startingGateway.value = false;
  }
}

async function reconnectMessageEndpoint(type: MessageAdapterType): Promise<void> {
  const target = gateway.value;
  if (!target) return;
  const revision = connectionViewRevision;
  if (!await recoverGatewayConnection(adapterNeedsGatewayRuntime(type)) || connectionViewRevision !== revision) return;
  if (reconnectingMessages.get(type) === revision) return;
  reconnectingMessages.set(type, revision);
  try {
    if (endpointCards.value.some(card => card.type === type && !card.available)) await pluginCatalogStore.refresh();
    if (connectionViewRevision !== revision) return;
    requestConnectionRefresh();
    await runMessageAdapterScan();
  } finally {
    if (reconnectingMessages.get(type) === revision) reconnectingMessages.delete(type);
  }
  if (connectionViewRevision !== revision) return;
  const status = messageTileStatus(type);
  if (!connectorNeedsAction(status)) return;
  if ((status === "login" || status === "setup") && messageEndpointConnection(target, runtime.value, type) !== "setup" && settingsRenderersForMessageEndpoint(type).length) {
    await connectEndpoint(type);
  } else {
    openMessageEndpointDetails(type);
  }
}

async function reconnectLocalAgent(type: AgentAdapterType): Promise<void> {
  if (!inspectAgentConnections.value) return;
  const revision = connectionViewRevision;
  if (!await recoverGatewayConnection(false) || connectionViewRevision !== revision) return;
  if (!agentDefs.value.some(agent => agent.type === type)) await pluginCatalogStore.refresh();
  if (connectionViewRevision !== revision) return;
  await runAgentTypeScan(type);
  if (connectionViewRevision === revision && connectorNeedsAction(localAgentTileStatus(type, true))) openAgentSettings(type);
}

async function reconnectRemoteAgent(targetId: string): Promise<void> {
  if (!inspectAgentConnections.value) return;
  const revision = connectionViewRevision;
  if (!await recoverGatewayConnection(false) || connectionViewRevision !== revision) return;
  await refreshLanAgentNodes();
  const target = remoteAgentItems.value.find(item => item.id === targetId);
  if (connectionViewRevision === revision && target && connectorNeedsAction(remoteAgentTileStatus(target))) openRemoteAgentSettings(targetId);
}

function uniqueAdapters(types: MessageAdapterType[]): MessageAdapterType[] {
  return [...new Set(types.filter((type) => type !== "disabled" && type !== "rolePanel"))];
}

function configuredAdapterCatalog(gw: NonNullable<typeof gateway.value>): MessageAdapterType[] {
  if (Array.isArray(gw.messageAdapters)) {
    return uniqueAdapters(gw.messageAdapters);
  }
  return gw.messageAdapterType ? uniqueAdapters([gw.messageAdapterType]) : [];
}

const addedAdapters = computed<MessageAdapterType[]>(() => {
  const gw = gateway.value;
  if (!gw) return [];
  return configuredAdapterCatalog(gw);
});

const copyResult = ref("");

const deletingGateway = ref(false);

const deleteError = ref("");

async function setAdapterEnabled(type: MessageAdapterType, value: unknown): Promise<void> {
  const target = gateway.value;
  if (!target || store.saving || changingEndpoint.value || typeof value !== "boolean" || value === !isAdapterDisabled(target, type)) return;
  changingEndpoint.value = type;
  messageTileError.value = "";
  try {
    if (value && type === "xiaomiHome") {
      const authorization = await xiaomiHomeAuthClient.read();
      if (gateway.value?.id !== target.id) return;
      if (authorization.state !== "ready") {
        openMessageEndpointDetails(type);
        pendingXiaomiActivation.value = true;
        return;
      }
    }
    toggleAdapterDisabled(target, type);
    store.touch();
    queueRouteChange(target.id);
    await store.save(target.id);
    if (type === "speech") await useSpeechStore().reconcileMicrophone();
  } catch (cause) {
    if (gateway.value?.id === target.id) messageTileError.value = userFacingError(cause);
  } finally {
    changingEndpoint.value = undefined;
  }
}

function closeEndpoint(refreshAfterLogin = true): void {
  const refresh = refreshAfterLogin && !addingEndpoint.value && endpointLoginRequested.value && connectionViewVisible();
  if (openEndpointType.value) delete adapterLifecycleRevision.value[openEndpointType.value];
  endpointSettingsOpen.value = false;
  endpointDraft.value = undefined;
  endpointBaseline = undefined;
  endpointSpeechChanged.value = false;
  openEndpointType.value = undefined;
  addingEndpoint.value = undefined;
  endpointLoginRequested.value = false;
  pendingXiaomiActivation.value = false;
  endpointDialogError.value = "";
  if (refresh) {
    requestConnectionRefresh();
    void runMessageAdapterScan();
  }
}

function openEndpointSettings(type: MessageAdapterType): void {
  const target = gateway.value;
  if (!target) return;
  if (!target.agentRoleId || !isWebPageRouteActive(pluginCatalogStore.pages.value, "route.persona")) {
    openEndpointType.value = type;
    endpointBaseline = JSON.parse(JSON.stringify(target));
    endpointDraft.value = JSON.parse(JSON.stringify(target));
    endpointSettingsOpen.value = true;
    return;
  }
  void router.push({ path: routeScopedPersonaPath(target.configName || target.id),
    query: { tab: "automation", endpoint: type, endpointSettings: "1", route: target.id } });
}

async function openEndpointSetup(type: MessageEndpointType): Promise<void> {
  if (!gateway.value || store.saving || addedAdapters.value.includes(type)) return;
  closeEndpoint();
  addingEndpoint.value = type;
  openEndpointType.value = type;
  if (endpointNeedsRouteForLogin.value || type === "xiaomiHome") await connectEndpoint(type);
}

onMounted(() => {
  const endpoint = endpointCatalog.value.find(item => item.type === props.messageEndpoint);
  if (props.addMessageEndpoint && endpoint) void openEndpointSetup(endpoint.type);
});

function chooseEndpoint(type: MessageEndpointType) {
  pendingEndpoint = type;
  endpointPickerOpen.value = false;
}

function applyPendingEndpoint() {
  const type = pendingEndpoint;
  pendingEndpoint = undefined;
  if (type !== undefined) void openEndpointSetup(type);
}

async function resumeXiaomiActivation(): Promise<void> {
  if (!pendingXiaomiActivation.value || openEndpointType.value !== "xiaomiHome") return;
  await connectEndpoint("xiaomiHome");
}

async function connectEndpoint(type: MessageAdapterType): Promise<void> {
  const target = gateway.value;
  if (!target || store.saving || endpointPreparing.value) return;
  openEndpointType.value = type;
  endpointSettingsOpen.value = false;
  endpointLoginRequested.value = false;
  endpointDialogError.value = "";
  endpointPreparing.value = true;
  try {
    const adding = addingEndpoint.value === type;
    const disabled = isAdapterDisabled(target, type);
    if (type === "xiaomiHome" && (adding || disabled)) {
      const authorization = await xiaomiHomeAuthClient.read();
      if (gateway.value?.id !== target.id || openEndpointType.value !== type) return;
      if (authorization.state !== "ready") {
        pendingXiaomiActivation.value = true;
        return;
      }
    }
    if (adding && !addedAdapters.value.includes(type)) {
      setGatewayAdapters(target, [...addedAdapters.value, type]);
      applyAdapterDefaults(target);
      store.touch();
    } else if (disabled && !adding) {
      toggleAdapterDisabled(target, type);
      store.touch();
    }
    if (adding || disabled || store.isGatewayDirty(target.id)) {
      await store.save(target.id);
      if (gateway.value?.id !== target.id || openEndpointType.value !== type) return;
    }
    if (adding) adapterLifecycleRevision.value[type] = 1;
    endpointLoginRequested.value = true;
    if (type === "xiaomiHome" && (adding || pendingXiaomiActivation.value)) closeEndpoint();
  } catch (cause) {
    if (gateway.value?.id === target.id && openEndpointType.value === type) endpointDialogError.value = userFacingError(cause);
  } finally {
    endpointPreparing.value = false;
  }
}

async function saveEndpoint(): Promise<void> {
  const current = gateway.value;
  if (!current || store.saving) return;
  const { id } = current;
  const draft = endpointDraft.value;
  const baseline = endpointBaseline;
  const endpoint = openEndpointType.value;
  if (draft && (!baseline || id !== baseline.id || draft.id !== id)) return;
  if (draft && baseline) {
    const keys = new Set([...Object.keys(baseline), ...Object.keys(draft)] as (keyof GatewayDefinition)[]);
    const changes = [...keys].filter(key => JSON.stringify(draft[key]) !== JSON.stringify(baseline[key]));
    for (const key of changes) {
      const value = JSON.stringify(current[key]);
      if (value !== JSON.stringify(baseline[key]) && value !== JSON.stringify(draft[key])) {
        endpointDialogError.value = translateText("消息端配置已更改，请重新打开设置后核对。");
        return;
      }
    }
    for (const key of changes) Object.assign(current, { [key]: draft[key] });
  }
  const isCurrent = () => gateway.value?.id === id && endpointDraft.value === draft && openEndpointType.value === endpoint;
  const reconcileSpeech = endpointSpeechChanged.value;
  endpointDialogError.value = "";
  try {
    await store.save(id);
    if (reconcileSpeech) await useSpeechStore().reconcileMicrophone();
    if (isCurrent()) closeEndpoint();
  } catch (cause) {
    if (isCurrent()) endpointDialogError.value = userFacingError(cause);
  }
}

function touch(): void {
  if (gateway.value) applyAdapterDefaults(gateway.value);
  store.touch();
}

function openExternalUrl(url: string | undefined): void {
  const target = url?.trim();
  if (!target) return;
  window.open(target, "_blank", "noopener,noreferrer");
}

function messageScanFor(type: MessageAdapterType): MessageAdapterScanResult | undefined { return messageAdapterScan.value.adapters[type]; }

const channelCheckItems = computed(() => {
  const catalog = new Map(endpointCards.value.map(choice => [choice.type, choice]));
  return addedAdapters.value
    .filter((type): type is MessageEndpointType => type !== "disabled" && !isNonMessageEndpoint(type))
    .map(type => catalog.get(type) ?? {
      type,
      title: adapterLabel(type),
      note: "当前 Route 已添加的消息端。",
      icon: "mdi-connection"
    });
});

async function runChannelCheck(): Promise<void> {
  if (!inspectAgentConnections.value) {
    await runMessageAdapterScan();
    return;
  }
  await Promise.all([runMessageAdapterScan(), runAgentScan(), refreshLanAgentNodes()]);
}

function openChannelCheckDialog(): void {
  channelCheckDialogOpen.value = true;
  void runChannelCheck();
}

function openMessageEndpointDetails(type: MessageAdapterType): void {
  channelCheckDialogOpen.value = false;
  closeEndpoint();
  openEndpointType.value = type;
  endpointLoginRequested.value = false;
  // The dialog reports every instance of this type, so refresh the shared
  // observation instead of relying on a scan taken for the previous Route.
  void runMessageAdapterScan();
}

function openChannelCheckAgentDetails(type: AgentAdapterType): void {
  channelCheckDialogOpen.value = false;
  openAgentSettings(type);
}

function agentDeliveryTestCompletedAt(value: string): string {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toLocaleString() : value;
}

async function runAgentDeliveryTest(type: AgentAdapterType, targetId = localAgentTargetKey(type)): Promise<void> {
  if (!gateway.value || !inspectAgentConnections.value) return;
  agentDeliveryTest.value = { loading: targetId, result: null, error: "" };
  try {
    if (store.dirty) {
      throw new Error("请先保存当前配置，再执行投递测试。");
    }
    const result = await store.testAgentDelivery(gateway.value.id, type, targetId);
    agentDeliveryTest.value = { loading: null, result, error: "" };
  } catch (error) {
    agentDeliveryTest.value = {
      loading: null,
      result: null,
      error: userFacingError(error)
    };
  }
}

function enabledChannelCheckScans(): Array<MessageAdapterScanResult | undefined> {
  if (!gateway.value) return [];
  return channelCheckItems.value
    .filter(item => !isAdapterDisabled(gateway.value!, item.type))
    .map(item => messageScanFor(item.type));
}

function channelCheckOverallLabel(): string {
  if (messageAdapterScan.value.loading || agentScan.value.loading) return "正在检查通道";
  if (messageAdapterScan.value.error) return "通道检查失败";
  if (!messageAdapterScan.value.checkedAt) return "尚未检查";
  if (!connectionsOnly.value && runtime.value.running === false) return "Manager 未运行";
  const scans = enabledChannelCheckScans();
  if (connectionsOnly.value) {
    if (!scans.length) return "没有启用的通道";
    if (scans.some(scan => !scan)) return "检查完成，状态待确认";
    const connected = scans.every(scan => ["可用", "已发现"].includes(scanConnectionLabel(scan)));
    return connected ? "连接状态正常" : "发现需要处理的通道";
  }
  if (!scans.length) return "没有启用的通道";
  if (!primaryAgent.value) return "尚未选择主控 Agent";
  if (scans.some(scan => !scan)) return "检查完成，状态待确认";
  if (scans.some(scan => scan?.scan?.state === "timeout" || scan?.scan?.state === "error")) {
    return "检查完成，部分结果超时";
  }
  const agentsReady = primaryAgent.value.binding
    ? false // Instance connectivity alone does not prove delivery to its task owner.
    : ["可投递", "已绑定", "已发现", "已连接"].includes(channelAgentConnectionLabel(primaryAgent.value.provider));
  if (agentsReady && scans.every(scan => ["可用", "已发现"].includes(scanConnectionLabel(scan)))) return "通道状态正常";
  return "发现需要处理的通道";
}

function channelCheckOverallColor(): string {
  const label = channelCheckOverallLabel();
  if (label === "通道检查失败") return "error";
  if (["正在检查通道", "尚未检查", "没有启用的通道"].includes(label)) return "secondary";
  if (label !== "通道状态正常" && label !== "连接状态正常") return "warning";
  return "success";
}

function channelCheckDetail(scan?: MessageAdapterScanResult): string {
  if (!scan) return messageAdapterScan.value.loading ? "正在读取连接和依赖状态。" : "本轮没有返回检查结果。";
  if (scan.health?.message) return scan.health.message;
  if (scan.scan?.message) return scan.scan.message;
  const missing = scan.requirements?.filter(item => item.required && item.ok === false) ?? [];
  if (missing.length) return `缺少：${missing.map(item => item.label).join("、")}`;
  return scan.installed ? "已发现消息端，连接状态需要进一步确认。" : "尚未发现所需配置或服务。";
}

function scanConnectionLabel(scan?: MessageAdapterScanResult): string {
  if (!scan) return messageAdapterScan.value.loading ? "扫描中" : "未扫描";
  const labels: Record<NonNullable<MessageAdapterScanResult["health"]>["state"], string> = {
    healthy: "可用",
    degraded: "部分可用",
    offline: "未连接",
    needs_login: "未登录",
    unconfigured: "未配置",
    unknown: "待确认",
    timeout: "检查超时",
    error: "检查失败"
  };
  if (scan.health) return labels[scan.health.state];
  const required = scan.requirements?.filter(item => item.required) ?? [];
  if (required.some(item => item.ok === false)) return "缺配置";
  if (scan.endpoints?.length && scan.endpoints.every(endpoint => endpoint.healthy === false)) return "未连接";
  return scan.installed ? "已发现" : "未安装";
}

function scanConnectionColor(scan?: MessageAdapterScanResult): string {
  const label = scanConnectionLabel(scan);
  if (label === "可用" || label === "已发现") return "success";
  if (label === "扫描中" || label === "未扫描") return "secondary";
  if (label === "检查失败") return "error";
  return "warning";
}

function openScanCandidate(candidate: { url?: string; path?: string }): void {
  if (candidate.url) {
    openExternalUrl(candidate.url);
    return;
  }
  if (candidate.path) void copyText(candidate.path, "已复制本地路径");
}

async function copyText(text: string, message = "已复制"): Promise<void> {
  let result = message;
  try {
    await copyTextToClipboard(text);
  } catch (error) {
    result = `复制失败：${userFacingError(error)}`;
  }
  copyResult.value = result;
  window.setTimeout(() => {
    if (copyResult.value === result) copyResult.value = "";
  }, 1800);
}

async function deleteCurrentGateway(): Promise<void> {
  if (!gateway.value || deletingGateway.value) return;
  const name = store.configNameFor(gateway.value);
  const confirmed = await confirmDialog({
    tone: "danger",
    title: translateText(`删除路由配置「${name}」？`),
    message: translateText("只会删除 adapterConfig.json 并停止该路由，历史消息和日志会保留在路由目录里。"),
    confirmText: translateText("删除"),
    cancelText: translateText("取消")
  });
  if (!confirmed) return;
  deletingGateway.value = true;
  deleteError.value = "";
  try {
    await store.deleteGateway(gateway.value.id);
  } catch (error) {
    deleteError.value = userFacingError(error);
  } finally {
    deletingGateway.value = false;
  }
}

function renameCurrentConfig(value: unknown): void {
  if (!gateway.value) return;
  const result = store.renameGatewayConfig(gateway.value.id, value);
  configNameError.value = result.message || "";
}

const agentDefs = computed(() => pluginCatalogStore.agentAdapters.value);

const agentTypes = computed(() => gateway.value?.agentAdapters ?? []);
const enabledLocalAgentTypes = computed(() => {
  const enabled = agentTypes.value.filter(type => agentTargetEnabled(localAgentTargetKey(type)));
  const primary = primaryLocalAgentType.value;
  return primary && enabled.includes(primary) ? [primary, ...enabled.filter(type => type !== primary)] : enabled;
});

function agentTargetEnabled(targetId: string): boolean {
  return Boolean(gateway.value && isRouteAgentTargetEnabled(gateway.value, targetId));
}

const visibleAgentItems = computed(() => configuredAgentRows(agentDefs.value, agentTypes.value).map(agent => ({
  ...agent,
  id: localAgentTargetKey(agent.type),
  enabled: agentTargetEnabled(localAgentTargetKey(agent.type)),
  title: `${agentLocationLabel(agent.location)} · ${agent.title}`
})));

function remoteAgentRow(target: RemoteAgentTarget) {
  const instance = agentInstances.value.find(item => item.instanceId === target.instanceId && item.ownerDeviceId === target.ownerDeviceId);
  const endMachine = connectionsOnly.value ? agentEndMachines.value.find(item => item.instanceId === target.instanceId && item.ownerDeviceId === target.ownerDeviceId) : undefined;
  const agentEnd = endMachine && agentEndForBinding(endMachine, target, target.provider);
  const agent = agentEnd || instance?.agents.find(item => item.agentId === target.agentId);
  const settingsTargetId = agentEnd && endMachine ? agentEndSelectionKey(endMachine, agentEnd) : target.id;
  const definition = agentDefs.value.find(item => item.type === target.provider);
  const agentLabel = agent?.name || (definition ? `${definition.title} · ${target.agentId}` : target.agentId);
  return { ...target, instance, agent, settingsTargetId, enabled: agentTargetEnabled(target.id), diagnostics: agentDirectoryDiagnosticsForTarget(agentDirectoryDiagnostics.value, target), title: `远端 · ${instance ? `${agentInstanceDisplayName(instance)} / ` : ''}${agentLabel}（${instance?.address || target.instanceId}）` };
}

const remoteAgentItems = computed(() => (gateway.value?.remoteAgentTargets || []).map(remoteAgentRow));

const connectorPreviewKey = computed(() => ["connector-tile-status", gateway.value?.id ?? "", connectionsOnly.value ? "role" : "route"]);
const connectorPreview = shallowRef<ConnectorStatusPreviews>({});
let connectorPreviewRequest: AbortController | undefined;
let connectorDiskPreview: { url: string; statuses: ConnectorStatusPreviews; saving: boolean } | undefined;

function clearConnectorPreview(): void {
  connectorPreviewRequest?.abort();
  connectorDiskPreview = undefined;
  connectorPreview.value = {};
  writePreview(connectorPreviewKey.value, undefined);
}

function connectorPreviewStatus(id: string): ConnectorTileStatus | undefined {
  const cached = connectorPreview.value[id];
  return isConnectorStatusPreview(cached) ? cached : undefined;
}

async function loadConnectorDiskPreview([, routeId, view]: readonly string[]): Promise<void> {
  if (!routeId || connectorPreviewRequest || connectorDiskPreview) return;
  const request = new AbortController();
  connectorPreviewRequest = request;
  const url = `${connectorPreviewPath}?${new URLSearchParams({ routeId, view })}`;
  try {
    const response = await fetch(url, { cache: "no-store", signal: request.signal });
    if (request.signal.aborted) return;
    if (response.status === 401 || response.status === 403) {
      clearConnectorPreview();
      return;
    }
    if (!response.ok) return;
    const statuses = await response.json() as ConnectorStatusPreviews;
    if (request.signal.aborted) return;
    connectorDiskPreview = { url, statuses, saving: false };
    connectorPreview.value = { ...connectorPreview.value, ...statuses };
    publishConnectorPreview();
  } catch { /* Live observations and in-session previews remain usable. */ }
  finally {
    if (connectorPreviewRequest === request) connectorPreviewRequest = undefined;
  }
}

function publishConnectorPreview(): void {
  if (!gateway.value || !connectionViewActive.value || store.managerError) return;
  const statuses = observedConnectorStatuses.value;
  if (Object.entries(statuses).some(([id, status]) => connectorPreview.value[id] !== status)) {
    connectorPreview.value = { ...connectorPreview.value, ...statuses };
  }
  writePreview(connectorPreviewKey.value, connectorPreview.value);
  void saveConnectorDiskPreview(statuses);
}

async function saveConnectorDiskPreview(statuses: ConnectorStatusPreviews): Promise<void> {
  const disk = connectorDiskPreview;
  if (!disk || disk.saving) return;
  const changes = Object.entries(statuses).filter(([id, status]) => disk.statuses[id] !== status);
  if (!changes.length) return;
  disk.saving = true;
  try {
    const response = await fetch(disk.url, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify(Object.fromEntries(changes))
    });
    if (!response.ok) return;
    disk.statuses = { ...disk.statuses, ...Object.fromEntries(changes) };
  } catch { return; /* A later successful observation can retry the write. */ }
  finally { disk.saving = false; }
  // Another card can finish while this write is in flight.
  if (connectorDiskPreview === disk) void saveConnectorDiskPreview(observedConnectorStatuses.value);
}

const agentDiscoveryDiagnostics = computed(() => unassignedAgentDirectoryDiagnostics(agentDirectoryDiagnostics.value, gateway.value?.remoteAgentTargets || []));

type AvailableAgentBinding = {
  key: string;
  type: AgentAdapterType;
  title: string;
  subtitle?: string;
  device: { value: string; title: string; subtitle?: string };
  nodeId?: string;
  agentId?: string;
  ownerDeviceId?: string;
};

const roleAgentsToBind = computed<AvailableAgentBinding[]>(() => {
  const current = gateway.value;
  if (!current) return [];
  const available = new Map<string, AvailableAgentBinding>();
  const boundEnds = new Set(remoteAgentItems.value.map(target => target.settingsTargetId));
  for (const machine of agentEndMachines.value) for (const agent of machine.agents) {
    const type = agentEndProvider(agent.provider);
    if (!agent.bindable || !isAgentAdapterType(type)) continue;
    const key = agentEndSelectionKey(machine, agent);
    if (boundEnds.has(key) || configuredRouteAgentTarget(current, key) || available.has(key)) continue;
    available.set(key, {
      key, type, title: agent.name || type,
      device: { value: agentEndMachineKey(machine), title: agentInstanceDisplayName(machine), subtitle: machine.address || undefined },
      ...(key === localAgentTargetKey(type) ? {} : { nodeId: machine.instanceId, agentId: agent.agentId, ownerDeviceId: machine.ownerDeviceId })
    });
  }
  return [...available.values()];
});

const availableAgentsToAdd = computed<AvailableAgentBinding[]>(() => connectionsOnly.value ? roleAgentsToBind.value : [
  ...agentDefs.value.filter(agent => agent.location !== "device" && !agentTypes.value.includes(agent.type)).map(agent => ({
    ...agent, key: localAgentTargetKey(agent.type), subtitle: undefined,
    device: { value: agent.location, title: translateText(agentLocationLabel(agent.location)), subtitle: undefined },
    nodeId: undefined, agentId: undefined, ownerDeviceId: undefined
  })),
  ...agentInstances.value.flatMap(instance => instance.agents.flatMap(remote => {
    if (instance.local && !instance.ownerDeviceId && remote.provider !== "deviceAgent") return [];
    const def = agentDefs.value.find(agent => agent.type === (remote.provider === "codex-desktop" ? "codex" : remote.provider));
    if (!def) return [];
    const key = remoteAgentTargetKey({ instanceId: instance.instanceId, agentId: remote.agentId, ownerDeviceId: instance.ownerDeviceId });
    if (remoteAgentItems.value.some(item => item.id === key)) return [];
    return [{
      ...def, key,
      subtitle: remote.name.toLowerCase() === def.title.toLowerCase() ? undefined : remote.name,
      device: {
        value: JSON.stringify([instance.ownerDeviceId, instance.instanceId]),
        title: agentInstanceDisplayName(instance), subtitle: instance.address || undefined
      },
      nodeId: instance.instanceId, agentId: remote.agentId, ownerDeviceId: instance.ownerDeviceId
    }];
  }))
]);

const addableAgentByKey = computed(() => new Map(availableAgentsToAdd.value.map(agent => [agent.key, agent])));
const addAgentDevices = computed(() => [...new Map(availableAgentsToAdd.value.map(({ device }) => [device.value, device])).values()]);
// Reviewed against the 2026 Stack Overflow and JetBrains developer surveys,
// with open-source and Chinese-market adoption as supplementary evidence.
const addAgentPriority = new Map<AgentAdapterType, number>(([
  "claudeCode", "copilotCli", "codex", "cursorCli", "opencode",
  "antigravity", "antigravityCli", "openclaw", "workbuddy", "trae",
  "windsurf", "warp", "cline", "qwenCode", "codebuddy", "kimiCli",
  "qoder", "geminiCli", "kiloCode", "aider"
] satisfies AgentAdapterType[]).map((type, index) => [type, index]));

function addAgentOrder(type: AgentAdapterType): number {
  // The upstream iFlow CLI service ended in April 2026.
  return addAgentPriority.get(type) ?? (type === "iflow" ? addAgentPriority.size + 1 : addAgentPriority.size);
}

const addAgentItems = computed(() => {
  const notes = new Map(agentDefs.value.map(agent => [agent.type, agent.note]));
  return [...availableAgentsToAdd.value]
    .sort((a, b) => addAgentOrder(a.type) - addAgentOrder(b.type))
    .map(agent => {
      const description = translateText(notes.get(agent.type) || "由这台设备上的 Agent 处理消息");
      // A remote plugin's "local" host is the device named by its section.
      const note = agent.nodeId ? description.replace(/本机\s+/g, "") : description;
      const alias = agent.subtitle?.trim();
      const subtitle = alias && alias !== note ? `${alias} · ${note}` : note;
      return { id: agent.key, title: agent.title, subtitle, device: agent.device.value };
    });
});

const agentAdditionError = ref("");
const agentSetupError = ref("");
const pendingPrimaryTarget = ref<string>();

const primaryAgent = computed(() => gateway.value ? resolvePrimaryAgentTarget(gateway.value) : undefined);

const primaryAgentType = computed(() => primaryAgent.value?.provider);

const primaryLocalAgentType = computed(() => primaryAgent.value?.binding ? undefined : primaryAgent.value?.provider);

const remoteAgentCardOpened = ref<Record<string, boolean>>({});

type PrimaryDirectoryLabel = { instanceName: string; agentName: string };
const primaryDirectoryTarget = computed(() => primaryOnly.value
  ? gateway.value?.remoteAgentTargets?.find(target => target.id === gateway.value?.primaryAgentTarget) : undefined);
const primaryDirectoryLabelKey = computed(() => {
  const target = primaryDirectoryTarget.value;
  return target && gateway.value ? ["route-primary-agent-display", gateway.value.id, target.ownerDeviceId || "", target.instanceId, target.agentId] : undefined;
});
const primaryDirectoryLabel = shallowRef<PrimaryDirectoryLabel>();
watch(primaryDirectoryLabelKey, (key, previous) => {
  if (key && previous && key.every((part, index) => part === previous[index])) return;
  primaryDirectoryLabel.value = key ? readPersistentPreview<PrimaryDirectoryLabel>(key) : undefined;
  if (key && primaryDirectoryVisible) refreshRemoteOnDeviceChange();
}, { immediate: true, flush: "sync" });

function setPrimaryDirectoryLabel(label: PrimaryDirectoryLabel | undefined): void {
  const key = primaryDirectoryLabelKey.value;
  if (!key) return;
  primaryDirectoryLabel.value = label;
  writePersistentPreview(key, label);
}

function updatePrimaryDirectoryLabel(directory: AgentInstanceDirectory): void {
  const target = primaryDirectoryTarget.value;
  if (!target) return;
  const diagnostics = agentDirectoryDiagnosticsForTarget(directory.diagnostics, target);
  if (diagnostics.some(item => item.denied)) {
    setPrimaryDirectoryLabel(undefined);
    return;
  }
  const instance = directory.instances.find(item => item.instanceId === target.instanceId && item.ownerDeviceId === target.ownerDeviceId);
  const agent = instance?.agents.find(item => item.agentId === target.agentId);
  if (agent) setPrimaryDirectoryLabel({ instanceName: instance?.name || "", agentName: agent.name });
  else if (!diagnostics.length) setPrimaryDirectoryLabel(undefined);
}

const primaryAgentItems = computed(() => [...visibleAgentItems.value, ...remoteAgentItems.value].map(agent => ({
  title: agent.id === primaryDirectoryTarget.value?.id && "agent" in agent && !agent.agent && primaryDirectoryLabel.value?.agentName
    ? `远端 · ${primaryDirectoryLabel.value.instanceName ? `${primaryDirectoryLabel.value.instanceName} / ` : ""}${primaryDirectoryLabel.value.agentName}（${agent.instanceId}）` : agent.title,
  value: agent.id,
  provider: "provider" in agent ? agent.provider : agent.type,
  props: { disabled: !agent.enabled }
})));

const configuredPrimary = computed(() => {
  const current = gateway.value;
  return current?.primaryAgentTarget ? configuredRouteAgentTarget(current, current.primaryAgentTarget) : primaryAgent.value;
});

const primarySession = computed(() => {
  const target = configuredPrimary.value;
  const current = gateway.value;
  if (!target || !current) return undefined;
  const remote = target.binding ? remoteAgentItems.value.find(item => item.id === target.id)?.agent : undefined;
  if (target.binding) {
    const session = target.binding.ownerDeviceId ? target : remote;
    return {
      sessionId: session?.sessionId,
      name: target.binding.ownerDeviceId ? target.sessionName : remote?.name,
      workspace: session?.workspace,
      model: remote?.sessionId === session?.sessionId ? remote?.model : undefined,
      dshBaseUrl: undefined
    };
  }
  const session = agentDefs.value.find(agent => agent.type === target.provider)?.renderer.agentRoute?.session?.(current);
  if (!session) return undefined;
  let model: string | undefined;
  if (target.provider === "codex") model = current.agentModel || translateText("沿用会话模型");
  if (target.provider === "dsh") model = current.dshModel
    ? [current.dshModelProvider, current.dshModel].filter(Boolean).join("/")
    : translateText("沿用会话模型");
  return { sessionId: session.sessionId, name: session.sessionName, workspace: session.workspace, model, dshBaseUrl: session.dshBaseUrl };
});

const canOpenPrimarySession = computed(() => {
  const provider = configuredPrimary.value?.provider;
  return (provider === "codex" || provider === "dsh") && Boolean(primarySession.value?.sessionId && primarySession.value.workspace);
});
const primarySessionOpening = ref(false);
const primarySessionFeedback = ref<{ message: string; error: boolean }>();

watch([() => configuredPrimary.value?.id, () => primarySession.value?.sessionId], () => {
  primarySessionFeedback.value = undefined;
});

function openPrimaryAgentSettings(): void {
  const target = configuredPrimary.value;
  if (target) showPrimaryAgentSettings(target);
}

function showPrimaryAgentSettings(target: RouteAgentTarget): void {
  if (target.binding) openRemoteAgentSettings(target.id);
  else {
    openAgentSettings(target.provider);
    if (!agentScanFor(target.provider)) void runAgentTypeScan(target.provider);
  }
}

async function openPrimarySession(): Promise<void> {
  const routeId = gateway.value?.id;
  const target = configuredPrimary.value;
  const session = primarySession.value;
  if (!target || !session || !canOpenPrimarySession.value || primarySessionOpening.value) return;
  primarySessionOpening.value = true;
  primarySessionFeedback.value = undefined;
  const isCurrent = () => gateway.value?.id === routeId && configuredPrimary.value?.id === target.id
    && primarySession.value?.sessionId === session.sessionId;
  try {
    await postAgentThreadAction({
      action: "open", threadId: session.sessionId, cwd: session.workspace,
      ...(session.dshBaseUrl ? { dshBaseUrl: session.dshBaseUrl } : {})
    }, target);
    if (isCurrent()) primarySessionFeedback.value = { message: translateText("已打开会话"), error: false };
  } catch (cause) {
    if (isCurrent()) primarySessionFeedback.value = { message: userFacingError(cause), error: true };
  } finally {
    primarySessionOpening.value = false;
  }
}

const channelCheckAgentItems = computed(() => visibleAgentItems.value.map(agent => ({
  ...agent,
  primary: primaryLocalAgentType.value === agent.type
})));

function channelAgentConnectionLabel(type: AgentAdapterType): string {
  const scan = agentScanFor(type);
  if (connectionsOnly.value || agentScanErrors.value[type] || scan?.hostReady === false) return agentConnectionLabel(type);
  const state = agentStateFor(type);
  if (state.deliveryHealthy === true) return "可投递";
  if (state.lastNotificationError) return "投递失败";
  if (state.bound === true) return "已绑定";
  return agentConnectionLabel(type);
}

function channelAgentConnectionColor(type: AgentAdapterType): string {
  const label = channelAgentConnectionLabel(type);
  if (["可投递", "已绑定", "已发现", "已连接"].includes(label)) return "success";
  if (["扫描中", "未扫描"].includes(label)) return "secondary";
  if (["投递失败", "未安装", "检查失败"].includes(label)) return "error";
  return "warning";
}

function channelAgentDetail(type: AgentAdapterType): string {
  if (!connectionsOnly.value) {
    const state = agentStateFor(type);
    if (typeof state.message === "string" && state.message.trim()) return state.message;
  }
  const scan = agentScanFor(type);
  if (scan?.auth?.message) return scan.auth.message;
  return agentDefs.value.find(agent => agent.type === type)?.note || "当前 Route 已添加的 Agent 端。";
}

function messageProcessingAgentPolicy(type: AgentAdapterType) {
  const policy = gateway.value?.messageProcessingAgents?.[type];
  return {
    enabled: policy?.enabled === true,
    model: policy?.model || (type === "codex" ? DEFAULT_MESSAGE_PROCESSING_AGENT_MODEL : ""),
    reasoningEffort: policy?.reasoningEffort || DEFAULT_MESSAGE_PROCESSING_AGENT_REASONING_EFFORT,
    maxAgents: policy?.maxAgents
  };
}

function supportsManagedTaskFeature(type: AgentAdapterType, feature: "messageProcessingAgent" | "memoryConsolidationAgent" | "planAssistantSessions" | "hooks"): boolean {
  return agentDefs.value.find(item => item.type === type)?.manifest.capabilities.managedTasks?.[feature] === true;
}

function setMessageProcessingAgentPolicy(type: AgentAdapterType, patch: Record<string, unknown>): void {
  if (!gateway.value) return;
  gateway.value.messageProcessingAgents = gateway.value.messageProcessingAgents ?? {};
  gateway.value.messageProcessingAgents[type] = {
    ...messageProcessingAgentPolicy(type),
    ...patch
  };
  store.touch();
}

function agentStateFor(type: AgentAdapterType): Record<string, any> {
  if (!agentDefs.value.some(agent => agent.type === type)) return {};
  // Provider-only runtime state belongs to the selected owner, not every same-provider card.
  if (primaryAgent.value?.binding || primaryLocalAgentType.value !== type) return {};
  return runtime.value.agentStates?.[type] ?? {};
}

function agentScanFor(type: AgentAdapterType): AgentScanResult | undefined { return agentScan.value.agents[type]; }

function agentAuthLabel(type: AgentAdapterType): string {
  const loggedIn = agentScanFor(type)?.auth?.loggedIn;
  if (type === "grokBot" && loggedIn === undefined) return "尚未扫描";
  return loggedIn ? "已登录" : "未登录";
}

function agentConnectionLabel(type: AgentAdapterType): string {
  if (!agentDefs.value.some(agent => agent.type === type)) return "插件不可用";
  if (agentScanLoading.value[type]) return "扫描中";
  if (agentScanErrors.value[type]) return "检查失败";
  const scan = agentScanFor(type);
  if (!scan) return "未扫描";
  if (type === "grokBot" && scan.auth?.loggedIn === undefined) return "尚未扫描";
  if (scan.auth?.required && scan.auth.loggedIn === false) return "未登录";
  if (scan.hostReady === false && type === "codex") return "桌面直连不可用";
  if (scan.hostReady !== undefined) return scan.hostReady ? "已连接" : "未连接";
  if (scan.plugins?.some(plugin => !plugin.installed)) return "插件缺失";
  if (scan.endpoints?.length && !scan.endpoints.some(endpoint => endpoint.healthy)) return "未连接";
  return scan.installed ? "已发现" : "未安装";
}

function fallbackCodexThreadName(): string {
  if (!gateway.value) return "RabiRoute";
  return gateway.value.routeName || gateway.value.name || store.configNameFor(gateway.value) || gateway.value.id || "RabiRoute";
}

function managedAgentSessionContext(type: AgentAdapterType) {
  if (!gateway.value) return null;
  const session = agentDefs.value.find(agent => agent.type === type)?.renderer.agentRoute?.session?.(gateway.value);
  return session ? { ...session, agentAdapter: type, sessionName: session.sessionName || fallbackCodexThreadName() } : null;
}

function managedAgentLabel(type: AgentAdapterType): string { return agentDefs.value.find(item => item.type === type)?.title || type; }

const hookUpdates = reactive<Partial<Record<AgentAdapterType, { loading: boolean; message?: string; error?: string }>>>({});

async function updateHooksToAgent(type: AgentAdapterType): Promise<void> {
  if (hookUpdates[type]?.loading) return;
  const routeId = gateway.value?.id;
  hookUpdates[type] = { loading: true };
  try {
    const response = await fetch(`/api/agent-adapters/hooks/update?adapter=${encodeURIComponent(type)}`, { method: "POST" });
    const result = await response.json();
    if (!response.ok || result.ok !== true) {
      hookUpdates[type] = { loading: false, error: userFacingError(result) };
      return;
    }
    hookUpdates[type] = { loading: false, message: result.message };
    if (gateway.value?.id === routeId) void runAgentTypeScan(type);
  } catch (error) {
    hookUpdates[type] = { loading: false, error: userFacingError(error) };
  }
}

function agentWarnings(type: AgentAdapterType): readonly string[] {
  const scan = agentScanFor(type);
  const project = agentDefs.value.find(agent => agent.type === type)?.renderer.agentRoute?.warnings;
  return project && gateway.value ? project(gateway.value, scan) : (scan?.warnings ?? []);
}

async function addSelectedAgent(key: string): Promise<void> {
  const candidate = addableAgentByKey.value.get(key);
  const current = gateway.value;
  if (!candidate || !current || store.saving) return;
  agentAdditionError.value = "";
  try {
    addRouteAgent(current, candidate.type, candidate.nodeId, candidate.agentId, candidate.ownerDeviceId);
    if (!connectionsOnly.value && !candidate.nodeId && supportsManagedTaskFeature(candidate.type, "hooks") && !current.codexHooks) {
      current.codexHooks = { ...DEFAULT_CODEX_HOOK_SETTINGS };
    }
    store.touch();
    await store.save(current.id);
  } catch (error) {
    if (gateway.value?.id === current.id) {
      agentAdditionError.value = userFacingError(error);
      if (configuredRouteAgentTarget(current, candidate.key)) queueRouteChange(current.id);
    }
  }
}

function updateRemoteSession(targetId: string, session: AgentTargetSession): void {
  if (gateway.value) {
    selectPeerRouteSession(gateway.value, targetId, session);
    touch();
  }
}

async function postAgentThreadAction(payload: Record<string, unknown>, target?: ReturnType<typeof resolvePrimaryAgentTarget>): Promise<Record<string, any>> {
  return postRouteAgentThreadAction(payload, target, { accessToken: managerAccessToken });
}

async function initializePlanAssistants(): Promise<void> {
  if (!gateway.value || codexPlanAssistants.value.loading) return;
  const gatewayId = gateway.value.id;
  const target = primaryAgent.value;
  const assertSelection = routeAgentOperationGuard(gatewayId, target?.id || "", () => ({ gatewayId: gateway.value?.id, targetId: primaryAgent.value?.id }));
  const originalGateway = () => {
    const original = store.gateways.find(item => item.id === gatewayId);
    if (!original) throw new Error("原路线已被移除，已停止秘书初始化。");
    return original;
  };
  codexPlanAssistants.value = {
    count: normalizeCodexPlanAssistantCount(codexPlanAssistants.value.count),
    loading: true,
    message: "",
    error: ""
  };
  try {
    if (!String(gateway.value.agentRoleId || "").trim()) {
      throw new Error("请先为当前 Route 绑定角色，再初始化计划协助会话。");
    }
    if (!target) throw new Error("请先选择主控 Agent。");
    assertSelection();
    await store.save(gatewayId);
    assertSelection();
    const current = originalGateway();
    const remote = target.binding ? remoteAgentItems.value.find(item => item.id === target.id) : undefined;
    if (target.binding && (!remote?.instance?.connected || !remote.agent)) throw new Error("当前远端主控不可用，未创建秘书任务。");
    const rawSource = remote?.agent
      ? { agentAdapter: target.provider, sessionId: remote.agent.sessionId || "", sessionName: remote.agent.name, workspace: remote.agent.workspace || "", dshBaseUrl: remote.agent.dshBaseUrl }
      : managedAgentSessionContext(target.provider);
    if (rawSource && rawSource.agentAdapter !== "codex" && rawSource.agentAdapter !== "dsh") {
      throw new Error(`计划协助会话当前仅支持 Codex 与 DSH 主角色，${managedAgentLabel(rawSource.agentAdapter)} 尚未适配。`);
    }
    const source = rawSource
      ? { ...rawSource, agentAdapter: rawSource.agentAdapter === "dsh" ? "dsh" as const : "codex" as const }
      : null;
    if (!source?.sessionId || !source.workspace) {
      throw new Error(`主 ${managedAgentLabel(primaryAgentType.value || "codex")} 会话尚未完成名称 + ID + workspace 绑定。`);
    }
    const count = normalizeCodexPlanAssistantCount(codexPlanAssistants.value.count);
    const sourceRead = await postAgentThreadAction({
      action: "read",
      agentAdapter: source.agentAdapter,
      threadId: source.sessionId,
      ...(source.dshBaseUrl ? { dshBaseUrl: source.dshBaseUrl } : {})
    }, target);
    assertSelection();
    const sourceThreadName = String(source.agentAdapter === "codex"
      ? sourceRead.thread?.name
      : sourceRead.thread?.name || sourceRead.thread?.title || source.sessionName || fallbackCodexThreadName()).trim();
    if (!sourceThreadName) {
      throw new Error("无法读取 Codex 侧栏显示的 Name，未创建计划秘书 Agent。");
    }
    const titles = codexPlanAssistantSessionTitles(sourceThreadName, count);
    const existing = filterCodexPlanAssistantSessionsForTarget(current.codexPlanAssistantSessions, target.id)
      .filter((session) => planAssistantSessionAgentAdapter(session) === source.agentAdapter);
    const resolved = [] as NonNullable<typeof current.codexPlanAssistantSessions>;

    for (let index = 0; index < titles.length; index += 1) {
      assertSelection();
      const desiredTitle = titles[index];
      const previous = existing[index];
      const result = await postAgentThreadAction({
        action: "resolve",
        agentAdapter: source.agentAdapter,
        threadId: previous?.threadId,
        title: desiredTitle,
        cwd: previous?.workspace || source.workspace,
        createIfMissing: true,
        lookupMode: "state_db",
        ...(source.dshBaseUrl ? { dshBaseUrl: source.dshBaseUrl } : {})
      }, target);
      const thread = result.thread;
      if (!thread?.id) throw new Error(`计划协助会话 ${index + 1} 没有返回完整任务 ID。`);
      resolved.push({
        agentTargetId: target.id,
        ...(source.agentAdapter === "dsh" ? { agentAdapter: "dsh" as const } : {}),
        threadId: thread.id,
        threadName: thread.title || desiredTitle,
        workspace: thread.cwd || previous?.workspace || source.workspace,
        index: index + 1,
        initializedAt: previous?.threadId === thread.id ? previous.initializedAt : undefined
      });
      // Retain a completed creation in the captured route draft even if the user switched while awaiting it.
      const original = originalGateway();
      original.codexPlanAssistantSessions = [...(original.codexPlanAssistantSessions || []).filter(session => session.agentTargetId !== target.id), ...resolved, ...existing.slice(index + 1)];
      assertSelection();
    }

    assertSelection();
    originalGateway().codexPlanAssistantSessions = [...(originalGateway().codexPlanAssistantSessions || []).filter(session => session.agentTargetId !== target.id), ...resolved];
    touch();
    await store.save(gatewayId);
    assertSelection();

    for (const session of resolved) {
      assertSelection();
      if (session.initializedAt) continue;
      await postAgentThreadAction({
        action: "send",
        agentAdapter: source.agentAdapter,
        threadId: session.threadId,
        cwd: session.workspace,
        sandbox: "workspace-write",
        model: current.codexPlanAssistantModel || DEFAULT_CODEX_PLAN_ASSISTANT_MODEL,
        prompt: codexPlanAssistantInitializationPrompt({
          roleId: current.agentRoleId || "",
          sourceAgentAdapter: source.agentAdapter,
          assistantAgentAdapter: source.agentAdapter,
          sourceThreadId: source.sessionId,
          sourceThreadName,
          assistantThreadId: session.threadId,
          assistantThreadName: session.threadName,
          workspace: session.workspace,
          managerBaseUrl: window.location.origin,
          count,
          index: session.index
        }),
        messageSource: {
          type: "agent",
          agentAdapter: source.agentAdapter,
          agentType: "primary_persona",
          sessionId: source.sessionId,
          sessionName: sourceThreadName,
          workspace: source.workspace
        },
        sourceThreadId: source.sessionId,
        sourceAgentType: "primary_persona",
        responsePolicy: "none",
        ...(source.dshBaseUrl ? { dshBaseUrl: source.dshBaseUrl } : {})
      }, target);
      session.initializedAt = new Date().toISOString();
      const bound = originalGateway().codexPlanAssistantSessions?.find(item => item.agentTargetId === target.id && item.threadId === session.threadId);
      if (bound) bound.initializedAt = session.initializedAt;
      assertSelection();
      touch();
      await store.save(gatewayId);
      assertSelection();
    }
    const detached = Math.max(0, existing.length - resolved.length);
    codexPlanAssistants.value = {
      count,
      loading: false,
      message: `已绑定 ${resolved.length} 个持久计划协助会话${detached ? `；另有 ${detached} 个旧会话已从 Route 解绑但未删除` : ""}。`,
      error: ""
    };
    await store.load();
  } catch (error) {
    codexPlanAssistants.value = {
      ...codexPlanAssistants.value,
      loading: false,
      message: "",
      error: userFacingError(error)
    };
  }
}

async function removeAgentBinding(targetId: string): Promise<void> {
  const current = gateway.value;
  if (!current || store.saving) return;
  const target = configuredRouteAgentTarget(current, targetId);
  if (!target) return;
  removeRouteAgent(current, targetId);
  if (target.binding) delete remoteAgentCardOpened.value[targetId];
  else delete agentCardOpened.value[target.provider];
  closeAgentSettings();
  store.touch();
  if (!connectionsOnly.value) {
    await saveAgentSettings();
    return;
  }
  agentAdditionError.value = "";
  try {
    await store.save(current.id);
  } catch (cause) {
    if (gateway.value?.id === current.id) agentAdditionError.value = userFacingError(cause);
    queueRouteChange(current.id);
  }
}

function openAgentConnectionSettings(targetId: string, provider: AgentAdapterType): void {
  if (connectionsOnly.value) {
    const roleId = gateway.value?.agentRoleId || String(route.params.roleId || "");
    const source = typeof route.query.source === "string" ? route.query.source : undefined;
    const settingsTargetId = remoteAgentItems.value.find(target => target.id === targetId)?.settingsTargetId ?? targetId;
    void router.push({ path: roleAgentSessionsPath(roleId), query: { source, tab: "agents", agent: settingsTargetId } });
  } else if (targetId === localAgentTargetKey(provider)) {
    openAgentSettings(provider);
  } else {
    openRemoteAgentSettings(targetId);
  }
}

function selectPrimaryAgent(value: unknown): void {
  const current = gateway.value;
  if (!current || store.saving || typeof value !== "string" || !isRouteAgentTargetEnabled(current, value)) return;
  const target = configuredRouteAgentTarget(current, value);
  if (!target) return;
  if (primaryOnly.value && routeAgentNeedsPrimarySetup(current, value)) {
    pendingPrimaryTarget.value = value;
    agentSetupError.value = "";
    showPrimaryAgentSettings(target);
    return;
  }
  selectRouteAgent(current, value);
  store.touch();
  queueRouteChange(current.id);
}

function openAgentSettings(type: AgentAdapterType): void {
  agentCardOpened.value[type] = true;
  agentSettingsTarget.value = localAgentTargetKey(type);
}

function openRemoteAgentSettings(targetId: string): void {
  remoteAgentCardOpened.value[targetId] = true;
  agentSettingsTarget.value = targetId;
}

async function saveAgentSettings(): Promise<void> {
  const target = gateway.value;
  if (!target || store.saving) return;
  const routeId = target.id;
  const selection = pendingPrimaryTarget.value;
  agentSetupError.value = "";
  const previousPrimary = { primaryAgentTarget: target.primaryAgentTarget, primaryAgentAdapter: target.primaryAgentAdapter };
  if (selection) {
    if (!configuredRouteAgentTarget(target, selection) || !isRouteAgentTargetEnabled(target, selection)) {
      agentSetupError.value = translateText("此 Agent 暂不可用，请返回后重新选择。");
      return;
    }
    if (routeAgentNeedsPrimarySetup(target, selection)) {
      agentSetupError.value = translateText("请先补齐此 Agent 所需的配置。");
      return;
    }
    selectRouteAgent(target, selection);
    store.touch();
  }
  try {
    await store.save(routeId);
    if (gateway.value?.id === routeId) closeAgentSettings();
  } catch (cause) {
    if (selection && gateway.value === target && target.primaryAgentTarget === selection) Object.assign(target, previousPrimary);
    if (gateway.value?.id === routeId) agentSetupError.value = store.error = userFacingError(cause);
  }
}

function closeAgentSettings(): void {
  agentSettingsTarget.value = undefined;
  pendingPrimaryTarget.value = undefined;
  agentSetupError.value = "";
}

function closeLocalAgentSettings(type: AgentAdapterType): void {
  const refresh = agentSettingsTarget.value === localAgentTargetKey(type)
    && connectorNeedsAction(localAgentTileStatus(type, true));
  closeAgentSettings();
  if (refresh) void runAgentTypeScan(type);
}

function setAgentEnabled(targetId: string, enabled: boolean | null): void {
  const current = gateway.value;
  if (!current || typeof enabled !== "boolean" || store.saving || agentTargetEnabled(targetId) === enabled) return;
  applyRouteAgentDraft(current, setRouteAgentTargetEnabled(current, targetId, enabled));
  store.touch();
  queueRouteChange(current.id);
}

watch(() => [gateway.value?.id, enabledLocalAgentTypes.value.join("\n"), agentDefs.value.map(provider => provider.renderer.key).join("\n")], () => {
  scanAgentsOnEntry();
});

const automaticRecoveryLanes = computed(() => {
  const lanes = new Set<RecoveryLane>();
  const target = gateway.value;
  if (!target || target.enabled === false || !connectionViewActive.value) return lanes;
  if (store.managerError) {
    lanes.add("manager");
    return lanes;
  }
  if (displayedEndpointCards.value.some(card => card.available && !isAdapterDisabled(target, card.type)
    && gatewayTileStatus(adapterNeedsGatewayRuntime(card.type)) === "switch"
    && canRefreshMessageConnection(messageObservation(target, card.type)))) lanes.add("messages");
  if (!inspectAgentConnections.value) return lanes;
  for (const type of enabledLocalAgentTypes.value) {
    const scan = agentScanFor(type);
    if (scan?.auth?.required && scan.auth.loggedIn === false) continue;
    if (agentScanner.retryable.value[type] || (scan?.installed && scan.endpoints?.length
      && scan.endpoints.every(endpoint => endpoint.healthy === false))) lanes.add(`agent:${type}`);
  }
  if (agentDirectoryChecked.value && remoteAgentItems.value.some(agent => agent.enabled
    && (!agent.instance?.connected || (!agent.agent && agent.diagnostics.length > 0)))) lanes.add("remoteAgents");
  return lanes;
});
watch([automaticRecoveryLanes, connectionViewActive], ([lanes, active]) => connectorRecovery.update(lanes, active));

watch(() => gateway.value?.configName, (name, previousName) => {
  configNameError.value = "";
  if (!props.embedded && previousName && route.params.id === previousName && name && name !== previousName) {
    void router.replace({ path: routeScopedAdaptersPath(name), query: route.query, hash: route.hash });
  }
});

watch(() => gateway.value?.id, () => {
  closeEndpoint(false);
  closeAgentSettings();
  agentCardOpened.value = {};
  remoteAgentCardOpened.value = {};
  messageTileError.value = "";
  adapterLifecycleRevision.value = {};
  adapterActionBusy.value = {};

  codexPlanAssistants.value = {
    count: Math.max(1, gateway.value?.codexPlanAssistantSessions?.length || 1),
    loading: false,
    message: "",
    error: ""
  };
}, { immediate: true });

const observedConnectorStatuses = computed<ConnectorStatusPreviews>(() => {
    const statuses: Record<string, ConnectorTileStatus> = {};
    if (gateway.value?.enabled === false || gatewayTileStatus(false) !== "switch") return {};
    const scan = messageAdapterScan.value;
    for (const card of displayedEndpointCards.value) {
      if (card.available && !scan.loading && scan.checkedAt && !scan.error && scan.adapters[card.type]?.scan?.state === "ok") {
        statuses[`message:${card.type}`] = messageTileStatus(card.type);
      }
    }
    for (const agent of inspectAgentConnections.value ? visibleAgentItems.value : []) {
      if (agent.enabled && agentScanFor(agent.type) && !agentScanLoading.value[agent.type] && !agentScanErrors.value[agent.type]) {
        statuses[`local:${agent.type}`] = localAgentTileStatus(agent.type, agent.enabled);
      }
    }
    for (const target of inspectAgentConnections.value ? remoteAgentItems.value : []) {
      if (target.enabled && agentDirectoryChecked.value && !lanAgentLoading.value && !target.diagnostics.length) {
        statuses[`remote:${target.id}`] = remoteAgentTileStatus(target);
      }
    }
    return Object.fromEntries(Object.entries(statuses).filter((entry): entry is [string, ConnectorStatusPreviews[string]] =>
      isConnectorStatusPreview(entry[1])));
});

if (!primaryOnly.value) {
  watch(connectorPreviewKey, key => {
    connectorPreviewRequest?.abort();
    connectorPreviewRequest = undefined;
    connectorDiskPreview = undefined;
    connectorPreview.value = key[1] ? readPreview<ConnectorStatusPreviews>(key) ?? {} : {};
  }, { immediate: true, flush: "sync" });
  watch([connectionViewActive, connectorPreviewKey], ([active, key]) => {
    if (active) void loadConnectorDiskPreview(key);
  });
  watch(observedConnectorStatuses, publishConnectorPreview);
}

</script>
<template>
  <div v-if="primaryOnly && gateway" class="primary-agent-profile">
    <div v-if="primaryAgentItems.length" class="primary-agent-controls">
      <PrimaryAgentSelect
        class="primary-agent-select"
        :model-value="gateway.primaryAgentTarget || null"
        :items="primaryAgentItems"
        variant="outlined"
        @update:model-value="selectPrimaryAgent"
      />
      <v-btn v-if="configuredPrimary" size="small" variant="tonal" color="secondary" prepend-icon="mdi-tune-variant" @click="openPrimaryAgentSettings">
        主控 Agent 配置
      </v-btn>
      <v-btn v-if="canOpenPrimarySession" size="small" variant="tonal" color="secondary" prepend-icon="mdi-open-in-new" :loading="primarySessionOpening" @click="openPrimarySession">
        打开会话
      </v-btn>
    </div>
    <v-btn v-else size="small" variant="tonal" :to="{ query: { ...route.query, tab: 'messages' } }">前往消息连接器添加 Agent</v-btn>
    <div v-if="primarySession?.name || primarySession?.model" class="primary-agent-summary text-caption">
      <span v-if="primarySession.name">{{ translateText("会话名称") }} <strong data-no-i18n>{{ primarySession.name }}</strong></span>
      <span v-if="primarySession.model">{{ translateText("模型") }} <strong data-no-i18n>{{ primarySession.model }}</strong></span>
    </div>
    <p v-if="primarySessionFeedback" class="text-caption mt-2 mb-0" :class="{ 'text-error': primarySessionFeedback.error }" role="status">{{ primarySessionFeedback.message }}</p>
  </div>
  <div v-show="!primaryOnly" class="page-shell rr-panel-enter">
    <div v-if="!messageEndpoint" class="page-header route-config-header">
      <div class="route-config-heading">
        <h2 v-if="embedded" class="section-title">消息连接器</h2>
        <h1 v-else class="page-title">消息</h1>
        <div class="page-subtitle">{{ translateText(connectionsOnly ? "管理此角色的消息端和 Agent 连接。" : "配置消息端和 Agent 端。") }}</div>
      </div>
      <div class="page-actions" v-if="gateway">
        <v-text-field v-if="!embedded"
          class="route-config-name-field"
          :model-value="gateway.configName"
          density="compact"
          variant="outlined"
          hide-details="auto"
          placeholder="配置名"
          aria-label="配置名"
          title="用于 data/route 下的目录名"
          :error-messages="configNameError"
          @update:model-value="renameCurrentConfig"
        />
        <v-btn prepend-icon="mdi-connection" color="secondary" variant="tonal" :loading="messageAdapterScan.loading && channelCheckDialogOpen" @click="openChannelCheckDialog">
          通道检查
        </v-btn>
        <v-btn v-if="!embedded" prepend-icon="mdi-folder-open-outline" variant="tonal" @click="store.openConfigFile('route-folder', gateway.id, gateway.agentRoleId || '')">
          打开航线配置
        </v-btn>
      </div>
    </div>

    <RrDangerZone v-if="!embedded && gateway" class="mt-4" :title="translateText('删除路由配置')"
      :description="translateText('只会删除 adapterConfig.json 并停止该路由，历史消息和日志会保留在路由目录里。')">
      <v-btn prepend-icon="mdi-delete" color="error" variant="text" :loading="deletingGateway" @click="deleteCurrentGateway">
        {{ translateText('删除') }}
      </v-btn>
    </RrDangerZone>

    <v-alert v-if="deleteError" type="error" variant="tonal" class="mb-4">{{ deleteError }}</v-alert>
    <v-alert v-if="!gateway" type="info" variant="tonal">暂无路由配置，请先新增或完成快速配置。</v-alert>

    <template v-if="gateway">
      <v-alert v-if="store.managerError" :type="automaticRecovery.has('manager') ? 'info' : 'warning'" variant="tonal" class="mb-4" role="status">
        {{ translateText(automaticRecovery.has("manager") ? "正在恢复连接" : "服务连接失败") }}
        <template v-if="!automaticRecovery.has('manager')" #append>
          <v-btn size="small" variant="tonal" :loading="store.diagnosticsLoading" @click="retryConnectorObservation('manager')">
            {{ translateText("重新连接") }}
          </v-btn>
        </template>
      </v-alert>
      <RoleBindingEditor v-if="!embedded" />

      <v-card v-if="!primaryOnly" class="app-card glass-card section-card connector-section">
        <div v-if="!messageEndpoint || $slots['message-endpoint-actions']" class="section-title-row">
          <div>
            <div class="section-title">消息端</div>
          </div>
          <div v-if="$slots['message-endpoint-actions']" class="d-flex flex-wrap ga-2">
            <slot name="message-endpoint-actions" />
          </div>
          <v-dialog v-if="!externalMessageEndpointCreation" v-model="endpointPickerOpen" v-bind="pickerDialogSize" :aria-label="translateText('添加消息端')"
            @after-enter="endpointPickerSearch?.focus()" @after-leave="applyPendingEndpoint">
            <template #activator="{ props: dialogProps }">
              <v-btn v-bind="dialogProps" variant="tonal" size="small" prepend-icon="mdi-plus"
                :disabled="store.saving || availableEndpoints.length === 0"
                @click="endpointPickerQuery = ''; pendingEndpoint = undefined">{{ translateText('添加消息端') }}</v-btn>
            </template>
            <v-card class="endpoint-picker-dialog">
              <v-card-title class="d-flex align-center justify-space-between">
                <span>{{ translateText('添加消息端') }}</span>
                <v-btn icon="mdi-close" variant="text" density="comfortable" :aria-label="translateText('关闭')" @click="endpointPickerOpen = false" />
              </v-card-title>
              <v-text-field ref="endpointPickerSearch" v-model="endpointPickerQuery" autofocus prepend-inner-icon="mdi-magnify"
                :label="translateText('搜索消息端')" density="compact" variant="outlined" hide-details class="ma-3" />
              <PickerSections :groups="endpointPickerGroups" :query="endpointPickerQuery"
                :navigation-label="translateText('用途')" :results-label="translateText('消息端')">
                <template #default="{ group }">
                  <v-list-item v-for="item in group.choices" :key="item.type" :title="translateText(item.title)"
                    :subtitle="translateText(item.note)" :disabled="store.saving" @click="chooseEndpoint(item.type)">
                    <template #prepend><MessageConnectorIcon :endpoint="item.type" :fallback="item.icon" :size="28" class="me-3" /></template>
                  </v-list-item>
                </template>
                <template #empty>
                  <p class="text-body-2 text-medium-emphasis">{{ translateText('没有匹配的消息端') }}</p>
                </template>
              </PickerSections>
            </v-card>
          </v-dialog>
        </div>

        <TransitionGroup name="rr-list" tag="div" class="message-endpoint-grid" :class="{ 'message-service-endpoint-grid': messageEndpoint }">
          <div v-for="card in displayedEndpointCards.filter(item => item.type !== addingEndpoint)" :key="card.type" class="message-endpoint-tile">
            <MessageConnectorIcon :endpoint="card.type" :fallback="card.icon" />
            <strong class="message-endpoint-name">{{ card.title }}</strong>
            <v-btn class="connector-settings-button" icon="mdi-cog-outline" variant="text" size="small"
              :title="translateText('连接配置')" :aria-label="translateText('连接配置') + ' · ' + card.title"
              @click="openMessageEndpointDetails(card.type)" />
            <div class="connector-tile-controls">
            <ConnectorTileStatusControl :status="messageTileStatus(card.type)" :preview-status="connectorPreviewStatus(`message:${card.type}`)" :name="card.title"
              :disabled="store.saving || endpointPreparing" @reconnect="reconnectMessageEndpoint(card.type)">
              <v-switch :model-value="!isAdapterDisabled(gateway, card.type)" :disabled="store.saving || changingEndpoint !== undefined"
                :loading="changingEndpoint === card.type" color="primary" density="compact" hide-details
                :aria-label="translateText('启用消息端') + ' · ' + card.title" @update:model-value="setAdapterEnabled(card.type, $event)" />
            </ConnectorTileStatusControl>
            </div>
          </div>
        </TransitionGroup>
        <v-btn v-if="endpointToAdd && !externalMessageEndpointCreation" variant="tonal" prepend-icon="mdi-plus" :disabled="store.saving"
          @click="openEndpointSetup(endpointToAdd.type)">{{ translateText('添加消息端') }}</v-btn>
        <RrEmptyState v-else-if="!displayedEndpointCards.length && !$slots['message-endpoint-links']" compact icon="mdi-connection" :title="translateText('尚未添加消息端')" />
        <slot name="message-endpoint-links" />
        <p v-if="messageTileError" role="alert" class="text-error text-body-2 mt-2 mb-0">{{ messageTileError }}</p>
        <p v-if="gatewayConnectionError" role="alert" class="text-error text-body-2 mt-2 mb-0">{{ gatewayConnectionError }}</p>

        <v-dialog :model-value="!!openEndpoint" :max-width="openEndpoint?.type === 'weixin' ? 420 : 640" :persistent="endpointPreparing"
          @update:model-value="value => { if (!value) closeEndpoint(); }">
          <v-card v-if="openEndpoint" :key="openEndpoint.type" rounded="xl">
            <v-card-title class="d-flex align-center justify-space-between">
              <span>{{ openEndpoint.title }}<template v-if="!addingEndpoint"> · {{ translateText("连接配置") }}</template></span>
              <v-btn variant="text" density="comfortable" icon="mdi-close" aria-label="关闭" :disabled="endpointPreparing" @click="closeEndpoint" />
            </v-card-title>
            <v-card-text>
              <v-progress-linear v-if="endpointPreparing" indeterminate color="primary" />
              <p v-if="endpointDialogError" role="alert" class="text-error text-body-2 mt-2">{{ endpointDialogError }}</p>
              <p v-if="pendingXiaomiActivation" role="status" class="section-note">连接验证通过后会自动开启米家。</p>
              <div v-if="!addingEndpoint && openEndpointInstances.length" class="endpoint-instance-status" role="list"
                :aria-label="translateText('该类型的全部实例')">
                <p class="section-note mb-2">{{ translateText('该类型的全部实例') }}</p>
                <div v-for="row in openEndpointInstances" :key="row.key" class="endpoint-instance-row" role="listitem">
                  <div class="endpoint-instance-identity">
                    <strong>{{ row.instanceName }}</strong>
                    <span class="endpoint-instance-route">{{ row.routeName }}</span>
                  </div>
                  <div class="endpoint-instance-state">
                    <span v-if="row.account" class="endpoint-instance-account">{{ row.account }}</span>
                    <span v-if="row.status === 'switch'" class="text-caption text-medium-emphasis">{{ translateText('可用') }}</span>
                    <ConnectorTileStatusControl v-else :status="row.status" :name="row.instanceName" disabled />
                    <v-chip v-if="row.roleName" size="x-small" variant="tonal" color="secondary">
                      {{ translateText('已关联') }} · {{ row.roleName }}
                    </v-chip>
                    <v-chip v-else size="x-small" variant="text" color="secondary">
                      {{ translateText('独立存在') }}
                    </v-chip>
                  </div>
                </div>
              </div>
              <AutomationEndpointSettings v-if="endpointSettingsOpen && endpointDraft" :gateway="endpointDraft" :endpoint="openEndpoint.type" expanded @speech-changed="endpointSpeechChanged = true" />
              <MessageEndpointCardHost v-if="!endpointSettingsOpen && !endpointPreparing && (!endpointNeedsRouteForLogin || endpointLoginRequested)"
                :renderers="settingsRenderersForMessageEndpoint(openEndpoint.type)"
                :context="{ messageEndpointType: openEndpoint.type, routeId: gateway.id, ...(props.napcatInstanceId ? { instanceId: props.napcatInstanceId } : {}), loginRequested: endpointLoginRequested || addingEndpoint === 'qqbot', scan: messageScanFor(openEndpoint.type), scanError: messageAdapterScan.error, scanLoading: messageAdapterScan.loading, refreshScan: runMessageAdapterScan, guidedSetup: pendingXiaomiActivation, connectionReady: resumeXiaomiActivation }"
                :active="true"
                :enabled="!isAdapterDisabled(gateway, openEndpoint.type)"
                :lifecycle-revision="adapterLifecycleRevision[openEndpoint.type] || 0"
                @busy="value => { if (openEndpoint) adapterActionBusy[openEndpoint.type] = value; }"
              />
            </v-card-text>
            <v-card-actions v-if="!endpointPreparing">
              <v-btn v-if="!connectionsOnly && !addingEndpoint && !endpointSettingsOpen" variant="text" @click="openEndpointSettings(openEndpoint.type)">设置</v-btn>
              <v-btn v-if="!addingEndpoint && connectorNeedsAction(messageTileStatus(openEndpoint.type))" variant="text"
                :disabled="store.saving || changingEndpoint !== undefined" @click="setAdapterEnabled(openEndpoint.type, false)">停用</v-btn>
              <v-btn v-if="!addingEndpoint && !endpointSettingsOpen && canConnectOpenEndpoint"
                variant="tonal" :disabled="store.saving" @click="connectEndpoint(openEndpoint.type)">连接</v-btn>
              <v-spacer />
              <v-btn v-if="endpointDialogError" color="primary" variant="tonal" :disabled="store.saving"
                @click="endpointSettingsOpen ? saveEndpoint() : connectEndpoint(openEndpoint.type)">重试</v-btn>
              <v-btn v-else-if="addingEndpoint && !endpointLoginRequested && !pendingXiaomiActivation" color="primary" variant="tonal"
                :disabled="store.saving || !endpointSetupReady || adapterActionBusy[openEndpoint.type]" @click="connectEndpoint(openEndpoint.type)">添加</v-btn>
              <v-btn v-else-if="endpointSettingsOpen ? endpointDraftDirty : store.dirty && openEndpoint.type !== 'weixin'"
                color="primary" variant="tonal" :loading="store.saving" :disabled="adapterActionBusy[openEndpoint.type]" @click="saveEndpoint">确定</v-btn>
              <v-btn v-else-if="addingEndpoint && !endpointNeedsRouteForLogin" variant="text"
                :disabled="adapterActionBusy[openEndpoint.type]" @click="closeEndpoint">完成</v-btn>
            </v-card-actions>
          </v-card>
        </v-dialog>
      </v-card>

      <v-card v-if="!messageEndpoint" class="app-card glass-card section-card connector-section">
        <div class="section-title-row">
          <div class="section-title">Agent 端</div>
          <AutomationDeviceAgentPicker
            :devices="addAgentDevices" :agents="addAgentItems" :loading="lanAgentLoading"
            :device-label="translateText('设备')" :dialog-title="translateText('添加 Agent')"
            @open="refreshLanAgentNodes" @update:model-value="addSelectedAgent">
            <template #activator="{ props }">
              <v-btn
                v-bind="props"
                :disabled="store.saving"
                prepend-icon="mdi-plus"
                variant="tonal"
                size="small"
                :aria-label="translateText('添加 Agent')"
              >
                添加 Agent
              </v-btn>
            </template>
            <template #agent-prepend="{ agent }">
              <AgentAvatar :provider="addableAgentByKey.get(agent.id)?.type" :size="28" class="me-3" aria-hidden="true" />
            </template>
            <template #footer>
              <v-divider />
              <div class="pa-3">
                <details v-if="agentDiscoveryDiagnostics.length" class="mb-2">
                  <summary>{{ translateText('发现诊断') }} ({{ agentDiscoveryDiagnostics.length }})</summary>
                  <v-alert v-for="(diagnostic, index) in agentDiscoveryDiagnostics" :key="`${diagnostic.source}:${diagnostic.ownerDeviceId || ''}:${index}`" type="warning" variant="tonal" density="compact" class="mt-2">
                    <strong>{{ directoryDiagnosticTitle(diagnostic) }}</strong>：{{ userFacingError({ message: diagnostic.message }) }}
                  </v-alert>
                </details>
                <v-btn size="small" variant="text" prepend-icon="mdi-refresh" :loading="lanAgentLoading" @click="refreshLanAgentNodes">刷新实例列表</v-btn>
              </div>
            </template>
          </AutomationDeviceAgentPicker>
        </div>
        <v-alert v-if="agentAdditionError" type="error" variant="tonal" density="compact" class="mb-3">{{ agentAdditionError }}</v-alert>

        <div v-if="!roleSection && primaryAgentItems.length" class="catalog-param-grid mb-4">
          <PrimaryAgentSelect
            class="full-span"
            :model-value="gateway.primaryAgentTarget || null"
            :items="primaryAgentItems"
            placeholder="请选择负责接收消息的 Agent"
            @update:model-value="selectPrimaryAgent"
          />
        </div>

        <div class="message-endpoint-grid">
          <template v-for="agent in visibleAgentItems" :key="agent.type">
            <div class="message-endpoint-tile">
              <AgentAvatar :provider="agent.type" :size="34" aria-hidden="true" />
              <strong class="message-endpoint-name">{{ agent.title }}</strong>
              <v-btn class="connector-settings-button" icon="mdi-cog-outline" variant="text" size="small"
                :title="translateText('连接配置')" :aria-label="translateText('连接配置') + ' · ' + agent.title"
                @click="openAgentConnectionSettings(agent.id, agent.type)" />
              <div v-if="connectionsOnly" class="connector-tile-controls role-agent-binding-controls">
                <v-switch :model-value="agent.enabled" :disabled="store.saving" color="primary" density="compact" hide-details
                  :aria-label="translateText('为此角色启用 Agent') + ' · ' + agent.title" @update:model-value="setAgentEnabled(agent.id, $event)" />
                <v-btn size="small" variant="text" :disabled="store.saving" :aria-label="translateText('解绑 Agent') + ' · ' + agent.title"
                  @click="removeAgentBinding(agent.id)">{{ translateText('解绑') }}</v-btn>
              </div>
              <div v-else class="connector-tile-controls">
              <ConnectorTileStatusControl :status="localAgentTileStatus(agent.type, agent.enabled)" :preview-status="connectorPreviewStatus(`local:${agent.type}`)" :name="agent.title"
                :offline-label="agentScanFor(agent.type)?.hostReady === false && !agentScanErrors[agent.type] ? agentConnectionLabel(agent.type) : undefined"
                :disabled="store.saving" @reconnect="reconnectLocalAgent(agent.type)">
                <v-switch :model-value="agent.enabled" :disabled="store.saving" color="primary" density="compact" hide-details
                  :aria-label="translateText('启用此 Agent') + ' · ' + agent.title" @update:model-value="setAgentEnabled(agent.id, $event)" />
              </ConnectorTileStatusControl>
              </div>
            </div>
            <v-dialog v-if="!connectionsOnly && agentCardOpened[agent.type]" eager scrollable max-width="760" :persistent="store.saving"
              :model-value="agentSettingsTarget === localAgentTargetKey(agent.type)" @update:model-value="open => { if (!open) closeLocalAgentSettings(agent.type); }">
              <v-card rounded="xl">
                <v-card-title class="d-flex align-center justify-space-between">
                  <div class="text-wrap">
                    <div>{{ translateText(primaryOnly ? "主控 Agent 配置" : "配置详情") }}</div>
                    <div class="text-caption text-medium-emphasis">{{ agent.title }}</div>
                  </div>
                  <v-btn variant="text" density="comfortable" icon="mdi-close" aria-label="关闭" :disabled="store.saving" @click="closeLocalAgentSettings(agent.type)" />
                </v-card-title>
                <v-card-text>
                <template v-if="!primaryOnly">
                <v-btn v-if="agentScanFor(agent.type)?.auth?.loginUrl && agentScanFor(agent.type)?.auth?.loggedIn !== true"
                  size="small" variant="tonal" class="mb-3" @click="openExternalUrl(agentScanFor(agent.type)?.auth?.loginUrl)">打开登录</v-btn>
                <v-alert v-if="agentScanErrors[agent.type]" type="warning" variant="tonal" density="compact" class="mb-3">{{ agentScanErrors[agent.type] }}</v-alert>
                <details class="dependency-panel mb-3">
                  <summary>{{ translateText('环境和依赖') }}</summary>
                  <div class="section-note mb-2">{{ agent.note }}</div>
                  <div class="dependency-list">
                    <div v-if="agentScanFor(agent.type)" class="dependency-row">
                      <v-chip size="x-small" :color="agentScanFor(agent.type)?.installed ? 'success' : 'warning'" variant="tonal">
                        {{ translateText(agentScanFor(agent.type)?.installed ? "已发现" : "未发现") }}
                      </v-chip>
                      <div>
                        <strong>{{ translateText('安装状态') }}</strong>
                        <span>{{ translateText(agentScanFor(agent.type)?.installed ? '本机扫描已发现安装或服务。' : '本机扫描未发现安装或服务。') }}</span>
                      </div>
                    </div>
                    <div v-if="agentScanFor(agent.type)?.auth" class="dependency-row">
                      <v-chip size="x-small" :color="agentAuthLabel(agent.type) === '尚未扫描' ? 'secondary' : agentScanFor(agent.type)?.auth?.loggedIn ? 'success' : 'warning'" variant="tonal">
                        {{ agentAuthLabel(agent.type) }}
                      </v-chip>
                      <div>
                        <strong>鉴权</strong>
                        <span>{{ agentScanFor(agent.type)?.auth?.message || "需要确认登录状态。" }}</span>
                      </div>
                      <v-btn
                        v-if="agentScanFor(agent.type)?.auth?.loginUrl"
                        size="small"
                        variant="text"
                        prepend-icon="mdi-open-in-new"
                        @click="openExternalUrl(agentScanFor(agent.type)?.auth?.loginUrl)"
                      >
                        打开登录
                      </v-btn>
                    </div>
                    <div
                      v-for="plugin in agentScanFor(agent.type)?.plugins ?? []"
                      :key="plugin.id"
                      class="dependency-row"
                    >
                      <v-chip size="x-small" :color="plugin.installed && plugin.healthy !== false ? 'success' : 'warning'" variant="tonal">
                        {{ !plugin.installed ? "缺插件" : plugin.healthy === false ? "未就绪" : "已加载" }}
                      </v-chip>
                      <div>
                        <strong>{{ plugin.name }}</strong>
                        <span>{{ plugin.version ? `版本：${plugin.version}` : "未读取到插件版本。" }}</span>
                        <span v-for="detail in plugin.details ?? []" :key="`${plugin.id}-${detail}`">{{ detail }}</span>
                      </div>
                    </div>
                  </div>
                  <div v-if="agentScanFor(agent.type)?.endpoints?.length" class="dependency-endpoints mt-2">
                    <div
                      v-for="endpoint in agentScanFor(agent.type)?.endpoints ?? []"
                      :key="`${agent.type}-${endpoint.url}`"
                      class="status-row compact-status-row"
                    >
                      <span>{{ endpoint.label }}</span>
                      <b :class="endpoint.healthy ? 'text-success' : 'text-warning'">{{ endpoint.url }} · {{ endpoint.healthy ? "可访问" : "未响应" }}</b>
                    </div>
                  </div>
                  <div v-if="supportsManagedTaskFeature(agent.type, 'hooks')" class="mt-3">
                    <v-btn variant="tonal" prepend-icon="mdi-update" :loading="hookUpdates[agent.type]?.loading" @click="updateHooksToAgent(agent.type)">{{ translateText('更新事件 Hook') }}</v-btn>
                    <div class="section-note mt-2">{{ translateText('Hook 向 Rabi 提供 Agent 生命周期事件。触发规则在「自动化 → Agent 规则」中配置。') }}</div>
                    <v-alert v-if="hookUpdates[agent.type]?.error" type="error" variant="tonal" density="compact">{{ hookUpdates[agent.type]?.error }}</v-alert>
                    <v-alert v-else-if="hookUpdates[agent.type]?.message" type="success" variant="tonal" density="compact">{{ hookUpdates[agent.type]?.message }}</v-alert>
                  </div>
                  <div v-if="agentScanFor(agent.type)?.installCandidates?.length" class="dependency-actions mt-2">
                    <v-btn
                      v-for="candidate in agentScanFor(agent.type)?.installCandidates"
                      :key="candidate.label"
                      size="small"
                      variant="tonal"
                      :prepend-icon="candidate.url ? 'mdi-open-in-new' : 'mdi-content-copy'"
                      @click="openScanCandidate(candidate)"
                    >
                      {{ candidate.label }}
                    </v-btn>
                  </div>
                </details>
                </template>
                <template v-if="!primaryOnly && agentSettingsTarget === localAgentTargetKey(agent.type)">
                  <component v-for="renderer in settingsRenderersForAgentConnection(agent.type, agent.renderer)"
                    :is="renderer.component" :key="renderer.key" :context="agentCardContext(agent.type)" />
                </template>
                <v-alert
                  v-for="warning in agentWarnings(agent.type)"
                  :key="warning"
                  type="warning"
                  variant="tonal"
                  density="compact"
                  class="mb-2"
                >
                  {{ warning }}
                </v-alert>
                <AgentAdapterCardHost :renderer="agent.renderer" :context="agentCardContext(agent.type)" />
                <div v-if="supportsManagedTaskFeature(agent.type, 'messageProcessingAgent') && primaryLocalAgentType === agent.type" class="dependency-panel mb-3">
                  <div class="section-title-row compact-row">
                    <div class="section-title small-title d-flex align-center ga-1">
                      消息处理 Agent
                      <SettingsHelp text="消息默认发给主控会话。角色自动化选择「消息处理 Agent」时，使用这里的参数。" />
                    </div>
                  </div>
                  <div class="catalog-param-grid mt-2">
                    <v-text-field
                      :model-value="messageProcessingAgentPolicy(agent.type).model"
                      label="消息处理模型"
                      hide-details
                      data-no-i18n
                      @update:model-value="value => setMessageProcessingAgentPolicy(agent.type, { model: String(value || DEFAULT_MESSAGE_PROCESSING_AGENT_MODEL) })"
                    >
                      <template #append-inner><SettingsHelp text="默认使用 GPT-5.6 Luna。应用于消息处理 Agent 的新轮次。" /></template>
                    </v-text-field>
                    <v-autocomplete
                      :model-value="messageProcessingAgentPolicy(agent.type).reasoningEffort"
                      :items="['low', 'medium', 'high', 'xhigh', 'max']"
                      label="推理强度"
                      hide-details
                      data-no-i18n
                      @update:model-value="value => setMessageProcessingAgentPolicy(agent.type, { reasoningEffort: value })"
                    >
                      <template #append-inner><SettingsHelp text="默认 medium。同一消息组的后续补充沿用已开始的轮次。" /></template>
                    </v-autocomplete>
                    <v-text-field
                      :model-value="messageProcessingAgentPolicy(agent.type).maxAgents"
                      type="number"
                      min="1"
                      :max="MAX_MESSAGE_PROCESSING_AGENTS"
                      label="消息处理 Agent 上限"
                      hide-details
                      @update:model-value="value => setMessageProcessingAgentPolicy(agent.type, { maxAgents: value === '' || value == null ? undefined : Number(value) })"
                    >
                      <template #append-inner><SettingsHelp text="按消息关联和最近使用时间排序，保留前 N 个 Agent。设为 1 时，新消息和未完成的补充集中到「协助处理消息1」。" /></template>
                    </v-text-field>
                  </div>
                  <v-btn
                    class="mt-3"
                    variant="tonal"
                    prepend-icon="mdi-view-dashboard-outline"
                    @click="messageProcessingBoardOpen = true"
                  >
                    打开消息处理看板
                  </v-btn>
                  <v-dialog v-model="messageProcessingBoardOpen" max-width="1200" scrollable>
                    <v-card>
                      <v-card-title class="d-flex align-center justify-space-between">
                        <span>消息处理看板</span>
                        <v-btn icon="mdi-close" variant="text" size="small" title="关闭" @click="messageProcessingBoardOpen = false" />
                      </v-card-title>
                      <v-card-text>
                        <MessageProcessingBoard
                          v-if="messageProcessingBoardOpen"
                          :gateway-id="gateway.id"
                          :enabled="true"
                        />
                      </v-card-text>
                    </v-card>
                  </v-dialog>
                </div>
                  <div v-if="primaryLocalAgentType === agent.type && supportsManagedTaskFeature(agent.type, 'memoryConsolidationAgent')" class="dependency-panel mt-3">
                    <div class="section-title-row compact-row">
                      <div>
                        <div class="section-title small-title d-flex align-center ga-1">
                          独立记忆整理 Agent
                          <SettingsHelp text="角色自动化选择「记忆整理 Agent」时，创建或复用整理会话。" />
                        </div>
                      </div>

                    </div>
                    <div class="catalog-param-grid mt-2">
                      <v-text-field
                        v-if="agent.type === 'codex'"
                        :model-value="gateway.codexMemoryConsolidationAgentModel || DEFAULT_CODEX_MEMORY_CONSOLIDATION_AGENT_MODEL"
                        label="记忆整理模型"
                        hide-details
                        @update:model-value="value => { if (gateway) { gateway.codexMemoryConsolidationAgentModel = String(value || DEFAULT_CODEX_MEMORY_CONSOLIDATION_AGENT_MODEL); touch(); } }"
                      >
                        <template #append-inner><SettingsHelp text="默认使用 GPT-5.6 Terra。应用于记忆整理 Agent 的新轮次。" /></template>
                      </v-text-field>
                    </div>
                  </div>
                  <div v-if="primaryLocalAgentType === agent.type && supportsManagedTaskFeature(agent.type, 'planAssistantSessions')" class="dependency-panel mt-3">
                    <div class="section-title-row compact-row">
                      <div>
                        <div class="section-title small-title d-flex align-center ga-1">
                          计划协助会话
                          <SettingsHelp text="协助会话用于推进计划和汇总结果。关闭后暂停投递，重新开启可复用已有会话。" />
                        </div>
                      </div>
                      <v-switch
                        color="primary"
                        density="compact"
                        hide-details
                        inset
                        :model-value="gateway.codexPlanAssistantEnabled === true"
                        @update:model-value="value => { if (gateway) { gateway.codexPlanAssistantEnabled = value === true; touch(); } }"
                      />
                    </div>
                    <v-alert v-if="gateway.codexPlanAssistantEnabled" :type="agent.type === 'dsh' ? 'success' : 'warning'" variant="tonal" density="compact" class="mt-2 mb-2">
                      <template v-if="agent.type === 'dsh'">
                        DSH 计划协助会话由当前选择的实例创建和复用。请刷新会话并核对任务名称、工作目录与实际回复。
                      </template>
                      <template v-else>
                        实验能力：代码和契约测试已覆盖精确 ID、命名与复用；仍需在真实 {{ managedAgentLabel(agent.type) }} 中确认多会话可见、同 ID 续投和工具 owner。
                      </template>
                    </v-alert>
                    <div v-if="gateway.codexPlanAssistantEnabled" class="catalog-param-grid mt-2">
                      <v-text-field
                        v-if="agent.type === 'codex'"
                        :model-value="gateway.codexPlanAssistantModel || DEFAULT_CODEX_PLAN_ASSISTANT_MODEL"
                        label="计划秘书模型"
                        hide-details
                        @update:model-value="value => { if (gateway) { gateway.codexPlanAssistantModel = String(value || DEFAULT_CODEX_PLAN_ASSISTANT_MODEL); touch(); } }"
                      >
                        <template #append-inner><SettingsHelp text="应用于当前路由的所有计划秘书。默认使用 GPT-5.6 Terra。" /></template>
                      </v-text-field>
                      <v-text-field
                        v-model.number="codexPlanAssistants.count"
                        type="number"
                        :min="1"
                        :max="8"
                        :step="1"
                        label="协助会话数量"
                        hide-details
                      >
                        <template #append-inner><SettingsHelp text="单个会话以「协助处理计划」结尾，多个会话会依次编号。" /></template>
                      </v-text-field>
                      <div class="d-flex align-center ga-2 flex-wrap">
                        <v-btn
                          color="secondary"
                          variant="tonal"
                          prepend-icon="mdi-account-multiple-plus-outline"
                          :loading="codexPlanAssistants.loading"
                          :disabled="codexPlanAssistants.loading"
                          @click="initializePlanAssistants"
                        >
                          创建 / 同步协助会话
                        </v-btn>
                      </div>
                    </div>
                    <div v-if="gateway.codexPlanAssistantEnabled && gateway.codexPlanAssistantSessions?.length" class="d-flex ga-2 flex-wrap mt-2">
                      <v-chip
                        v-for="session in filterCodexPlanAssistantSessionsForTarget(gateway.codexPlanAssistantSessions, localAgentTargetKey(agent.type))"
                        :key="session.threadId"
                        size="small"
                        variant="tonal"
                        color="secondary"
                        data-no-i18n
                      >
                        {{ session.threadName }}
                      </v-chip>
                    </div>
                    <v-alert v-if="codexPlanAssistants.error" type="error" variant="tonal" density="compact" class="mt-2 mb-0">
                      {{ codexPlanAssistants.error }}
                    </v-alert>
                    <v-alert v-else-if="codexPlanAssistants.message" type="success" variant="tonal" density="compact" class="mt-2 mb-0">
                      {{ codexPlanAssistants.message }}
                    </v-alert>
                  </div>

                </v-card-text>
                <v-card-actions>
                  <v-btn v-if="!primaryOnly" variant="text" size="small" @click="removeAgentBinding(agent.id)">移除此 Agent</v-btn>
                  <v-btn v-if="!primaryOnly && connectorNeedsAction(localAgentTileStatus(agent.type, agent.enabled))"
                    variant="text" size="small" @click="setAgentEnabled(agent.id, false); closeAgentSettings()">停用</v-btn>
                  <span v-if="agentSetupError" role="alert" class="text-error text-body-2">{{ agentSetupError }}</span>
                  <v-spacer />
                  <v-btn v-if="pendingPrimaryTarget || store.dirty" size="small" variant="tonal" color="primary" :loading="store.saving" @click="saveAgentSettings">确定</v-btn>
                </v-card-actions>
              </v-card>
            </v-dialog>
          </template>

          <template v-for="target in remoteAgentItems" :key="target.id">
            <div class="message-endpoint-tile">
              <AgentAvatar :provider="target.provider" :size="34" aria-hidden="true" />
              <strong class="message-endpoint-name">{{ target.title }}</strong>
              <v-btn class="connector-settings-button" icon="mdi-cog-outline" variant="text" size="small"
                :title="translateText('连接配置')" :aria-label="translateText('连接配置') + ' · ' + target.title"
                @click="openAgentConnectionSettings(target.id, target.provider)" />
              <div v-if="connectionsOnly" class="connector-tile-controls role-agent-binding-controls">
                <v-switch :model-value="target.enabled" :disabled="store.saving" color="primary" density="compact" hide-details
                  :aria-label="translateText('为此角色启用 Agent') + ' · ' + target.title" @update:model-value="setAgentEnabled(target.id, $event)" />
                <v-btn size="small" variant="text" :disabled="store.saving" :aria-label="translateText('解绑 Agent') + ' · ' + target.title"
                  @click="removeAgentBinding(target.id)">{{ translateText('解绑') }}</v-btn>
              </div>
              <div v-else class="connector-tile-controls">
              <ConnectorTileStatusControl :status="remoteAgentTileStatus(target)" :preview-status="connectorPreviewStatus(`remote:${target.id}`)" :name="target.title"
                :disabled="store.saving || lanAgentLoading" @reconnect="reconnectRemoteAgent(target.id)">
                <v-switch :model-value="target.enabled" :disabled="store.saving" color="primary" density="compact" hide-details
                  :aria-label="translateText('启用此 Agent') + ' · ' + target.title" @update:model-value="setAgentEnabled(target.id, $event)" />
              </ConnectorTileStatusControl>
              </div>
            </div>
            <v-dialog v-if="!connectionsOnly && remoteAgentCardOpened[target.id]" eager scrollable max-width="760" :persistent="store.saving"
              :model-value="agentSettingsTarget === target.id" @update:model-value="open => { if (!open) closeAgentSettings(); }">
              <v-card rounded="xl">
                <v-card-title class="d-flex align-center justify-space-between">
                  <div class="text-wrap">
                    <div>{{ translateText(primaryOnly ? "主控 Agent 配置" : "配置详情") }}</div>
                    <div class="text-caption text-medium-emphasis">{{ target.title }}</div>
                  </div>
                  <v-btn variant="text" density="comfortable" icon="mdi-close" aria-label="关闭" :disabled="store.saving" @click="closeAgentSettings()" />
                </v-card-title>
                <v-card-text>
                <v-alert v-for="(diagnostic, index) in target.diagnostics" :key="`${diagnostic.source}:${index}`" type="warning" variant="tonal" density="compact" class="mb-2">
                  <strong>{{ directoryDiagnosticTitle(diagnostic) }}</strong>：{{ userFacingError({ message: diagnostic.message }) }}
                </v-alert>
                <AgentAdapterCardHost v-if="target.provider === 'deviceAgent'" :renderer="agentDefs.find(item => item.type === target.provider)?.renderer" :context="agentCardContext(target.provider, target.id)" />
                <PeerRouteAgentSettings v-else-if="target.ownerDeviceId" :key="`${gateway.id}:${target.id}`" :target="target" :agent="target.agent" :connected="!!target.instance?.connected" @selected="session => updateRemoteSession(target.id, session)" />
                <InstanceAgentSettings v-else-if="target.instance && target.agent" :key="target.id" :instance="target.instance" :agent="target.agent" @saved="refreshLanAgentNodes" />
                <v-alert v-else type="warning" variant="tonal">此远端 Agent 暂不可用，配置仍然保留，不会改投本机。请刷新实例列表。</v-alert>
                <v-btn class="mt-2" size="small" variant="text" prepend-icon="mdi-refresh" :loading="lanAgentLoading" @click="refreshLanAgentNodes">刷新实例列表</v-btn>
                <PrimaryAgentAdvancedSettings v-if="gateway.primaryAgentTarget === target.id && target.provider !== 'deviceAgent'" :gateway="gateway" :provider="target.provider" :target-title="target.title" :capabilities="agentDefs.find(item => item.type === target.provider)?.manifest.capabilities || {}" :error="codexPlanAssistants.error" :notice="codexPlanAssistants.message" @change="touch">
                  <template #plan-actions>
                    <div v-if="gateway.codexPlanAssistantEnabled" class="catalog-param-grid">
                      <v-text-field v-model.number="codexPlanAssistants.count" type="number" :min="1" :max="8" label="协助会话数量" />
                      <v-btn :loading="codexPlanAssistants.loading" :disabled="codexPlanAssistants.loading || !target.instance?.connected || !target.agent" @click="initializePlanAssistants">创建 / 同步协助会话</v-btn>
                      <v-chip v-for="session in filterCodexPlanAssistantSessionsForTarget(gateway.codexPlanAssistantSessions, target.id)" :key="session.threadId">{{ session.threadName }}</v-chip>
                    </div>
                  </template>
                </PrimaryAgentAdvancedSettings>
                </v-card-text>
                <v-card-actions>
                  <v-btn v-if="!primaryOnly" variant="text" size="small" @click="removeAgentBinding(target.id)">移除此 Agent</v-btn>
                  <v-btn v-if="!primaryOnly && connectorNeedsAction(remoteAgentTileStatus(target))"
                    variant="text" size="small" @click="setAgentEnabled(target.id, false); closeAgentSettings()">停用</v-btn>
                  <span v-if="agentSetupError" role="alert" class="text-error text-body-2">{{ agentSetupError }}</span>
                  <v-spacer />
                  <v-btn v-if="pendingPrimaryTarget || store.dirty" variant="tonal" size="small" color="primary" :loading="store.saving" @click="saveAgentSettings">确定</v-btn>
                </v-card-actions>
              </v-card>
            </v-dialog>
          </template>
        </div>
        <RrEmptyState v-if="!primaryAgentItems.length" compact icon="mdi-robot-outline" :title="translateText('尚未添加 Agent 端')" />


      </v-card>
    </template>

    <v-dialog v-model="channelCheckDialogOpen" max-width="1180" scrollable>
      <v-card class="app-card channel-check-dialog">
        <v-card-title class="d-flex align-center ga-3">
          <v-icon color="secondary">mdi-connection</v-icon>
          <div>
            <div>通道检查</div>
            <div class="section-note">{{ translateText(connectionsOnly ? '检查此角色启用的消息端。Agent 端的状态可在「Agent 服务」查看。' : '检查当前 Route 从消息端经过 Manager 到 Agent 端的完整链路。') }}</div>
          </div>
          <v-spacer />
          <v-btn icon="mdi-close" variant="text" title="关闭" @click="channelCheckDialogOpen = false" />
        </v-card-title>
        <v-divider />
        <v-card-text>
          <v-alert v-if="!roleSection" type="info" variant="tonal" density="compact" class="mb-4">
            状态检查不会修改配置或触发登录。点击 Agent 节点的“投递测试”会发送一条带测试编号的真实消息，用于确认对应 Agent 是否收到。
          </v-alert>

          <div class="d-flex align-center ga-2 flex-wrap mb-4">
            <v-chip :color="channelCheckOverallColor()" variant="tonal">{{ translateText(channelCheckOverallLabel()) }}</v-chip>
            <span v-if="messageAdapterScan.checkedAt" class="section-note">
              用时 {{ messageAdapterScan.durationMs }} ms
            </span>
          </div>

          <v-progress-linear v-if="messageAdapterScan.loading || agentScan.loading" indeterminate color="secondary" class="mb-4" />
          <v-alert v-if="messageAdapterScan.error" type="error" variant="tonal" density="compact" class="mb-4">
            {{ messageAdapterScan.error }}
          </v-alert>

          <div :class="{ 'channel-topology': !connectionsOnly }" :aria-label="translateText(connectionsOnly ? '消息端检查' : '消息端到 Agent 端的通道拓扑')">
            <section class="channel-topology-column channel-topology-messages">
              <div class="channel-topology-heading">
                <v-icon size="18">mdi-message-processing-outline</v-icon>
                <span>消息端</span>
                <small>消息进入</small>
              </div>
              <button
                v-for="item in channelCheckItems"
                :key="item.type"
                type="button"
                class="channel-topology-node channel-topology-message-node"
                :data-tone="gateway && isAdapterDisabled(gateway, item.type) ? 'secondary' : scanConnectionColor(messageScanFor(item.type))"
                @click="openMessageEndpointDetails(item.type)"
              >
                <v-icon class="channel-topology-node-icon">{{ item.icon }}</v-icon>
                <span class="channel-topology-node-main">
                  <strong>{{ item.title }}</strong>
                  <small>{{ channelCheckDetail(messageScanFor(item.type)) }}</small>
                </span>
                <span class="channel-topology-node-status">
                  <v-chip size="x-small" :color="gateway && !isAdapterDisabled(gateway, item.type) ? 'success' : 'secondary'" variant="tonal">
                    {{ gateway && !isAdapterDisabled(gateway, item.type) ? "已启用" : "已停用" }}
                  </v-chip>
                  <v-chip size="x-small" :color="scanConnectionColor(messageScanFor(item.type))" variant="tonal">
                    {{ scanConnectionLabel(messageScanFor(item.type)) }}
                  </v-chip>
                </span>
                <span class="channel-topology-node-action">查看配置</span>
              </button>
              <div v-if="channelCheckItems.length === 0" class="channel-topology-empty">
                <strong>尚未添加消息端</strong>
                <span>先在消息配置页添加一个消息端。</span>
              </div>
            </section>

            <div v-if="!connectionsOnly" class="channel-topology-bridge" aria-hidden="true" />

            <section v-if="!connectionsOnly" class="channel-topology-manager">
              <div class="channel-topology-heading channel-topology-heading-center">
                <v-icon size="18">mdi-routes</v-icon>
                <span>分诊与路由</span>
              </div>
              <div class="channel-topology-node channel-topology-manager-node" data-tone="success">
                <v-icon class="channel-topology-manager-icon">mdi-router-network</v-icon>
                <strong>Rabi Manager</strong>
                <v-chip size="small" color="success" variant="tonal">已启用</v-chip>
                <small>当前 Route 已启用。</small>
              </div>
            </section>

            <div v-if="!connectionsOnly" class="channel-topology-bridge" aria-hidden="true" />

            <section v-if="!connectionsOnly" class="channel-topology-column channel-topology-agents">
              <div class="channel-topology-heading">
                <v-icon size="18">mdi-robot-outline</v-icon>
                <span>Agent 端</span>
                <small>处理与回复</small>
              </div>
              <div
                v-for="agent in channelCheckAgentItems"
                :key="agent.type"
                class="channel-topology-node channel-topology-agent-node"
                :data-tone="channelAgentConnectionColor(agent.type)"
              >
                <v-icon class="channel-topology-node-icon">{{ agent.icon }}</v-icon>
                <span class="channel-topology-node-main">
                  <strong>{{ agent.title }}</strong>
                  <small>{{ channelAgentDetail(agent.type) }}</small>
                </span>
                <span class="channel-topology-node-status">
                  <v-chip v-if="!agent.enabled" size="x-small" variant="tonal">已停用</v-chip>
                  <v-chip v-else-if="agent.primary" size="x-small" color="primary" variant="tonal">主控</v-chip>
                  <v-chip v-else size="x-small" color="secondary" variant="tonal">备用</v-chip>
                  <v-chip size="x-small" :color="channelAgentConnectionColor(agent.type)" variant="tonal">
                    {{ translateText(channelAgentConnectionLabel(agent.type)) }}
                  </v-chip>
                </span>
                <span class="channel-topology-node-actions">
                  <v-btn
                    v-if="!roleSection"
                    size="x-small"
                    color="secondary"
                    variant="tonal"
                    prepend-icon="mdi-send-check-outline"
                    :loading="agentDeliveryTest.loading === localAgentTargetKey(agent.type)"
                    :disabled="!agent.enabled || Boolean(agentDeliveryTest.loading) || store.dirty || agent.type === 'marvis'"
                    @click="runAgentDeliveryTest(agent.type)"
                  >
                    {{ agent.type === "marvis" ? "仅人工接力" : "投递测试" }}
                  </v-btn>
                  <button type="button" class="channel-topology-config-action" @click="openChannelCheckAgentDetails(agent.type)">
                    查看配置
                  </button>
                </span>
              </div>
              <div v-for="target in remoteAgentItems" :key="target.id" class="channel-topology-node channel-topology-agent-node" :data-tone="target.instance?.connected ? 'success' : 'warning'">
                <v-icon class="channel-topology-node-icon">mdi-monitor-dashboard</v-icon>
                <span class="channel-topology-node-main"><strong>{{ target.title }}</strong><small>{{ translateText(target.instance?.connected && target.agent ? '实例在线' : '暂不可用') }}</small></span>
                <span class="channel-topology-node-status">
                  <v-chip v-if="!target.enabled" size="x-small" variant="tonal">已停用</v-chip>
                  <v-chip v-else size="x-small" :color="gateway?.primaryAgentTarget === target.id ? 'primary' : 'secondary'" variant="tonal">{{ gateway?.primaryAgentTarget === target.id ? '主控' : '备用' }}</v-chip>
                </span>
                <span class="channel-topology-node-actions">
                  <v-btn v-if="!roleSection" size="x-small" color="secondary" variant="tonal" prepend-icon="mdi-send-check-outline" :loading="agentDeliveryTest.loading === target.id" :disabled="!target.enabled || Boolean(agentDeliveryTest.loading) || store.dirty || !target.instance?.connected || !target.agent" @click="runAgentDeliveryTest(target.provider, target.id)">投递测试</v-btn>
                  <button type="button" class="channel-topology-config-action" @click="channelCheckDialogOpen = false; openRemoteAgentSettings(target.id)">查看配置</button>
                </span>
              </div>
              <div v-if="channelCheckAgentItems.length === 0 && remoteAgentItems.length === 0" class="channel-topology-empty">
                <strong>尚未添加 Agent 端</strong>
                <span>先在消息配置页添加处理端。</span>
              </div>
            </section>
          </div>

          <v-alert
            v-if="agentDeliveryTest.loading"
            type="info"
            variant="tonal"
            density="compact"
            class="mt-4"
          >
            正在向 {{ primaryAgentItems.find(item => item.value === agentDeliveryTest.loading)?.title || agentDeliveryTest.loading }} 投递真实测试消息…
          </v-alert>
          <v-alert
            v-else-if="agentDeliveryTest.result"
            type="success"
            variant="tonal"
            density="compact"
            class="mt-4"
            title="目标 Agent 已收到测试消息"
          >
            <div class="channel-delivery-test-details">
              <span>目标：{{ primaryAgentItems.find(item => item.value === agentDeliveryTest.result?.agentTargetId)?.title || agentDeliveryTest.result.agentTargetId || agentDeliveryTest.result.agentAdapterType }}</span>
              <span>测试编号：<code>{{ agentDeliveryTest.result.deliveryId }}</code></span>
              <span>完成时间：{{ agentDeliveryTestCompletedAt(agentDeliveryTest.result.completedAt) }}</span>
            </div>
          </v-alert>
          <v-alert
            v-else-if="agentDeliveryTest.error"
            type="error"
            variant="tonal"
            density="compact"
            class="mt-4"
            title="投递测试失败"
          >
            {{ agentDeliveryTest.error }}
          </v-alert>
        </v-card-text>
        <v-divider />
        <v-card-actions>
          <v-spacer />
          <v-btn variant="text" @click="channelCheckDialogOpen = false">关闭</v-btn>
          <v-btn color="secondary" variant="tonal" prepend-icon="mdi-refresh" :loading="messageAdapterScan.loading || agentScan.loading" @click="runChannelCheck">
            重新检查
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<style scoped>
.endpoint-instance-status { margin-block: 8px 12px; padding-block-start: 8px; border-block-start: 1px solid var(--rr-border); }
.endpoint-instance-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-block: 6px;
}
.endpoint-instance-row + .endpoint-instance-row { border-block-start: 1px dashed var(--rr-border); }
.endpoint-instance-identity { display: flex; flex-direction: column; min-width: 0; }
.endpoint-instance-identity strong { font-size: .875rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.endpoint-instance-route { color: var(--rr-text-muted, rgba(var(--v-theme-on-surface), .62)); font-size: .75rem; }
.endpoint-instance-state { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
.endpoint-instance-account { font-size: .75rem; color: var(--rr-text-muted, rgba(var(--v-theme-on-surface), .62)); }
@media (max-width: 540px) {
  .endpoint-instance-row { flex-direction: column; align-items: flex-start; }
  .endpoint-instance-state { justify-content: flex-start; }
}
.message-endpoint-grid.message-service-endpoint-grid { grid-template-columns: minmax(0, 1fr); }
.endpoint-picker-dialog { height: 100%; display: flex; flex-direction: column; }
.endpoint-picker-dialog .v-text-field { flex: 0 0 auto; }
.primary-agent-profile {
  padding-block-start: 16px;
  border-block-start: 1px solid var(--rr-border);
}

.primary-agent-controls, .primary-agent-summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.primary-agent-select {
  flex: 1 1 15rem;
  min-width: 0;
}

.primary-agent-summary {
  margin-block-start: 8px;
  color: var(--rr-muted);
  overflow-wrap: anywhere;
}

.route-config-header {
  align-items: flex-end;
}

.route-config-name-field {
  flex: 0 0 210px;
  width: 210px;
}

@media (max-width: 720px) {
  .route-config-name-field {
    flex: 1 1 100%;
    width: 100%;
  }
}

.connector-section {
  container: connectors / inline-size;
}

.message-endpoint-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

@container connectors (max-width: 70rem) {
  .message-endpoint-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@container connectors (max-width: 54rem) {
  .message-endpoint-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container connectors (max-width: 36rem) {
  .message-endpoint-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

.message-endpoint-tile {
  display: grid;
  grid-template-areas: "icon title title" "controls controls settings";
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 8px;
  align-items: center;
  padding: 12px;
  border: thin solid rgba(var(--v-border-color), var(--v-border-opacity));
  border-radius: 14px;
  background: rgb(var(--v-theme-surface));
}

.message-endpoint-name {
  grid-area: title;
  font-size: 0.875rem;
  overflow-wrap: anywhere;
}

.message-endpoint-tile > :first-child {
  grid-area: icon;
}

.connector-tile-controls {
  grid-area: controls;
  justify-self: start;
}

.role-agent-binding-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.connector-settings-button {
  grid-area: settings;
}
</style>

import { ROLE_CONFIGURATION_KEYS, type RoleConfiguration } from "@shared/roleConfiguration";
import { defineStore } from "pinia";
import { confirmDialog } from "../components/ui/confirmDialog";
import { readWithinDeadline } from "../readWithinDeadline";
import { getTimeoutMs } from "../timeoutSettingsClient";
import { computed, ref } from "vue";
import type { AgentAdapterType, AgentDeliveryTestResult, GatewayDefinition, GatewayPayload, MessageAdapterType, MetaPayload, NetworkOptions, RouteCatalogVersion, RuntimeStatus } from "../types";
import {
  applyAdapterDefaults,
  adaptersNeedGatewayRuntime,
  configNameFor,
  createDefaultGateway,
  gatewayAdapterTypes,
  isQuickSetupNeeded,
  sanitizeConfigName,
  setGatewayAdapters
} from "../utils/gatewayHelpers";
import { routeKeyFromWebguiHash } from "../routeScopedNavigation";
import {
  agentAdapterValues, defaultMessageAdapterNotificationRules, ensureMessageAdapterAutomationRules,
  notificationRulesFromPersonaAutomations, personaAutomationRulesFromNotificationRules
} from "@shared/gatewayConfigModel";
import { readGatewayRuntimeState, type GatewayRuntimeState } from "@shared/gatewayRuntimeState";
import { cloneGatewayValue, mergeGatewayDraft, sameGatewayValue } from "../gatewayDraft";
import { routeActivationFollowUpPending, routeActivationSaveMessage, type RouteActivationFeedback } from "../routeActivationFeedback";
import { localAgentTargetKey } from "@shared/routeAgentTargets";
import { applyRouteAgentDraft } from "../routeAgentTargetEditor";
import {
  boundedRouteCatalogMutationFetch,
  committedRouteCatalogRevision,
  routeCatalogMutationFailureIsDefinitive,
  type PendingRouteCatalogMutation,
  RouteCatalogMutationLedger
} from "../routeCatalogMutationLedger";

const pluginApiBase = "/plugin/napcat-plugin-rabiroute/api";
const isPluginShell = window.location.pathname.startsWith("/plugin/");
const apiBase = isPluginShell ? pluginApiBase : "";

type LoadOptions = {
  replaceDirtyConfig?: boolean;
  includeDiagnostics?: boolean;
};

// Reading the response body is part of the display request. Mutation receipts use a separate deadline.
function readGatewaySnapshot<T = GatewayPayload>(path: string, owner: AbortSignal, diagnostic = false) {
  return readWithinDeadline(owner, getTimeoutMs("webgui.gateway.read", 20_000), async signal => {
    const response = await fetch(path, { cache: "no-store", signal });
    signal.throwIfAborted();
    const denied = diagnostic && [401, 403, 404, 409].includes(response.status);
    const body = denied ? undefined : await response.json() as T;
    return { response, body, denied };
  });
}

const routeCatalogMutationLedger = new RouteCatalogMutationLedger();

export type GatewayRouteSummary = Readonly<{
  id: string;
  configName: string;
  name: string;
  agentRoleId: string;
  running: boolean;
}>;

function asManagerRows(value: unknown): RuntimeStatus[] {
  return Array.isArray(value) ? value as RuntimeStatus[] : [];
}

function managerErrorOf(value: unknown): string {
  if (value && typeof value === "object" && "error" in value) {
    return String((value as { error?: unknown }).error || "");
  }
  return "";
}

function routeSummariesFrom(value: unknown): GatewayRouteSummary[] {
  return asManagerRows(value)
    .map((gateway) => ({
      id: String(gateway.id || "").trim(),
      configName: String(gateway.configName || configNameFor(gateway)).trim(),
      name: String(gateway.name || "").trim(),
      agentRoleId: String(gateway.agentRoleId || "").trim(),
      running: gateway.running === true
    }))
    .filter((gateway) => Boolean(gateway.id));
}

function isAgentAdapterType(value: unknown): value is AgentAdapterType {
  return typeof value === "string" && agentAdapterValues.has(value as AgentAdapterType);
}

function normalizeAgentAdapterType(value: unknown): AgentAdapterType | null {
  return isAgentAdapterType(value) ? value : null;
}

// Only older catalogs can interpret the prefix of a literal account name as a role.
function needsExactAccountName(item?: GatewayDefinition): boolean {
  return !!item && !!(item.messageServiceConnection || item.roleConnection)
    && (item.id.includes("__") || configNameFor(item).includes("__"));
}

// A connector response includes generated delivery rules. Compare both views
// against their defaults, even if the other view happens to be an empty list.
function hasAccountRules(current: GatewayDefinition, allowEmpty: boolean): boolean {
  if (current.automationRules === undefined && current.notificationRules === undefined) return false;
  const adapters = gatewayAdapterTypes(current);
  const defaults = ensureMessageAdapterAutomationRules(personaAutomationRulesFromNotificationRules(
    defaultMessageAdapterNotificationRules(adapters), current.heartbeatIntervalSeconds
  ), adapters, { includeRolePanel: false });
  const custom = (value: unknown, projected: unknown) => value !== undefined
    && !(allowEmpty && Array.isArray(value) && value.length === 0) && !sameGatewayValue(value, projected);
  return custom(current.automationRules, defaults)
    || custom(current.notificationRules, notificationRulesFromPersonaAutomations(defaults));
}

function checkConnectorSave(current: GatewayDefinition | undefined, next: GatewayDefinition, catalog?: RouteCatalogVersion): void {
  const exactNames = catalog?.connectorIdentityVersion === 2;
  if (current?.roleBindingConstraint === "legacy"
    && (current.agentRoleId !== next.agentRoleId || (current.agentRoleDeviceId || "") !== (next.agentRoleDeviceId || ""))) {
    throw new Error("此连接仍有旧版角色设置。请先迁移这些设置，再更换或解除角色绑定。");
  }
  if (current && !current.agentRoleId && !current.agentRoleDeviceId && !current.roleConnection) {
    // Check the fresh server copy. Selecting a role clears these values from the draft.
    const account: RoleConfiguration = current;
    const configured = (value: unknown) => value !== undefined && (!Array.isArray(value) || value.length > 0);
    const templates = configured(account.automationDeliveryTemplates)
      || (account.defaultMessageDeliveryTemplate !== undefined && account.defaultMessageDeliveryTemplate !== "");
    const keywords = configured(account.speechTriggerKeywords);
    if (next.agentRoleId || next.agentRoleDeviceId) {
      if (current.roleBindingConstraint === "account" || templates || keywords || hasAccountRules(current, true)) {
        throw new Error("账号已有独立的自动化规则、通知、模板或语音唤醒词。为保留这些设置，暂未绑定角色，请先核对账号设置。");
      }
    } else if (catalog?.standaloneBindingProtection !== true && (exactNames ? templates : keywords)) {
      // Before exact identifiers, templates were accepted from the request.
      // The first v2 writer preserved stored keywords but stripped account templates.
      throw new Error("当前管理端保存连接时可能覆盖账号的消息模板或语音唤醒词。已保留草稿，请更新管理端后重试。");
    }
  }
  if (exactNames) return;
  if (needsExactAccountName(next) || needsExactAccountName(current)) {
    throw new Error("当前管理端可能把账号名中的双下划线当作分隔符。为避免误改其他账号，请更新管理端后重试。");
  }
  if (current && (current.messageServiceConnection || next.messageServiceConnection)
    && (current.agentRoleId || current.agentRoleDeviceId) && !next.agentRoleId && !next.agentRoleDeviceId
    && (current.messageAdapters?.length || next.messageAdapters?.length || current.messageAdapterType || next.messageAdapterType)) {
    throw new Error("解除角色绑定可能恢复旧自动化规则。已保留草稿，请更新管理端后重试。");
  }
  // Before v2 even an explicitly muted account could get default delivery on edit.
  if (current?.messageServiceConnection && !current.agentRoleId && !current.agentRoleDeviceId
    && hasAccountRules(current, false)) {
    throw new Error("当前管理端保存连接时可能覆盖已有的自动化规则。已保留草稿，请更新管理端后重试。");
  }
}

/** Never round-trip an old role's settings through an endpoint save. */
function clearRoleProjections(gateway: GatewayDefinition, persisted?: GatewayDefinition): void {
  const standalone = !gateway.agentRoleId && !gateway.agentRoleDeviceId && !gateway.roleConnection;
  const existing = standalone && persisted && !persisted.agentRoleId && !persisted.agentRoleDeviceId && !persisted.roleConnection
    ? persisted as unknown as Record<string, unknown> : undefined;
  const settings = gateway as unknown as Record<string, unknown>;
  for (const key of ROLE_CONFIGURATION_KEYS) {
    if (key === "codexHooks" && standalone && (!persisted || existing)) continue;
    // Older Managers persist these three fields on independent accounts. Only
    // retain the latest server values while the same account remains unbound.
    if (existing && Object.hasOwn(existing, key) && (key === "automationScheduleSchemaVersion"
      || key === "automationDeliveryTemplates" || key === "defaultMessageDeliveryTemplate")) {
      settings[key] = existing[key];
    } else delete settings[key];
  }
  delete gateway.roleBindingConstraint;
  delete gateway.routeProfiles;
  delete gateway.roleNotificationRules;
  delete gateway.roleRouteNames;
}

export const useGatewayStore = defineStore("gateway", () => {
  const gateways = ref<GatewayDefinition[]>([]);
  const managerRows = ref<RuntimeStatus[]>([]);
  const runtimeEvents = new Map<string, { sequence: number; state: GatewayRuntimeState }>();
  let runtimeEventSequence = 0;
  let runtimeCatchUp: Promise<void> | undefined;
  const routeSummaries = ref<GatewayRouteSummary[]>([]);
  const routeBootstrapLoading = ref(false);
  const routeBootstrapError = ref("");
  const routeCatalogRevisionHash = ref("");
  const managerLifecycleKey = ref("");
  const managerConnected = computed(() => Boolean(managerLifecycleKey.value));
  const pendingMetaReads = ref(0);
  let metadataRead: Promise<string> | undefined;
  let metadataSequence = 0;
  let routeReads = new AbortController();
  let catalogReads = new AbortController();
  let identityEdits = 0;
  let identityRevision = 0;
  const managerError = ref("");
  const networkOptions = ref<NetworkOptions>({ adapters: {}, localAddresses: [], httpServers: [], websocketClients: [] });
  const configFiles = ref<Record<string, string>>({});
  const selectedGatewayId = ref("");
  const requestedRouteKey = ref(routeKeyFromWebguiHash(window.location.hash));
  const routeConfigLoaded = ref(false);
  let networkRead: Promise<void> | undefined;
  let routeConfigRead: Promise<void> | undefined;
  let detailedConfigRead: Promise<void> | undefined;
  let routeSummaryRead: Promise<void> | undefined;
  let diagnosticsRead: { order: number; controller: AbortController; done: Promise<void> } | undefined;
  // A summary and an expanded response can cross on the wire. Keep the results
  // of the latest successful read, including live events observed in the meantime.
  let runtimeReadSequence = 0;
  let publishedRuntimeRead = 0;
  // Failed reads clear the write precondition. They do not change which
  // successful snapshot a delayed settings response must match.
  let publishedCatalog = { order: 0, revision: "" };
  const routeSummariesLoaded = ref(false);
  const loading = ref(false);
  const diagnosticsLoading = ref(false);
  const diagnosticsLoaded = ref(false);
  const saving = ref(false);
  const savedGateways = ref<GatewayDefinition[]>([]);
  const emptyRoleConnections = new Map<string, GatewayDefinition>();
  function isChanged(gateway: GatewayDefinition): boolean {
    const baseline = savedGateways.value.find(saved => saved.id === gateway.id) ?? emptyRoleConnections.get(gateway.id);
    return !sameGatewayValue(gateway, baseline);
  }
  const dirty = computed(() => !sameGatewayValue(
    gateways.value.filter(gateway => !emptyRoleConnections.has(gateway.id) || isChanged(gateway)).sort((a, b) => a.id.localeCompare(b.id)),
    [...savedGateways.value].sort((a, b) => a.id.localeCompare(b.id))
  ));
  const saveState = ref<"idle" | "saving" | "confirming" | "saved" | "conflict" | "error">("idle");
  const saveMessage = ref("");
  /** The exact operation whose native activation is still pending, if any. */
  const activationFollowUp = ref("");
  let activationRead: { operationId: string; again: boolean; flight?: Promise<void> } | undefined;
  let saveFlight: Promise<void> | undefined;
  let saveFlightDraft: { routeId: string | undefined; draft: GatewayDefinition | undefined } | undefined;
  const pendingSaveDrafts = new Map<string, { id: string; submitted: GatewayDefinition }>();
  const error = ref("");
  const quickSetupDialogOpen = ref(false);
  const pendingSelectedConfigName = ref("");
  const meta = ref<MetaPayload>({
    version: "",
    githubUrl: "https://github.com/vb2250158/RabiRoute",
    managerPort: 0,
    rabiGuid: "",
    rabiName: "",
    webguiLan: {
      enabled: false,
      tokenConfigured: false,
      listeningOnLan: false,
      restartRequired: false
    },
    rabiLinkRelay: {
      enabled: false,
      url: "",
      token: "",
      tokenConfigured: false,
      deviceId: "",
      claimWaitMs: 60000,
      replyIdleTimeoutMs: 60000,
      speechServiceUrl: "http://127.0.0.1:8781"
    },
    rabiLinkRelayRuntime: {
      state: "disabled",
      message: "RabiLink Relay 全局连接已关闭。"
    },
    computerName: ""
  });

  const emptyRouteCatalog = computed(() => {
    const catalog = meta.value.routeLifecycle?.catalog;
    return !pendingMetaReads.value && !!managerLifecycleKey.value && catalog?.state === "ready" && !!routeCatalogRevisionHash.value
      && catalog.routeConfigHash === routeCatalogRevisionHash.value && routeSummariesLoaded.value
      && !routeBootstrapLoading.value && !routeBootstrapError.value && !managerError.value
      && !loading.value && !saving.value && !dirty.value && !error.value && !managerRows.value.length && !gateways.value.length;
  });

  const selectedIndex = computed(() => gateways.value.findIndex(gateway => gateway.id === selectedGatewayId.value));
  const selectedGateway = computed(() => gateways.value[selectedIndex.value] || null);
  const routeSelectionMissing = computed(() => routeConfigLoaded.value && Boolean(requestedRouteKey.value) && !selectedGateway.value);

  function syncRouteSelection(hash = window.location.hash): void {
    requestedRouteKey.value = routeKeyFromWebguiHash(hash);
    if (requestedRouteKey.value) {
      selectedGatewayId.value = gateways.value.find(gateway =>
        configNameFor(gateway) === requestedRouteKey.value || gateway.id === requestedRouteKey.value
      )?.id || "";
      return;
    }
    if (!gateways.value.some(gateway => gateway.id === selectedGatewayId.value)) {
      selectedGatewayId.value = gateways.value[0]?.id || "";
    }
  }

  function routeSummaryForKey(value: string): GatewayRouteSummary | null {
    const key = String(value || "").trim();
    if (!key) return null;
    return routeSummaries.value.find((gateway) => gateway.id === key || gateway.configName === key) || null;
  }

  const selectedRouteSummary = computed(() => {
    if (requestedRouteKey.value) return routeSummaryForKey(requestedRouteKey.value);
    const selected = selectedGateway.value;
    return selected ? routeSummaryForKey(selected.id) : null;
  });

  const selectedRuntime = computed(() => {
    const gateway = selectedGateway.value;
    if (!gateway) return {} as RuntimeStatus;
    return managerRows.value.find(row => row.id === gateway.id) || {} as RuntimeStatus;
  });

  const runningCount = computed(() => gateways.value.filter(gateway => {
    const runtime = runtimeFor(gateway.id);
    if (gateway.enabled === false || runtime.enabled === false) return false;
    if (!adaptersNeedGatewayRuntime(gatewayAdapterTypes(gateway))) return true;
    return runtime.running;
  }).length);
  const quickSetupNeeded = computed(() => isQuickSetupNeeded(gateways.value));

  function runtimeFor(id: string): RuntimeStatus {
    return managerRows.value.find(row => row.id === id) || {} as RuntimeStatus;
  }

  function applyRuntimeRows(value: unknown, observedAt: number, order: number, detailed = false): void {
    if (order < publishedRuntimeRead) return;
    publishedRuntimeRead = order;
    if (!detailed && diagnosticsRead && diagnosticsRead.order < order) retireDiagnostics();
    managerError.value = managerErrorOf(value);
    diagnosticsLoaded.value = detailed && Array.isArray(value);
    managerRows.value = asManagerRows(value).map(row => {
      const newer = runtimeEvents.get(row.id);
      return newer && newer.sequence > observedAt ? { ...row, ...newer.state } : row;
    });
  }

  function applyGatewayRuntimeState(value: unknown): void {
    const state = readGatewayRuntimeState(value);
    if (!state) return;
    runtimeEvents.set(state.id, { sequence: ++runtimeEventSequence, state });
    const row = managerRows.value.find(item => item.id === state.id);
    if (row) Object.assign(row, state);
    const index = routeSummaries.value.findIndex(item => item.id === state.id);
    const summary = routeSummaries.value[index];
    if (summary && summary.running !== state.running) routeSummaries.value[index] = { ...summary, running: state.running };
  }

  function refreshGatewayRuntimeStates(): Promise<void> | undefined {
    if (!managerRows.value.length && !routeSummaries.value.length) return;
    if (runtimeCatchUp) return runtimeCatchUp;
    const { signal } = routeReads;
    const observedAt = runtimeEventSequence;
    runtimeCatchUp = (async () => {
      try {
        const { response, body } = await readGatewaySnapshot(`${apiBase}/gateways?summary=1`, signal);
        if (signal.aborted || !response.ok || body?.code !== 0) return;
        for (const row of asManagerRows(body.data?.manager)) {
          if ((runtimeEvents.get(row.id)?.sequence ?? 0) <= observedAt) applyGatewayRuntimeState(row);
        }
      } catch { /* The last confirmed state remains available while the connection recovers. */ }
    })().finally(() => { if (!signal.aborted) runtimeCatchUp = undefined; });
    return runtimeCatchUp;
  }

  function touch(): void {
    if (saveState.value === "saved") {
      saveMessage.value = "";
      activationFollowUp.value = "";
    }
  }

  function openQuickSetup(): void {
    quickSetupDialogOpen.value = true;
  }

  function closeQuickSetup(): void {
    quickSetupDialogOpen.value = false;
  }

  function normalizeGateways(items = gateways.value): void {
    items.forEach(gateway => {
      // Only a legacy composite ID without a separate owner or configuration
      // name represents the retired Route toggle. Keep saved connector state.
      const legacy = !gateway.messageServiceConnection && !gateway.roleConnection
        && !gateway.configName && !gateway.agentRoleId && !gateway.agentRoleDeviceId && gateway.id.includes("__");
      gateway.enabled = legacy || gateway.enabled !== false;
      const agentAdapters = (Array.isArray(gateway.agentAdapters) ? gateway.agentAdapters : [])
        .map(normalizeAgentAdapterType)
        .filter((item): item is AgentAdapterType => Boolean(item));
      gateway.agentAdapters = [...new Set(agentAdapters)];
      applyRouteAgentDraft(gateway);
      applyAdapterDefaults(gateway);
    });
  }

  function applyRouteCatalogVersion(value: RouteCatalogVersion | undefined): void {
    const routeConfigHash = String(value?.routeConfigHash || "").trim().toLowerCase();
    routeCatalogRevisionHash.value = /^[a-f0-9]{64}$/.test(routeConfigHash) ? routeConfigHash : "";
  }

  // A save, deletion or explicit reload owns a newer catalog snapshot. An
  // earlier read may still finish after its fetch (or the JSON decode) was cancelled.
  function supersedeCatalogReads(): void {
    catalogReads.abort();
    catalogReads = new AbortController();
    routeSummaryRead = routeConfigRead = detailedConfigRead = undefined;
    retireDiagnostics();
    diagnosticsLoaded.value = false;
    loading.value = routeBootstrapLoading.value = false;
  }

  // A Manager replacement retires all display reads, but not a user's drafts
  // or the operation IDs needed to resolve outstanding writes.
  function retireRouteReads(): void {
    supersedeCatalogReads();
    routeReads.abort();
    routeReads = new AbortController();
    networkRead = undefined;
    networkOptions.value = { adapters: {}, localAddresses: [], httpServers: [], websocketClients: [] };
    runtimeCatchUp = undefined;
    activationRead = undefined;
    publishedCatalog = { order: 0, revision: "" };
    routeConfigLoaded.value = false;
    routeSummariesLoaded.value = false;
    runtimeEvents.clear();
    managerRows.value = [];
    routeSummaries.value = [];
    routeBootstrapError.value = managerError.value = "";
  }

  // A settings response updates the current metadata object. An overlapping
  // display read must not replace that object with a pre-save snapshot.
  function beginIdentityEdit(): () => void {
    identityEdits++;
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      identityEdits--;
      identityRevision++;
    };
  }

  // Display reads share one in-flight snapshot. Each write fence requests its
  // own observation, even while an older browser request is waiting.
  function loadMeta(required = false): Promise<string> {
    if (required || !metadataRead) {
      const read = ++metadataSequence;
      metadataRead = readMetadata(read).finally(() => {
        if (metadataSequence === read) metadataRead = undefined;
      });
    }
    if (required) return metadataRead;
    const active = () => managerLifecycleKey.value;
    return metadataRead.then(active, active);
  }

  async function readMetadata(read: number): Promise<string> {
    pendingMetaReads.value++;
    const revision = identityRevision;
    const relayStatus = meta.value.rabiLinkRelayRuntime;
    try {
      const response = await fetch(`${apiBase}/meta`, {
        cache: "no-store", signal: AbortSignal.timeout(getTimeoutMs("webgui.identity.read", 5000))
      });
      if (!response.ok) throw new Error(`Manager /meta failed (HTTP ${response.status}).`);
      const nextMeta = await response.json() as MetaPayload;
      const applicationGenerationId = String(nextMeta.applicationGenerationId || "").trim();
      const managerInstanceId = String(nextMeta.managerInstanceId || "").trim();
      if (!applicationGenerationId || !managerInstanceId) {
        throw new Error("Manager /meta did not publish applicationGenerationId and managerInstanceId.");
      }
      const nextLifecycleKey = `${applicationGenerationId}\u0000${managerInstanceId}`;
      if (read !== metadataSequence) {
        if (managerLifecycleKey.value !== nextLifecycleKey) throw new Error("Manager 已重启，请重试。");
        return nextLifecycleKey;
      }
      const replaced = meta.value.managerInstanceId && (meta.value.managerInstanceId !== managerInstanceId
        || meta.value.applicationGenerationId !== applicationGenerationId);
      if (replaced) retireRouteReads();
      if (managerLifecycleKey.value !== nextLifecycleKey) routeCatalogRevisionHash.value = "";
      managerLifecycleKey.value = nextLifecycleKey;
      if (!replaced && (identityEdits || revision !== identityRevision)) return nextLifecycleKey;
      if (!replaced && relayStatus !== meta.value.rabiLinkRelayRuntime) {
        nextMeta.rabiLinkRelayRuntime = meta.value.rabiLinkRelayRuntime;
      }
      if (nextMeta.rabiLinkRelay) delete nextMeta.rabiLinkRelay.token;
      meta.value = nextMeta;
      return nextLifecycleKey;
    } catch (metaError) {
      if (read === metadataSequence) {
        managerLifecycleKey.value = "";
        routeCatalogRevisionHash.value = "";
      }
      throw metaError;
    } finally {
      pendingMetaReads.value--;
    }
  }

  async function retireRejectedRouteMutation(
    response: Response,
    pending: PendingRouteCatalogMutation,
    expectedLifecycleKey: string
  ): Promise<void> {
    if (!routeCatalogMutationFailureIsDefinitive(response.status)) return;
    routeCatalogMutationLedger.complete(pending);
    if (response.status !== 412) return;
    if (await loadMeta(true) !== expectedLifecycleKey) {
      throw new Error("Manager lifecycle changed while retiring the rejected Route mutation.");
    }
    supersedeCatalogReads();
    await loadRouteSummaries();
    if (!routeCatalogRevisionHash.value) {
      throw new Error("Manager did not return a current routeConfigHash after rejecting the Route mutation.");
    }
    if (await loadMeta(true) !== expectedLifecycleKey) {
      throw new Error("Manager lifecycle changed while reloading the rejected Route mutation.");
    }
  }

  // Network discovery belongs to connection editors. Overview, role and automation displays do not use it.
  function loadNetworkOptions(): Promise<void> {
    if (!networkRead) {
      const read = readNetworkOptions().finally(() => { if (networkRead === read) networkRead = undefined; });
      networkRead = read;
    }
    return networkRead;
  }

  async function readNetworkOptions(): Promise<void> {
    const { signal } = routeReads;
    try {
      const { response, body } = await readGatewaySnapshot<{ code: number; data?: NetworkOptions }>(
        `${apiBase}/network-options`, signal
      );
      if (signal.aborted) return;
      if (response.ok && body?.code === 0 && body.data) {
        networkOptions.value = {
          adapters: body.data.adapters || {},
          localAddresses: body.data.localAddresses || [],
          httpServers: body.data.httpServers || [],
          websocketClients: body.data.websocketClients || []
        };
      }
    } catch {
      if (signal.aborted) return;
      networkOptions.value = { adapters: {}, localAddresses: [], httpServers: [], websocketClients: [] };
    }
  }

  function publishCatalog(body: GatewayPayload, observedAt: number, order: number, detailed = false): void {
    if (order < publishedCatalog.order) return;
    applyRuntimeRows(body.data?.manager, observedAt, order, detailed);
    applyRouteCatalogVersion(body.routeCatalog);
    const revision = routeCatalogRevisionHash.value;
    if (publishedCatalog.revision !== revision) routeConfigLoaded.value = false;
    publishedCatalog = { order, revision };
    routeSummaries.value = routeSummariesFrom(managerRows.value);
    routeSummariesLoaded.value = Array.isArray(body.data?.manager);
    routeBootstrapError.value = "";
  }

  async function readRouteSummaries(): Promise<void> {
    const order = ++runtimeReadSequence;
    const { signal } = catalogReads;
    const owner = routeReads;
    routeBootstrapLoading.value = true;
    routeBootstrapError.value = "";
    const observedAt = runtimeEventSequence;
    try {
      if (!managerLifecycleKey.value && !await loadMeta()) throw new Error("服务未连接");
      if (signal.aborted) return owner !== routeReads ? ensureRouteSummaries() : undefined;
      const { response, body } = await readGatewaySnapshot(`${apiBase}/gateways?summary=1`, signal);
      if (signal.aborted) return;
      if (!response.ok || body?.code !== 0 || !body.data) {
        throw new Error(body?.message || "插件 API 没有返回 route 摘要");
      }
      publishCatalog(body, observedAt, order);
    } catch (loadError) {
      if (signal.aborted || order < publishedCatalog.order) return;
      routeSummariesLoaded.value = false;
      routeCatalogRevisionHash.value = "";
      routeBootstrapError.value = loadError instanceof Error ? loadError.message : String(loadError);
      if (order >= publishedRuntimeRead) managerError.value = routeBootstrapError.value;
      routeSummaries.value = [];
    } finally {
      if (!signal.aborted) routeBootstrapLoading.value = false;
    }
  }

  function loadRouteSummaries(): Promise<void> {
    if (!routeSummaryRead) {
      const read = readRouteSummaries().finally(() => { if (routeSummaryRead === read) routeSummaryRead = undefined; });
      routeSummaryRead = read;
    }
    return routeSummaryRead;
  }

  function ensureRouteSummaries(): Promise<void> {
    return routeSummaryRead ?? routeConfigRead ?? (routeSummariesLoaded.value ? Promise.resolve() : loadRouteSummaries());
  }

  async function readConfiguration(options: LoadOptions, retried = false): Promise<void> {
    const order = ++runtimeReadSequence;
    const { signal } = catalogReads;
    const owner = routeReads;
    loading.value = true;
    error.value = "";
    try {
      if (!await loadMeta()) throw new Error("服务未连接");
      if (signal.aborted) return owner !== routeReads ? ensureRouteConfig() : undefined;
      const observedAt = runtimeEventSequence;
      // The diagnostics endpoint already carries the versioned configuration.
      // Only the log view needs both; normal editors keep using the smaller response.
      const detailed = options.includeDiagnostics === true;
      const url = detailed ? `${apiBase}/gateways` : `${apiBase}/gateways?summary=1&includeConfig=1`;
      const { response, body, denied } = await readGatewaySnapshot(url, signal, detailed);
      if (signal.aborted) return;
      if (denied) {
        if (order >= publishedRuntimeRead) {
          managerRows.value = [];
          publishedRuntimeRead = order;
        }
        throw new Error("消息端实例已不可用");
      }
      if (detailed && response.ok && body?.code === 0 && (!Array.isArray(body.data?.config?.gateways)
        || !Array.isArray(body.data?.manager) || !/^[a-f0-9]{64}$/i.test(body.routeCatalog?.routeConfigHash ?? ""))) {
        // Older endpoints may expose only status. Acquire the editor's own
        // version first, then collect current logs under the same owner.
        await readConfiguration({}, retried);
        if (!signal.aborted && !error.value) await readDiagnostics(++runtimeReadSequence, signal);
        return;
      }
      if (!response.ok || body?.code !== 0 || !body.data?.config) {
        throw new Error(body?.message || "插件 API 没有返回 gateway 配置");
      }
      const received = String(body.routeCatalog?.routeConfigHash ?? "").trim().toLowerCase();
      if (order < publishedCatalog.order && received !== publishedCatalog.revision) {
        // The complete settings must belong to the version already shown in the
        // summary. A single fresh read stays inside the same coalesced request.
        routeConfigLoaded.value = false;
        if (retried) throw new Error("配置再次变更，请刷新后重试。");
        return await readConfiguration(options, true);
      }
      publishCatalog(body, observedAt, order, detailed);
      if (!dirty.value || options.replaceDirtyConfig) {
        emptyRoleConnections.clear();
        gateways.value = body.data.config.gateways || [];
        configFiles.value = body.data.configFiles || {};
        normalizeGateways();
        if (!routeKeyFromWebguiHash(window.location.hash) && pendingSelectedConfigName.value) {
          const renamed = gateways.value.find(gateway => configNameFor(gateway) === pendingSelectedConfigName.value);
          if (renamed) selectedGatewayId.value = renamed.id;
        }
        pendingSelectedConfigName.value = "";
        syncRouteSelection();
        routeConfigLoaded.value = true;
        savedGateways.value = cloneGatewayValue(gateways.value);
      }
    } catch (loadError) {
      if (signal.aborted) return;
      error.value = loadError instanceof Error ? loadError.message : String(loadError);
      if (order >= publishedRuntimeRead) {
        if (!options.includeDiagnostics) managerRows.value = [];
        diagnosticsLoaded.value = false;
        managerError.value = error.value;
      }
    } finally {
      if (!signal.aborted) loading.value = false;
    }
  }

  function load(options: LoadOptions = {}): Promise<void> {
    // An explicit discard cannot be satisfied by a read that preserves drafts.
    if (routeConfigRead && options.replaceDirtyConfig) supersedeCatalogReads();
    if (!routeConfigRead) {
      if (options.includeDiagnostics) {
        retireDiagnostics();
        diagnosticsLoading.value = true;
      }
      const read = readConfiguration(options).finally(() => {
        if (routeConfigRead === read) routeConfigRead = undefined;
        if (detailedConfigRead === read) {
          detailedConfigRead = undefined;
          diagnosticsLoading.value = false;
        }
      });
      routeConfigRead = read;
      if (options.includeDiagnostics) detailedConfigRead = read;
    }
    return routeConfigRead;
  }

  function ensureRouteConfig(): Promise<void> {
    return routeConfigRead ?? (routeConfigLoaded.value ? Promise.resolve() : load());
  }

  function retireDiagnostics(): void {
    const previous = diagnosticsRead;
    diagnosticsRead = undefined;
    diagnosticsLoading.value = false;
    previous?.controller.abort();
  }

  function ensureDiagnostics(force = false, includeConfig = false): Promise<void> {
    if (detailedConfigRead) return detailedConfigRead;
    if (includeConfig && routeConfigRead) {
      // A compact read started by another page must finish before its details.
      const owner = catalogReads;
      return routeConfigRead.then(() => {
        if (owner === catalogReads && !error.value) return ensureDiagnostics(force);
      });
    }
    if (includeConfig && (force || !routeConfigLoaded.value)) return load({ includeDiagnostics: true });
    if (diagnosticsRead) return diagnosticsRead.done;
    if (diagnosticsLoaded.value && !force) return Promise.resolve();
    const order = ++runtimeReadSequence;
    const controller = new AbortController();
    const done = readDiagnostics(order, controller.signal).finally(() => {
      if (diagnosticsRead?.order === order) {
        diagnosticsRead = undefined;
        diagnosticsLoading.value = false;
      }
    });
    diagnosticsRead = { order, controller, done };
    return done;
  }

  async function readDiagnostics(order: number, signal: AbortSignal): Promise<void> {
    diagnosticsLoading.value = true;
    const observedAt = runtimeEventSequence;
    try {
      const { response, body, denied } = await readGatewaySnapshot(`${apiBase}/gateways`, signal, true);
      if (signal.aborted || order < publishedRuntimeRead) return;
      if (denied) {
        // Retire the denied diagnostics only. Account history has separate access.
        managerRows.value = [];
        publishedRuntimeRead = order;
        throw new Error("消息端实例已不可用");
      }
      if (!response.ok || body?.code !== 0 || !body.data) {
        throw new Error(body?.message || "Manager 没有返回运行诊断");
      }
      applyRuntimeRows(body.data.manager, observedAt, order, true);
    } catch (diagnosticsError) {
      if (signal.aborted || order < publishedRuntimeRead) return;
      diagnosticsLoaded.value = false;
      managerError.value = diagnosticsError instanceof Error ? diagnosticsError.message : String(diagnosticsError);
    }
  }

  // Only acknowledged changes advance this snapshot. A preflight read can
  // provide a write precondition without changing the settings on screen.
  function recordAppliedConfiguration(complete: boolean): void {
    publishedCatalog = { order: ++runtimeReadSequence, revision: routeCatalogRevisionHash.value };
    routeConfigLoaded.value = complete;
    routeSummariesLoaded.value = false;
  }

  function acceptSavedGateway(id: string, submitted: GatewayDefinition, body: GatewayPayload): void {
    const persisted = body.data?.config?.gateways;
    if (!Array.isArray(persisted)) throw new Error("配置已提交，但未返回保存后的配置。请点击保存重新确认。");
    const normalized = cloneGatewayValue(persisted);
    normalizeGateways(normalized);
    const saved = normalized.find(item => item.configName === submitted.configName || item.id === id);
    if (!saved) throw new Error("配置已提交，但回读未找到当前路线。请点击保存重新确认。");
    supersedeCatalogReads();
    const baseline = new Map(savedGateways.value.map(row => [row.id, row]));
    const positions = new Map(gateways.value.map((row, index) => [row.id, index]));
    let complete = true;
    for (const item of normalized) {
      if (item.id === saved.id) continue;
      const old = baseline.get(item.id);
      const localIndex = positions.get(item.id);
      if (!old || localIndex === undefined) {
        complete = false;
        continue;
      }
      if (sameGatewayValue(old, item)) continue;
      if (sameGatewayValue(gateways.value[localIndex], old)) {
        gateways.value[localIndex] = cloneGatewayValue(item);
        baseline.set(item.id, item);
      } else {
        // Keep the original merge base of an independently edited account.
        complete = false;
      }
    }
    const index = positions.get(id);
    if (index !== undefined) {
      const local = gateways.value[index];
      const normalizedLocal = cloneGatewayValue(local);
      normalizeGateways([normalizedLocal]);
      // Only replace the exact submitted draft. Later edits survive a delayed response.
      if (sameGatewayValue(normalizedLocal, submitted)) gateways.value[index] = cloneGatewayValue(saved);
      else gateways.value[index] = { ...local, id: saved.id, ...(saved.roleConnection ? { roleConnection: true } : {}) };
      if (selectedGatewayId.value === id) selectedGatewayId.value = saved.id;
    } else complete = false;
    baseline.delete(id);
    baseline.set(saved.id, saved);
    emptyRoleConnections.delete(id);
    savedGateways.value = [...baseline.values()].sort((a, b) => a.id.localeCompare(b.id));
    pendingSelectedConfigName.value = "";
    applyRouteCatalogVersion(body.routeCatalog);
    recordAppliedConfiguration(complete && baseline.size === normalized.length);
  }

  async function recoverPendingMutation(pending: PendingRouteCatalogMutation): Promise<GatewayPayload & { receipt?: { state?: string }; activation?: RouteActivationFeedback }> {
    saveState.value = "confirming";
    saveMessage.value = "正在确认上次保存结果";
    const lifecycleKey = await loadMeta(true);
    const response = await boundedRouteCatalogMutationFetch(`${apiBase}/gateways/mutations/${encodeURIComponent(pending.operationId)}`, {});
    const body = await response.json().catch(() => ({})) as GatewayPayload & { receipt?: { state?: string; operationId?: string }; activation?: RouteActivationFeedback };
    if (!response.ok || body.code !== 0 || body.receipt?.operationId !== pending.operationId
      || !["committed", "not_committed"].includes(body.receipt?.state || "")) {
      // A rejection of the receipt lookup says nothing about the original
      // write. Only an explicit response for that operation can retire it.
      throw new Error("上次保存结果仍待确认，请稍后点击保存重试；当前修改已保留。");
    }
    if (await loadMeta(true) !== lifecycleKey) throw new Error("Manager 已重启，保存结果仍待确认，请重试。");
    const draft = pendingSaveDrafts.get(pending.operationId);
    if (body.receipt?.state === "committed" && draft) acceptSavedGateway(draft.id, draft.submitted, body);
    else {
      applyRouteCatalogVersion(body.routeCatalog);
      if (body.receipt?.state === "committed") {
        supersedeCatalogReads();
        recordAppliedConfiguration(false);
      }
    }
    routeCatalogMutationLedger.complete(pending);
    pendingSaveDrafts.delete(pending.operationId);
    return body;
  }

  function save(routeId = selectedGateway.value?.id): Promise<void> {
    const target = gateways.value.find(row => row.id === routeId);
    const draft = target ? cloneGatewayValue(target) : undefined;
    if (draft) normalizeGateways([draft]);
    if (saveFlight) {
      if (saveFlightDraft?.routeId === routeId && sameGatewayValue(saveFlightDraft.draft, draft)) return saveFlight;
      return Promise.reject(new Error("上次保存仍在进行，新修改已保留；请等待完成后再次保存。"));
    }
    if (saving.value) return Promise.reject(new Error("另一项配置操作正在执行，请稍后重试。"));
    saveFlightDraft = { routeId, draft };
    const flight = saveSelectedGateway(routeId, draft).finally(() => {
      if (saveFlight === flight) { saveFlight = undefined; saveFlightDraft = undefined; }
    });
    saveFlight = flight;
    return flight;
  }

  async function saveChangedRoutes(): Promise<void> {
    const ids = gateways.value.filter(isChanged).map(row => row.id);
    for (const id of ids) await save(id);
  }

  async function reloadSelectedGateway(): Promise<void> {
    const id = selectedGateway.value?.id;
    if (!id || saving.value) return;
    const confirmed = await confirmDialog({
      title: "重新加载当前路线？",
      message: "放弃当前路线的未保存修改，重新加载最新配置？其他路线的修改会保留。",
      confirmText: "重新加载",
      cancelText: "保留修改"
    });
    if (!confirmed) return;
    const lifecycleKey = await loadMeta(true);
    const response = await boundedRouteCatalogMutationFetch(`${apiBase}/gateways?summary=1&includeConfig=1`, {});
    const body = await response.json() as GatewayPayload;
    if (!response.ok || body.code !== 0 || !body.data?.config) throw new Error("读取最新配置失败，修改已保留。");
    if (await loadMeta(true) !== lifecycleKey) throw new Error("Manager 已重启，请重试。");
    const rows = cloneGatewayValue(body.data.config.gateways || []);
    normalizeGateways(rows);
    const saved = rows.find(row => row.id === id);
    supersedeCatalogReads();
    gateways.value = gateways.value.flatMap(row => row.id === id ? saved ? [cloneGatewayValue(saved)] : [] : [row]);
    savedGateways.value = savedGateways.value.filter(row => row.id !== id);
    if (saved) savedGateways.value.push(saved);
    applyRouteCatalogVersion(body.routeCatalog);
    recordAppliedConfiguration(false);
    saveState.value = "idle";
    error.value = "";
    saveMessage.value = "";
  }

  async function saveSelectedGateway(routeId: string | undefined, capturedDraft: GatewayDefinition | undefined): Promise<void> {
    if (!routeId) return;
    saving.value = true;
    error.value = "";
    // A newer save owns the banner; the previous operation's activation no longer describes it.
    activationFollowUp.value = "";
    saveState.value = "saving";
    saveMessage.value = "正在保存当前路线";
    let pending: PendingRouteCatalogMutation | undefined;
    let submitted: GatewayDefinition | undefined;
    let id = routeId;
    try {
      // v2 metadata from older pages is resolved through the durable receipt too.
      // Do not copy configuration secrets into browser storage to support retries.
      for (const previous of routeCatalogMutationLedger.unresolved()) {
        const earlier = pendingSaveDrafts.get(previous.operationId);
        const recovered = await recoverPendingMutation(previous);
        if (recovered.receipt?.state === "committed" && earlier?.id === routeId
          && sameGatewayValue(earlier.submitted, capturedDraft)) {
          showSavedGateway(previous.operationId, recovered.activation, true);
          return;
        }
      }
      const target = gateways.value.find(row => row.id === routeId);
      if (!target) throw new Error("当前路线已变化，请重新选择后保存。");
      const draft = capturedDraft!;
      id = draft.id;
      const base = savedGateways.value.find(item => item.id === id);
      const lifecycleKey = await loadMeta(true);
      const response = await boundedRouteCatalogMutationFetch(`${apiBase}/gateways?summary=1&includeConfig=1`, {});
      const latest = await response.json() as GatewayPayload;
      if (!response.ok || latest.code !== 0 || !latest.data?.config) throw new Error("无法读取最新配置，当前修改已保留。");
      if (await loadMeta(true) !== lifecycleKey) throw new Error("Manager 已重启，请重试保存。");
      const currentItems = cloneGatewayValue(latest.data.config.gateways || []);
      normalizeGateways(currentItems);
      const current = currentItems.find(item => item.id === id);
      if (base && !current) throw new Error("配置冲突：当前路线已被删除，请核对后重试。");
      if (!base && current) throw new Error("配置冲突：当前路线名称已存在，请更换名称。");
      const merged = base && current ? mergeGatewayDraft(base, draft, current) : draft;
      const anotherRoleConnection = currentItems.some(item =>
        item.id !== id && item.agentRoleId === merged.agentRoleId && !item.agentRoleDeviceId && !item.messageServiceConnection
      );
      if (emptyRoleConnections.has(id) && anotherRoleConnection) {
        throw new Error("配置冲突：该角色已经有连接配置，请重新加载后编辑。");
      }
      const roleConnection = emptyRoleConnections.has(id) && merged.agentRoleId && !merged.agentRoleDeviceId;
      const definition = { ...merged, ...(roleConnection ? { roleConnection: true } : {}) };
      if ((definition.messageServiceConnection || definition.roleConnection) && !definition.configName) {
        definition.configName = configNameFor(definition);
      }
      checkConnectorSave(current, definition, latest.routeCatalog);
      clearRoleProjections(definition, current);
      // Freeze before any await: signature, body and acknowledgement describe the same request.
      submitted = draft;
      applyRouteCatalogVersion(latest.routeCatalog);
      pending = await routeCatalogMutationLedger.retain("save", { id, definition }, routeCatalogRevisionHash.value);
      pendingSaveDrafts.set(pending.operationId, { id, submitted });
      const operationId = pending.operationId;
      saveState.value = "saving";
      saveMessage.value = "正在保存当前路线";
      const result = await boundedRouteCatalogMutationFetch(`${apiBase}/gateways/${encodeURIComponent(id)}/config`, {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "idempotency-key": pending.operationId,
          "if-match": `"${pending.expectedContentHash}"`
        },
        body: JSON.stringify(definition)
      });
      const body = await result.json().catch(() => ({})) as GatewayPayload & { error?: string; activation?: RouteActivationFeedback };
      // The old reply is not the current catalog. Resolve the original ID
      // through the current Manager without repeating the write.
      if (managerLifecycleKey.value !== lifecycleKey) throw new Error("Manager 已重启，保存结果仍待确认，请重试。");
      if (!result.ok || body.code !== 0) {
        if (routeCatalogMutationFailureIsDefinitive(result.status)) {
          routeCatalogMutationLedger.complete(pending);
          pendingSaveDrafts.delete(pending.operationId);
          pending = undefined;
        }
        if (result.status === 412) throw new Error("配置冲突：保存期间配置已变化，请再次保存以重新核对。");
        throw new Error(body.message || body.error || "保存失败，当前修改已保留。");
      }
      committedRouteCatalogRevision(body, pending);
      acceptSavedGateway(id, submitted, body);
      routeCatalogMutationLedger.complete(pending);
      pendingSaveDrafts.delete(pending.operationId);
      pending = undefined;
      showSavedGateway(operationId, body.activation);
    } catch (saveError) {
      if (pending && submitted) {
        try {
          const recovered = await recoverPendingMutation(pending);
          if (recovered.receipt?.state === "committed") {
            showSavedGateway(pending.operationId, recovered.activation, true);
            return;
          }
        } catch (recoveryError) {
          error.value = recoveryError instanceof Error ? recoveryError.message : String(recoveryError);
          saveState.value = "confirming";
          saveMessage.value = "保存结果待确认，修改已保留";
          throw recoveryError;
        }
      }
      error.value = saveError instanceof Error ? saveError.message : String(saveError);
      saveState.value = routeCatalogMutationLedger.unresolved().length ? "confirming"
        : error.value.includes("配置冲突") ? "conflict" : "error";
      saveMessage.value = error.value;
      throw saveError;
    } finally {
      saving.value = false;
    }
  }

  function showSavedGateway(operationId: string, activation: RouteActivationFeedback | undefined, recovered = false): void {
    saveState.value = "saved";
    saveMessage.value = routeActivationSaveMessage(activation, recovered);
    if (!routeActivationFollowUpPending(activation)) return;
    activationFollowUp.value = operationId;
    // A terminal event can arrive before the mutation response reaches this page.
    void refreshRouteActivation(operationId);
  }

  function refreshRouteActivation(operationId = activationFollowUp.value): Promise<void> | undefined {
    if (!operationId || activationFollowUp.value !== operationId) return;
    if (activationRead?.operationId === operationId) {
      activationRead.again = true;
      return activationRead.flight;
    }
    const { signal } = routeReads;
    const read: NonNullable<typeof activationRead> = { operationId, again: false };
    activationRead = read;
    read.flight = (async () => {
      try {
        const response = await boundedRouteCatalogMutationFetch(`${apiBase}/gateways/mutations/${encodeURIComponent(operationId)}`, {});
        if (!response.ok) return;
        const { activation } = await response.json() as { activation?: RouteActivationFeedback };
        if (signal.aborted || !activation || routeActivationFollowUpPending(activation) || activationFollowUp.value !== operationId) return;
        activationFollowUp.value = "";
        if (saveState.value === "saved" && saveMessage.value) saveMessage.value = routeActivationSaveMessage(activation);
      } catch {
        // Retain the durable save result. A connection or owner event can prompt another read.
      }
    })().finally(() => {
      if (activationRead !== read) return;
      activationRead = undefined;
      if (read.again) void refreshRouteActivation(operationId);
    });
    return read.flight;
  }

  async function actionGateway(id: string, action: "start" | "stop" | "restart"): Promise<void> {
    const { signal } = routeReads;
    const observedAt = runtimeEventSequence;
    const response = await fetch(`${apiBase}/gateways/${encodeURIComponent(id)}/${action}`, { method: "POST" });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.code !== 0) {
      throw new Error(body.message || body.error || `${action} gateway failed`);
    }
    if (signal.aborted || (runtimeEvents.get(id)?.sequence ?? 0) > observedAt) return;
    const state = readGatewayRuntimeState(asManagerRows(body.data).find(row => row.id === id));
    if (state) applyGatewayRuntimeState(state);
    else void refreshGatewayRuntimeStates();
  }

  async function manualTriggerGateway(id: string, payload: {
    triggerId: string;
    triggerName?: string;
    message?: string;
    routeKind?: "manual_trigger" | "heartbeat";
    ruleId?: string;
  }): Promise<{ accepted: true; alreadyRunning: boolean }> {
    const response = await fetch(`${apiBase}/gateways/${encodeURIComponent(id)}/manual-trigger`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload)
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.code !== 0) {
      throw new Error(body.message || body.error || "manual trigger failed");
    }
    return {
      accepted: true,
      alreadyRunning: body.data?.alreadyRunning === true
    };
  }

  async function testAgentDelivery(id: string, agentAdapterType: AgentAdapterType, agentTargetId = localAgentTargetKey(agentAdapterType)): Promise<AgentDeliveryTestResult> {
    const response = await fetch(`${apiBase}/gateways/${encodeURIComponent(id)}/agent-delivery-test`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentAdapterType, agentTargetId })
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.code !== 0 || body.data?.status !== "delivered") {
      throw new Error(body.message || body.error || body.data?.error || "Agent 投递测试失败");
    }
    return body.data as AgentDeliveryTestResult;
  }

  async function openConfigFile(type: string, gatewayId = "", roleId = ""): Promise<void> {
    const params = new URLSearchParams({ type });
    if (gatewayId) params.set("gatewayId", gatewayId);
    if (roleId) params.set("roleId", roleId);
    const response = await fetch(`${apiBase}/open-config-file?${params.toString()}`, { method: "POST" });
    const text = await response.text();
    let body: any = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      throw new Error(`打开配置文件接口没有返回 JSON。响应：${text.replace(/\s+/g, " ").slice(0, 120)}`);
    }
    if (!response.ok || body.code !== 0) throw new Error(body.message || body.error || "打开配置文件失败");
  }

  function selectGateway(id: string): void {
    selectedGatewayId.value = id;
  }

  function prepareRoleConnection(roleId: string): void {
    if (!routeConfigLoaded.value || !roleId || gateways.value.some(item => item.agentRoleId === roleId && !item.agentRoleDeviceId && !item.messageServiceConnection)) return;
    const roleKey = sanitizeConfigName(roleId) || "role";
    const occupied = new Set(gateways.value.map(item => configNameFor(item).toLowerCase()));
    let id = roleKey;
    for (let suffix = 1; occupied.has(id.toLowerCase()); suffix += 1) id = `role-${roleKey}-${suffix}`;
    const gateway: GatewayDefinition = {
      id, configName: id, name: roleId, agentRoleId: roleId, agentRoleFile: "persona.md",
      enabled: true, gatewayPort: 0, messageAdapters: [], agentAdapters: []
    };
    normalizeGateways([gateway]);
    emptyRoleConnections.set(id, cloneGatewayValue(gateway));
    gateways.value.push(gateway);
  }

  function discardEmptyRoleConnections(): void {
    gateways.value = gateways.value.filter(item => {
      if (!emptyRoleConnections.has(item.id) || isChanged(item)) return true;
      emptyRoleConnections.delete(item.id);
      return false;
    });
  }

  function addGateway(): void {
    const gateway = createDefaultGateway(gateways.value.length + 1);
    gateways.value.push(gateway);
    selectedGatewayId.value = gateway.id;
    touch();
  }

  function prepareMessageEndpoint(name: string): string {
    const random = crypto.getRandomValues(new Uint32Array(4));
    const id = `message-${Array.from(random, word => word.toString(16).padStart(8, "0")).join("")}`;
    gateways.value.push({
      id, configName: id, name, enabled: true, gatewayPort: 0, messageServiceConnection: true,
      messageAdapterType: "disabled", messageAdapters: [], agentAdapters: []
    });
    return id;
  }

  function isSavedGateway(id: string): boolean {
    return savedGateways.value.some(item => item.id === id);
  }

  function isGatewayDirty(id: string): boolean {
    const gateway = gateways.value.find(item => item.id === id);
    return Boolean(gateway && isChanged(gateway));
  }

  function discardMessageEndpointDraft(id: string): void {
    if (saving.value || isSavedGateway(id) || routeCatalogMutationLedger.unresolved().length) return;
    gateways.value = gateways.value.filter(item => item.id !== id);
  }

  async function associateMessageEndpoint(routeId: string, roleId: string): Promise<void> {
    if (saving.value) throw new Error("另一项配置操作正在执行，请稍后重试。");
    const endpoint = gateways.value.find(item => item.id === routeId);
    const saved = savedGateways.value.find(item => item.id === routeId);
    if (!endpoint || !saved || saved.agentRoleId || saved.agentRoleDeviceId || saved.roleConnection || !roleId) {
      throw new Error("请选择本机尚未关联角色的消息端。");
    }
    endpoint.messageServiceConnection = true;
    endpoint.agentRoleId = roleId;
    endpoint.agentRoleFile = "persona.md";
    touch();
    try {
      await save(routeId);
    } catch (error) {
      if (saveState.value !== "confirming") {
        endpoint.messageServiceConnection = saved.messageServiceConnection;
        endpoint.agentRoleId = saved.agentRoleId;
        endpoint.agentRoleFile = saved.agentRoleFile;
        touch();
      }
      throw error;
    }
  }

  function renameGatewayConfig(id: string, rawName: unknown): { ok: boolean; name: string; message?: string } {
    const gateway = gateways.value.find(item => item.id === id);
    if (!gateway) return { ok: false, name: "", message: "未找到当前路由" };
    const currentName = configNameFor(gateway);
    const nextName = sanitizeConfigName(rawName);
    if (!nextName) {
      return { ok: false, name: currentName, message: "配置名只能包含中文、字母、数字、下划线或短横线" };
    }
    const duplicated = gateways.value.some(item => item.id !== id && configNameFor(item) === nextName);
    if (duplicated) {
      return { ok: false, name: currentName, message: `配置名 ${nextName} 已存在` };
    }
    gateway.configName = nextName;
    pendingSelectedConfigName.value = nextName;
    touch();
    return { ok: true, name: nextName };
  }

  function removeGateway(id: string): void {
    gateways.value = gateways.value.filter(gateway => gateway.id !== id);
    if (selectedGatewayId.value === id) selectedGatewayId.value = gateways.value[0]?.id || "";
    touch();
  }

  async function deleteGateway(id: string): Promise<void> {
    if (saving.value) throw new Error("另一项配置操作正在执行，请稍后重试。");
    const requestedGateway = gateways.value.find(gateway => gateway.id === id);
    const configName = requestedGateway ? configNameFor(requestedGateway) : "";
    saving.value = true;
    error.value = "";
    try {
      for (const previous of routeCatalogMutationLedger.unresolved()) await recoverPendingMutation(previous);
      // Receipt recovery can replace a provisional ID with the persisted one.
      const target = gateways.value.find(gateway => gateway.id === id)
        || gateways.value.find(gateway => configName && configNameFor(gateway) === configName);
      if (!target) throw new Error("当前路由已变化，请重新选择后删除。");
      const localId = target.id;
      const targetConfigName = configNameFor(target);
      id = localId;
      if (!savedGateways.value.some(gateway => gateway.id === localId)) {
        const draftLifecycleKey = await loadMeta(true);
        const response = await boundedRouteCatalogMutationFetch(`${apiBase}/gateways?summary=1&includeConfig=1`, {});
        const body = await response.json().catch(() => ({})) as GatewayPayload;
        const current = body.data?.config?.gateways;
        if (!response.ok || body.code !== 0 || !Array.isArray(current)
          || current.some(gateway => !gateway || typeof gateway !== "object" || Array.isArray(gateway)
            || typeof gateway.id !== "string" || !gateway.id.trim()
            || (gateway.configName !== undefined && typeof gateway.configName !== "string"))) {
          throw new Error("无法确认服务端是否已有该路由，当前草稿已保留。");
        }
        if (await loadMeta(true) !== draftLifecycleKey) {
          throw new Error("Manager 已重启，无法确认草稿是否已保存；当前草稿已保留，请重试。");
        }
        const currentDraft = gateways.value.find(gateway => gateway.id === localId);
        if (!currentDraft || configNameFor(currentDraft) !== targetConfigName) {
          throw new Error("当前草稿的 ID 或配置名已变化，草稿已保留，请重新选择后删除。");
        }
        if (current.some(gateway => gateway.id === localId || configNameFor(gateway) === targetConfigName)) {
          throw new Error("配置冲突：服务端已有相同 ID 或配置名的路由，当前草稿已保留；请先确认保存结果或更换配置名。");
        }
        applyRouteCatalogVersion(body.routeCatalog);
        if (selectedGatewayId.value === localId) closeQuickSetup();
        removeGateway(localId);
        saveState.value = "idle";
        saveMessage.value = "";
        return;
      }
      const nextSelectedGatewayId = selectedGatewayId.value === localId
        ? gateways.value.find(gateway => gateway.id !== localId)?.id || ""
        : selectedGatewayId.value;
      const mutationLifecycleKey = await loadMeta(true);
      if (needsExactAccountName(target) || needsExactAccountName(savedGateways.value.find(row => row.id === id))) {
        const response = await boundedRouteCatalogMutationFetch(`${apiBase}/gateways?summary=1`, {});
        const status = await response.json() as GatewayPayload;
        if (!response.ok || status.code !== 0 || status.routeCatalog?.connectorIdentityVersion !== 2) {
          throw new Error("当前管理端可能把账号名中的双下划线当作分隔符。为避免误改其他账号，请更新管理端后重试。");
        }
        if (await loadMeta(true) !== mutationLifecycleKey || status.routeCatalog.routeConfigHash !== routeCatalogRevisionHash.value) {
          throw new Error("当前路由已变化，请重新选择后删除。");
        }
      }
      const pendingMutation = await routeCatalogMutationLedger.retain(
        "delete",
        { id },
        routeCatalogRevisionHash.value
      );
      const response = await boundedRouteCatalogMutationFetch(`${apiBase}/gateways/${encodeURIComponent(id)}/delete`, {
        method: "POST",
        headers: {
          "idempotency-key": pendingMutation.operationId,
          "if-match": `"${pendingMutation.expectedContentHash}"`
        }
      });
      const text = await response.text();
      let body: any = {};
      try {
        body = text ? JSON.parse(text) : {};
      } catch {
        body = {};
      }
      if (!response.ok || body.code !== 0) {
        await retireRejectedRouteMutation(response, pendingMutation, mutationLifecycleKey);
        const fallbackMessage = response.status === 404 || /<!doctype html|<html/i.test(text)
          ? "当前 Manager 还没有加载删除接口，请重启 Manager 后再删除。"
          : `删除路由失败（HTTP ${response.status}）：${text.replace(/\s+/g, " ").slice(0, 160) || "没有返回错误详情"}`;
        throw new Error(body.message || body.error || fallbackMessage);
      }
      const committedRevision = committedRouteCatalogRevision(body, pendingMutation);
      if (await loadMeta(true) !== mutationLifecycleKey) {
        throw new Error("Manager lifecycle changed after the Route deletion; retry the same delete operation.");
      }
      supersedeCatalogReads();
      applyRouteCatalogVersion(body.routeCatalog);
      routeCatalogRevisionHash.value = committedRevision;
      recordAppliedConfiguration(false);
      routeCatalogMutationLedger.complete(pendingMutation);
      selectedGatewayId.value = nextSelectedGatewayId;
      gateways.value = gateways.value.filter(item => item.id !== id && item.id !== localId);
      savedGateways.value = savedGateways.value.filter(item => item.id !== id && item.id !== localId);
      await load();
      if (gateways.value.some(gateway => gateway.id === id)) {
        throw new Error("删除请求已返回成功，但 Manager 刷新后仍返回该路由；请重启 Manager 后再试。");
      }
    } catch (deleteError) {
      error.value = deleteError instanceof Error ? deleteError.message : String(deleteError);
      throw deleteError;
    } finally {
      saving.value = false;
    }
  }

  function updateGatewayField<K extends keyof GatewayDefinition>(field: K, value: GatewayDefinition[K]): void {
    const gateway = selectedGateway.value;
    if (!gateway) return;
    if ((field === "agentRoleId" || field === "agentRoleDeviceId") && gateway[field] !== value) {
      clearRoleProjections(gateway);
    }
    gateway[field] = value;
    if (field === "id") selectedGatewayId.value = String(value || "");
    touch();
  }

  function updateAdapters(adapters: MessageAdapterType[]): void {
    const gateway = selectedGateway.value;
    if (!gateway) return;
    setGatewayAdapters(gateway, adapters);
    applyAdapterDefaults(gateway);
    touch();
  }

  function applyQuickSetup(values: {
    agentRoleId: string;
    agentModel?: string;
    codexThreadId?: string;
    codexThreadName: string;
    copilotThreadName: string;
    codexCwd: string;
    copilotCliBin?: string;
    copilotCwd?: string;
    marvisAppId?: string;
    astrbotUrl?: string;
    astrbotUsername?: string;
    astrbotPassword?: string;
    astrbotProjectId?: string;
    astrbotSessionId?: string;
    dshSessionId?: string;
    dshSessionName?: string;
    dshCwd?: string;
    dshBaseUrl?: string;
    workbuddySessionId?: string;
    workbuddySessionName?: string;
    workbuddyCwd?: string;
    workbuddyEndpoint?: string;
    antigravityConversationId?: string;
    antigravityConversationName?: string;
    antigravityCwd?: string;
    gatewayPort: number;
    napcatHttpUrl: string;
    napcatWebuiUrl?: string;
    adapters?: MessageAdapterType[];
    messageInputsDisabled?: boolean;
    agentAdapters?: AgentAdapterType[];
    primaryAgentAdapter?: AgentAdapterType;
    heartbeatIntervalSeconds?: number;
    heartbeatMessage?: string;
    heartbeatSkipWhenAgentBusy?: boolean;
    webhookPort?: number;
    webhookPath?: string;
    fenneNoteWebhookPort?: number;
    fenneNoteWebhookPath?: string;
    xiaoaiWebhookPort?: number;
    xiaoaiWebhookPath?: string;
    rabiLinkWebhookPort?: number;
    rabiLinkWebhookPath?: string;
    rabiLinkWebhookHost?: string;
    wecomBotId?: string;
    wecomBotSecret?: string;
    wecomWsUrl?: string;
  }): void {
    if (gateways.value.length === 0) addGateway();
    const gateway = selectedGateway.value;
    if (!gateway) return;
    if (values.adapters?.length) {
      setGatewayAdapters(gateway, values.adapters);
    }
    gateway.messageInputsDisabled = values.messageInputsDisabled === true;
    if (gateway.agentRoleId !== values.agentRoleId) clearRoleProjections(gateway);
    gateway.agentRoleId = values.agentRoleId;
    gateway.agentModel = values.agentModel?.trim() || "";
    gateway.codexCwd = values.codexCwd;
    gateway.agentAdapters = values.agentAdapters?.length ? values.agentAdapters : gateway.agentAdapters;
    if (values.primaryAgentAdapter) gateway.primaryAgentTarget = localAgentTargetKey(values.primaryAgentAdapter);
    applyRouteAgentDraft(gateway);
    if (gateway.agentAdapters?.includes("codex")) {
      gateway.codexThreadId = values.codexThreadId;
      gateway.codexThreadName = values.codexThreadName;
    }
    if (gateway.agentAdapters?.includes("copilotCli")) {
      gateway.copilotThreadName = values.copilotThreadName;
      gateway.copilotCliBin = values.copilotCliBin || gateway.copilotCliBin;
      gateway.copilotCwd = values.copilotCwd || values.codexCwd;
    }
    if (gateway.agentAdapters?.includes("marvis")) {
      gateway.marvisAppId = values.marvisAppId || gateway.marvisAppId;
    }
    if (gateway.agentAdapters?.includes("astrbot")) {
      gateway.astrbotUrl = values.astrbotUrl || gateway.astrbotUrl;
      gateway.astrbotUsername = values.astrbotUsername || gateway.astrbotUsername;
      gateway.astrbotPassword = values.astrbotPassword || gateway.astrbotPassword;
      gateway.astrbotProjectId = values.astrbotProjectId || gateway.astrbotProjectId;
      gateway.astrbotSessionId = values.astrbotSessionId || gateway.astrbotSessionId;
    }
    if (gateway.agentAdapters?.includes("dsh")) {
      gateway.dshSessionId = values.dshSessionId || gateway.dshSessionId;
      gateway.dshSessionName = values.dshSessionName || gateway.dshSessionName;
      gateway.dshCwd = values.dshCwd || values.codexCwd;
      gateway.dshBaseUrl = values.dshBaseUrl || gateway.dshBaseUrl;
    }
    if (gateway.agentAdapters?.includes("workbuddy")) {
      gateway.workbuddySessionId = values.workbuddySessionId || gateway.workbuddySessionId;
      gateway.workbuddySessionName = values.workbuddySessionName || gateway.workbuddySessionName;
      gateway.workbuddyCwd = values.workbuddyCwd || values.codexCwd;
      gateway.workbuddyEndpoint = values.workbuddyEndpoint || gateway.workbuddyEndpoint;
    }
    if (gateway.agentAdapters?.includes("antigravity")) {
      gateway.antigravityConversationId = values.antigravityConversationId || gateway.antigravityConversationId;
      gateway.antigravityConversationName = values.antigravityConversationName || gateway.antigravityConversationName;
      gateway.antigravityCwd = values.antigravityCwd || values.codexCwd;
    }
    gateway.gatewayPort = values.gatewayPort;
    gateway.napcatHttpUrl = values.napcatHttpUrl;
    gateway.napcatWebuiUrl = values.napcatWebuiUrl || gateway.napcatWebuiUrl;
    if (gateway.messageAdapters?.includes("napcat") || gateway.messageAdapterType === "napcat") {
      if (!Array.isArray(gateway.napcatInstances) || gateway.napcatInstances.length === 0) {
        gateway.napcatInstances = [{
          id: "default",
          name: "默认 NapCat",
          enabled: true,
          gatewayPort: values.gatewayPort,
          httpUrl: values.napcatHttpUrl,
          webuiUrl: values.napcatWebuiUrl || "http://127.0.0.1:6099/webui",
          accessToken: gateway.napcatAccessToken || "",
          webuiToken: gateway.napcatWebuiToken || ""
        }];
      } else {
        // Quick setup edits the primary account only; other QQ instances on the
        // same Route keep their own ports and working directories.
        const primary = gateway.napcatInstances.find(instance => instance.enabled !== false)
          ?? gateway.napcatInstances[0];
        if (primary) {
          primary.enabled = true;
          primary.gatewayPort = values.gatewayPort;
          primary.httpUrl = values.napcatHttpUrl;
          primary.webuiUrl = values.napcatWebuiUrl || primary.webuiUrl;
        }
      }
    }
    gateway.heartbeatIntervalSeconds = values.heartbeatIntervalSeconds || gateway.heartbeatIntervalSeconds;
    gateway.heartbeatMessage = values.heartbeatMessage || gateway.heartbeatMessage;
    gateway.heartbeatSkipWhenAgentBusy = values.heartbeatSkipWhenAgentBusy === true;
    gateway.webhookPort = values.webhookPort || gateway.webhookPort;
    gateway.webhookPath = values.webhookPath || gateway.webhookPath;
    gateway.fenneNoteWebhookPort = values.fenneNoteWebhookPort || gateway.fenneNoteWebhookPort;
    gateway.fenneNoteWebhookPath = values.fenneNoteWebhookPath || gateway.fenneNoteWebhookPath;
    gateway.xiaoaiWebhookPort = values.xiaoaiWebhookPort || gateway.xiaoaiWebhookPort;
    gateway.xiaoaiWebhookPath = values.xiaoaiWebhookPath || gateway.xiaoaiWebhookPath;
    gateway.rabiLinkWebhookPort = values.rabiLinkWebhookPort || gateway.rabiLinkWebhookPort;
    gateway.rabiLinkWebhookPath = values.rabiLinkWebhookPath || gateway.rabiLinkWebhookPath;
    gateway.rabiLinkWebhookHost = values.rabiLinkWebhookHost || gateway.rabiLinkWebhookHost;
    gateway.wecomBotId = values.wecomBotId || gateway.wecomBotId;
    gateway.wecomBotSecret = values.wecomBotSecret || gateway.wecomBotSecret;
    gateway.wecomWsUrl = values.wecomWsUrl || gateway.wecomWsUrl;
    gateway.agentRoleFile = gateway.agentRoleFile || "persona.md";
    applyAdapterDefaults(gateway);
    touch();
  }

  return {
    gateways,
    managerRows,
    routeSummaries,
    emptyRouteCatalog,
    ensureRouteConfig,
    ensureRouteSummaries,
    routeBootstrapLoading,
    routeBootstrapError,
    routeCatalogRevisionHash,
    selectedRouteSummary,
    managerError,
    networkOptions,
    loadNetworkOptions,
    configFiles,
    selectedGatewayId,
    requestedRouteKey,
    routeSelectionMissing,
    syncRouteSelection,
    selectedIndex,
    selectedGateway,
    selectedRuntime,
    loading,
    diagnosticsLoading,
    diagnosticsLoaded,
    saving,
    saveState,
    saveMessage,
    activationFollowUp,
    refreshRouteActivation,
    dirty,
    error,
    quickSetupDialogOpen,
    managerConnected,
    meta,
    runningCount,
    quickSetupNeeded,
    routeSummaryForKey,
    runtimeFor,
    touch,
    openQuickSetup,
    closeQuickSetup,
    loadMeta,
    beginIdentityEdit,
    loadRouteSummaries,
    load,
    ensureDiagnostics,
    save,
    saveChangedRoutes,
    reloadSelectedGateway,
    actionGateway,
    applyGatewayRuntimeState,
    refreshGatewayRuntimeStates,
    manualTriggerGateway,
    testAgentDelivery,
    openConfigFile,
    selectGateway,
    prepareRoleConnection,
    discardEmptyRoleConnections,
    prepareMessageEndpoint,
    isSavedGateway,
    isGatewayDirty,
    discardMessageEndpointDraft,
    associateMessageEndpoint,
    addGateway,
    renameGatewayConfig,
    removeGateway,
    deleteGateway,
    updateGatewayField,
    updateAdapters,
    applyQuickSetup,
    gatewayAdapterTypes,
    configNameFor
  };
});

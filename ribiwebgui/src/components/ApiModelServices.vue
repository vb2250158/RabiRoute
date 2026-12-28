<script lang="ts">
import { apiModelCatalogPreview, apiModelServicePreviews, isApiModelProvider as isApiProvider, readApiModelCatalog, readSharedApiModels, requestApiModel as request, type ApiModelCatalog as Catalog, type ApiModelService as Service, type SharedApiModelService } from "./apiModelCatalog";
import { codexProxyMessage } from "./modelQuotaPresentation";
const catalogPreviewKey = ["api-model-library", "configured"];
const subscriptionsPreviewKey = ["api-model-library", "subscriptions"];
const sharedPreviewKey = (deviceId: string, kind: string) => ["api-model-library", "shared", deviceId, kind];
let cachedCatalog: Catalog | undefined;
type CatalogView = NonNullable<Catalog["view"]>;
const pendingReads: Partial<Record<CatalogView, Promise<Catalog>>> = {};
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// Share a bounded GET across category switches. Writes never pass through this retry path.
function readCatalog(view: CatalogView, force: boolean): Promise<Catalog> {
  const current = pendingReads[view];
  if (!force && current) return current;
  const request = () => readApiModelCatalog(view, AbortSignal.timeout(15_000));
  const read: Promise<Catalog> = request().catch(async cause => {
    const transient = cause?.name === "TimeoutError" || cause?.name === "TypeError" ||
      [408, 502, 503, 504].includes(cause?.status);
    if (!transient || pendingReads[view] !== read) throw cause;
    await pause(750);
    if (pendingReads[view] !== read) throw cause;
    return request();
  }).finally(() => {
    if (pendingReads[view] === read) delete pendingReads[view];
  });
  pendingReads[view] = read;
  return read;
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "../i18n/index";
import { userFacingError } from "../userFacingError";
import ModelUsage from "./ModelUsage.vue";
import { modelLibraryCategories, modelLibraryTabs } from "./modelLibraryCategories";
import ModelServiceImport from "./ModelServiceImport.vue";
import SubscriptionAccounts from "./SubscriptionAccounts.vue";
import type { LoginProvider } from "./apiModelCatalog";
import { apiModelLibraryCapabilities } from "./apiModelLibraryCapabilities";
import { apiModelIndividualRows, apiModelLibraryRows, videoWorkflowApiUsage, type ApiModelLibraryRow } from "./modelLibraryPresentation";
import { previewAccessDenied, readPersistentPreview, writePersistentPreview } from "../readPreviewCache";
import { pageRefreshEvent, trackPageRefresh, type PageRefreshResult } from "../pageRefreshEvent";

const props = defineProps<{ kind: string; search: string; deviceId: string; library?: boolean; focusedService?: string }>();
const emit = defineEmits<{ saved: [] }>();
defineSlots<{
  navigation?(): unknown;
  toolbar?(props: { canAddApi: boolean; addApi: () => void; importApi: () => void; openAccounts: (provider?: LoginProvider, accountId?: string) => void }): unknown;
  default(props: { apiRows: ApiModelLibraryRow[]; serviceRows: ApiModelLibraryRow[]; apiLoading: boolean; subscriptionsLoading: boolean; apiFailed: boolean;
    editApiModel: (id: string, modelId?: string) => void;
    openAccounts: (provider?: LoginProvider, accountId?: string) => void;
    codexRemoved: (empty: boolean) => void;
    canAddApi: boolean; addApi: () => void; codexQuotaRevision: number }): unknown;
  "add-model"(props: { canAddApi: boolean; addApi: () => void }): unknown;
}>();
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const catalog = ref(props.deviceId ? undefined : cachedCatalog ?? readPersistentPreview<Catalog>(catalogPreviewKey));
const subscriptionRows = ref<Service[]>(props.deviceId ? [] : readPersistentPreview<Service[]>(subscriptionsPreviewKey) ?? []);
const shared = ref(props.deviceId ? readPersistentPreview<SharedApiModelService[]>(sharedPreviewKey(props.deviceId, props.kind)) : undefined);
const sharedDetail = ref<SharedApiModelService>();
const catalogDetail = ref<ApiModelLibraryRow>();
const importOpen = ref(false);
const importResult = ref("");
const accountsOpen = ref<{ provider?: LoginProvider; accountId?: string; signIn: boolean }>();
const desktop = ref<Catalog["workBuddyDesktop"]>();
const desktopSignedIn = computed(() => desktop.value?.some(profile => profile.region === "cn" && profile.state === "signed-in"));
const codexQuotaRevision = ref(0);
const catalogModelId = ref("");
const draft = ref<Service>();
const original = ref<Service>();
const key = ref("");
const loading = ref(false);
const catalogConfirmed = ref(false);
const subscriptionLoading = ref(false);
const saving = ref(false);
const error = ref("");
const subscriptionError = ref("");
const workBuddyIssue = ref<Catalog["workBuddyIssue"]>();
const formError = ref("");
const controller = new AbortController();
let loadRevision = 0;
let subscriptionRevision = 0;
const allServices = computed(() => props.kind === "all");
const defaultKind = computed(() => allServices.value ? "llm" : props.kind);
const categoryLabel = (kind?: string) => {
  const item = modelLibraryCategories.find(item => item.value === kind);
  return item ? label(item.zh, item.en) : kind;
};
const providersFor = (kind: string) => (catalog.value?.providers[kind] || []).filter(item => isApiProvider(item.id, item.credentialMode));
const providers = computed(() => providersFor(draft.value?.kind ?? defaultKind.value));
const protocols = computed(() => (allServices.value ? modelLibraryTabs.map(item => item.value) : [props.kind])
  .filter(kind => !original.value || kind === original.value.kind)
  .flatMap(kind => providersFor(kind).map(item => ({
    value: kind + ":" + item.id,
    title: kind === "llm" && item.id === "compatible" ? label("OpenAI 兼容 · 多模型", "OpenAI compatible · multiple models")
      : item.label + " · " + categoryLabel(kind)
  }))));
const modelKinds = computed(() => modelLibraryTabs.map(item => ({ title: categoryLabel(item.value), value: item.value })));
const selectedCatalogModel = computed(() => catalogDetail.value?.catalog?.allModels.find(model => model.serviceId === catalogModelId.value));
const provider = computed(() => providers.value.find(item => item.id === draft.value?.provider));
const showSubscriptions = computed(() => !props.deviceId && props.kind !== "search" && catalog.value?.view === 'configured');
const localServices = computed(() => {
  const configured = catalog.value?.services ?? [];
  if (!showSubscriptions.value) return configured;
  const connections = new Set(configured.map(row => row.id));
  const available = subscriptionRows.value.filter(row => !row.connectionId || connections.has(row.connectionId) || row.catalogProvider !== "compatible");
  const expanded = new Set(available.map(row => row.connectionId).filter(Boolean));
  const models = new Map(configured.filter(row => !expanded.has(row.id)).map(row => [row.id, row]));
  for (const row of available) models.set(row.id, row);
  return [...models.values()];
});
const entries = computed(() => {
  const source = props.deviceId ? shared.value ?? [] : localServices.value;
  return source.flatMap(row => {
    if (!row.id || (allServices.value ? row.kind === "search" : row.kind !== props.kind) || !isApiProvider(row.provider, "credentialMode" in row ? row.credentialMode : undefined)) return [];
    const definition = providersFor(row.kind).find(item => item.id === row.provider);
    const provider = definition?.label || row.provider;
    return [{ id: row.id, kind: row.kind, modelId: row.model, name: row.name, provider: row.provider, runtime: provider, runtimeIcon: "mdi-api", size: "—",
      catalogProvider: row.catalogProvider, connectionId: row.connectionId, connectionName: row.connectionName, modelLabel: row.modelLabel, catalogReference: row.catalogReference,
      ...apiModelLibraryCapabilities({ ...row, endpoint: "endpoint" in row ? row.endpoint : "",
        workflow: row.provider === "autodl-comfyui" && !props.deviceId ? definition?.workflows?.find(item => item.id === row.model) : row.workflow }, isEnglish.value) }];
  });
});
const rows = computed<ApiModelLibraryRow[]>(() => {
  const query = props.search.trim().toLocaleLowerCase();
  if (props.library) return apiModelIndividualRows(entries.value, query, isEnglish.value);
  const groups = apiModelLibraryRows(entries.value, query, isEnglish.value);
  return props.focusedService ? groups.filter(row => row.id === props.focusedService) : groups;
});
// Keep each quota reader mounted while filtering; clearing a search should not
// re-query every upstream account or replace live results with old previews.
const serviceRows = computed(() => {
  if (!allServices.value || !props.search.trim() || props.focusedService) return rows.value;
  const matching = new Map(rows.value.map(row => [row.id, row]));
  return apiModelLibraryRows(entries.value, "", isEnglish.value).map(row => matching.get(row.id) ?? row);
});
const hasKey = computed(() => Boolean(original.value?.configured && original.value.provider === draft.value?.provider && original.value.endpoint === draft.value?.endpoint));
const isAutoDl = computed(() => provider.value?.id === 'autodl-comfyui');
const usesKey = computed(() => Boolean(provider.value && (!provider.value.credentialMode || isAutoDl.value)));
const generic = computed(() => draft.value?.provider === "http-api");
const canAddApi = computed(() => !props.deviceId && catalogConfirmed.value && protocols.value.length > 0 && !saving.value);
const subscriptionsLoading = computed(() => showSubscriptions.value && subscriptionLoading.value);
const apiLoading = computed(() => loading.value || subscriptionsLoading.value);
const apiFailed = computed(() => Boolean(error.value || (showSubscriptions.value && subscriptionError.value)));

function addApi() {
  if (canAddApi.value) edit();
}

function serviceError(cause: unknown) {
  if ((cause as { name?: string })?.name === "TimeoutError") return label("读取模型服务超时，请重试。", "Model services timed out. Try again.");
  const code = cause instanceof Error ? cause.message : "";
  const messages: Record<string, string> = {
    MODEL_SERVICE_ACCESS_DENIED: label("当前连接不能管理 API 模型服务。", "This connection cannot manage API model services."),
    MODEL_SERVICE_IN_USE: label("此服务正在使用中。结束实时语音后再保存。", "End the live voice session before editing this service."),
    MODEL_SERVICE_MANAGER_CHANGED: label("服务已换代，请刷新页面后重试。", "The Manager changed. Reload the page and retry."),
    MODEL_SERVICE_INVALID: label("请检查服务名称、模型和连接参数。", "Check the service name, model, and connection details."),
    ASSISTANT_MODEL_ENDPOINT_INVALID: label("请输入完整的 HTTPS 接口地址。本机环回地址也可使用 HTTP。", "Enter the full HTTPS endpoint. Loopback endpoints can also use HTTP."),
    SPEECH_ENDPOINT_REQUIRES_WSS: label("火山语音服务需要 WSS 接口地址。", "Volcengine speech services require a WSS endpoint."),
    SPEECH_ENDPOINT_REQUIRES_TLS: label("请输入 HTTPS 接口地址。本机环回地址也可使用 HTTP。", "Use an HTTPS endpoint. Loopback endpoints can also use HTTP."),
    HTTP_404: label("当前运行版本尚未提供 API 模型服务。", "API model services are unavailable in the running version.")
  };
  return messages[code] || codexProxyMessage(code, label) || userFacingError(cause);
}

async function load(refresh = false, report = false): Promise<PageRefreshResult | undefined> {
  if (loading.value && !refresh) return;
  const revision = ++loadRevision;
  const deviceId = props.deviceId;
  const kind = props.kind;
  const current = () => !controller.signal.aborted && revision === loadRevision;
  loading.value = true;
  error.value = "";
  try {
    if (deviceId) {
      const kinds = allServices.value ? modelLibraryTabs.map(item => item.value) : [kind];
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
      const results = await Promise.allSettled(kinds.map(category => readSharedApiModels(deviceId, category, signal)));
      if (!current()) return;
      const failures = results.filter(result => result.status === "rejected");
      const previous = shared.value ?? [];
      shared.value = results.flatMap((result, index) => {
        if (result.status === "fulfilled") return result.value.services;
        if (previewAccessDenied(result.reason?.status)) return [];
        return previous.filter(service => service.kind === kinds[index]);
      });
      if (failures.length) error.value = failures.length === results.length ? serviceError(failures[0].reason)
        : label("部分模型类别未能刷新，请重试。", "Some model categories could not be refreshed. Try again.");
      writePersistentPreview(sharedPreviewKey(deviceId, kind), shared.value);
    } else {
      const configured = readCatalog("configured", refresh);
      // Start both independent reads now. Only publish subscriptions once access to this catalog is confirmed.
      const initial = kind === "search" ? undefined : readCatalog("subscriptions", refresh);
      void initial?.catch(() => {}); // Also observed when the configured view fails or the component closes.
      const value = await configured;
      if (!current()) return;
      catalog.value = cachedCatalog = value;
      catalogConfirmed.value = true;
      writePersistentPreview(catalogPreviewKey, apiModelCatalogPreview(value));
      const subscriptions = loadSubscriptions(refresh, initial);
      if (report) {
        const pending = subscriptionRevision;
        await subscriptions;
        if (pending !== subscriptionRevision) return;
      }
    }
  }
  catch (cause) {
    if (!current()) return;
    if (previewAccessDenied((cause as { status?: number })?.status)) {
      if (deviceId) {
        shared.value = undefined;
        writePersistentPreview(sharedPreviewKey(deviceId, kind), undefined);
      }
      else {
        cachedCatalog = undefined;
        catalog.value = undefined;
        catalogConfirmed.value = false;
        subscriptionRevision += 1;
        subscriptionLoading.value = false;
        subscriptionRows.value = [];
        writePersistentPreview(catalogPreviewKey, undefined);
        writePersistentPreview(subscriptionsPreviewKey, undefined);
      }
    }
    error.value = serviceError(cause);
  }
  finally { if (current()) loading.value = false; }
  if (report && current()) return {
    updated: !apiFailed.value && !workBuddyIssue.value,
    message: apiFailed.value || workBuddyIssue.value ? label("部分模型服务未能刷新，请重试。", "Some model services could not be refreshed. Try again.")
      : label("模型服务已刷新。", "Model services refreshed.")
  };
}

async function loadSubscriptions(force = false, initial?: Promise<Catalog>) {
  if (!showSubscriptions.value || !catalogConfirmed.value || (subscriptionLoading.value && !force) || controller.signal.aborted) return;
  const revision = ++subscriptionRevision;
  const current = () => !controller.signal.aborted && revision === subscriptionRevision;
  subscriptionLoading.value = true;
  subscriptionError.value = '';
  try {
    const started = Date.now();
    for (let attempt = 0; current(); attempt++) {
      const value = await (attempt === 0 && initial ? initial : readCatalog("subscriptions", force && attempt === 0));
      if (!current()) return;
      if (value.view !== "subscriptions") {
        subscriptionError.value = label("无法确认订阅服务列表，请重试。", "Could not confirm the subscription list. Try again.");
        return;
      }
      subscriptionRows.value = value.services;
      workBuddyIssue.value = value.workBuddyIssue;
      desktop.value = value.workBuddyDesktop;
      writePersistentPreview(subscriptionsPreviewKey, apiModelServicePreviews(value.services));
      if (!value.pending) return;
      // A successful response may only contain the providers ready at the display deadline.
      const delay = [750, 1500, 3000, 5000, 10000][attempt];
      if (!delay || Date.now() - started + delay > 30_000) {
        subscriptionError.value = label("部分订阅服务仍在更新，请稍后重试。", "Some subscriptions are still updating. Try again shortly.");
        return;
      }
      await pause(delay);
    }
  } catch (cause) {
    if (!current()) return;
    if (previewAccessDenied((cause as { status?: number })?.status)) {
      subscriptionRows.value = [];
      writePersistentPreview(subscriptionsPreviewKey, undefined);
    }
    subscriptionError.value = serviceError(cause);
  } finally {
    if (current()) subscriptionLoading.value = false;
  }
}

function importApi() {
  importResult.value = "";
  importOpen.value = true;
}

async function imported(count: number) {
  importOpen.value = false;
  importResult.value = count ? label("已导入本机，可独立使用。", "Imported for use on this computer.")
    : label("本机已有该服务，原配置已保留。", "Already on this computer. Your settings were kept.");
  cachedCatalog = undefined;
  writePersistentPreview(catalogPreviewKey, undefined);
  codexQuotaRevision.value++;
  await load(true);
  emit("saved");
}

function openAccounts(provider?: LoginProvider, accountId?: string, signIn = false) {
  if (props.deviceId) return;
  catalogDetail.value = undefined;
  accountsOpen.value = { provider, accountId, signIn };
}

function openQuotaAccounts(provider?: LoginProvider, accountId?: string) {
  openAccounts(provider, accountId, provider === "codex");
}

function codexRemoved(empty: boolean) {
  if (empty) return accountsChanged("codex", true);
  // Keep the quota dialog and its scroll position while refreshing the model list.
  writePersistentPreview(subscriptionsPreviewKey, undefined);
  void loadSubscriptions(true);
}

function accountsChanged(provider: LoginProvider, removed: boolean) {
  codexQuotaRevision.value += 1;
  if (removed || provider === "workbuddy") {
    const source = provider === "codex" ? "codex-subscription" : "workbuddy-http";
    subscriptionRows.value = subscriptionRows.value.filter(service => service.provider !== source);
    writePersistentPreview(subscriptionsPreviewKey, apiModelServicePreviews(subscriptionRows.value));
  }
  void loadSubscriptions(true);
}

function chooseProtocol(value: string) {
  if (!draft.value || !value || value === draft.value.kind + ":" + draft.value.provider) return;
  const [kind, id] = value.split(":");
  if (providersFor(kind).some(item => item.id === id)) {
    draft.value.kind = kind;
    chooseProvider(id);
  }
}

function chooseProvider(id: string) {
  if (!draft.value) return;
  const selected = providers.value.find(item => item.id === id);
  if (!selected) return;
  const defaults = selected.defaults;
  draft.value = { id: draft.value.id, kind: draft.value.kind, provider: id, name: draft.value.name,
    endpoint: defaults.endpoint || "", model: defaults.model || "", voice: defaults.voice || "", resourceId: defaults.resourceId || "", recognitionMode: defaults.recognitionMode };
  key.value = "";
}

function applyRecognitionMode(mode: string) {
  if (draft.value?.kind !== "asr" || draft.value.provider !== "volcengine") return;
  const modes=provider.value?.modes || [];
  const next=modes.find(item=>item.id===mode);
  if (!next) return;
  if (modes.some(item=>item.endpoint===draft.value?.endpoint)) draft.value.endpoint = next.endpoint;
  draft.value.recognitionMode = mode;
}

function edit(row?: Service) {
  if (row) {
    original.value = row;
    draft.value = { ...row, models: row.models?.map(model => ({ ...model })) };
  } else {
    original.value = undefined;
    const kind = providersFor(defaultKind.value).length ? defaultKind.value : protocols.value[0]?.value.split(":")[0];
    draft.value = { kind, provider: "", name: "", endpoint: "", model: "" };
    chooseProvider(props.kind === "search" ? "tavily" : providers.value.find(item => item.id === "compatible")?.id || providers.value.find(item => !item.credentialMode)?.id || providers.value[0]?.id || "");
  }
  key.value = "";
  formError.value = "";
}

function editApiModel(id: string, modelId?: string) {
  const group = rows.value.find(row => row.id === id && row.catalog);
  if (group) {
    const models = group.catalog?.allModels ?? [];
    catalogModelId.value = (modelId ? models.find(model => model.id === modelId) : group.catalog?.workflows && models.length === 1 ? models[0] : undefined)?.serviceId ?? "";
    catalogDetail.value = group;
    return;
  }
  openService(id);
}

function openService(id: string) {
  catalogDetail.value = undefined;
  if (props.deviceId) {
    sharedDetail.value = shared.value?.find(row => row.id === id);
    return;
  }
  const row = catalog.value?.services.find(row => (allServices.value || row.kind === props.kind) && row.id === id);
  if (row && catalogConfirmed.value && !saving.value) edit(row);
}

function cancel() {
  if (saving.value) return;
  draft.value = undefined;
  original.value = undefined;
  key.value = "";
}

async function save() {
  if (!draft.value || saving.value) return;
  const model = draft.value.model;
  if (isAutoDl.value && !provider.value?.workflows?.some(workflow => workflow.id === model)) {
    formError.value = label("请选择列表中的工作流。", "Select a workflow from the list.");
    return;
  }
  const { id, kind, provider: providerId, name, endpoint, voice, resourceId, recognitionMode } = draft.value;
  const value = { id, kind, provider: providerId, name, model, models: draft.value.models, endpoint, voice, resourceId, recognitionMode, ...(key.value ? { apiKey: key.value } : {}) };
  if (isAutoDl.value && kind === 'tts') delete value.voice;
  saving.value = true;
  formError.value = "";
  try {
    const response = await fetch("/meta", { signal: controller.signal });
    const identity = await response.json();
    if (!response.ok || !identity.applicationGenerationId || !identity.managerInstanceId) throw Error("MODEL_SERVICE_MANAGER_CHANGED");
    await request<Service>("/api/model-services/api-models", { method: "POST", signal: controller.signal, headers: {
      "content-type": "application/json",
      "x-rabiroute-expected-application-generation-id": identity.applicationGenerationId,
      "x-rabiroute-expected-manager-instance-id": identity.managerInstanceId,
    }, body: JSON.stringify(value) });
    draft.value = undefined;
    original.value = undefined;
    key.value = "";
    cachedCatalog = undefined;
    writePersistentPreview(catalogPreviewKey, undefined);
    await load(true);
    emit("saved");
  } catch (cause) { if (!controller.signal.aborted) formError.value = serviceError(cause); }
  finally { saving.value = false; }
}

watch(() => [props.kind, props.deviceId] as const, ([kind, deviceId], [previousKind, previousDeviceId]) => {
  cancel();
  catalogDetail.value = undefined;
  sharedDetail.value = undefined;
  accountsOpen.value = undefined;
  desktop.value = undefined;
  workBuddyIssue.value = undefined;
  if (deviceId !== previousDeviceId || (deviceId && kind !== previousKind)) {
    subscriptionRevision += 1;
    subscriptionLoading.value = false;
    subscriptionError.value = "";
    catalog.value = deviceId ? undefined : cachedCatalog ?? readPersistentPreview<Catalog>(catalogPreviewKey);
    catalogConfirmed.value = false;
    subscriptionRows.value = deviceId ? [] : readPersistentPreview<Service[]>(subscriptionsPreviewKey) ?? [];
    shared.value = deviceId ? readPersistentPreview<SharedApiModelService[]>(sharedPreviewKey(deviceId, kind)) : undefined;
    void load(true);
  } else {
    void loadSubscriptions();
  }
});
function refreshServices(event: Event) {
  trackPageRefresh(event, load(true, true));
}
let lastScan = 0;
function checkDesktopOnReturn() {
  if (document.hidden || props.deviceId || accountsOpen.value || !allServices.value || Date.now() - lastScan < 3000) return;
  lastScan = Date.now();
  void loadSubscriptions();
}
onMounted(() => {
  window.addEventListener("focus", checkDesktopOnReturn);
  document.addEventListener("visibilitychange", checkDesktopOnReturn);
  window.addEventListener(pageRefreshEvent, refreshServices);
  void load();
});
onBeforeUnmount(() => {
  window.removeEventListener("focus", checkDesktopOnReturn);
  document.removeEventListener("visibilitychange", checkDesktopOnReturn);
  window.removeEventListener(pageRefreshEvent, refreshServices);
  controller.abort();
});
</script>

<template>
  <div class="model-library-content">
    <slot name="navigation" />
    <ModelServiceImport v-if="importOpen" :kind="kind" @close="importOpen = false" @imported="imported" />
    <v-alert v-if="importResult" type="success" variant="tonal" density="compact" closable @click:close="importResult = ''">{{ importResult }}</v-alert>
    <div v-if="$slots.toolbar || $slots['add-model']" class="model-library-toolbar">
      <slot name="toolbar" v-bind="{ canAddApi, addApi, importApi, openAccounts }" />
      <slot name="add-model" :can-add-api="canAddApi" :add-api="addApi" />
    </div>
    <v-progress-linear v-if="apiLoading && !rows.length" indeterminate />
    <v-alert v-if="showSubscriptions && allServices && !deviceId && (workBuddyIssue || desktop?.length)
      && !subscriptionRows.some(service => service.provider === 'workbuddy-http') && (!search.trim() || 'workbuddy'.includes(search.trim().toLowerCase()))"
      :type="workBuddyIssue ? 'warning' : 'info'" variant="tonal" density="compact">
      {{ desktopSignedIn ? label("WorkBuddy 国内版桌面已登录。", "Signed in to WorkBuddy China on desktop. ")
        : desktop?.length ? label("已检测到 WorkBuddy 桌面账号。", "WorkBuddy desktop account detected. ") : "WorkBuddy · " }}
      {{ workBuddyIssue === "unavailable" ? label("模型读取失败。", "Could not load models.")
        : workBuddyIssue === "signin" ? label("模型服务授权已失效。", "Model access has expired.")
        : subscriptionsLoading ? label("正在检查模型授权…", "Checking model access…") : label("模型服务尚未授权。", "Model access requires authorization.") }}
      <v-btn variant="tonal" size="small" @click="openAccounts('workbuddy')">{{ label("连接账号", "Connect account") }}</v-btn>
      <v-btn variant="text" size="small" :loading="subscriptionsLoading" @click="loadSubscriptions(true)">{{ label("重新扫描", "Rescan") }}</v-btn>
    </v-alert>
    <v-alert v-if="apiFailed" type="error" variant="tonal" density="compact">
      {{ error || subscriptionError }} <v-btn variant="text" size="small" @click="error ? load(true) : loadSubscriptions()">{{ label('重试', 'Retry') }}</v-btn>
    </v-alert>
    <slot :api-rows="rows" :service-rows="serviceRows" :api-loading="apiLoading" :subscriptions-loading="subscriptionsLoading" :api-failed="apiFailed" :edit-api-model="editApiModel"
      :open-accounts="openQuotaAccounts" :codex-removed="codexRemoved" :can-add-api="canAddApi" :add-api="addApi" :codex-quota-revision="codexQuotaRevision" />
    <SubscriptionAccounts v-if="accountsOpen" :initial="accountsOpen.provider" :account-id="accountsOpen.accountId"
      :sign-in="accountsOpen.signIn" @close="accountsOpen = undefined" @changed="accountsChanged" />
    <v-dialog :model-value="Boolean(catalogDetail)" max-width="600" scrollable
      :aria-label="catalogDetail?.name" @update:model-value="open => { if (!open) catalogDetail = undefined }">
      <v-card v-if="catalogDetail?.catalog" :title="catalogDetail.name" :subtitle="catalogDetail.catalog.count">
        <v-card-text>
          <p v-if="catalogDetail.catalog.workflows" class="text-body-2 mb-3">{{ videoWorkflowApiUsage(isEnglish) }}</p>
          <v-list density="compact">
            <template v-for="model in catalogDetail.catalog.allModels" :key="model.serviceId">
              <v-list-item :title="model.label"
                :subtitle="catalogDetail.catalog.workflows ? model.abilities.slice(1).map(ability => ability.label).join(label('、', ', ')) || model.id
                  : [categoryLabel(model.kind), model.id, model.catalogReference ? label('官方目录 · 权限待确认', 'Official catalog · access unverified') : ''].filter(Boolean).join(' · ')"
                :active="catalogModelId === model.serviceId" @click="catalogModelId = model.serviceId" />
              <section v-if="catalogDetail.catalog.workflows && catalogModelId === model.serviceId"
                class="workflow-details" :aria-label="model.label">
                <p><code>workflowId</code> · <code>{{ model.id }}</code></p>
                <p class="text-body-2">{{ label('将此工作流的输入填写在 parameters 中。', 'Put the workflow inputs in parameters.') }}</p>
                <dl>
                  <template v-for="ability in model.abilities" :key="ability.id">
                    <dt>{{ ability.label }}</dt>
                    <dd>{{ ability.detail || ability.description }}</dd>
                  </template>
                </dl>
                <v-btn variant="text" size="small" @click="openService(model.serviceId)">{{ label('服务详情', 'Service details') }}</v-btn>
                <v-btn v-if="model.sourceUrl" :href="model.sourceUrl" target="_blank" rel="noreferrer"
                  variant="text" size="small" append-icon="mdi-open-in-new">{{ label('官方说明', 'Official documentation') }}</v-btn>
              </section>
            </template>
          </v-list>
          <template v-if="catalogModelId && !catalogDetail.catalog.workflows">
            <ModelUsage v-if="!deviceId" :key="'usage:' + catalogModelId" :kind="selectedCatalogModel?.kind || defaultKind" :model-id="catalogModelId" />
          </template>
        </v-card-text>
        <v-card-actions>
          <v-btn v-if="(catalogDetail.quotaSource === 'codex-subscription' || catalogDetail.quotaSource === 'workbuddy-http') && !deviceId" variant="text"
            prepend-icon="mdi-account-cog-outline" @click="openAccounts(catalogDetail.quotaSource === 'workbuddy-http' ? 'workbuddy' : 'codex')">{{ label('管理账号', 'Manage accounts') }}</v-btn>
          <v-btn v-if="catalogDetail.connectionId && !deviceId" variant="text" @click="openService(catalogDetail.connectionId)">
            {{ label('编辑连接', 'Edit connection') }}
          </v-btn>
          <v-spacer /><v-btn variant="text" @click="catalogDetail = undefined">{{ label('关闭', 'Close') }}</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
    <v-dialog :model-value="Boolean(sharedDetail)" max-width="520" @update:model-value="open => { if (!open) sharedDetail = undefined }">
      <v-card v-if="sharedDetail" :title="sharedDetail.name" :subtitle="sharedDetail.model">
        <v-card-text>
          {{ sharedDetail.callable
            ? label('由所选电脑提供', 'Provided by the selected computer')
            : label('此连接暂无可用的远程调用', 'Remote inference is unavailable for this connection') }}
        </v-card-text>
        <v-card-actions><v-spacer /><v-btn variant="text" @click="sharedDetail = undefined">{{ label('关闭', 'Close') }}</v-btn></v-card-actions>
      </v-card>
    </v-dialog>
    <v-dialog :model-value="Boolean(draft)" :persistent="saving" max-width="660" @update:model-value="open => { if (!open) cancel(); }">
      <v-card v-if="draft" :title="original?.name || (draft.kind === 'search' ? label('添加搜索服务', 'Add search service') : label('添加 API 模型', 'Add API model'))">
        <form @submit.prevent="save">
          <v-card-text class="api-form">
            <ModelUsage v-if="original?.id" :kind="original.kind" :model-id="original.id" />
            <p v-if="generic" class="api-note">{{ label('此类别的 API 需要支持相应协议的功能才能调用。', 'Calling this API requires a feature that supports its protocol.') }}</p>
            <v-text-field v-model="draft.name" required :label="label('服务名称', 'Service name')" maxlength="128" :disabled="saving" />
            <v-autocomplete :model-value="draft.kind + ':' + draft.provider" :items="protocols" :label="label('接口协议', 'API protocol')" :disabled="saving" @update:model-value="chooseProtocol" />
            <v-text-field v-if="draft.endpoint || draft.kind !== 'search'" v-model="draft.endpoint" :readonly="isAutoDl || draft.kind === 'search' || Boolean(provider?.credentialMode)" :label="label('完整接口地址', 'Full API endpoint')" :disabled="saving" />
            <v-autocomplete v-if="isAutoDl" v-model="draft.model" :items="provider?.workflows || []" item-title="name" item-value="id" :label="label('选择工作流', 'Select workflow')" :disabled="saving" />
            <v-text-field v-else-if="draft.kind !== 'search'" v-model="draft.model" required maxlength="256" :readonly="isAutoDl" :label="draft.kind === 'llm' && draft.provider === 'compatible' ? label('默认文本模型 ID', 'Default text model ID') : label('模型 ID', 'Model ID')" :disabled="saving" />
            <template v-if="draft.provider === 'volcengine'">
              <v-autocomplete v-if="provider?.modes" :model-value="draft.recognitionMode" :items="provider.modes" item-title="label" item-value="id" :label="label('识别模式', 'Recognition mode')" :disabled="saving" @update:model-value="applyRecognitionMode" />
              <v-text-field v-model="draft.resourceId" required :label="label('资源 ID', 'Resource ID')" :disabled="saving" />
            </template>
            <v-text-field v-if="draft.kind === 'tts' && !isAutoDl" v-model="draft.voice" required :label="label('音色 ID', 'Voice ID')" :disabled="saving" />
            <v-text-field v-if="usesKey" v-model="key" type="password" autocomplete="new-password" :required="isAutoDl && !hasKey" :label="isAutoDl ? 'AutoDL Token' : 'API Key'" :disabled="saving"
              :placeholder="hasKey ? label('留空保留已保存密钥', 'Leave blank to keep the saved key') : undefined" />
            <section v-if="draft.kind === 'llm' && draft.provider === 'compatible'" class="d-flex flex-column ga-2">
              <p class="api-note">{{ label("保存后会读取 API 的模型目录。未列出的模型可以手动补充。", "The API catalog loads after saving. Add any missing models below.") }}</p>
              <div v-for="(item, index) in draft.models" :key="index" class="additional-model">
                <v-autocomplete v-model="item.kind" :items="modelKinds" :disabled="saving" :label="label('模型类型', 'Model type')" density="compact" hide-details />
                <v-text-field v-model="item.model" required maxlength="256" :disabled="saving" :label="label('模型 ID', 'Model ID')" density="compact" hide-details />
                <v-btn icon="mdi-close" variant="text" size="small" :aria-label="label('移除模型', 'Remove model')" :disabled="saving" @click="draft.models?.splice(index, 1)" />
              </div>
              <v-btn class="align-self-start" size="small" variant="text" prepend-icon="mdi-plus" :disabled="saving || (draft.models?.length ?? 0) >= 256"
                @click="(draft.models ??= []).push({ kind: 'llm', model: '' })">{{ label('补充模型', 'Add another model') }}</v-btn>
            </section>
            <v-alert v-if="formError" type="error" variant="tonal" density="compact">{{ formError }}</v-alert>
          </v-card-text>
          <v-card-actions>
            <v-spacer />
            <v-btn :disabled="saving" @click="cancel">{{ label('取消', 'Cancel') }}</v-btn>
            <v-btn type="submit" variant="tonal" color="primary" :loading="saving">{{ label('保存', 'Save') }}</v-btn>
          </v-card-actions>
        </form>
      </v-card>
    </v-dialog>
  </div>
</template>

<style scoped>
.model-library-content { display: grid; gap: 12px; min-width: 0; }
.model-library-toolbar { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 12px; }
.additional-model { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr) auto; align-items: center; gap: 8px; }
.api-note { margin: 0; color: var(--rr-muted-soft); font-size: 13px; }
.api-form { display: grid; gap: 2px; }
.workflow-details { padding: 12px; border: 1px solid var(--rr-border); border-radius: 8px; }
.workflow-details code { overflow-wrap: anywhere; color: var(--rr-muted); }
.workflow-details dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 6px 12px; margin: 8px 0; }
.workflow-details dt { font-weight: 600; }
.workflow-details dd { margin: 0; overflow-wrap: anywhere; }
</style>

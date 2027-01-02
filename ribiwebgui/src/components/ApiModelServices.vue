<script lang="ts">
import { apiModelCatalogPreview, apiModelServicePreviews, isApiModelProvider as isApiProvider, mergeApiModelServices, readApiModelCatalog, readSharedApiModels, requestApiModel as request, volcengineAccountRequest, type ApiModelCatalog as Catalog, type ApiModelService as Service, type SharedApiModelService, type VolcengineCatalog } from "./apiModelCatalog";
import { codexProxyMessage } from "./modelQuotaPresentation";
const catalogPreviewKey = ["api-model-library", "configured"];
const subscriptionsPreviewKey = ["api-model-library", "subscriptions"];
const sharedPreviewKey = (deviceId: string, kind: string) => ["api-model-library", "shared", deviceId, kind];
let cachedCatalog: Catalog | undefined;
type CatalogView = NonNullable<Catalog["view"]>;
const pendingReads: Partial<Record<CatalogView, Promise<Catalog>>> = {};
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// Share a bounded GET across category switches. Writes never pass through this retry path.
function readCatalog(view: CatalogView, force: boolean, refreshArk?: string): Promise<Catalog> {
  const current = pendingReads[view];
  if (!force && current) return current;
  const request = () => readApiModelCatalog(view, AbortSignal.timeout(15_000), refreshArk);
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
import { volcanoCatalog } from "../../../packages/desktop-voice-service/src/speech-catalog.mjs";
import { useI18n } from "../i18n/index";
import { userFacingError } from "../userFacingError";
import ModelUsage from "./ModelUsage.vue";
import LocalCliCatalog from "./LocalCliCatalog.vue";
import AntigravityCliCatalog from "./AntigravityCliCatalog.vue";
import { antigravityCliProviderId } from "../antigravityCliModelService";
import { modelServiceList } from "./modelServiceList";
import VolcengineAccount from "./VolcengineAccount.vue";
import { volcengineName } from "../modelApiFamilies";
import { modelLibraryCategories, modelLibraryTabs } from "./modelLibraryCategories";
import ModelServiceImport from "./ModelServiceImport.vue";
import SubscriptionAccounts from "./SubscriptionAccounts.vue";
import type { LoginProvider } from "./apiModelCatalog";
import { apiModelLibraryCapabilities } from "./apiModelLibraryCapabilities";
import { apiModelIndividualRows, apiModelLibraryRows, videoWorkflowApiUsage, type ApiModelLibraryRow } from "./modelLibraryPresentation";
import { previewAccessDenied, readPersistentPreview, writePersistentPreview } from "../readPreviewCache";
import { pageRefreshEvent, trackPageRefresh, type PageRefreshResult } from "../pageRefreshEvent";

const props = defineProps<{ kind: string; search: string; deviceId: string; library?: boolean; focusedService?: string; focusedModelService?: string }>();
const emit = defineEmits<{ saved: []; modelFocusHandled: [id: string] }>();
defineSlots<{
  navigation?(): unknown;
  toolbar?(props: { canManage: boolean; canAddApi: boolean; addApi: () => void; importApi: () => void; openAccounts: (provider?: LoginProvider, accountId?: string) => void }): unknown;
  default(props: { apiRows: ApiModelLibraryRow[]; services: ReturnType<typeof modelServiceList>; apiLoading: boolean; subscriptionsLoading: boolean; apiFailed: boolean;
    cliLoading: boolean; editCliModel: (id: string) => void;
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
// The shared endpoint provides no account scope. Retain previews only within this device and authority lifetime.
const shared = ref<SharedApiModelService[]>();
const sharedDetail = ref<SharedApiModelService>();
const detailId = ref("");
const pendingModel = ref(props.focusedModelService);
const linkedDetail = ref(false);
const volcengineCatalogs = ref<VolcengineCatalog[]>([]);
const accountError = ref("");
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
const subscriptionsConfirmed = ref(false);
const subscriptionLoading = ref(false);
const saving = ref(false);
const error = ref("");
const subscriptionError = ref("");
const workBuddyIssue = ref<Catalog["workBuddyIssue"]>();
const formError = ref("");
const saveNotice = ref("");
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
const protocols = computed(() => {
  const options = new Map<string, string>();
  const kinds = allServices.value ? modelLibraryTabs.map(item => item.value) : [props.kind];
  for (const kind of kinds) {
    if (original.value && kind !== original.value.kind) continue;
    for (const item of providersFor(kind)) {
      if (item.id === "volcengine") {
        if (!original.value) options.set("provider:volcengine", label(volcengineName, "Volcengine"));
        else if (original.value.provider === item.id) options.set(kind + ":" + item.id, label(volcengineName, "Volcengine"));
        continue;
      }
      options.set(kind + ":" + item.id, kind === "llm" && item.id === "compatible"
        ? label("OpenAI 兼容 · 多模型", "OpenAI compatible · multiple models") : item.label + " · " + categoryLabel(kind));
    }
  }
  return [...options].map(([value, title]) => ({ value, title }));
});
const addingAccount = computed(() => draft.value?.kind === "provider" && draft.value.provider === "volcengine");
const speechSettings = computed(() => original.value?.provider === "volcengine" && Boolean(original.value.providerAccountId));
const modelKinds = computed(() => modelLibraryTabs.map(item => ({ title: categoryLabel(item.value), value: item.value })));
const selectedCatalogModel = computed(() => catalogDetail.value?.catalog?.allModels.find(model => model.serviceId === catalogModelId.value));
const provider = computed(() => providers.value.find(item => item.id === draft.value?.provider));
const speechCatalog = computed(() => {
  const row = draft.value;
  return row?.provider === "volcengine" && (row.kind === "asr" || row.kind === "tts") ? volcanoCatalog[row.kind] : undefined;
});
const speechModels = computed(() => (speechCatalog.value?.models ?? []).filter(item => item.supported && item.resources));
const speechModelOptions = computed(() => speechModels.value.map(item => {
  const kind = draft.value?.kind === "asr" ? "Speech recognition" : item.id.startsWith("seed-icl-") ? "Voice cloning" : "Text to speech";
  const version = item.label.match(/\d+\.\d+/)?.[0] || item.id;
  const title = label(item.label.replace("（历史版本）", ""), kind + " " + version);
  const subtitle = item.id + (item.label.includes("历史版本") ? label(" · 历史版本", " · Legacy") : "");
  return { title, value: item.id, props: { subtitle } };
}));
const speechBilling = computed(() => {
  const resources = speechModels.value.find(item => item.id === draft.value?.model)?.resources;
  const labels: Record<string, string> = { duration: "By duration", concurrent: "By concurrency", characters: "By character" };
  return (speechCatalog.value?.billing ?? []).flatMap(item => {
    const value = resources?.[item.id];
    return value ? [{ id: item.id, title: label(item.label, labels[item.id] || item.label), value }] : [];
  });
});
const speechModes = computed(() => {
  const labels: Record<string, string> = { realtime: "Real-time", twopass: "Real-time with corrections", utterance: "End of utterance" };
  return (provider.value?.modes ?? volcanoCatalog.asr.modes).map(mode => {
    const [name, detail] = mode.label.split(" · ");
    return { ...mode, title: label(name, labels[mode.id] || mode.label), props: { subtitle: isEnglish.value ? undefined : detail } };
  });
});
const speechVoices = computed(() => draft.value?.kind === "tts" && speechCatalog.value
  ? volcanoCatalog.tts.voices.filter(voice => voice.model === draft.value?.model && voice.bidirectional && voice.id !== "---") : []);
const speechVoiceOptions = computed(() => [
  { title: label("自定义音色 ID", "Custom voice ID"), value: "" },
  ...speechVoices.value.map(voice => ({ title: voice.label, value: voice.id, props: { subtitle: voice.id } }))
]);
const selectedVoice = computed(() => speechVoices.value.find(voice => voice.id === draft.value?.voice)?.id || "");
function incompatibleVoice(id: string) {
  return volcanoCatalog.tts.voices.some(voice => voice.id === id) && !speechVoices.value.some(voice => voice.id === id);
}
const speechIssue = computed(() => {
  const row = draft.value;
  if (!speechCatalog.value || !row) return "";
  if (!speechBilling.value.some(item => item.value === row.resourceId)) return label("请选择支持的语音型号和计费方式。", "Choose a supported speech model and billing method.");
  if (row.kind === "tts" && incompatibleVoice(row.voice?.trim() || "")) return label("此音色不支持当前型号的双向流式合成。", "This voice does not support bidirectional streaming with this model.");
  return "";
});
const showSubscriptions = computed(() => !props.deviceId && props.kind !== "search" && catalog.value?.view === 'configured');
const localServices = computed(() => {
  const configured = catalog.value?.services ?? [];
  if (!showSubscriptions.value) return configured;
  return mergeApiModelServices(configured, subscriptionRows.value);
});
const entries = computed(() => {
  const source = props.deviceId ? shared.value ?? [] : localServices.value;
  return source.flatMap(row => {
    if (!row.id || (allServices.value ? row.kind === "search" : row.kind !== props.kind) || !isApiProvider(row.provider, "credentialMode" in row ? row.credentialMode : undefined)) return [];
    const definition = providersFor(row.kind).find(item => item.id === row.provider);
    const provider = definition?.label || row.provider;
    return [{ id: row.id, kind: row.kind, modelId: row.model, name: row.name, provider: row.provider, runtime: provider, runtimeIcon: "mdi-api", size: "—",
      peerProxy: !props.deviceId && row.peerProxy === true, catalogProvider: row.catalogProvider, connectionId: row.connectionId, connectionName: row.connectionName, modelLabel: row.modelLabel, catalogReference: row.catalogReference,
      providerAccountId: row.providerAccountId, providerAccountName: row.providerAccountName,
      ...apiModelLibraryCapabilities({ ...row, endpoint: "endpoint" in row ? row.endpoint : "",
        workflow: row.provider === "autodl-comfyui" && !props.deviceId ? definition?.workflows?.find(item => item.id === row.model) : row.workflow }, isEnglish.value) }];
  });
});
const rows = computed<ApiModelLibraryRow[]>(() => {
  const query = props.search.trim().toLocaleLowerCase();
  if (props.library) return apiModelIndividualRows(entries.value, query, isEnglish.value);
  const groups = apiModelLibraryRows(entries.value, query, isEnglish.value, volcengineCatalogs.value);
  if (!props.focusedService) return groups;
  const exact = groups.filter(row => row.id === props.focusedService);
  return exact.length ? exact : groups.filter(row => row.providerAccountId && row.catalog?.allModels.some(model => model.serviceId === props.focusedService));
});
const catalogDetail = computed(() => detailId.value ? serviceRows.value.find(row => row.id === detailId.value) : undefined);
function findProviderAccount(id?: string) {
  if (!id || props.deviceId || !catalogConfirmed.value) return;
  return catalog.value?.services.find(row => row.provider === "volcengine" && row.providerAccountId === id && row.id === id);
}
const providerAccount = computed(() => findProviderAccount(catalogDetail.value?.providerAccountId));
const arkStatus = computed(() => volcengineCatalogs.value.find(item => item.providerAccountId === providerAccount.value?.providerAccountId));
// Keep each quota reader mounted while filtering; clearing a search should not
// re-query every upstream account or replace live results with old previews.
const serviceRows = computed(() => {
  if (!props.library && (!allServices.value || !props.search.trim() || props.focusedService)) return rows.value;
  return apiModelLibraryRows(entries.value, "", isEnglish.value, volcengineCatalogs.value);
});
const localCli = ref<InstanceType<typeof LocalCliCatalog>>();
const antigravity = ref<InstanceType<typeof AntigravityCliCatalog>>();
const cliLoading = computed(() => Boolean(localCli.value?.loading || antigravity.value?.loading));
const services = computed(() => {
  if (!allServices.value) return { rows: [], count: 0 };
  const providers = [...(localCli.value?.installed ?? [])];
  if (antigravity.value?.provider) providers.push(antigravity.value.provider);
  return modelServiceList(serviceRows.value, rows.value, providers, props.search, isEnglish.value, Boolean(props.focusedService));
});
function editCliModel(id: string) {
  if (id === antigravityCliProviderId) antigravity.value?.details();
  else localCli.value?.details(id);
}
const hasKey = computed(() => Boolean(original.value?.configured && original.value.provider === draft.value?.provider && original.value.endpoint === draft.value?.endpoint));
const isAutoDl = computed(() => provider.value?.id === 'autodl-comfyui');
const usesKey = computed(() => Boolean(provider.value && (!provider.value.credentialMode || isAutoDl.value)));
const generic = computed(() => draft.value?.provider === "http-api");
const canManage = computed(() => !props.deviceId && catalogConfirmed.value && !saving.value);
const canAddApi = computed(() => canManage.value && protocols.value.length > 0);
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
    MODEL_SERVICE_KEY_REQUIRED: label("请填写 API Key。", "Enter an API key."),
    MODEL_SERVICE_PROVIDER_CONFIGURATION_REQUIRED: label("请在火山引擎账号详情中修改密钥。", "Edit the key in Volcengine account details."),
    MODEL_SERVICE_NOT_FOUND: label("此服务已变更，请刷新服务列表。", "This service changed. Refresh the service list."),
    SPEECH_CREDENTIAL_INVALID: label("请检查 API Key 是否完整。", "Check that the API key is complete."),
    SPEECH_MODEL_UNSUPPORTED: label("当前服务不支持该语音模型。", "This speech model is not supported by this service."),
    SPEECH_BILLING_UNSUPPORTED: label("该型号不支持此计费方式。", "This model does not support this billing method."),
    SPEECH_VOICE_UNSUPPORTED: label("请选择与型号匹配的音色。", "Choose a voice that matches the model."),
    ASSISTANT_MODEL_ENDPOINT_INVALID: label("请输入完整的 HTTPS 接口地址。本机环回地址也可使用 HTTP。", "Enter the full HTTPS endpoint. Loopback endpoints can also use HTTP."),
    SPEECH_ENDPOINT_REQUIRES_WSS: label("火山语音服务需要 WSS 接口地址。", "Volcengine speech services require a WSS endpoint."),
    SPEECH_ENDPOINT_REQUIRES_TLS: label("请输入 HTTPS 接口地址。本机环回地址也可使用 HTTP。", "Use an HTTPS endpoint. Loopback endpoints can also use HTTP."),
    HTTP_404: label("当前运行版本尚未提供 API 模型服务。", "API model services are unavailable in the running version.")
  };
  return messages[code] || codexProxyMessage(code, label) || userFacingError(cause);
}

function savedServiceMatches(row: Service, saved: Service) {
  if (!saved.id || row.id !== saved.id || row.provider !== saved.provider) return false;
  if (!saved.providerAccountId) return true;
  return row.providerAccountId === saved.providerAccountId && row.providerAccountName === saved.providerAccountName
    && row.arkCredential === saved.arkCredential && row.model === saved.model && row.voice === saved.voice
    && row.recognitionMode === saved.recognitionMode && row.resourceId === saved.resourceId;
}

function catalogAccessDenied(cause: unknown) {
  const failure = cause as { status?: number; message?: string } | undefined;
  return previewAccessDenied(failure?.status) || failure?.message === "MODEL_SERVICE_ACCESS_DENIED" ||
    failure?.message === "MODEL_SERVICE_MANAGER_CHANGED";
}

function closeDetail() {
  detailId.value = "";
  catalogModelId.value = "";
  linkedDetail.value = false;
  accountError.value = "";
}

function clearSubscriptionAccess() {
  const models = catalogDetail.value?.catalog?.allModels;
  if (models?.length) {
    const subscriptions = new Set(subscriptionRows.value.map(row => row.id));
    if (models.some(model => subscriptions.has(model.serviceId))) closeDetail();
  }
  subscriptionsConfirmed.value = false;
  volcengineCatalogs.value = [];
  subscriptionLoading.value = false;
  subscriptionRows.value = [];
  subscriptionError.value = "";
  desktop.value = undefined;
  workBuddyIssue.value = undefined;
  accountsOpen.value = undefined;
  delete pendingReads.subscriptions;
  writePersistentPreview(subscriptionsPreviewKey, undefined);
}

function revokeCatalog() {
  catalogConfirmed.value = false;
  cachedCatalog = undefined;
  catalog.value = undefined;
  closeDetail();
  pendingModel.value = undefined;
  saveNotice.value = "";
  importOpen.value = false;
  importResult.value = "";
  discardDraft();
  subscriptionRevision++;
  clearSubscriptionAccess();
  delete pendingReads.configured;
  writePersistentPreview(catalogPreviewKey, undefined);
}

async function load(refresh = false, report = false, saved?: Service): Promise<PageRefreshResult | undefined> {
  if (controller.signal.aborted || (loading.value && !refresh)) return;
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
      const groups = kinds.map(category => (shared.value ?? []).filter(service => service.kind === category));
      function publish(index: number, services: SharedApiModelService[]) {
        if (!current()) return;
        groups[index] = services;
        const detail = catalogDetail.value;
        shared.value = groups.flat();
        const category = kinds[index];
        const selected = sharedDetail.value;
        if (selected && selected.kind === category) sharedDetail.value = services.find(row => row.id === selected.id);
        if (detail?.catalog?.allModels.some(model => model.kind === category)) {
          if (!catalogDetail.value?.catalog) closeDetail();
          else if (!selectedCatalogModel.value) catalogModelId.value = "";
        }
      }
      // Publish each category as soon as it settles. Only the final refresh receipt waits for all reads.
      const results = await Promise.allSettled(kinds.map(async (category, index) => {
        try {
          const { services } = await readSharedApiModels(deviceId, category, signal);
          publish(index, services.filter(row => row?.kind === category));
        } catch (cause) {
          if (current() && catalogAccessDenied(cause)) {
            publish(index, []);
            writePersistentPreview(sharedPreviewKey(deviceId, category), undefined);
            writePersistentPreview(sharedPreviewKey(deviceId, "all"), undefined);
          }
          throw cause;
        }
      }));
      if (!current()) return;
      const failures = results.filter(result => result.status === "rejected");
      if (failures.length) error.value = failures.length === results.length ? serviceError(failures[0].reason)
        : label("部分模型类别未能刷新，请重试。", "Some model categories could not be refreshed. Try again.");
    } else {
      // Previews and the prior live result remain readable while permission is rechecked.
      catalogConfirmed.value = false;
      subscriptionsConfirmed.value = false;
      subscriptionRevision++;
      subscriptionLoading.value = false;
      const configured = readCatalog("configured", refresh);
      // Start both independent reads now. Only publish subscriptions once access to this catalog is confirmed.
      const initial = kind === "search" ? undefined : readCatalog("subscriptions", refresh);
      void initial?.catch(() => {}); // Also observed when the configured view fails or the component closes.
      const value = await configured;
      if (!current()) return;
      const preview = apiModelCatalogPreview(value);
      if (value.view && value.view !== "configured") throw Error("MODEL_SERVICE_INVALID");
      if (saved && !value.services.some(row => savedServiceMatches(row, saved))) return;
      const editing = original.value;
      if (!saved && editing && !value.services.some(row => row.id === editing.id && row.kind === editing.kind &&
          row.provider === editing.provider && row.endpoint === editing.endpoint && row.providerAccountId === editing.providerAccountId)) {
        discardDraft();
        error.value = label("原服务已变更，编辑已关闭，请重新选择。", "The original service changed. Select it again to edit.");
      }
      catalog.value = cachedCatalog = value;
      catalogConfirmed.value = true;
      saveNotice.value = "";
      if (saved?.providerAccountId) {
        subscriptionRows.value = subscriptionRows.value.filter(row => row.providerAccountId !== saved.providerAccountId);
        volcengineCatalogs.value = volcengineCatalogs.value.filter(row => row.providerAccountId !== saved.providerAccountId);
        writePersistentPreview(subscriptionsPreviewKey, apiModelServicePreviews(subscriptionRows.value));
      }
      if (value.volcengineCatalogs || value.view !== "configured") volcengineCatalogs.value = value.volcengineCatalogs ?? [];
      writePersistentPreview(catalogPreviewKey, preview);
      const subscriptions = loadSubscriptions(refresh, initial);
      if (saved) return { updated: true, message: "" };
      if (report) {
        const pending = subscriptionRevision;
        await subscriptions;
        if (pending !== subscriptionRevision) return;
      }
    }
  }
  catch (cause) {
    if (!current()) return;
    if (catalogAccessDenied(cause)) {
      if (deviceId) {
        shared.value = undefined;
        sharedDetail.value = undefined;
        closeDetail();
        writePersistentPreview(sharedPreviewKey(deviceId, kind), undefined);
      }
      else revokeCatalog();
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

async function loadSubscriptions(force = false, initial?: Promise<Catalog>, refreshArk?: string) {
  if (!showSubscriptions.value || !catalogConfirmed.value || (subscriptionLoading.value && !force) || controller.signal.aborted) return;
  const revision = ++subscriptionRevision;
  const current = () => !controller.signal.aborted && revision === subscriptionRevision;
  subscriptionsConfirmed.value = false;
  subscriptionLoading.value = true;
  subscriptionError.value = '';
  try {
    const started = Date.now();
    for (let attempt = 0; current(); attempt++) {
      const value = await (attempt === 0 && initial ? initial : readCatalog("subscriptions", force && attempt === 0, attempt === 0 ? refreshArk : undefined));
      if (!current()) return;
      if (value.view !== "subscriptions") {
        subscriptionError.value = label("无法确认订阅服务列表，请重试。", "Could not confirm the subscription list. Try again.");
        return;
      }
      subscriptionRows.value = value.services;
      subscriptionsConfirmed.value = true;
      volcengineCatalogs.value = value.volcengineCatalogs ?? catalog.value?.volcengineCatalogs ?? [];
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
    volcengineCatalogs.value = catalog.value?.volcengineCatalogs?.filter(item => item.status === "unconfigured") ?? [];
    if (catalogAccessDenied(cause)) clearSubscriptionAccess();
    subscriptionError.value = serviceError(cause);
  } finally {
    if (current()) subscriptionLoading.value = false;
  }
}

function importApi() {
  if (!canManage.value || controller.signal.aborted) return;
  importResult.value = "";
  importOpen.value = true;
}

async function imported(count: number) {
  if (!importOpen.value || props.deviceId || controller.signal.aborted) return;
  importOpen.value = false;
  importResult.value = count ? label("已导入本机，可独立使用。", "Imported for use on this computer.")
    : label("本机已有该服务，原配置已保留。", "Already on this computer. Your settings were kept.");
  cachedCatalog = undefined;
  writePersistentPreview(catalogPreviewKey, undefined);
  codexQuotaRevision.value++;
  await load(true);
  if (!controller.signal.aborted && !props.deviceId && catalogConfirmed.value) emit("saved");
}

function openAccounts(provider?: LoginProvider, accountId?: string, signIn = false) {
  if (!canManage.value || controller.signal.aborted) return;
  closeDetail();
  accountsOpen.value = { provider, accountId, signIn };
}

function openQuotaAccounts(provider?: LoginProvider, accountId?: string) {
  openAccounts(provider, accountId, provider === "codex");
}

function codexRemoved(empty: boolean) {
  if (props.deviceId || controller.signal.aborted || !catalog.value) return;
  if (empty) return accountsChanged("codex", true);
  // Keep the quota dialog and its scroll position while refreshing the model list.
  writePersistentPreview(subscriptionsPreviewKey, undefined);
  void loadSubscriptions(true);
}

function accountsChanged(provider: LoginProvider, removed: boolean) {
  if (props.deviceId || controller.signal.aborted || !catalog.value) return;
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
  if (!protocols.value.some(item => item.value === value) || speechSettings.value) return;
  const [kind, id] = value.split(":");
  if (kind === "provider") {
    draft.value = { kind, provider: id, name: draft.value.name, endpoint: "", model: "" };
    key.value = "";
    formError.value = "";
    return;
  }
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

function applySpeechModel(id: string) {
  const row = draft.value;
  if (!row || !speechModels.value.some(model => model.id === id)) return;
  const previous = speechBilling.value.find(item => item.value === row.resourceId);
  row.model = id;
  const choices = speechBilling.value;
  row.resourceId = (choices.find(item => item.id === previous?.id) ?? choices[0])?.value;
  if (row.kind !== "tts") return;
  const voice = row.voice?.trim();
  // Unknown IDs may be private voices. Only replace a known, incompatible preset.
  if (voice && !incompatibleVoice(voice)) return;
  const preferred = [original.value?.voice, provider.value?.defaults.voice];
  row.voice = preferred.find(id => id && speechVoices.value.some(item => item.id === id)) || speechVoices.value[0]?.id || "";
}

function applyRecognitionMode(mode: string) {
  if (draft.value?.kind !== "asr" || draft.value.provider !== "volcengine") return;
  const modes = speechModes.value;
  const next = modes.find(item => item.id === mode);
  if (!next) return;
  if (modes.some(item => item.endpoint === draft.value?.endpoint)) draft.value.endpoint = next.endpoint;
  draft.value.recognitionMode = mode;
}

function edit(row?: Service) {
  if (row) {
    original.value = row;
    draft.value = { ...row, models: row.models?.map(model => ({ ...model })) };
    if (speechCatalog.value) applySpeechModel(row.model);
  } else {
    original.value = undefined;
    const kind = providersFor(defaultKind.value).length ? defaultKind.value : protocols.value[0]?.value.split(":")[0];
    draft.value = { kind, provider: "", name: "", endpoint: "", model: "" };
    const id = props.kind === "search" ? "tavily" : providers.value.find(item => item.id === "compatible")?.id || providers.value.find(item => !item.credentialMode)?.id || providers.value[0]?.id;
    chooseProtocol(id && id !== "volcengine" ? kind + ":" + id : protocols.value[0]?.value);
  }
  key.value = "";
  formError.value = "";
}

function editApiModel(id: string, modelId?: string) {
  const group = serviceRows.value.find(row => row.id === id && row.catalog);
  if (group) {
    const models = group.catalog?.allModels ?? [];
    catalogModelId.value = (modelId ? models.find(model => model.serviceId === modelId) ?? models.find(model => model.id === modelId)
      : group.catalog?.workflows && models.length === 1 ? models[0] : undefined)?.serviceId ?? "";
    accountError.value = "";
    linkedDetail.value = Boolean(group.providerAccountId && modelId && pendingModel.value === modelId);
    detailId.value = group.id;
    return;
  }
  openService(id);
}

// Resolve only an exact child of this account. A cached preview can show the
// list while loading, but it cannot confirm that the selected model is still there.
watch(() => props.focusedModelService, id => { pendingModel.value = id; });
watch([pendingModel, () => props.focusedService, catalogConfirmed, subscriptionsConfirmed, rows, apiLoading, detailId, draft], () => {
  const modelId = pendingModel.value;
  if (!modelId || !props.focusedService || props.deviceId || props.library || !catalogConfirmed.value) return;
  if (!detailId.value && !draft.value) {
    const group = rows.value.find(row => row.id === props.focusedService);
    const target = group?.catalog?.allModels.find(model => model.serviceId === modelId);
    if (target && findProviderAccount(group?.providerAccountId) && (target.speechSettings || !showSubscriptions.value || subscriptionsConfirmed.value)) {
      editApiModel(props.focusedService, modelId);
    } else if (apiLoading.value) return;
  }
  pendingModel.value = undefined;
  emit("modelFocusHandled", modelId);
});

function openService(id: string) {
  if (!providerAccount.value) closeDetail();
  if (props.deviceId) {
    sharedDetail.value = shared.value?.find(row => row.id === id);
    return;
  }
  const row = catalog.value?.services.find(row => (allServices.value || row.kind === props.kind) && row.id === id);
  if (providerAccount.value && (!row || row.providerAccountId !== providerAccount.value.providerAccountId || !["asr", "tts"].includes(row.kind))) return;
  if (row && canManage.value) edit(row);
}

function discardDraft() {
  draft.value = undefined;
  original.value = undefined;
  key.value = "";
  formError.value = "";
}

function cancel() {
  if (!saving.value) discardDraft();
}

async function save() {
  if (!draft.value || !canManage.value || controller.signal.aborted) return;
  if (addingAccount.value) {
    if (!key.value.trim()) {
      formError.value = label("请输入 API Key。", "Enter an API key.");
      return;
    }
    return persist(volcengineAccountRequest(draft.value.name, key.value));
  }
  const model = draft.value.model;
  if (speechIssue.value || (speechCatalog.value && draft.value.kind === "tts" && !draft.value.voice?.trim())) {
    formError.value = speechIssue.value || label("请填写音色 ID。", "Enter a voice ID.");
    return;
  }
  if (isAutoDl.value && !provider.value?.workflows?.some(workflow => workflow.id === model)) {
    formError.value = label("请选择列表中的工作流。", "Select a workflow from the list.");
    return;
  }
  const { id, kind, provider: providerId, name, endpoint, voice, resourceId, recognitionMode } = draft.value;
  const value = { id, kind, provider: providerId, name, model, models: draft.value.models, endpoint, voice, resourceId, recognitionMode, ...(!speechSettings.value && key.value ? { apiKey: key.value } : {}) };
  if (isAutoDl.value && kind === 'tts') delete value.voice;
  return persist(value);
}

async function persist(value: { id?: string; kind: string; provider: string }) {
  if (!canManage.value || controller.signal.aborted) return;
  const accountEdit = value.kind === "provider" && Boolean(value.id);
  const editor = draft.value;
  const accountDetail = detailId.value;
  if (accountEdit) {
    if (editor || !accountDetail || providerAccount.value?.providerAccountId !== value.id) return;
  } else if (!editor) return;
  const revision = loadRevision;
  const currentEditor = () => !controller.signal.aborted && !props.deviceId &&
    (accountEdit ? detailId.value === accountDetail : draft.value === editor);
  saving.value = true;
  const warning = accountEdit ? accountError : formError;
  warning.value = "";
  if (value.provider === "volcengine") key.value = "";
  let sent = false;
  try {
    const response = await fetch("/meta", { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]), cache: "no-store" });
    if (!response.ok) throw Object.assign(Error(response.status === 401 || response.status === 403 ?
      "MODEL_SERVICE_ACCESS_DENIED" : "HTTP_" + response.status), { status: response.status });
    const identity = await response.json();
    if (!currentEditor()) return;
    if (!catalogConfirmed.value || revision !== loadRevision || (accountEdit && providerAccount.value?.providerAccountId !== value.id)) {
      warning.value = label("服务列表已刷新，请核对后再保存。", "The catalog refreshed. Check the service before saving.");
      return;
    }
    if (!identity?.applicationGenerationId || !identity.managerInstanceId) throw Error("MODEL_SERVICE_MANAGER_CHANGED");
    sent = true;
    const saved = await request<Service>("/api/model-services/api-models", { method: "POST", signal: controller.signal, headers: {
      "content-type": "application/json",
      "x-rabiroute-expected-application-generation-id": identity.applicationGenerationId,
      "x-rabiroute-expected-manager-instance-id": identity.managerInstanceId,
    }, body: JSON.stringify(value) });
    if (!currentEditor()) return;
    cachedCatalog = undefined;
    writePersistentPreview(catalogPreviewKey, undefined);
    const confirmed = saved?.id && (!value.id || value.id === saved.id) && (await load(true, false, saved))?.updated;
    if (!currentEditor()) return;
    discardDraft();
    if (accountEdit || !confirmed) closeDetail();
    if (confirmed && catalogConfirmed.value) emit("saved");
    else {
      catalogConfirmed.value = false;
      saveNotice.value = label("服务已提交，暂未确认最新配置。请刷新列表后核对，避免重复添加。",
        "The service was submitted, but its settings could not be confirmed. Refresh the list before adding it again.");
    }
  } catch (cause) {
    if (!currentEditor()) return;
    const status = (cause as { status?: number })?.status;
    const redact = value.provider === "volcengine" && !(cause instanceof Error && /^(MODEL_SERVICE|SPEECH)_[A-Z0-9_]+$/.test(cause.message));
    if (catalogAccessDenied(cause)) {
      // A denial during the write must also invalidate a concurrent catalog read.
      loadRevision++;
      loading.value = false;
      revokeCatalog();
      error.value = serviceError(redact ? Error("MODEL_SERVICE_ACCESS_DENIED") : cause);
      return;
    }
    const message = redact
      ? label("无法确认保存结果。请刷新并核对火山引擎账号。", "Could not confirm the save. Refresh and check this Volcengine account.")
      : serviceError(cause);
    if (!sent || !status || status === 408 || status === 409 || status >= 500) {
      catalogConfirmed.value = false;
      if (accountEdit) closeDetail();
      error.value = warning.value = sent && !redact
        ? label("保存结果未确认，请刷新并核对服务列表。", "Save not confirmed. Refresh and check the service list.")
        : message;
    } else warning.value = message;
  }
  finally { saving.value = false; }
}

watch(() => [props.kind, props.deviceId] as const, ([kind, deviceId], [previousKind, previousDeviceId]) => {
  discardDraft();
  importOpen.value = false;
  importResult.value = "";
  closeDetail();
  saveNotice.value = "";
  sharedDetail.value = undefined;
  accountsOpen.value = undefined;
  desktop.value = undefined;
  workBuddyIssue.value = undefined;
  if (deviceId !== previousDeviceId || (deviceId && kind !== previousKind)) {
    subscriptionRevision += 1;
    subscriptionLoading.value = false;
    subscriptionsConfirmed.value = false;
    subscriptionError.value = "";
    volcengineCatalogs.value = [];
    catalog.value = deviceId ? undefined : cachedCatalog ?? readPersistentPreview<Catalog>(catalogPreviewKey);
    catalogConfirmed.value = false;
    subscriptionRows.value = deviceId ? [] : readPersistentPreview<Service[]>(subscriptionsPreviewKey) ?? [];
    shared.value = undefined;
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
  discardDraft();
});
</script>

<template>
  <div class="model-library-content">
    <slot name="navigation" />
    <ModelServiceImport v-if="importOpen" :kind="kind" @close="importOpen = false" @imported="imported" />
    <v-alert v-if="importResult" type="success" variant="tonal" density="compact" closable @click:close="importResult = ''">{{ importResult }}</v-alert>
    <div v-if="$slots.toolbar || $slots['add-model']" class="model-library-toolbar">
      <slot name="toolbar" v-bind="{ canManage, canAddApi, addApi, importApi, openAccounts }" />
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
      <v-btn variant="tonal" size="small" :disabled="!canManage" @click="openAccounts('workbuddy')">{{ label("连接账号", "Connect account") }}</v-btn>
      <v-btn variant="text" size="small" :loading="subscriptionsLoading" @click="loadSubscriptions(true)">{{ label("重新扫描", "Rescan") }}</v-btn>
    </v-alert>
    <v-alert v-if="saveNotice" type="warning" variant="tonal" density="compact">
      {{ saveNotice }} <v-btn variant="text" size="small" :loading="loading" @click="load(true)">{{ label('刷新列表', 'Refresh list') }}</v-btn>
    </v-alert>
    <v-alert v-else-if="apiFailed" type="error" variant="tonal" density="compact">
      {{ error || subscriptionError }} <v-btn variant="text" size="small" @click="error ? load(true) : loadSubscriptions()">{{ label('重试', 'Retry') }}</v-btn>
    </v-alert>
    <template v-if="allServices && !deviceId">
      <LocalCliCatalog ref="localCli" />
      <AntigravityCliCatalog ref="antigravity" />
    </template>
    <slot :api-rows="rows" :services="services" :cli-loading="cliLoading" :edit-cli-model="editCliModel"
      :api-loading="apiLoading" :subscriptions-loading="subscriptionsLoading" :api-failed="apiFailed" :edit-api-model="editApiModel"
      :open-accounts="openQuotaAccounts" :codex-removed="codexRemoved" :can-add-api="canAddApi" :add-api="addApi" :codex-quota-revision="codexQuotaRevision" />
    <SubscriptionAccounts v-if="accountsOpen" :initial="accountsOpen.provider" :account-id="accountsOpen.accountId"
      :sign-in="accountsOpen.signIn" @close="accountsOpen = undefined" @changed="accountsChanged" />
    <v-dialog :model-value="Boolean(catalogDetail)" max-width="600" scrollable :persistent="saving" :close-on-back="saving || !linkedDetail"
      :aria-label="catalogDetail?.name" @update:model-value="open => { if (!open) closeDetail() }">
      <VolcengineAccount v-if="catalogDetail && providerAccount" :key="providerAccount.id" :group="catalogDetail" :account="providerAccount"
        :selected-id="catalogModelId" :status="arkStatus" :saving="saving" :loading="apiLoading" :error="accountError"
        :commit="persist" @close="closeDetail" @settings="openService"
        @refresh="showSubscriptions ? loadSubscriptions(true, undefined, providerAccount?.providerAccountId) : load(true)" />
      <v-card v-else-if="catalogDetail?.catalog" :title="catalogDetail.name" :subtitle="catalogDetail.catalog.count">
        <v-card-text>
          <p v-if="catalogDetail.catalog.workflows" class="text-body-2 mb-3">{{ videoWorkflowApiUsage(isEnglish) }}</p>
          <v-list density="compact">
            <template v-for="model in catalogDetail.catalog.allModels" :key="model.serviceId">
              <v-list-item :title="model.label"
                :subtitle="catalogDetail.catalog.workflows ? model.abilities.slice(1).map(ability => ability.label).join(label('、', ', ')) || model.id
                : [categoryLabel(model.kind), model.id, model.catalogReference ? (catalogDetail.providerAccountId || model.catalogProvider === 'compatible' ? label('仅供查看', 'Reference only') : label('官方目录 · 权限待确认', 'Official catalog · access unverified')) : ''].filter(Boolean).join(' · ')"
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
            <ModelUsage v-if="!deviceId && !selectedCatalogModel?.catalogReference" :key="'usage:' + catalogModelId" :kind="selectedCatalogModel?.kind || defaultKind" :model-id="catalogModelId" />
          </template>
        </v-card-text>
        <v-card-actions>
          <v-btn v-if="(catalogDetail.quotaSource === 'codex-subscription' || catalogDetail.quotaSource === 'workbuddy-http') && !deviceId" variant="text"
            prepend-icon="mdi-account-cog-outline" :disabled="!canManage" @click="openAccounts(catalogDetail.quotaSource === 'workbuddy-http' ? 'workbuddy' : 'codex')">{{ label('管理账号', 'Manage accounts') }}</v-btn>
          <v-btn v-if="catalogDetail.connectionId && !catalogDetail.providerAccountId && !deviceId" variant="text" @click="openService(catalogDetail.connectionId)">
            {{ label('编辑连接', 'Edit connection') }}
          </v-btn>
          <v-spacer /><v-btn variant="text" @click="closeDetail">{{ label('关闭', 'Close') }}</v-btn>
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
      <v-card v-if="draft" :title="speechSettings ? categoryLabel(draft.kind) : original?.name || (draft.kind === 'search' ? label('添加搜索服务', 'Add search service') : label('添加 API 模型', 'Add API model'))">
        <form @submit.prevent="save">
          <v-card-text v-if="!catalogConfirmed" class="pb-0">
            <v-alert type="warning" variant="tonal" density="compact">
              {{ formError || error || label("正在核对服务列表，暂时只读。", "Checking the service list. Read-only for now.") }}
              <v-btn type="button" variant="text" size="small" :loading="loading" :disabled="saving" @click="load(true)">{{ label("刷新列表", "Refresh list") }}</v-btn>
            </v-alert>
          </v-card-text>
          <v-card-text class="api-form" :inert="!catalogConfirmed || undefined" :class="{ 'speech-form': speechCatalog }">
            <ModelUsage v-if="original?.id && !speechSettings" :kind="original.kind" :model-id="original.id" />
            <p v-if="generic" class="api-note">{{ label('此类别的 API 需要支持相应协议的功能才能调用。', 'Calling this API requires a feature that supports its protocol.') }}</p>
            <v-autocomplete v-if="!speechSettings" :model-value="draft.kind + ':' + draft.provider" :items="protocols" :label="label('接口协议', 'API protocol')" :disabled="saving" @update:model-value="chooseProtocol" />
            <v-text-field v-if="!speechSettings" v-model="draft.name" :required="!addingAccount"
              :label="addingAccount ? label('账号名称（可选）', 'Account name (optional)') : label('服务名称', 'Service name')"
              :placeholder="addingAccount ? label(volcengineName, 'Volcengine') : undefined" :persistent-placeholder="addingAccount" maxlength="128" :disabled="saving" />
            <template v-if="addingAccount">
              <v-text-field v-model="key" type="password" autocomplete="new-password" required maxlength="8192" label="API Key" :disabled="saving" />
              <p class="api-note">{{ label("保存后自动读取方舟模型目录。语音参数可在账号详情中调整。", "After saving, the Ark catalog loads automatically. Adjust speech settings in account details.") }}</p>
            </template>
            <template v-else>
              <v-text-field v-if="!speechSettings && (draft.endpoint || draft.kind !== 'search')" v-model="draft.endpoint" :readonly="isAutoDl || draft.kind === 'search' || Boolean(provider?.credentialMode)" :label="label('完整接口地址', 'Full API endpoint')" :disabled="saving" />
              <v-autocomplete v-if="isAutoDl" v-model="draft.model" :items="provider?.workflows || []" item-title="name" item-value="id" :label="label('选择工作流', 'Select workflow')" :disabled="saving" />
              <template v-else-if="speechCatalog">
                <v-autocomplete :model-value="draft.model" :items="speechModelOptions" :filter-keys="['title', 'value']"
                  variant="outlined" density="comfortable" hide-details="auto" aria-required="true"
                  :label="label('语音型号', 'Speech model')" :disabled="saving" @update:model-value="applySpeechModel" />
                <v-autocomplete v-if="draft.kind === 'asr'" :model-value="draft.recognitionMode" :items="speechModes" item-value="id"
                  variant="outlined" density="comfortable" hide-details="auto"
                  :label="label('识别模式', 'Recognition mode')" :disabled="saving" @update:model-value="applyRecognitionMode" />
                <v-select v-model="draft.resourceId" :items="speechBilling" :label="label('计费方式', 'Billing method')" aria-required="true"
                  :readonly="speechBilling.length === 1" :menu-icon="speechBilling.length === 1 ? '' : 'mdi-menu-down'"
                  :disabled="saving" :hint="label('资源 ID · ', 'Resource ID · ') + (draft.resourceId || '—')" persistent-hint />
                <template v-if="draft.kind === 'tts'">
                  <v-autocomplete v-if="speechVoices.length" :model-value="selectedVoice" :items="speechVoiceOptions" :filter-keys="['title', 'value']"
                    variant="outlined" density="comfortable" hide-details="auto"
                    :label="label('音色', 'Voice')" :disabled="saving" :hint="selectedVoice" persistent-hint @update:model-value="draft.voice = $event || ''" />
                  <v-text-field v-if="!selectedVoice" v-model="draft.voice" required :label="label('音色 ID', 'Voice ID')" :disabled="saving"
                    :hint="speechVoices.length ? undefined : label('填写已完成复刻的专属音色 ID。', 'Enter the ID of a voice you have cloned.')" persistent-hint />
                </template>
                <v-alert v-if="speechIssue" type="warning" variant="tonal" density="compact">{{ speechIssue }}</v-alert>
              </template>
              <v-text-field v-else-if="draft.kind !== 'search'" v-model="draft.model" required maxlength="256" :readonly="isAutoDl" :label="draft.kind === 'llm' && draft.provider === 'compatible' ? label('默认文本模型 ID', 'Default text model ID') : label('模型 ID', 'Model ID')" :disabled="saving" />
              <v-text-field v-if="draft.kind === 'tts' && !isAutoDl && !speechCatalog" v-model="draft.voice" required :label="label('音色 ID', 'Voice ID')" :disabled="saving" />
              <v-text-field v-if="usesKey && !speechSettings" v-model="key" type="password" autocomplete="new-password" :required="isAutoDl && !hasKey" :label="isAutoDl ? 'AutoDL Token' : 'API Key'" :disabled="saving"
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
            </template>
            <v-alert v-if="catalogConfirmed && formError" type="error" variant="tonal" density="compact">{{ formError }}</v-alert>
          </v-card-text>
          <v-card-actions>
            <v-spacer />
            <v-btn :disabled="saving" @click="cancel">{{ label('取消', 'Cancel') }}</v-btn>
            <v-btn type="submit" variant="tonal" color="primary" :loading="saving"
              :disabled="!catalogConfirmed || Boolean(speechIssue) || Boolean(speechCatalog && draft.kind === 'tts' && !draft.voice?.trim())">{{ label('保存', 'Save') }}</v-btn>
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
.api-form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; }
.speech-form { gap: 12px; }
.speech-form :deep(.v-messages__message) { overflow-wrap: anywhere; line-height: 1.3; }
.workflow-details { padding: 12px; border: 1px solid var(--rr-border); border-radius: 8px; }
.workflow-details code { overflow-wrap: anywhere; color: var(--rr-muted); }
.workflow-details dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 6px 12px; margin: 8px 0; }
.workflow-details dt { font-weight: 600; }
.workflow-details dd { margin: 0; overflow-wrap: anywhere; }
</style>

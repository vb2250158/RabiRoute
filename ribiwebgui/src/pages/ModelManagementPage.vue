<script setup lang="ts">
import { userFacingError } from "../userFacingError";
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type {
  SpeechManagedModel,
  SpeechManagedModelCapability,
  SpeechModelManagementJob,
  SpeechModelManagementSnapshot,
  SpeechModelDirectorySettings
} from "@shared/speechModelManagement";
import { managerEventSource } from "../managerApi";
import { pageRefreshEvent } from "../pageRefreshEvent";
import { previewAccessDenied, readPersistentPreview, writePersistentPreview } from "../readPreviewCache";
import { useI18n } from "../i18n/index";
import ModelLibraryTable from "../components/ModelLibraryTable.vue";
import ModelApiManagement from "../components/ModelApiManagement.vue";
import ApiModelServices from "../components/ApiModelServices.vue";
import AddModelDialog from "../components/AddModelDialog.vue";
import LocalCliCatalog from "../components/LocalCliCatalog.vue";
import AntigravityCliCatalog from "../components/AntigravityCliCatalog.vue";
import { antigravityCliProviderId } from "../antigravityCliModelService";
import { readPeerModelCatalogScope, scopedPeerModelCatalog } from "../peerModelCatalog";
import PeerServerSelect from "../components/PeerServerSelect.vue";
import { createSpeechControlClient, speechControlClient } from "../../../src/plugins/io.rabiroute.manager.speech/web/speech/speechControlClient";
import { speechLibraryAbilities, type ModelLibraryRow } from "../components/modelLibraryPresentation";
import { modelLibraryTabs } from "../components/modelLibraryCategories";
import { speechModelManagementClient, SpeechModelManagementRequestError } from "../../../src/plugins/io.rabiroute.manager.speech/web/speech/speechModelManagementClient";

const WorkbenchModels = defineAsyncComponent(() => import("../../../src/plugins/io.rabiroute.manager.video/web/pages/WorkbenchModelService.vue"));
const SpeechDiagnostics = defineAsyncComponent(() => import("../../../src/plugins/io.rabiroute.manager.speech/web/pages/SpeechServicePage.vue"));
const ModelCallHistory = defineAsyncComponent(() => import("../../../src/plugins/io.rabiroute.manager.core/web/components/ModelCallHistory.vue"));

const { isEnglish, t } = useI18n();
const route = useRoute();
const router = useRouter();
const settings = computed(() => route.query.settings === "1");
const apiManagement = computed(() => !settings.value && route.query.view === "api");
const callsOpen = computed(() => !settings.value && !apiManagement.value && (route.query.view === "calls" || route.query.tab === "calls"));
const servicesOpen = computed(() => !settings.value && !apiManagement.value && !callsOpen.value &&
  (route.query.view === "services" || (!route.query.view && !route.query.tab)));
const serviceLabel = computed(() => isEnglish.value ? "Model services" : "模型服务");
const focusedService = computed(() => servicesOpen.value && typeof route.query.service === "string" ? route.query.service : "");
const focusedModelService = computed(() => !deviceId.value && focusedService.value.startsWith("api-family:volcengine:")
  && typeof route.query.modelService === "string" ? route.query.modelService : "");
const apiManagementLabel = computed(() => isEnglish.value ? "API management" : "API 管理");
function selectView(view: unknown) {
  if (view !== "services" && view !== "api" && view !== "library" && view !== "calls" && view !== "settings") return;
  const location = { query: { ...route.query,
    view: view === "settings" ? undefined : view,
    service: undefined,
    modelService: undefined,
    settings: view === "settings" ? "1" : undefined,
    section: undefined,
    tab: route.query.tab === "calls" ? undefined : route.query.tab ?? (servicesOpen.value ? capability.value : undefined)
  } };
  if (view === "settings") void router.push(location);
  else void router.replace(location);
}
const speechDiagnosticsOpen = computed(() => route.query.section === "speech-diagnostics");
function setSpeechDiagnostics(open: boolean) {
  void router.replace({ query: { ...route.query, section: open ? "speech-diagnostics" : undefined } });
}
type CapabilityFilter = (typeof modelLibraryTabs)[number]["value"];
const capability = computed<CapabilityFilter>(() => {
  const tab = route.query.tab;
  if (tab === "workbench") return "video";
  if (servicesOpen.value && !tab) return "llm";
  return modelLibraryTabs.find(item => item.value === tab)?.value ?? "tts";
});
watch(() => route.query.tab, tab => {
  if (tab === "search") void router.replace({ query: { ...route.query, tab: undefined, view: route.query.view ?? "api" } });
}, { immediate: true });
const mediaKind = computed(() => capability.value === "image" || capability.value === "video" ? capability.value : undefined);
const isSpeechCategory = computed(() => ["asr", "tts", "speaker"].includes(capability.value));
function selectCapability(tab: CapabilityFilter) {
  void router.replace({ query: { ...route.query, tab, service: undefined, modelService: undefined, section: undefined } });
}
function serviceSaved() {
  search.value = "";
  if (focusedService.value) selectView("services");
}
function viewService(id: string, modelId?: string) {
  const modelService = !deviceId.value && id.startsWith("api-family:volcengine:") ? modelId : undefined;
  void router.push({ query: { ...route.query, view: "services", tab: capability.value, service: id, modelService, section: undefined } });
}
function modelFocusHandled(id: string) {
  if (id === focusedModelService.value) void router.replace({ query: { ...route.query, modelService: undefined } });
}
const snapshot = ref<SpeechModelManagementSnapshot>();
const speechPreviewKey = ["speech-model-library", "installed"];
const speechPreview = ref(readPersistentPreview<SpeechManagedModel[]>(speechPreviewKey));
const loading = ref(false);
const actionError = ref("");
const search = ref("");
const searchHint = computed(() => servicesOpen.value
  ? (isEnglish.value ? "Search services, models or capabilities" : "搜索服务、模型或能力")
  : copy.value.search);
const addOpen = ref(false);
const startingModel = ref(false);
const directorySettings = ref<SpeechModelDirectorySettings>();
const directoryDraft = ref("");
const directoryLoading = ref(false);
const directorySaving = ref(false);
const directoryLocalOnly = ref(false);
const directoryError = ref("");
const directorySaved = ref(false);
let snapshotRead: AbortController | undefined;
let queuedSnapshot: { promise: Promise<void>; resolve(): void; reject(error: unknown): void } | undefined;
let snapshotRevision = 0;

const copy = computed(() => isEnglish.value ? {
  refresh: "Refresh",
  runtimeTitle: "Speech environment",
  runtimeCopy: "Installs the private Python dependencies and Windows speech host. It does not download any model weights.",
  environment: "Dependencies",
  host: "Windows host",
  installed: "Installed",
  missing: "Not installed",
  unsupported: "Windows only",
  installRuntime: "Install speech environment",
  reinstallRuntime: "Reinstall speech environment",
  installingRuntime: "Installing environment",
  modelLibrary: "Model library",
  model: "Model",
  capability: "Model capabilities",
  size: "Size",
  runtime: "Runtime",
  action: "Action",
  close: "Close",
  search: "Search name, family, or alias",
  tts: "Text to speech",
  asr: "Speech recognition",
  speaker: "Speaker recognition",
  sizeUnknown: "Size not measured",
  coreRuntime: "Uses the core environment",
  isolatedRuntime: "Requires an isolated environment",
  downloading: "Downloading",
  download: "Download model",
  downloads: "Download local models",
  noDownloads: "No models left to download in this category.",
  empty: "No models match the current filters.",
  source: "Official source",
  boundaryTitle: "Downloaded does not mean ready to run",
  boundaryCopy: "The page verifies that model files were downloaded. Qwen3, CosyVoice, GPT-SoVITS, IndexTTS, SenseVoice, and FireRed still need their own isolated runtime before RabiSpeech can load them. Licensed ONNX-VITS packages must be imported manually and are not offered as a public download.",
  currentTask: "Current task",
  lastTask: "Last task",
  jobRunning: "Running",
  jobCompleted: "Completed",
  jobFailed: "Failed"
} : {
  refresh: "刷新",
  runtimeTitle: "语音运行环境",
  runtimeCopy: "安装私有 Python 依赖和 Windows 语音宿主，不会顺带下载任何模型权重。",
  environment: "运行依赖",
  host: "Windows 宿主",
  installed: "已安装",
  missing: "未安装",
  unsupported: "仅支持 Windows",
  installRuntime: "安装语音运行环境",
  reinstallRuntime: "重新安装语音运行环境",
  installingRuntime: "正在安装运行环境",
  modelLibrary: "模型库",
  model: "模型",
  capability: "模型能力",
  size: "大小",
  runtime: "运行环境",
  action: "操作",
  close: "关闭",
  search: "搜索名称、系列或别名",
  tts: "语音合成",
  asr: "语音识别",
  speaker: "说话人识别",
  sizeUnknown: "尚未测量大小",
  coreRuntime: "使用核心环境",
  isolatedRuntime: "需独立环境",
  downloading: "正在下载",
  download: "下载模型",
  downloads: "下载本地模型",
  noDownloads: "此分类没有可下载的新模型。",
  empty: "没有符合当前筛选条件的模型。",
  source: "官方来源",
  boundaryTitle: "权重下载完成，不等于模型已经可以运行",
  boundaryCopy: "此页面只确认模型文件已经下载。Qwen3、CosyVoice、GPT-SoVITS、IndexTTS、SenseVoice 和 FireRed 仍需各自的隔离运行环境，RabiSpeech 才能加载。需要授权的 ONNX-VITS 模型包只能手动导入，不提供公开下载。",
  currentTask: "当前任务",
  lastTask: "最近任务",
  jobRunning: "执行中",
  jobCompleted: "已完成",
  jobFailed: "失败"
});

const capabilityItems = computed(() => modelLibraryTabs.map(item => ({ ...item, label: isEnglish.value ? item.en : item.zh })));
const settingsLabel = computed(() => isEnglish.value ? "Model service settings" : "模型服务设置");

const models = computed(() => (snapshot.value?.models ?? speechPreview.value ?? []).filter(model => model.capability === capability.value));
const deviceId = computed(() => typeof route.query.deviceId === "string" ? route.query.deviceId : "");
const callDeviceId = computed(() => typeof route.query.callDeviceId === "string" ? route.query.callDeviceId : "*");
watch([deviceId, capability, callsOpen, settings, apiManagement, servicesOpen], () => { addOpen.value = false; search.value = ""; });
watch(search, value => {
  if (value && focusedService.value) void router.replace({ query: { ...route.query, service: undefined, modelService: undefined } });
});
// The workbench still links directly to the local CLI inspector.
const cliInspector = computed(() => route.query.section === "local-cli" && !deviceId.value);
function closeCliInspector() {
  void router.replace({ query: { ...route.query, section: undefined } });
}
type SpeechCatalogEntry = Pick<Awaited<ReturnType<typeof speechControlClient.models>>["models"][number], "id" | "name" | "installed" | "capability">;
const remoteSpeech = ref<SpeechCatalogEntry[]>([]);
const remoteCatalogErrors = ref<string[]>([]);
const remoteCatalogLoading = ref(false);
const remoteRefresh = ref(0);
const remoteAuthorityRevision = ref(0);
let activeRemoteScope: string | undefined;
const remoteKind = computed(() => {
  if (!deviceId.value || settings.value || apiManagement.value || callsOpen.value || servicesOpen.value) return "";
  return isSpeechCategory.value ? "speech" : "";
});
function selectModelDevice(value: string) {
  void router.replace({ query: { ...route.query, deviceId: value || undefined, service: undefined, modelService: undefined } });
}
function selectCallDevice(value: string) {
  void router.replace({ query: { ...route.query, callDeviceId: value === "*" ? undefined : value } });
}
watch([deviceId, remoteKind, remoteRefresh, remoteAuthorityRevision], async ([device, kind, , revision], previous, onCleanup) => {
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  function clearRows() {
    remoteSpeech.value = [];
  }
  if (!previous || previous[0] !== device || previous[1] !== kind || previous[3] !== revision) {
    activeRemoteScope = undefined;
    clearRows();
  }
  remoteCatalogErrors.value = [];
  remoteCatalogLoading.value = false;
  if (!kind) return;
  remoteCatalogLoading.value = true;
  const signal = controller.signal;
  const key = (scope: string, source: string) => ["peer-model-library-v2", scope, source];
  function clearScope(scope: string) {
    for (const source of ["cli", "antigravity", "speech"]) writePersistentPreview(key(scope, source), undefined);
  }
  try {
    let scope: string | undefined;
    let transientScopeFailure = false;
    try {
      scope = await readPeerModelCatalogScope(device, signal);
    } catch (error) {
      if (signal.aborted) return;
      const status = (error as { status?: number } | null)?.status;
      if (previewAccessDenied(status) || status === 409) {
        if (activeRemoteScope) clearScope(activeRemoteScope);
        activeRemoteScope = undefined;
        clearRows();
        remoteCatalogErrors.value.push(userFacingError(error));
        return;
      }
      transientScopeFailure = true;
    }
    if (signal.aborted) return;
    if (!transientScopeFailure && activeRemoteScope !== scope) {
      clearRows();
      activeRemoteScope = scope;
      if (scope && kind === "speech") remoteSpeech.value = readPersistentPreview<SpeechCatalogEntry[]>(key(scope, "speech")) ?? [];
    }
    async function loadCatalog<T>(
      source: "speech",
      read: (fetchImpl?: typeof fetch) => Promise<T>,
      apply: (value?: T) => void,
      preview: (value: T) => unknown
    ) {
      try {
        let verified = Boolean(scope);
        let value: T;
        try {
          value = await read(scope ? scopedPeerModelCatalog(device, source, scope, signal) : undefined);
        } catch (error) {
          // Remote Speech contracts that predate the Manager model endpoint keep the original transport.
          const status = (error as { status?: number } | null)?.status;
          if (!scope || (status !== 409 && (source !== "speech" || status !== 404)) || signal.aborted) throw error;
          if (status === 409 && activeRemoteScope === scope) {
            clearScope(scope);
            activeRemoteScope = undefined;
            clearRows();
          }
          writePersistentPreview(key(scope, source), undefined);
          apply(undefined);
          verified = false;
          value = await read();
        }
        if (signal.aborted || (verified && activeRemoteScope !== scope)) return;
        apply(value);
        if (scope && verified) writePersistentPreview(key(scope, source), value === undefined ? undefined : preview(value));
      } catch (error) {
        if (signal.aborted) return;
        const status = (error as { status?: number } | null)?.status;
        if (status === 409 && scope && activeRemoteScope === scope) {
          clearScope(scope);
          activeRemoteScope = undefined;
          clearRows();
        } else if (previewAccessDenied(status)) {
          apply(undefined);
          if (activeRemoteScope) writePersistentPreview(key(activeRemoteScope, source), undefined);
        }
        remoteCatalogErrors.value.push(userFacingError(error));
      }
    }
    await loadCatalog("speech", fetchImpl => fetchImpl
      ? createSpeechControlClient(fetchImpl).models({ signal })
      : speechControlClient.models({ computeDeviceId: device, signal }),
      value => { remoteSpeech.value = value?.models ?? []; },
      value => value.models.filter(model => model.installed).map(({ id, name, installed, capability }) => ({ id, name, installed, capability })));
  } finally {
    if (!signal.aborted) remoteCatalogLoading.value = false;
  }
}, { immediate: true });
function refreshRemoteCatalog(): void {
  if (remoteKind.value) remoteRefresh.value++;
}
watch(() => Boolean(deviceId.value && !settings.value && !apiManagement.value && !callsOpen.value), (active, _previous, cleanup) => {
  if (!active) return;
  const events = managerEventSource("/api/events");
  let connected = false;
  const reset = () => { remoteAuthorityRevision.value++; };
  events.addEventListener("rabilink_account_changed", reset);
  events.addEventListener("ready", () => {
    if (connected) reset();
    connected = true;
  });
  cleanup(() => events.close());
}, { immediate: true });
onMounted(() => window.addEventListener(pageRefreshEvent, refreshRemoteCatalog));
onBeforeUnmount(() => window.removeEventListener(pageRefreshEvent, refreshRemoteCatalog));
const localSpeechRows = computed(() => models.value.map(model => {
  const abilities = speechLibraryAbilities(model, capabilityLabel(model.capability), capabilityIcon(model.capability), isEnglish.value);
  return { model, id: model.alias, name: model.name, family: model.family, size: sizeLabel(model), runtime: runtimeLabel(model),
    runtimeIcon: model.runtime === "core" ? "mdi-layers-outline" : "mdi-call-split", sourceUrl: model.sourceUrl, abilities, error: model.lastError };
}));
const speechDownloads = computed(() => localSpeechRows.value.filter(({ model }) => !model.downloaded));
const speechRows = computed<ModelLibraryRow[]>(() => {
  const query = (search.value ?? "").trim().toLocaleLowerCase();
  if (deviceId.value) return remoteSpeech.value.filter(model => model.installed && model.capability === capability.value &&
    [model.name, model.id].some(text => text.toLocaleLowerCase().includes(query)))
    .map(model => ({ id: model.id, name: model.name,
      size: "—", runtime: isEnglish.value ? "Connected device" : "已连接设备", runtimeIcon: "mdi-laptop", abilities: [] }));
  return localSpeechRows.value.filter(({ model, abilities }) => model.downloaded &&
    [model.name, model.family, model.alias, model.purposeZh, model.purposeEn, ...abilities.map(item => item.label)]
      .some(value => value.toLocaleLowerCase().includes(query)));
});
const downloadLabels = computed(() => ({ ...copy.value, modelLibrary: copy.value.downloads, empty: copy.value.noDownloads }));
const activeJob = computed(() => snapshot.value?.activeJob);
const displayedJob = computed(() => activeJob.value ?? snapshot.value?.lastJob);
const runtimeBusy = computed(() => activeJob.value?.kind === "runtime");

const directoryCopy = computed(() => isEnglish.value ? {
  title: "Model directory", label: "Model root (blank uses environment or default)",
  effective: "Effective directory", default: "Platform default", save: "Save directory",
  note: "Saving changes future downloads and file detection only; existing models are not moved. Blank removes the override: environment configuration takes precedence over the platform default.",
  localOnly: "Model directory settings are available on this computer only.", saved: "Directory saved.",
  configured: "Configured", environment: "Environment", fallback: "Default"
} : {
  title: "模型目录", label: "模型总目录（留空使用环境配置或默认值）",
  effective: "当前生效目录", default: "平台默认目录", save: "保存目录",
  note: "保存只改变后续下载和文件检测的位置，不会搬动已有模型。留空移除覆盖值：优先使用环境配置，否则使用平台默认目录。",
  localOnly: "模型目录仅可在本机设置。", saved: "目录已保存。",
  configured: "自定义", environment: "环境配置", fallback: "默认"
});
const directorySource = computed(() => directorySettings.value?.source === "configured" ? directoryCopy.value.configured
  : directorySettings.value?.source === "environment" ? directoryCopy.value.environment : directoryCopy.value.fallback);

async function loadDirectorySettings(): Promise<void> {
  if (directoryLoading.value || directorySaving.value) return;
  directoryLoading.value = true;
  directoryError.value = "";
  try {
    directorySettings.value = await speechModelManagementClient.directorySettings();
    directoryDraft.value = directorySettings.value.configuredModelRoot ?? "";
    directoryLocalOnly.value = false;
  } catch (error) {
    directorySettings.value = undefined;
    directoryLocalOnly.value = error instanceof SpeechModelManagementRequestError && error.status === 403;
    if (!directoryLocalOnly.value) directoryError.value = userFacingError(error);
  } finally {
    directoryLoading.value = false;
  }
}

async function saveDirectorySettings(): Promise<void> {
  if (!directorySettings.value || directorySaving.value || activeJob.value) return;
  directorySaving.value = true;
  directorySaved.value = false;
  directoryError.value = "";
  try {
    directorySettings.value = await speechModelManagementClient.updateDirectorySettings({
      modelRoot: (directoryDraft.value ?? "").trim() || null,
      expectedRevision: directorySettings.value.revision
    });
    directoryDraft.value = directorySettings.value.configuredModelRoot ?? "";
    directorySaved.value = true;
    await loadSnapshot();
  } catch (error) {
    if (error instanceof SpeechModelManagementRequestError && error.status === 403) {
      directoryLocalOnly.value = true;
      directorySettings.value = undefined;
      directoryDraft.value = "";
    } else {
      directoryError.value = userFacingError(error);
    }
  } finally {
    directorySaving.value = false;
  }
}

function capabilityLabel(value: SpeechManagedModelCapability): string {
  return value === "tts" ? copy.value.tts : value === "asr" ? copy.value.asr : copy.value.speaker;
}

function capabilityIcon(value: SpeechManagedModelCapability): string {
  return value === "tts" ? "mdi-account-voice" : value === "asr" ? "mdi-waveform" : "mdi-account-search-outline";
}

function jobPresentation(job: SpeechModelManagementJob): { label: string; color: string; icon: string } {
  if (job.state === "running") return { label: copy.value.jobRunning, color: "primary", icon: "mdi-progress-clock" };
  if (job.state === "completed") return { label: copy.value.jobCompleted, color: "success", icon: "mdi-check-circle-outline" };
  return { label: copy.value.jobFailed, color: "error", icon: "mdi-alert-circle-outline" };
}

function jobMessage(job: SpeechModelManagementJob): string {
  if (job.state === "running") {
    if (job.kind === "runtime") return isEnglish.value ? "Installing the RabiSpeech environment." : "正在安装 RabiSpeech 语音运行环境。";
    return isEnglish.value ? `Downloading ${job.modelAlias}.` : `正在下载 ${job.modelAlias}。`;
  }
  if (job.state === "completed") {
    if (job.kind === "runtime") return isEnglish.value ? "The speech environment installation completed." : "语音运行环境安装完成。";
    return isEnglish.value ? `${job.modelAlias} download completed.` : `${job.modelAlias} 下载完成。`;
  }
  return isEnglish.value ? "The installation or download did not complete." : "安装或下载没有完成。";
}

function sizeLabel(model: SpeechManagedModel): string {
  return model.sizeGiB == null ? copy.value.sizeUnknown : `≈ ${model.sizeGiB.toFixed(2)} GiB`;
}

function runtimeLabel(model: SpeechManagedModel): string {
  return model.runtime === "core" ? copy.value.coreRuntime : copy.value.isolatedRuntime;
}

function modelActionDisabled(model: SpeechManagedModel): boolean {
  return !snapshot.value?.platformSupported
    || !snapshot.value?.dependenciesInstalled
    || Boolean(activeJob.value)
    || startingModel.value
    || model.status === "downloading";
}

async function loadSnapshot(): Promise<void> {
  if (!needsLocalSpeech.value) return;
  if (snapshotRead) {
    if (!queuedSnapshot) {
      let resolve!: () => void;
      let reject!: (error: unknown) => void;
      const promise = new Promise<void>((done, failed) => { resolve = done; reject = failed; });
      queuedSnapshot = { promise, resolve, reject };
    }
    return queuedSnapshot.promise;
  }
  const controller = new AbortController();
  snapshotRead = controller;
  const revision = snapshotRevision;
  loading.value = true;
  actionError.value = "";
  try {
    const next = await speechModelManagementClient.snapshot(controller.signal);
    if (!controller.signal.aborted && revision === snapshotRevision) {
      snapshot.value = next;
      speechPreview.value = next.models.filter(model => model.downloaded).map(({ lastError: _lastError, ...model }) => model);
      writePersistentPreview(speechPreviewKey, speechPreview.value);
    }
  } catch (error) {
    if (!controller.signal.aborted && revision === snapshotRevision) {
      if (error instanceof SpeechModelManagementRequestError && previewAccessDenied(error.status)) {
        snapshot.value = undefined;
        speechPreview.value = undefined;
        writePersistentPreview(speechPreviewKey, undefined);
      }
      actionError.value = userFacingError(error);
    }
  } finally {
    if (snapshotRead === controller) {
      snapshotRead = undefined;
      const queued = queuedSnapshot;
      queuedSnapshot = undefined;
      if (queued && needsLocalSpeech.value) {
        void loadSnapshot().then(queued.resolve, queued.reject);
      } else {
        loading.value = false;
        queued?.resolve();
      }
    }
  }
}

async function installRuntime(): Promise<void> {
  actionError.value = "";
  try {
    const next = await speechModelManagementClient.installRuntime();
    snapshotRevision++;
    snapshot.value = next;
  } catch (error) {
    actionError.value = userFacingError(error);
  }
}

async function installModel(model: SpeechManagedModel): Promise<void> {
  if (modelActionDisabled(model)) return;
  startingModel.value = true;
  actionError.value = "";
  try {
    const next = await speechModelManagementClient.installModel(model.alias);
    snapshotRevision++;
    snapshot.value = next;
  } catch (error) {
    actionError.value = userFacingError(error);
  } finally {
    startingModel.value = false;
  }
}

function connectEvents() {
  const managerEvents = managerEventSource("/api/events");
  let connected = false;
  managerEvents.addEventListener("ready", () => {
    if (connected) void loadSnapshot();
    connected = true;
  });
  managerEvents.addEventListener("speech_model_management_changed", () => void loadSnapshot());
  return managerEvents;
}

const needsLocalSpeech = computed(() => settings.value || (!deviceId.value && !apiManagement.value && !servicesOpen.value && !callsOpen.value && isSpeechCategory.value));
function refreshModelPage() {
  if (needsLocalSpeech.value) void loadSnapshot();
}
onMounted(() => window.addEventListener(pageRefreshEvent, refreshModelPage));
onBeforeUnmount(() => window.removeEventListener(pageRefreshEvent, refreshModelPage));
watch(settings, enabled => { if (enabled) void loadDirectorySettings(); }, { immediate: true });
watch(needsLocalSpeech, (needsSpeech, _previous, cleanup) => {
  if (!needsSpeech) return;
  const events = connectEvents();
  void loadSnapshot();
  cleanup(() => {
    events.close();
    const wasReading = snapshotRead;
    snapshotRead = undefined;
    wasReading?.abort();
    queuedSnapshot?.resolve();
    queuedSnapshot = undefined;
    loading.value = false;
  });
}, { immediate: true });
</script>

<template>
  <div class="page-shell model-management-page">
    <v-tabs :model-value="settings ? 'settings' : apiManagement ? 'api' : callsOpen ? 'calls' : servicesOpen ? 'services' : 'library'" color="primary" show-arrows
      :aria-label="isEnglish ? 'Model services' : '模型服务'" @update:model-value="selectView">
        <v-tab value="services" aria-controls="model-services-panel" prepend-icon="mdi-server-outline">{{ t("服务列表") }}</v-tab>
      <v-tab value="library" aria-controls="model-library-panel" prepend-icon="mdi-cube-outline">{{ copy.modelLibrary }}</v-tab>
      <v-tab value="api" aria-controls="model-api-panel" prepend-icon="mdi-api">{{ apiManagementLabel }}</v-tab>
      <v-tab value="calls" aria-controls="model-calls-panel" prepend-icon="mdi-history">{{ t('调用记录') }}</v-tab>
      <v-tab value="settings" aria-controls="model-settings-panel" prepend-icon="mdi-cog-outline">{{ isEnglish ? "Settings" : "设置" }}</v-tab>
    </v-tabs>
    <ModelApiManagement v-if="apiManagement" id="model-api-panel" role="tabpanel" :aria-label="apiManagementLabel"
      :device-id="deviceId" @changed="selectModelDevice" />
    <ModelCallHistory v-if="callsOpen" id="model-calls-panel" role="tabpanel" :aria-label="t('调用记录')"
      :device-id="callDeviceId" @changed="selectCallDevice" />

    <v-alert v-if="!apiManagement && !servicesOpen && actionError && !callsOpen && !addOpen" type="error" variant="tonal" closable @click:close="actionError = ''">
      {{ actionError }}
    </v-alert>

    <section v-if="!apiManagement && displayedJob && !servicesOpen && (settings || (!callsOpen && !mediaKind && activeJob?.kind === 'model'))" class="job-row" role="status" aria-live="polite" aria-atomic="true">
      <span>{{ activeJob ? copy.currentTask : copy.lastTask }}</span>
      <v-chip size="small" :color="jobPresentation(displayedJob).color" variant="tonal" :prepend-icon="jobPresentation(displayedJob).icon">
        {{ jobPresentation(displayedJob).label }}
      </v-chip>
      <span class="job-message">{{ jobMessage(displayedJob) }}</span>
      <v-progress-linear v-if="displayedJob.state === 'running'" class="job-progress" indeterminate color="primary" :aria-label="copy.jobRunning" />
      <v-alert v-if="displayedJob.error" class="job-error" type="error" density="compact" variant="tonal">
        {{ displayedJob.error }}
      </v-alert>
    </section>

    <section v-if="settings" id="model-settings-panel" class="model-settings-panel" role="tabpanel" :aria-label="settingsLabel">
      <section class="environment-bar" :aria-label="copy.runtimeTitle" :aria-busy="loading">
        <strong>{{ copy.runtimeTitle }}</strong>
        <div class="runtime-statuses">
          <span class="runtime-status">
            <v-icon size="18" :color="snapshot?.dependenciesInstalled ? 'success' : undefined">
              {{ snapshot?.dependenciesInstalled ? "mdi-check-circle-outline" : "mdi-circle-outline" }}
            </v-icon>
            {{ copy.environment }}: {{ snapshot ? (snapshot.dependenciesInstalled ? copy.installed : copy.missing) : '—' }}
          </span>
          <span class="runtime-status">
            <v-icon size="18" :color="snapshot?.windowsHostInstalled ? 'success' : undefined">
              {{ snapshot?.windowsHostInstalled ? "mdi-check-circle-outline" : "mdi-circle-outline" }}
            </v-icon>
            {{ copy.host }}: {{ snapshot ? (snapshot.windowsHostInstalled ? copy.installed : copy.missing) : '—' }}
          </span>
        </div>
        <div class="environment-actions">
          <v-btn
            color="primary"
            variant="tonal"
            prepend-icon="mdi-tools"
            :loading="runtimeBusy"
            :disabled="!snapshot?.platformSupported || Boolean(activeJob)"
            @click="installRuntime"
          >
            {{ !snapshot ? copy.runtimeTitle : !snapshot.platformSupported
              ? copy.unsupported
              : runtimeBusy
                ? copy.installingRuntime
                : snapshot.dependenciesInstalled && snapshot.windowsHostInstalled
                  ? copy.reinstallRuntime
                  : copy.installRuntime }}
          </v-btn>
          <v-btn icon="mdi-refresh" variant="text" :loading="loading" :aria-label="copy.refresh" @click="loadSnapshot" />
        </div>
      </section>

      <v-btn class="me-auto" :to="{ path: '/rabilink', query: { tab: 'config', section: 'models' } }"
        variant="tonal" prepend-icon="mdi-lan-connect">{{ isEnglish ? "Share with other computers" : "提供给其他电脑" }}</v-btn>
      <details class="model-help directory-settings">
        <summary>{{ directoryCopy.title }}</summary>
        <p v-if="directoryLocalOnly">{{ directoryCopy.localOnly }}</p>
        <template v-else>
          <v-alert v-if="directoryError" type="error" density="compact" variant="tonal">{{ directoryError }}</v-alert>
          <div v-if="directorySettings" class="directory-editor">
            <p class="directory-path">{{ directoryCopy.effective }} ({{ directorySource }}): <code>{{ directorySettings.effectiveModelRoot }}</code></p>
            <p class="directory-path">{{ directoryCopy.default }}: <code>{{ directorySettings.defaultModelRoot }}</code></p>
            <form class="directory-form" @submit.prevent="saveDirectorySettings">
              <v-text-field v-model="directoryDraft" :label="directoryCopy.label" variant="outlined" density="compact" hide-details clearable :disabled="directorySaving || Boolean(activeJob)" @update:model-value="directorySaved = false" />
              <v-btn type="submit" color="primary" variant="tonal" :loading="directorySaving" :disabled="directoryLoading || Boolean(activeJob)">{{ directoryCopy.save }}</v-btn>
            </form>
            <p>{{ directoryCopy.note }}</p>
            <p v-if="directorySaved" role="status">{{ directoryCopy.saved }}</p>
          </div>
          <v-btn variant="text" prepend-icon="mdi-refresh" :loading="directoryLoading" :disabled="directorySaving" @click="loadDirectorySettings">{{ copy.refresh }}</v-btn>
        </template>
      </details>

      <details class="model-help">
        <summary>{{ copy.boundaryTitle }}</summary>
        <p>{{ copy.runtimeCopy }}</p>
        <p>{{ copy.boundaryCopy }}</p>
      </details>

      <v-expansion-panels :model-value="speechDiagnosticsOpen ? 'diagnostics' : undefined"
        @update:model-value="setSpeechDiagnostics($event === 'diagnostics')">
        <v-expansion-panel value="diagnostics">
          <v-expansion-panel-title>
            {{ isEnglish ? "Speech service diagnostics" : "语音服务诊断" }}
          </v-expansion-panel-title>
          <v-expansion-panel-text>
            <SpeechDiagnostics v-if="speechDiagnosticsOpen" />
          </v-expansion-panel-text>
        </v-expansion-panel>
      </v-expansion-panels>
      <WorkbenchModels settings :labels="copy" :english="isEnglish" />
    </section>

    <section v-if="!settings && !apiManagement && !callsOpen" :id="servicesOpen ? 'model-services-panel' : 'model-library-panel'"
      class="library-section" role="tabpanel" :aria-label="servicesOpen ? serviceLabel : copy.modelLibrary">
      <ApiModelServices :key="deviceId + ':' + capability + ':' + servicesOpen + ':' + (deviceId ? remoteAuthorityRevision : 0)" :kind="servicesOpen ? 'all' : capability" :search="search ?? ''"
        :device-id="deviceId" :library="!servicesOpen" :focused-service="focusedService" :focused-model-service="focusedModelService"
        @model-focus-handled="modelFocusHandled" @saved="serviceSaved">
        <template v-if="!servicesOpen" #navigation>
          <div class="library-navigation" role="group" :aria-label="copy.modelLibrary">
            <div class="capability-filter">
              <v-btn
                v-for="item in capabilityItems"
                :key="item.value"
                :variant="capability === item.value ? 'flat' : 'text'"
                :color="capability === item.value ? 'primary' : undefined"
                :prepend-icon="item.icon"
                :aria-pressed="capability === item.value"
                @click="selectCapability(item.value)"
              >
                {{ item.label }}
              </v-btn>
            </div>
            <div v-if="mediaKind || (isSpeechCategory && !deviceId)" class="library-actions">
              <v-btn variant="tonal" color="primary" prepend-icon="mdi-plus" @click="addOpen = true">
                {{ isEnglish ? "Add model" : "添加模型" }}
              </v-btn>
            </div>
          </div>
        </template>
        <template #toolbar="{ canManage, canAddApi, addApi, importApi, openAccounts }">
          <v-text-field
            v-model="search"
            class="model-search"
            density="compact"
            variant="outlined"
            single-line
            hide-details
            clearable
            prepend-inner-icon="mdi-magnify"
            :placeholder="searchHint"
            :aria-label="searchHint"
          />
          <PeerServerSelect class="library-device" :model-value="deviceId" @changed="selectModelDevice" />
          <div v-if="servicesOpen && !deviceId" class="service-actions">
            <v-btn variant="outlined" prepend-icon="mdi-import" :disabled="!canManage" @click="importApi()">{{ t("从其他电脑导入") }}</v-btn>
            <v-btn variant="tonal" color="primary" prepend-icon="mdi-account-plus-outline" :disabled="!canManage" @click="openAccounts()">{{ isEnglish ? "Add account" : "添加账号" }}</v-btn>
            <v-menu location="bottom end">
              <template #activator="{ props }">
                <v-btn v-bind="props" :disabled="!canManage" variant="flat" color="secondary" prepend-icon="mdi-plus" append-icon="mdi-chevron-down">
                  {{ t("添加服务") }}
                </v-btn>
              </template>
              <v-list density="compact">
                <v-list-item prepend-icon="mdi-api" :disabled="!canAddApi" @click="addApi()"
                  :title="isEnglish ? 'Add API model' : '添加 API 模型'" />
                <v-list-item prepend-icon="mdi-account-cog-outline" :disabled="!canManage" @click="openAccounts('codex')"
                  :title="isEnglish ? 'Codex accounts' : 'Codex 账号'" />
                <v-list-item prepend-icon="mdi-account-cog-outline" :disabled="!canManage" @click="openAccounts('workbuddy')"
                  :title="isEnglish ? 'WorkBuddy accounts' : 'WorkBuddy 账号'" />
              </v-list>
            </v-menu>
          </div>
        </template>
        <template #default="{ apiRows, serviceRows, apiLoading, subscriptionsLoading, apiFailed, editApiModel, codexQuotaRevision, openAccounts, codexRemoved }">
          <v-alert v-for="(error, index) in remoteCatalogErrors" :key="index" type="warning" variant="tonal" density="compact">{{ error }}</v-alert>
          <template v-if="servicesOpen">
            <v-btn v-if="focusedService" style="justify-self: start" variant="text" size="small" prepend-icon="mdi-arrow-left"
              @click="selectView('services')">{{ isEnglish ? "All services" : "全部服务" }}</v-btn>
            <section class="model-connections">
              <div class="connections-heading">
                <h2>{{ search?.trim() ? (isEnglish ? "Matching services" : "匹配的服务") : t('已连接的服务') }}
                  <span v-if="apiRows.length || (!apiLoading && !apiFailed)">{{ apiRows.length }}</span>
                </h2>
                <span v-if="apiLoading" class="service-progress" role="status">
                  <v-progress-circular v-if="apiRows.length" indeterminate size="14" width="2" color="primary" />
                  {{ subscriptionsLoading ? (isEnglish ? "Checking subscriptions…" : "正在读取订阅服务…") : (isEnglish ? "Loading services…" : "正在读取服务…") }}
                </span>
              </div>
              <ModelLibraryTable services :rows="[]" :api-rows="serviceRows" :visible-services="apiRows" :labels="{ ...copy, modelLibrary: serviceLabel }"
                :loading="apiLoading" :device-id="deviceId" :codex-quota-revision="codexQuotaRevision" @api-details="editApiModel" @accounts="openAccounts" @codex-removed="codexRemoved" />
              <div v-if="!apiRows.length && !apiLoading && !apiFailed" class="service-empty" role="status">
                <template v-if="search?.trim()">
                  {{ isEnglish ? "No matching services" : "没有匹配的服务" }}
                  <v-btn size="small" variant="text" color="primary" @click="search = ''">{{ isEnglish ? "Clear search" : "清空搜索" }}</v-btn>
                </template>
                <template v-else-if="focusedService">{{ isEnglish ? "Service no longer listed" : "此服务已不在列表中" }}</template>
                <template v-else>{{ deviceId ? (isEnglish ? "No shared services on this computer" : "这台电脑暂无共享服务")
                  : (isEnglish ? "Add a service or import one from another computer." : "可添加服务，或从其他电脑导入。") }}</template>
              </div>
            </section>
            <div class="model-shortcuts">
              <button type="button" @click="selectView('library')">
                <v-icon icon="mdi-cube-outline" />
                <span><strong>{{ copy.modelLibrary }}</strong>{{ t("按用途查找和添加模型") }}</span>
                <v-icon icon="mdi-chevron-right" />
              </button>
              <button v-if="!deviceId" type="button" aria-haspopup="dialog"
                @click="router.replace({ query: { ...route.query, section: 'local-cli' } })">
                <v-icon icon="mdi-console-line" />
                <span><strong>{{ t("本机 CLI") }}</strong>{{ t("查看登录状态和用量") }}</span>
                <v-icon icon="mdi-chevron-right" />
              </button>
            </div>
          </template>
          <WorkbenchModels v-else-if="mediaKind" v-model:add-open="addOpen" :kind="mediaKind" :labels="copy" :english="isEnglish" :search="search ?? ''"
            :api-rows="apiRows" :api-loading="apiLoading" @api-details="viewService" />
          <ModelLibraryTable v-else :rows="isSpeechCategory ? speechRows : []" :api-rows="apiRows" :labels="copy"
            :loading="apiLoading || remoteCatalogLoading || (isSpeechCategory && !deviceId && loading)" :usage-kind="capability" :device-id="deviceId"
            @api-details="viewService" />
          <AddModelDialog v-if="!servicesOpen && isSpeechCategory && !deviceId" v-model="addOpen" :show-api="false" :can-add-api="false">
            <template v-if="isSpeechCategory && !deviceId">
              <h3>{{ copy.downloads }}</h3>
              <v-alert v-if="actionError" type="error" variant="tonal" density="compact">{{ actionError }}</v-alert>
              <v-progress-linear v-if="loading && !snapshot && !speechPreview" indeterminate />
              <div v-if="snapshot?.platformSupported && !snapshot.dependenciesInstalled">
                <v-btn variant="text" prepend-icon="mdi-tools" @click="selectView('settings')">{{ copy.installRuntime }}</v-btn>
              </div>
              <ModelLibraryTable :rows="speechDownloads" :labels="downloadLabels" :loading="loading || Boolean(actionError)">
                <template #action="{ row: { model } }">
                  <v-btn color="primary" variant="tonal" size="small" prepend-icon="mdi-download"
                    :loading="model.status === 'downloading'" :disabled="modelActionDisabled(model)" @click="installModel(model)">
                    {{ model.status === 'downloading' ? copy.downloading : copy.download }}
                  </v-btn>
                </template>
              </ModelLibraryTable>
            </template>
          </AddModelDialog>
        </template>
      </ApiModelServices>
    </section>
    <v-dialog v-if="cliInspector" :model-value="true" max-width="1080" scrollable @update:model-value="closeCliInspector">
      <v-card :title="isEnglish ? 'Local CLI' : '本机 CLI'">
        <v-card-text>
          <AntigravityCliCatalog search="">
            <template #default="{ rows: antigravityRows, loading: antigravityLoading, details: antigravityDetails }">
              <LocalCliCatalog focus-on-open search="">
                <template #default="{ rows, loading: cliLoading, details }">
                  <ModelLibraryTable :rows="[]" :cli-rows="[...rows.filter(row => row.id !== antigravityCliProviderId), ...antigravityRows]"
                    :labels="copy" :loading="cliLoading || antigravityLoading" usage-kind="llm"
                    @cli-details="(id, modelId) => id === antigravityCliProviderId ? antigravityDetails(modelId) : details(id, modelId)" />
                </template>
              </LocalCliCatalog>
            </template>
          </AntigravityCliCatalog>
        </v-card-text>
        <v-card-actions><v-spacer /><v-btn @click="closeCliInspector">{{ copy.close }}</v-btn></v-card-actions>
      </v-card>
    </v-dialog>
  </div>
</template>

<style scoped>
.model-management-page {
  --model-ink: var(--rr-heading);
  min-width: 0;
  gap: 12px;
  color: var(--rr-text);
}
.library-device { flex: 1 1 15rem; max-width: 20rem; }

.environment-bar, .job-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 8px 12px; border: 1px solid var(--rr-border); border-radius: 8px; background: var(--rr-surface); }
.environment-bar > strong { color: var(--model-ink); }
.runtime-statuses, .environment-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
.environment-actions { margin-left: auto; gap: 8px; }
.runtime-status { display: inline-flex; align-items: center; gap: 6px; color: var(--rr-muted-soft); font-size: 13px; }
.job-row { color: var(--rr-muted-soft); font-size: 13px; }
.job-message { flex: 1 1 220px; overflow-wrap: anywhere; }
.job-progress, .job-error { flex-basis: 100%; min-width: 0; }
.job-error { overflow-wrap: anywhere; }
.model-help { color: var(--rr-muted-soft); font-size: 13px; }
.model-help summary { cursor: pointer; padding: 8px 0; }
.model-help p { margin: 4px 0 8px; line-height: 1.6; }
.model-help summary:focus-visible { outline: 2px solid var(--rr-accent); outline-offset: 2px; }
.directory-editor, .directory-path { min-width: 0; overflow-wrap: anywhere; }
.directory-form { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
.directory-form :deep(.v-input) { flex: 1 1 280px; min-width: 0; }
.library-section { container: model-library / inline-size; display:grid; grid-template-columns:minmax(0,1fr); min-width:0; gap:16px; }
.model-settings-panel { display: grid; min-width: 0; gap: 12px; }
.model-search { flex: 1 1 200px; min-width: 120px; max-width: 390px; margin-inline-end: auto; }
.library-navigation { display:flex; flex-wrap:wrap; align-items:center; gap:8px; min-width:0; padding-block:8px; border-bottom:1px solid var(--rr-border); }
.capability-filter { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; flex: 1 1 42rem; min-width: 0; }
.service-actions { display:flex; align-items:center; flex-wrap:wrap; gap:8px; margin-inline-start:auto; }
.model-connections, .model-shortcuts button {
  min-width:0;
  padding:clamp(12px, 1.5vw, 20px);
  background:var(--rr-surface);
  border:1px solid var(--rr-border);
  border-radius:var(--rr-radius-l);
}
.model-management-page :deep(.model-library-toolbar .library-device) { flex: 1 1 220px; max-width: 320px; min-width: 0; }
.model-management-page :deep(.model-library-toolbar .model-search) { flex: 2 1 260px; max-width: none; }
.model-connections { padding: 0; overflow: hidden; }
.connections-heading, .connections-heading h2, .service-progress { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.connections-heading { padding:16px 18px; justify-content:space-between; border-bottom:1px solid var(--rr-border-faint); }
.connections-heading h2 { font-size: var(--rr-text-lg); color: var(--rr-heading); }
.model-connections h2 span { font-size: var(--rr-text-xs); background: var(--rr-accent-surface); color: var(--rr-accent-text); border-radius: var(--rr-radius-m); padding: 2px 8px; }
.service-progress, .service-empty { color: var(--rr-muted); font-size: var(--rr-text-sm); }
.service-empty { display: flex; flex-wrap: wrap; justify-content: center; align-items: center; padding: 24px 16px 36px; }
.model-connections :deep(.model-table-shell) { border:0; border-radius:0; }
.connections-heading h2 { min-width:0; overflow-wrap:anywhere; }
@container model-library (max-width: 640px) {
  .connections-heading { padding:12px; }
  .service-actions { width:100%; margin:0; gap:6px; }
  .service-actions .v-btn { padding-inline:10px; min-height:40px; }
}
.model-shortcuts { display:grid; gap:12px; grid-template-columns:repeat(auto-fit, minmax(min(100%, 260px), 1fr)); }
.model-shortcuts button {
  display:flex;
  gap:12px;
  align-items:center;
  text-align:start;
  font-size:var(--rr-text-sm);
  color:var(--rr-muted);
  transition:background-color var(--rr-duration-fast) var(--rr-ease-out);
}
.model-shortcuts button:hover, .model-shortcuts button:focus-visible { background:var(--rr-subtle); }
.model-shortcuts button:focus-visible { outline:2px solid var(--rr-accent-text); outline-offset:1px; }
.model-shortcuts span { display:grid; gap:4px; flex:1; min-width:0; overflow-wrap:anywhere; }
.model-shortcuts strong { font-size:var(--rr-text-md); color:var(--rr-heading); }
.model-shortcuts button .v-icon:first-child { color:var(--rr-accent-text); background:var(--rr-accent-surface); width:36px; height:36px; border-radius:var(--rr-radius-m); }
.library-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; align-items: center; gap: 6px; max-width: 100%; margin-inline-start: auto; }
@media (max-width: 640px) {
  .model-management-page :deep(.model-library-toolbar .library-device),
  .model-management-page :deep(.model-library-toolbar .model-search) { flex-basis: 100%; max-width: none; }
  .service-actions { width: 100%; display: grid; grid-template-columns: 1fr 1fr; }
  .service-actions > :first-child { grid-column: 1 / -1; }
  .service-actions :deep(.v-btn) { padding-inline: 12px; }
  .model-management-page { padding: 16px; }
  .environment-actions { margin-left: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .model-row, .model-shortcuts button { transition: none; }
}
</style>

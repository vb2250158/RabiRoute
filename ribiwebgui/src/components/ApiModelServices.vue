<script lang="ts">
import { apiModelCatalogPreview, apiModelServicePreviews, isApiModelProvider as isApiProvider, readApiModelCatalog, readSharedApiModels, requestApiModel as request, type ApiModelCatalog as Catalog, type ApiModelService as Service, type SharedApiModelService } from "./apiModelCatalog";
const catalogPreviewKey = ["api-model-library", "configured"];
const subscriptionsPreviewKey = ["api-model-library", "subscriptions"];
const sharedPreviewKey = (deviceId: string, kind: string) => ["api-model-library", "shared", deviceId, kind];
let cachedCatalog: Catalog | undefined;
let catalogRead: Promise<Catalog> | undefined;
let subscriptionRead: Promise<Catalog> | undefined;

function readConfiguredCatalog(force: boolean): Promise<Catalog> {
  if (!force && catalogRead) return catalogRead;
  const read = readApiModelCatalog("configured").finally(() => {
    if (catalogRead === read) catalogRead = undefined;
  });
  catalogRead = read;
  return read;
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "../i18n/index";
import { userFacingError } from "../userFacingError";
import ModelUsage from "./ModelUsage.vue";
import ModelServiceImport from "./ModelServiceImport.vue";
import CodexSubscriptionAccounts from "./CodexSubscriptionAccounts.vue";
import { apiModelLibraryCapabilities } from "./apiModelLibraryCapabilities";
import { apiModelIndividualRows, apiModelLibraryRows, videoWorkflowApiUsage, type ApiModelLibraryRow } from "./modelLibraryPresentation";
import { previewAccessDenied, readPersistentPreview, writePersistentPreview } from "../readPreviewCache";

const props = defineProps<{ kind: string; search: string; deviceId: string; library?: boolean; focusedService?: string }>();
const emit = defineEmits<{ saved: [] }>();
defineSlots<{
  navigation?(props: { canAddApi: boolean; addApi: () => void; importApi: () => void; openCodexAccounts: () => void }): unknown;
  toolbar?(): unknown;
  default(props: { apiRows: ApiModelLibraryRow[]; apiLoading: boolean; editApiModel: (id: string, modelId?: string) => void;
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
const codexAccountsOpen = ref(false);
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
const formError = ref("");
const controller = new AbortController();
let loadRevision = 0;
let subscriptionRevision = 0;
const providers = computed(() => (catalog.value?.providers[props.kind] || []).filter(item => isApiProvider(item.id, item.credentialMode)));
const provider = computed(() => providers.value.find(item => item.id === draft.value?.provider));
const showSubscriptions = computed(() => !props.deviceId && props.kind === 'llm' && catalog.value?.view === 'configured');
const localServices = computed(() => {
  const configured = catalog.value?.services ?? [];
  if (!showSubscriptions.value) return configured;
  const models = new Map(configured.map(row => [row.id, row]));
  for (const row of subscriptionRows.value) models.set(row.id, row);
  return [...models.values()];
});
const rows = computed<ApiModelLibraryRow[]>(() => {
  const query = props.search.trim().toLocaleLowerCase();
  const source = props.deviceId ? shared.value ?? [] : localServices.value;
  const autoDlWorkflows = new Map(providers.value.find(item => item.id === "autodl-comfyui")?.workflows?.map(workflow => [workflow.id, workflow]));
  const entries = source.flatMap(row => {
    if (!row.id || row.kind !== props.kind || !isApiProvider(row.provider, "credentialMode" in row ? row.credentialMode : undefined)) return [];
    const provider = providerLabel(row.provider);
    return [{ id: row.id, kind: row.kind, modelId: row.model, name: row.name, provider: row.provider, runtime: provider, runtimeIcon: "mdi-api", size: "—",
      catalogProvider: row.catalogProvider, connectionId: row.connectionId, connectionName: row.connectionName, modelLabel: row.modelLabel,
      ...apiModelLibraryCapabilities({ ...row, endpoint: "endpoint" in row ? row.endpoint : "",
        workflow: row.provider === "autodl-comfyui" && !props.deviceId ? autoDlWorkflows.get(row.model) : undefined }, isEnglish.value) }];
  });
  if (props.library) return apiModelIndividualRows(entries, query, isEnglish.value);
  const groups = apiModelLibraryRows(entries, query, isEnglish.value);
  return props.focusedService ? groups.filter(row => row.id === props.focusedService) : groups;
});
const hasKey = computed(() => Boolean(original.value?.configured && original.value.provider === draft.value?.provider && original.value.endpoint === draft.value?.endpoint));
const isAutoDl = computed(() => provider.value?.id === 'autodl-comfyui');
const usesKey = computed(() => Boolean(provider.value && (!provider.value.credentialMode || isAutoDl.value)));
const generic = computed(() => providers.value.some(item => item.id === "http-api"));
const canAddApi = computed(() => !props.deviceId && catalogConfirmed.value && providers.value.length > 0 && !saving.value);
const initialLoad = computed(() => loading.value && (props.deviceId ? !shared.value : !catalog.value));

function addApi() {
  if (canAddApi.value) edit();
}

function providerLabel(id: string) { return providers.value.find(item => item.id === id)?.label || id; }
function serviceError(cause: unknown) {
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
  return messages[code] || userFacingError(cause);
}

async function load(refresh = false) {
  if (loading.value && !refresh) return;
  const revision = ++loadRevision;
  const deviceId = props.deviceId;
  const kind = props.kind;
  const current = () => !controller.signal.aborted && revision === loadRevision;
  loading.value = true;
  error.value = "";
  try {
    if (deviceId) {
      const value = await readSharedApiModels(deviceId, kind, controller.signal);
      if (current()) {
        shared.value = value.services;
        writePersistentPreview(sharedPreviewKey(deviceId, kind), value.services);
      }
    } else {
      const value = await readConfiguredCatalog(refresh);
      if (!current()) return;
      catalog.value = cachedCatalog = value;
      catalogConfirmed.value = true;
      writePersistentPreview(catalogPreviewKey, apiModelCatalogPreview(value));
      void loadSubscriptions(refresh);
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
}

async function loadSubscriptions(force = false) {
  if (!showSubscriptions.value || !catalogConfirmed.value || (subscriptionLoading.value && !force) || controller.signal.aborted) return;
  const revision = ++subscriptionRevision;
  const current = () => !controller.signal.aborted && revision === subscriptionRevision;
  subscriptionLoading.value = true;
  subscriptionError.value = '';
  try {
    if (force || !subscriptionRead) {
      const request = readApiModelCatalog('subscriptions').finally(() => {
        if (subscriptionRead === request) subscriptionRead = undefined;
      });
      subscriptionRead = request;
    }
    const value = await subscriptionRead;
    if (current() && value.view === 'subscriptions') {
      subscriptionRows.value = value.services;
      writePersistentPreview(subscriptionsPreviewKey, apiModelServicePreviews(value.services));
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

function openCodexAccounts() {
  catalogDetail.value = undefined;
  codexAccountsOpen.value = true;
}

function codexAccountsChanged(removed: boolean) {
  codexQuotaRevision.value += 1;
  if (removed) {
    subscriptionRows.value = subscriptionRows.value.filter(service => service.provider !== "codex-subscription");
    writePersistentPreview(subscriptionsPreviewKey, apiModelServicePreviews(subscriptionRows.value));
  }
  void loadSubscriptions(true);
}

function chooseProvider(id: string) {
  if (!draft.value) return;
  const selected = providers.value.find(item => item.id === id);
  if (!selected) return;
  const defaults = selected.defaults;
  draft.value = { id: draft.value.id, kind: props.kind, provider: id, name: draft.value.name,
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
    draft.value = { ...row };
  } else {
    original.value = undefined;
    draft.value = { kind: props.kind, provider: "", name: "", endpoint: "", model: "" };
    chooseProvider(props.kind === "search" ? "tavily" : providers.value.find(item => !item.credentialMode)?.id || providers.value[0]?.id || "");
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
  const row = catalog.value?.services.find(row => row.kind === props.kind && row.id === id);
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
  const value = { id, kind, provider: providerId, name, model, endpoint, voice, resourceId, recognitionMode, ...(key.value ? { apiKey: key.value } : {}) };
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
  codexAccountsOpen.value = false;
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
onMounted(() => { void load(); });
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <div class="model-library-content">
    <slot name="navigation" v-bind="{ canAddApi, addApi, importApi, openCodexAccounts }" />
    <ModelServiceImport v-if="importOpen" :kind="kind" @close="importOpen = false" @imported="imported" />
    <v-alert v-if="importResult" type="success" variant="tonal" density="compact" closable @click:close="importResult = ''">{{ importResult }}</v-alert>
    <div v-if="$slots.toolbar || $slots['add-model']" class="model-library-toolbar">
      <slot name="toolbar" />
      <slot name="add-model" :can-add-api="canAddApi" :add-api="addApi" />
    </div>
    <v-progress-linear v-if="initialLoad || (showSubscriptions && subscriptionLoading && !rows.length)" indeterminate />
    <v-alert v-if="error || (showSubscriptions && subscriptionError)" type="error" variant="tonal" density="compact">
      {{ error || subscriptionError }} <v-btn variant="text" size="small" @click="error ? load(true) : loadSubscriptions()">{{ label('重试', 'Retry') }}</v-btn>
    </v-alert>
    <slot :api-rows="rows" :api-loading="initialLoad || (showSubscriptions && subscriptionLoading && !rows.length)" :edit-api-model="editApiModel"
      :can-add-api="canAddApi" :add-api="addApi" :codex-quota-revision="codexQuotaRevision" />
    <CodexSubscriptionAccounts v-if="codexAccountsOpen" @close="codexAccountsOpen = false" @changed="codexAccountsChanged" />
    <v-dialog :model-value="Boolean(catalogDetail)" max-width="600" scrollable
      :aria-label="catalogDetail?.name" @update:model-value="open => { if (!open) catalogDetail = undefined }">
      <v-card v-if="catalogDetail?.catalog" :title="catalogDetail.name" :subtitle="catalogDetail.catalog.count">
        <v-card-text>
          <p v-if="catalogDetail.catalog.workflows" class="text-body-2 mb-3">{{ videoWorkflowApiUsage(isEnglish) }}</p>
          <v-list density="compact">
            <template v-for="model in catalogDetail.catalog.allModels" :key="model.serviceId">
              <v-list-item :title="model.label"
                :subtitle="catalogDetail.catalog.workflows ? model.abilities.slice(1).map(ability => ability.label).join(label('、', ', ')) || model.id : model.id"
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
            <ModelUsage v-if="!deviceId" :key="'usage:' + catalogModelId" :kind="kind" :model-id="catalogModelId" />
          </template>
        </v-card-text>
        <v-card-actions>
          <v-btn v-if="catalogDetail.quotaSource === 'codex-subscription' && !deviceId" variant="text"
            prepend-icon="mdi-account-cog-outline" @click="openCodexAccounts">{{ label('管理账号', 'Manage accounts') }}</v-btn>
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
      <v-card v-if="draft" :title="original?.name || (kind === 'search' ? label('添加搜索服务', 'Add search service') : label('添加 API 模型', 'Add API model'))">
        <form @submit.prevent="save">
          <v-card-text class="api-form">
            <ModelUsage v-if="original?.id" :kind="original.kind" :model-id="original.id" />
            <p v-if="generic" class="api-note">{{ label('此类别的 API 需要支持相应协议的功能才能调用。', 'Calling this API requires a feature that supports its protocol.') }}</p>
            <v-text-field v-model="draft.name" required :label="label('服务名称', 'Service name')" maxlength="128" :disabled="saving" />
            <v-autocomplete :model-value="draft.provider" :items="providers" item-title="label" item-value="id" :label="label('接口协议', 'API protocol')" :disabled="saving" @update:model-value="chooseProvider" />
            <v-text-field v-if="draft.endpoint || kind !== 'search'" v-model="draft.endpoint" :readonly="isAutoDl || kind === 'search' || Boolean(provider?.credentialMode)" :label="label('完整接口地址', 'Full API endpoint')" :disabled="saving" />
            <v-autocomplete v-if="isAutoDl" v-model="draft.model" :items="provider?.workflows || []" item-title="name" item-value="id" :label="label('选择工作流', 'Select workflow')" :disabled="saving" />
            <v-text-field v-else-if="kind !== 'search'" v-model="draft.model" required maxlength="256" :readonly="isAutoDl" :label="isAutoDl ? label('固定工作流', 'Fixed workflow') : label('模型 ID', 'Model ID')" :disabled="saving" />
            <template v-if="draft.provider === 'volcengine'">
              <v-autocomplete v-if="provider?.modes" :model-value="draft.recognitionMode" :items="provider.modes" item-title="label" item-value="id" :label="label('识别模式', 'Recognition mode')" :disabled="saving" @update:model-value="applyRecognitionMode" />
              <v-text-field v-model="draft.resourceId" required :label="label('资源 ID', 'Resource ID')" :disabled="saving" />
            </template>
            <v-text-field v-if="kind === 'tts' && !isAutoDl" v-model="draft.voice" required :label="label('音色 ID', 'Voice ID')" :disabled="saving" />
            <v-text-field v-if="usesKey" v-model="key" type="password" autocomplete="new-password" :required="isAutoDl && !hasKey" :label="isAutoDl ? 'AutoDL Token' : 'API Key'" :disabled="saving"
              :placeholder="hasKey ? label('留空保留已保存密钥', 'Leave blank to keep the saved key') : undefined" />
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
.api-note { margin: 0; color: var(--rr-muted-soft); font-size: 13px; }
.api-form { display: grid; gap: 2px; }
.workflow-details { padding: 12px; border: 1px solid var(--rr-border); border-radius: 8px; }
.workflow-details code { overflow-wrap: anywhere; color: var(--rr-muted); }
.workflow-details dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 6px 12px; margin: 8px 0; }
.workflow-details dt { font-weight: 600; }
.workflow-details dd { margin: 0; overflow-wrap: anywhere; }
</style>

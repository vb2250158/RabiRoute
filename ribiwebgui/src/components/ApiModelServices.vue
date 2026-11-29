<script lang="ts">
type Provider = { id: string; label: string; credentialMode?: string; modes?: { id:string; label:string; endpoint:string }[]; defaults: { endpoint?: string; model?: string; resourceId?: string; voice?: string; recognitionMode?: string } };
type Service = { id?: string; kind: string; provider: string; name: string; model: string; endpoint: string; voice?: string; resourceId?: string; recognitionMode?: string; configured?: boolean; credentialMode?: string };
type Catalog = { services: Service[]; providers: Record<string, Provider[]> };
let cachedCatalog: Catalog | undefined;
let catalogRead: Promise<Catalog> | undefined;
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "../i18n/index";
import { userFacingError } from "../userFacingError";
import ModelUsage from "./ModelUsage.vue";
import { apiModelLibraryCapabilities } from "./apiModelLibraryCapabilities";
import type { ApiModelLibraryRow } from "./modelLibraryPresentation";

const props = defineProps<{ kind: string; search: string; deviceId: string }>();
defineSlots<{
  toolbar?(): unknown;
  default(props: { apiRows: ApiModelLibraryRow[]; apiLoading: boolean; editApiModel: (id: string) => void }): unknown;
}>();
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const catalog = ref<Catalog | undefined>(cachedCatalog);
const draft = ref<Service>();
const original = ref<Service>();
const key = ref("");
const loading = ref(false);
const saving = ref(false);
const error = ref("");
const formError = ref("");
const controller = new AbortController();
function isApiProvider(id: string, credentialMode?: string) {
  return id !== "model-native" && credentialMode !== "official-login";
}
const providers = computed(() => (catalog.value?.providers[props.kind] || []).filter(item => isApiProvider(item.id, item.credentialMode)));
const provider = computed(() => providers.value.find(item => item.id === draft.value?.provider));
const rows = computed<ApiModelLibraryRow[]>(() => {
  if (props.deviceId) return [];
  const query = props.search.trim().toLocaleLowerCase();
  return (catalog.value?.services || []).flatMap(row => {
    if (!row.id || row.kind !== props.kind || !isApiProvider(row.provider, row.credentialMode)) return [];
    const provider = providerLabel(row.provider);
    if (![row.name, row.model, provider].some(value => value.toLocaleLowerCase().includes(query))) return [];
    return [{ id: row.id, modelId: row.model, name: row.name, runtime: provider, runtimeIcon: "mdi-api", size: "—",
      ...apiModelLibraryCapabilities(row, isEnglish.value) }];
  });
});
const hasKey = computed(() => Boolean(original.value?.configured && original.value.provider === draft.value?.provider && original.value.endpoint === draft.value?.endpoint));
const usesKey = computed(() => Boolean(provider.value && !provider.value.credentialMode));
const generic = computed(() => providers.value.some(item => item.id === "http-api"));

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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init);
  if (!response.ok && response.status === 404) throw Error("HTTP_404");
  const body = await response.json();
  if (!response.ok || body.code !== 0) throw Error(body.message || `HTTP_${response.status}`);
  return body.data as T;
}

async function load(refresh = false) {
  if (loading.value) return;
  if (!refresh && cachedCatalog) { catalog.value = cachedCatalog; return; }
  loading.value = true;
  error.value = "";
  catalogRead ??= request<Catalog>("/api/model-services/api-models").then(value => {
    cachedCatalog = value;
    return value;
  }).finally(() => { catalogRead = undefined; });
  try { catalog.value = await catalogRead; }
  catch (cause) { if (!controller.signal.aborted) error.value = serviceError(cause); }
  finally { loading.value = false; }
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

function editApiModel(id: string) {
  const row = catalog.value?.services.find(row => row.kind === props.kind && row.id === id);
  if (row && !saving.value) edit(row);
}

function cancel() {
  if (saving.value) return;
  draft.value = undefined;
  original.value = undefined;
  key.value = "";
}

async function save() {
  if (!draft.value || saving.value) return;
  const { configured, credentialMode, ...fields } = draft.value;
  const value = { ...fields, ...(key.value ? { apiKey: key.value } : {}) };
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
    await load(true);
  } catch (cause) { if (!controller.signal.aborted) formError.value = serviceError(cause); }
  finally { saving.value = false; }
}

watch(() => [props.kind, props.deviceId], cancel);
onMounted(load);
onBeforeUnmount(() => controller.abort());
</script>

<template>
  <div class="model-library-content">
    <div class="model-library-toolbar">
      <slot name="toolbar" />
      <v-btn v-if="!deviceId" variant="tonal" color="primary" prepend-icon="mdi-plus" :disabled="!providers.length || saving" @click="edit()">
        {{ kind === 'search' ? label('添加搜索服务', 'Add search service') : label('添加 API 模型', 'Add API model') }}
      </v-btn>
    </div>
    <v-progress-linear v-if="!deviceId && loading" indeterminate />
    <v-alert v-if="!deviceId && error" type="error" variant="tonal" density="compact">
      {{ error }} <v-btn variant="text" size="small" @click="load">{{ label('重试', 'Retry') }}</v-btn>
    </v-alert>
    <slot :api-rows="rows" :api-loading="!deviceId && loading" :edit-api-model="editApiModel" />
    <v-dialog :model-value="Boolean(draft)" :persistent="saving" max-width="660" @update:model-value="open => { if (!open) cancel(); }">
      <v-card v-if="draft" :title="original?.name || (kind === 'search' ? label('添加搜索服务', 'Add search service') : label('添加 API 模型', 'Add API model'))">
        <form @submit.prevent="save">
          <v-card-text class="api-form">
            <ModelUsage v-if="original?.id" :kind="original.kind" :model-id="original.id" />
            <p v-if="generic" class="api-note">{{ label('此类别的 API 需要支持相应协议的功能才能调用。', 'Calling this API requires a feature that supports its protocol.') }}</p>
            <v-text-field v-model="draft.name" required :label="label('服务名称', 'Service name')" maxlength="128" :disabled="saving" />
            <v-autocomplete :model-value="draft.provider" :items="providers" item-title="label" item-value="id" :label="label('接口协议', 'API protocol')" :disabled="saving" @update:model-value="chooseProvider" />
            <v-text-field v-if="draft.endpoint || kind !== 'search'" v-model="draft.endpoint" :readonly="kind === 'search' || Boolean(provider?.credentialMode)" :label="label('完整接口地址', 'Full API endpoint')" :disabled="saving" />
            <v-text-field v-if="kind !== 'search'" v-model="draft.model" required maxlength="256" :label="label('模型 ID', 'Model ID')" :disabled="saving" />
            <template v-if="draft.provider === 'volcengine'">
              <v-autocomplete v-if="provider?.modes" :model-value="draft.recognitionMode" :items="provider.modes" item-title="label" item-value="id" :label="label('识别模式', 'Recognition mode')" :disabled="saving" @update:model-value="applyRecognitionMode" />
              <v-text-field v-model="draft.resourceId" required :label="label('资源 ID', 'Resource ID')" :disabled="saving" />
            </template>
            <v-text-field v-if="kind === 'tts'" v-model="draft.voice" required :label="label('音色 ID', 'Voice ID')" :disabled="saving" />
            <v-text-field v-if="usesKey" v-model="key" type="password" autocomplete="new-password" label="API Key" :disabled="saving"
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
</style>

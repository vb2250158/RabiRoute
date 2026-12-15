<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import {
  rabiLinkModelCategoryEnabled, rabiLinkModelOverrideKey, rabiLinkModelPreference, rabiLinkModelServiceForCategory,
  type RabiLinkModelCategoryScope, type RabiLinkModelOverrides, type RabiLinkModelScope
} from "@shared/rabiLinkModelServices";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { modelLibraryCategories, type ModelLibraryCategory } from "../../../../../ribiwebgui/src/components/modelLibraryCategories";
import { readApiModelCatalog, isApiModelProvider } from "../../../../../ribiwebgui/src/components/apiModelCatalog";
import { localCliImageOptions, readLocalCliProviders } from "../../../../../ribiwebgui/src/localCliCatalog";
import { antigravityCliProviderId, readAntigravityCliProvider } from "../../../../../ribiwebgui/src/antigravityCliModelService";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { speechModelManagementClient } from "../../../io.rabiroute.manager.speech/web/speech/speechModelManagementClient";
import { createMediaServiceClient } from "../../../io.rabiroute.manager.video/web/pages/mediaServiceClient";

const props = defineProps<{ providing: boolean; scope: RabiLinkModelScope }>();
const overrides = defineModel<RabiLinkModelOverrides>({ required: true });
const categoryScope = defineModel<RabiLinkModelCategoryScope>("categoryScope", { required: true });
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const category = ref<ModelLibraryCategory>("tts");
const categoryEnabled = computed({
  get: () => rabiLinkModelCategoryEnabled(categoryScope.value, category.value),
  set: enabled => { categoryScope.value = { ...categoryScope.value, [category.value]: enabled }; }
});
const selectedCategory = computed(() => modelLibraryCategories.find(item => item.value === category.value)!);
const search = ref("");
type Row = { id: string; name: string; kind: ModelLibraryCategory; detail?: string };
async function apiRows(view: "configured" | "subscriptions"): Promise<Row[]> {
  const { services } = await readApiModelCatalog(view);
  return services.flatMap(model =>
    model.configured && model.id && isApiModelProvider(model.provider, model.credentialMode) &&
    modelLibraryCategories.some(item => item.value === model.kind)
      ? [{ id: `api:${model.id}`, name: model.name, kind: model.kind as ModelLibraryCategory, detail: model.model }]
      : []);
}
const sources = {
  speech: async (): Promise<Row[]> => {
    const snapshot = await speechModelManagementClient.snapshot();
    return snapshot.models.filter(model => model.downloaded).map(model => ({
      id: model.alias, name: model.name, kind: model.capability,
      detail: model.family
    }));
  },
  media: async (): Promise<Row[]> => {
    const client = createMediaServiceClient(() => "");
    const [status, management] = await Promise.all([
      client.request<{ models: { id: string; mode: string }[] }>("/status"),
      client.request<{ models: { id: string; label: string; installed: boolean }[] }>("/models")
    ]);
    const catalog = new Map(status.models.map(model => [model.id, model.mode]));
    return management.models.flatMap(model => model.installed && catalog.has(model.id)
      ? [{ id: model.id, name: model.label, kind: catalog.get(model.id) === "image" ? "image" : "video" }]
      : []);
  },
  api: () => apiRows("configured"),
  subscriptions: () => apiRows("subscriptions"),
  cli: async (): Promise<Row[]> => {
    const providers = (await readLocalCliProviders(false, true)).filter(provider => provider.installed);
    return [
      ...providers.filter(provider => provider.id !== antigravityCliProviderId).flatMap(provider => provider.models.map(model => ({
        id: `cli:${provider.id}:${model.id}`, name: model.label, kind: "llm" as const, detail: provider.label
      }))),
      ...localCliImageOptions(providers).map(model => ({
        id: model.id, name: model.label, kind: "image" as const, detail: model.provider
      }))
    ];
  },
  antigravity: async (): Promise<Row[]> => {
    let provider = await readAntigravityCliProvider();
    if (provider?.catalogState === "refreshing") provider = await readAntigravityCliProvider("wait");
    return provider?.installed ? provider.models.map(model => ({
      id: `cli:${provider.id}:${model.id}`, name: model.label, kind: "llm", detail: provider.label
    })) : [];
  }
};
type Source = keyof typeof sources;
const rows = ref<Partial<Record<Source, Row[]>>>({});
const errors = ref<Partial<Record<Source, string>>>({});
const pending = ref<Partial<Record<Source, boolean>>>({});
const currentSources = computed<Source[]>(() => {
  if (category.value === "llm") return ["cli", "antigravity", "api", "subscriptions"];
  if (category.value === "image") return ["media", "cli", "api"];
  if (category.value === "video") return ["media", "api"];
  if (category.value === "search") return ["api"];
  return ["speech", "api"];
});
const listed = computed(() => {
  const query = (search.value || "").trim().toLocaleLowerCase();
  const rowsById = new Map(currentSources.value.flatMap(source => rows.value[source] ?? [])
    .filter(row => row.kind === category.value).map(row => [row.id, row]));
  return [...rowsById.values()].filter(row =>
    [row.name, row.id, row.detail].some(value => value?.toLocaleLowerCase().includes(query)));
});
const loading = computed(() => currentSources.value.some(source => pending.value[source]));
const currentErrors = computed(() => currentSources.value.flatMap(source => errors.value[source] ? [errors.value[source]] : []));
const keyFor = (row: Row) => rabiLinkModelOverrideKey(row.kind, row.id);
function preference(row: Row) {
  return rabiLinkModelPreference({ modelScope: props.scope, modelOverrides: overrides.value }, rabiLinkModelServiceForCategory(row.kind), keyFor(row));
}
async function load() {
  await Promise.all(currentSources.value.map(async source => {
    if (pending.value[source]) return;
    pending.value[source] = true;
    errors.value[source] = undefined;
    try { rows.value[source] = await sources[source](); }
    catch (error) { errors.value[source] = userFacingError(error); }
    finally { pending.value[source] = false; }
  }));
}
function select(value: ModelLibraryCategory) {
  category.value = value;
  void load();
}
onMounted(load);
</script>

<template>
  <section>
    <div class="d-flex align-center justify-space-between flex-wrap ga-2">
      <h3 class="section-title">{{ label("按模型提供", "Share individual models") }}</h3>
      <v-btn :to="{ path: '/model-services', query: { view: 'library', tab: 'llm' } }" variant="text" size="small" prepend-icon="mdi-cube-outline">{{ label("打开模型库", "Open model library") }}</v-btn>
    </div>
    <p v-if="!providing" class="section-note mt-1">{{ label("总开关已关闭。重新开启后应用这里保存的设置。", "Sharing is off. These preferences apply when it is turned back on.") }}</p>
    <nav class="d-flex ga-1 flex-wrap my-3" :aria-label="label('模型类别', 'Model categories')">
      <v-btn v-for="item in modelLibraryCategories" :key="item.value" :prepend-icon="item.icon"
        :color="category === item.value ? 'primary' : undefined" :variant="category === item.value ? 'tonal' : 'text'"
        :aria-pressed="category === item.value" size="small" @click="select(item.value)">{{ isEnglish ? item.en : item.zh }}</v-btn>
    </nav>
    <div class="d-flex align-center flex-wrap ga-2 mb-2">
      <v-switch v-model="categoryEnabled" :label="label(`${selectedCategory.zh}总开关`, `Share ${selectedCategory.en.toLowerCase()}`)"
        color="success" density="compact" inset hide-details class="flex-grow-0" />
      <span v-if="!categoryEnabled" class="section-note">{{ label("已暂停共享，单项设置已保留。", "Sharing paused. Individual choices are saved.") }}</span>
    </div>
    <v-text-field v-model="search" :label="label('搜索名称、系列或别名', 'Search name, family, or alias')"
      clearable prepend-inner-icon="mdi-magnify" density="compact" variant="outlined" hide-details />
    <v-progress-linear v-if="loading" indeterminate class="mt-2" />
    <v-alert v-for="(error, index) in currentErrors" :key="index" type="warning" variant="tonal" density="compact" class="mt-2">
      {{ error }}
      <template #append><v-btn size="small" variant="text" @click="load">{{ label("重试", "Retry") }}</v-btn></template>
    </v-alert>
    <v-list v-if="listed.length" bg-color="transparent" lines="two" class="mt-2">
      <template v-for="(row, index) in listed" :key="keyFor(row)">
        <v-divider v-if="index" />
        <v-list-item>
          <v-list-item-title>{{ row.name }}</v-list-item-title>
          <v-list-item-subtitle>{{ row.id.startsWith('api:') ? row.detail : row.id }}</v-list-item-subtitle>
          <template #append>
            <v-switch :model-value="preference(row)" :aria-label="`${label('提供', 'Share')} ${row.name}`"
              :disabled="!categoryEnabled"
              :color="categoryEnabled ? 'success' : undefined" density="compact" inset hide-details
              @update:model-value="value => overrides = { ...overrides, [keyFor(row)]: value === true }" />
          </template>
        </v-list-item>
      </template>
    </v-list>
    <p v-else-if="!loading && !currentErrors.length" class="section-note pa-3">{{ label("没有符合条件的模型。", "No models match.") }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, useId, watch } from "vue";
import { useI18n } from "../i18n/index";

type ApiModel = { id: string; name: string; ready: boolean; kind?: string; provider?: string };
type GrantMode = "all" | "custom" | "off";

const props = defineProps<{ catalog: ApiModel[]; disabled?: boolean }>();
const selected = defineModel<string[]>({ required: true });
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const componentId = useId();
const category = ref("");
const query = ref("");
const modes = ref<Record<string, GrantMode>>({});
const expansion = ref<Record<string, boolean>>({});
const searchExpansion = ref<Record<string, boolean>>({});

const kinds = [
  ["llm", "大语言模型", "Language"], ["tts", "语音合成", "Speech synthesis"],
  ["asr", "语音识别", "Transcription"], ["speaker", "说话人识别", "Speaker recognition"],
  ["image", "图像生成", "Image generation"], ["video", "视频生成", "Video generation"],
  ["search", "联网搜索", "Web search"]
];
const providerNames: Record<string, string> = {
  "codex-subscription": "Codex", "grok-subscription": "Grok", "workbuddy-http": "WorkBuddy",
  "dashscope-qwen": "DashScope · Qwen", "local-tts": "RabiSpeech",
  "faster-whisper": "Faster Whisper", comfyui: "ComfyUI", autodl: "AutoDL"
};
const ids = computed(() => new Set(selected.value));
const searchTerms = computed(() => (query.value ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean));

const sections = computed(() => {
  const catalog = [...new Map(props.catalog.map(model => [model.id, model])).values()];
  const known = new Set(kinds.map(([id]) => id));
  const otherKinds = [...new Set(catalog.map(model => model.kind ?? "video"))].filter(id => !known.has(id));
  return [...kinds, ...otherKinds.map(id => [id, id, id])].flatMap(([id, zh, en]) => {
    const models = catalog.filter(model => (model.kind ?? "video") === id);
    if (!models.length) return [];
    const groups = new Map<string, ApiModel[]>();
    for (const model of models) {
      const provider = model.provider ?? "";
      if (!groups.has(provider)) groups.set(provider, []);
      groups.get(provider)!.push(model);
    }
    return [{
      id, title: label(zh, en),
      ready: models.filter(model => model.ready).map(model => model.id),
      modelIds: models.map(model => model.id),
      groups: [...groups].map(([provider, rows]) => {
        const names = new Map<string, number>();
        rows.forEach(row => names.set(row.name, (names.get(row.name) ?? 0) + 1));
        return {
          provider, key: `${id}/${provider}`,
          title: providerNames[provider] ?? (provider === "compatible" ? label("兼容 API", "Compatible API") : provider),
          ready: rows.filter(model => model.ready).map(model => model.id),
          modelIds: rows.map(model => model.id),
          models: rows.map(model => ({ ...model, duplicateName: (names.get(model.name) ?? 0) > 1 }))
            .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
        };
      }).sort((a, b) => a.title.localeCompare(b.title))
    }];
  });
});

const matches = computed(() => sections.value.map(section => ({
  ...section,
  groups: section.groups.flatMap(group => {
    const models = group.models.filter(model => {
      const text = `${section.title} ${section.id} ${group.title} ${group.provider} ${model.name} ${model.id}`.toLowerCase();
      return searchTerms.value.every(term => text.includes(term));
    });
    return models.length ? [{ ...group, models }] : [];
  })
})));
const active = computed(() => matches.value.find(section => section.id === category.value));
const activeMode = computed(() => modes.value[category.value] ?? "off");
const modeOptions = computed(() => [
  { id: "all", title: label("全量授权", "Allow all") },
  { id: "custom", title: label("指定模型", "Choose models") },
  { id: "off", title: label("禁用", "Disable") }
] as const);

watch(matches, sections => {
  const current = sections.find(section => section.id === category.value);
  if (!current || (searchTerms.value.length && !current.groups.length)) {
    category.value = sections.find(section => section.groups.length)?.id ?? current?.id ?? sections[0]?.id ?? "";
  }
}, { immediate: true });
watch(query, () => { searchExpansion.value = {}; });

function selectedCount(modelIds: string[]) {
  return modelIds.filter(id => ids.value.has(id)).length;
}

function replaceSelection(targets: string[], enabled: string[]) {
  const next = new Set(selected.value);
  targets.forEach(id => next.delete(id));
  enabled.forEach(id => next.add(id));
  selected.value = [...next];
}

function setMode(mode: GrantMode) {
  const section = active.value;
  if (!section) return;
  modes.value[section.id] = mode;
  if (mode !== "custom") replaceSelection(section.modelIds, mode === "all" ? section.ready : []);
}

function setModels(targets: string[], enabled: string[]) {
  modes.value[category.value] = "custom";
  replaceSelection(targets, enabled);
}

function isExpanded(key: string) {
  if (searchTerms.value.length) return searchExpansion.value[key] ?? true;
  return expansion.value[key] ?? (active.value?.groups.find(group => group.provider)?.key === key);
}

function toggleGroup(key: string) {
  const target = searchTerms.value.length ? searchExpansion.value : expansion.value;
  target[key] = !isExpanded(key);
}
</script>

<template>
  <section class="permissions" :aria-labelledby="`${componentId}-heading`">
    <div class="permissions-heading">
      <h3 :id="`${componentId}-heading`">{{ label("授权模型", "Allowed models") }}</h3>
      <v-text-field v-model="query" class="permissions-search" prepend-inner-icon="mdi-magnify"
        :label="label('搜索服务类型、提供商或模型', 'Search services, providers or models')"
        variant="outlined" density="compact" hide-details clearable />
    </div>
    <v-tabs v-model="category" class="permissions-tabs" color="primary" density="compact" show-arrows
      :aria-label="label('模型服务类型', 'Model service type')">
      <v-tab v-for="section in matches" :id="`${componentId}-tab-${section.id}`" :key="section.id" :value="section.id"
        :aria-controls="`${componentId}-panel-${section.id}`">
        {{ section.title }}<span v-if="selectedCount(section.modelIds)" class="tab-count">{{ selectedCount(section.modelIds) }}</span>
      </v-tab>
    </v-tabs>
    <div v-if="active" :id="`${componentId}-panel-${active.id}`" class="permissions-panel" role="tabpanel"
      :aria-labelledby="`${componentId}-tab-${active.id}`">
      <div class="permissions-mode">
        <v-btn-toggle :model-value="activeMode" mandatory divided density="compact" color="primary" variant="outlined"
          :aria-label="label('本类授权范围', 'Service access')" @update:model-value="setMode">
          <v-btn v-for="mode in modeOptions" :key="mode.id" :value="mode.id"
            :disabled="disabled || (mode.id === 'all' && !active.ready.length)">{{ mode.title }}</v-btn>
        </v-btn-toggle>
        <span v-if="activeMode === 'all'" class="mode-note">
          {{ label("已选取全量授权时可用的模型。", "Includes the models available when Allow all was selected.") }}
        </span>
      </div>
      <div class="permissions-list">
        <p v-if="!active.groups.length" class="permissions-empty" role="status">{{ label("没有匹配的模型", "No matching models") }}</p>
        <div v-for="(group, index) in active.groups" :key="group.key" class="provider-group">
          <div v-if="group.provider" class="provider-header">
            <button type="button" class="provider-fold" :aria-expanded="isExpanded(group.key)"
              :aria-controls="`${componentId}-group-${index}`" @click="toggleGroup(group.key)">
              <v-icon size="20" :icon="isExpanded(group.key) ? 'mdi-chevron-down' : 'mdi-chevron-right'" />
              <strong>{{ group.title }}</strong>
              <span class="provider-count">{{ selectedCount(group.modelIds) }} / {{ group.ready.length }}</span>
            </button>
            <v-switch :model-value="group.ready.length > 0 && selectedCount(group.ready) === group.ready.length"
              :indeterminate="selectedCount(group.ready) > 0 && selectedCount(group.ready) < group.ready.length"
              :disabled="disabled || !group.ready.length" :aria-label="label(`授权 ${group.title} 的全部模型`, `Allow all ${group.title} models`)"
              color="primary" density="compact" hide-details @update:model-value="on => setModels(group.modelIds, on ? group.ready : [])" />
          </div>
          <div v-if="!group.provider || isExpanded(group.key)" :id="`${componentId}-group-${index}`"
            :class="{ 'provider-models': group.provider }">
            <label v-for="model in group.models" :key="model.id" class="model-row" :class="{ 'model-unavailable': !model.ready }">
              <span class="model-description">
                <span>{{ model.name }}</span>
                <small v-if="model.duplicateName" class="model-id" :title="model.id">{{ model.id }}</small>
                <small v-if="!model.ready">{{ label("未就绪", "Not ready") }}</small>
              </span>
              <v-switch :model-value="ids.has(model.id)" :disabled="disabled || (!model.ready && !ids.has(model.id))"
                :aria-label="model.duplicateName ? `${model.name} · ${model.id}` : model.name"
                color="primary" density="compact" hide-details @update:model-value="on => setModels([model.id], on ? [model.id] : [])" />
            </label>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.permissions { min-width: 0; display: grid; gap: 10px; }
.permissions-heading { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.permissions-heading h3 { margin: 0; color: var(--rr-heading); font-size: var(--rr-text-lg); }
.permissions-search { flex: 0 1 24rem; min-width: 0; }
.permissions-tabs { border-bottom: 1px solid var(--rr-border); }
.tab-count { margin-inline-start: 6px; font-size: var(--rr-text-xs); }
.permissions-panel { min-width: 0; display: grid; gap: 10px; }
.permissions-mode { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.mode-note, .provider-count, .model-description small { color: var(--rr-muted); font-size: var(--rr-text-xs); }
.permissions-list { max-height: min(340px, 40dvh); overflow: auto; scrollbar-gutter: stable; display: grid; gap: 6px; }
.provider-group { border: 1px solid var(--rr-border); border-radius: 8px; background: var(--rr-surface); min-width: 0; }
.provider-header, .model-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding-inline-end: 10px; }
.provider-fold { flex: 1; min-width: 0; text-align: start; display: flex; align-items: center; gap: 8px; padding: 8px; min-height: 44px; }
.provider-fold strong, .model-description { min-width: 0; overflow-wrap: anywhere; }
.provider-count { white-space: nowrap; }
.provider-models { margin-inline-start: 16px; border-inline-start: 1px solid var(--rr-border); }
.model-row { min-height: 44px; padding-inline-start: 12px; border-top: 1px solid var(--rr-border-soft); cursor: pointer; }
.model-row:hover, .provider-header:hover { background: var(--rr-subtle); }
.model-unavailable { cursor: default; }
.model-description { display: grid; padding-block: 6px; }
.model-id { overflow-wrap: anywhere; }
.model-row :deep(.v-switch), .provider-header :deep(.v-switch) { flex: 0 0 auto; }
.permissions-empty { margin: 8px 0; color: var(--rr-muted); }
@media (max-width: 520px) {
  .permissions-search { flex-basis: 100%; }
  .permissions-list { max-height: none; }
  .permissions-mode :deep(.v-btn) { padding-inline: 10px; min-width: 0; }
}
</style>

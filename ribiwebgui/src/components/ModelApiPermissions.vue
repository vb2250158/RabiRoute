<script setup lang="ts">
import { computed, ref, useId, watch } from "vue";
import { useI18n } from "../i18n/index";

type ApiModel = { id: string; name: string; ready: boolean; kind?: string; provider?: string };

const props = defineProps<{ catalog: ApiModel[]; disabled?: boolean }>();
const selected = defineModel<string[]>({ required: true });
const { isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const componentId = useId();
const query = ref("");
const draftIds = ref(new Set(selected.value));
const pausedBranches = ref(new Set<string>());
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

const matches = computed(() => sections.value.flatMap(section => {
  const groups = section.groups.flatMap(group => {
    const models = group.models.filter(model => {
      const text = `${section.title} ${section.id} ${group.title} ${group.provider} ${model.name} ${model.id}`.toLowerCase();
      return searchTerms.value.every(term => text.includes(term));
    });
    return models.length ? [{ ...group, models }] : [];
  });
  return groups.length ? [{ ...section, groups }] : [];
}));
const firstSection = computed(() => sections.value[0]);
const firstProvider = computed(() => firstSection.value?.groups.find(group => group.provider));
const effectiveIds = computed(() => sections.value.flatMap(section => {
  if (pausedBranches.value.has(section.id)) return [];
  return section.groups.flatMap(group => pausedBranches.value.has(group.key)
    ? []
    : group.ready.filter(id => draftIds.value.has(id)));
}));

watch(effectiveIds, ids => { selected.value = ids; }, { immediate: true });
watch(query, () => { searchExpansion.value = {}; });

function selectedCount(modelIds: string[]) {
  return modelIds.filter(id => draftIds.value.has(id)).length;
}

function setModelSelection(targets: string[], enabled: string[]) {
  const next = new Set(draftIds.value);
  targets.forEach(id => next.delete(id));
  enabled.forEach(id => next.add(id));
  draftIds.value = next;
}

function setBranchEnabled(key: string, enabled: boolean) {
  if (enabled) pausedBranches.value.delete(key);
  else pausedBranches.value.add(key);
}

function isExpanded(key: string) {
  if (searchTerms.value.length) return searchExpansion.value[key] ?? true;
  return expansion.value[key] ?? (firstSection.value?.id === key || firstProvider.value?.key === key);
}

function toggleBranch(key: string) {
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
    <p v-if="!matches.length" class="permissions-empty" role="status">{{ label("没有匹配的模型", "No matching models") }}</p>
    <div v-for="section in matches" :key="section.id" class="service-branch">
      <div class="service-header">
        <button type="button" class="branch-fold" :aria-expanded="isExpanded(section.id)"
          :aria-controls="`${componentId}-service-${section.id}`" @click="toggleBranch(section.id)">
          <v-icon size="20" :icon="isExpanded(section.id) ? 'mdi-chevron-down' : 'mdi-chevron-right'" />
          <strong>{{ section.title }}</strong>
          <span class="grant-count">
            {{ pausedBranches.has(section.id) ? label("已停用", "Paused") : `${selectedCount(section.modelIds)} / ${section.ready.length}` }}
          </span>
        </button>
        <div class="service-actions">
          <v-btn size="small" variant="tonal" color="primary"
            :aria-label="label(`${section.title}：全部激活`, `${section.title}: Enable all`)"
            :disabled="disabled || selectedCount(section.ready) === section.ready.length"
            @click="setModelSelection(section.modelIds, section.ready)">{{ label("全部激活", "Enable all") }}</v-btn>
          <v-btn size="small" variant="text" :aria-label="label(`${section.title}：全部禁用`, `${section.title}: Disable all`)"
            :disabled="disabled || !selectedCount(section.modelIds)"
            @click="setModelSelection(section.modelIds, [])">{{ label("全部禁用", "Disable all") }}</v-btn>
          <v-switch :model-value="!pausedBranches.has(section.id)" :disabled="disabled"
            :aria-label="label(`启用 ${section.title} 授权`, `Enable ${section.title} permissions`)"
            color="primary" density="compact" hide-details @update:model-value="on => setBranchEnabled(section.id, Boolean(on))" />
        </div>
      </div>
      <div v-if="isExpanded(section.id)" :id="`${componentId}-service-${section.id}`" class="service-children">
        <div v-for="group in section.groups" :key="group.key" class="provider-branch">
          <div v-if="group.provider" class="provider-header">
            <button type="button" class="branch-fold" :aria-expanded="isExpanded(group.key)"
              :aria-controls="`${componentId}-provider-${group.key}`" @click="toggleBranch(group.key)">
              <v-icon size="20" :icon="isExpanded(group.key) ? 'mdi-chevron-down' : 'mdi-chevron-right'" />
              <strong>{{ group.title }}</strong>
              <span class="grant-count">
                {{ pausedBranches.has(group.key) ? label("已停用", "Paused") : `${selectedCount(group.modelIds)} / ${group.ready.length}` }}
              </span>
            </button>
            <v-switch :model-value="!pausedBranches.has(group.key)" :disabled="disabled"
              :aria-label="label(`启用 ${group.title} 授权`, `Enable ${group.title} permissions`)"
              color="primary" density="compact" hide-details @update:model-value="on => setBranchEnabled(group.key, Boolean(on))" />
          </div>
          <div v-if="!group.provider || isExpanded(group.key)" :id="`${componentId}-provider-${group.key}`"
            class="model-list" :class="{ 'provider-models': group.provider }">
            <label v-for="model in group.models" :key="model.id" class="model-row" :class="{ 'model-unavailable': !model.ready }">
              <span class="model-description">
                <span>{{ model.name }}</span>
                <small v-if="model.duplicateName" class="model-id" :title="model.id">{{ model.id }}</small>
                <small v-if="!model.ready">{{ label("未就绪", "Not ready") }}</small>
              </span>
              <v-switch :model-value="draftIds.has(model.id)" :disabled="disabled || (!model.ready && !draftIds.has(model.id))"
                :aria-label="model.duplicateName ? `${model.name} · ${model.id}` : model.name"
                color="primary" density="compact" hide-details @update:model-value="on => setModelSelection([model.id], on ? [model.id] : [])" />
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
.grant-count, .model-description small { color: var(--rr-muted); font-size: var(--rr-text-xs); }
.service-branch, .model-list, .service-children { display: grid; min-width: 0; gap: 6px; }
.service-branch { border: 1px solid var(--rr-border); border-radius: 8px; background: var(--rr-surface); padding: 6px; }
.service-header, .provider-header, .model-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; border-radius: 6px; }
.service-header { background: var(--rr-subtle); padding-inline-end: 6px; }
.service-actions { display: flex; align-items: center; gap: 2px; flex: 0 0 auto; }
.branch-fold { flex: 1; min-width: 0; text-align: start; display: flex; align-items: center; gap: 6px; padding: 6px; min-height: 44px; }
.branch-fold strong, .model-description { min-width: 0; overflow-wrap: anywhere; }
.grant-count { white-space: nowrap; }
.service-children { margin-inline-start: 18px; }
.provider-header, .model-row { border: 1px solid var(--rr-border); padding-inline-end: 8px; }
.provider-models { margin-block-start: 6px; margin-inline-start: 18px; }
.model-row { min-height: 42px; padding-inline-start: 10px; cursor: pointer; }
.model-row:hover, .provider-header:hover { background: var(--rr-subtle); }
.model-unavailable { cursor: default; }
.model-description { display: grid; padding-block: 6px; }
.model-id { overflow-wrap: anywhere; }
.permissions :deep(.v-switch) { flex: 0 0 auto; }
.permissions-empty { margin: 8px 0; color: var(--rr-muted); }
@media (max-width: 520px) {
  .permissions-search { flex-basis: 100%; }
  .service-actions :deep(.v-btn) { padding-inline: 6px; min-width: 0; }
  .service-header .grant-count { display: none; }
  .branch-fold { flex-wrap: wrap; gap: 2px 4px; }
  .service-children, .provider-models { margin-inline-start: 10px; }
}
</style>

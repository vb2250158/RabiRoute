<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import AgentAvatar from "../../../../../ribiwebgui/src/components/AgentAvatar.vue";
import { previewAccessDenied } from "../../../../../ribiwebgui/src/readPreviewCache";
import { cachedWorkbenchChatModels, readWorkbenchChatModels, type WorkbenchAgentEntry, type WorkbenchAgentSelection } from "./workbenchAgentCatalog";
import { cachedWorkbenchCliModels, cliPreviewAccessDenied, readWorkbenchCliModels } from "./workbenchReadPreviews";

type Selection = Exclude<WorkbenchAgentSelection, { kind: "session" }>;
type Model = { id: string; label: string; modelId?: string; accountUsername?: string; selection: Selection };
type Provider = { id: string; label: string; detail: string; icon: string; agent?: string; models: Model[] };
const apiProviderAgents = new Map([
  ["api-family:workbuddy", "workbuddy"],
  ["api-family:codex", "codex"],
  ["api-family:grok", "grokBot"],
]);

const props = defineProps<{ modelValue?: WorkbenchAgentSelection; label?: string; agentOnly?: boolean }>();
const emit = defineEmits<{ "update:modelValue": [selection: Selection] }>();
const open = ref(false);
const search = ref("");
const browsing = ref("");
const api = ref<WorkbenchAgentEntry[]>(cachedWorkbenchChatModels() ?? []);
const cli = ref(cachedWorkbenchCliModels() ?? []);
const apiPreview = ref(api.value.length > 0);
const cliPreview = ref(cli.value.length > 0);
const errors = ref<string[]>([]);
const loading = ref(false);
const controller = new AbortController();
let lastLoadedAt = 0;

async function loadModels() {
  if (loading.value) return;
  loading.value = true;
  errors.value = [];
  await Promise.all([
    !props.agentOnly && readWorkbenchChatModels(controller.signal).then(rows => {
      api.value = rows;
      apiPreview.value = false;
    }, error => {
      if (previewAccessDenied(error?.status)) api.value = [];
      if (!controller.signal.aborted) errors.value.push("无法读取已登记的 API 模型。");
    }),
    readWorkbenchCliModels(controller.signal).then(rows => {
      cli.value = rows;
      cliPreview.value = false;
    }, error => {
      if (cliPreviewAccessDenied(error)) cli.value = [];
      if (!controller.signal.aborted) errors.value.push("无法读取本机 CLI 模型。");
    }),
  ]);
  lastLoadedAt = Date.now();
  loading.value = false;
}
onMounted(() => void loadModels());
onBeforeUnmount(() => controller.abort());

const providers = computed<Provider[]>(() => {
  const groups = new Map<string, Provider>();
  for (const row of props.agentOnly ? [] : api.value) {
    if (!row.modelProvider) continue;
    const id = `api:${row.modelProvider.id}`;
    let provider = groups.get(id);
    if (!provider) {
      const groupId = row.modelProvider.id;
      const icon = groupId.startsWith("api-family:OpenCode:") ? "mdi-code-braces" : "mdi-api";
      provider = { id, label: row.modelProvider.label, detail: "", icon, agent: apiProviderAgents.get(groupId), models: [] };
      groups.set(id, provider);
    }
    provider.models.push({
      id: row.key, label: row.label, modelId: row.detail, accountUsername: row.accountUsername,
      selection: { kind: "model-service", id: row.provider },
    });
  }
  for (const row of cli.value) {
    if (!row.ready || (props.agentOnly && row.workbenchTextModel === 1)) continue;
    const id = `cli:${row.id}`;
    const models: Model[] = row.models.map(model => ({
      id: `${id}:${model.id}`, label: model.label, modelId: model.id,
      selection: { kind: "cli", provider: row.id, model: model.id },
    }));
    if (row.workbenchTextModel !== 1) {
      const defaultName = row.models.find(model => model.id === row.defaultModel)?.label || row.defaultModel;
      models.unshift({
        id: `${id}:`,
        label: defaultName ? `${defaultName}（默认）` : `${row.label}（跟随默认）`,
        modelId: row.defaultModel,
        selection: { kind: "cli", provider: row.id },
      });
    }
    groups.set(id, { id, label: row.label, detail: "本机 CLI", icon: "mdi-console", agent: row.id === "opencode" ? undefined : row.id, models });
  }
  return [...groups.values()];
});

const selectedId = computed(() => {
  const selection = props.modelValue;
  if (selection?.kind === "cli") return `cli:${selection.provider}:${selection.model ?? ""}`;
  return selection?.kind === "model-service" ? `model-service:${selection.id}` : "";
});
const selectedProvider = computed(() => providers.value.find(provider => provider.models.some(model => model.id === selectedId.value)));
const selectedModel = computed(() => selectedProvider.value?.models.find(row => row.id === selectedId.value));
const triggerLabel = computed(() => {
  if (selectedModel.value) return selectedModel.value.label;
  const selection = props.modelValue;
  if (selection?.kind === "cli") {
    const provider = cli.value.find(row => row.id === selection.provider);
    return selection.model || `${provider?.label || selection.provider}（跟随默认）`;
  }
  return selection?.kind === "model-service" ? "已选 API 模型" : props.label ?? "选择文本模型";
});
const triggerTitle = computed(() => [triggerLabel.value, selectedModel.value?.accountUsername].filter(Boolean).join("\n"));
const filtered = computed(() => {
  const term = search.value.trim().toLowerCase();
  if (!term) return providers.value;
  return providers.value.flatMap(provider => {
    if (`${provider.label} ${provider.detail}`.toLowerCase().includes(term)) return [provider];
    const models = provider.models.filter(model =>
      [model.label, model.modelId, model.accountUsername].some(value => value?.toLowerCase().includes(term)));
    return models.length ? [{ ...provider, models }] : [];
  });
});
const activeProvider = computed(() =>
  filtered.value.find(provider => provider.id === browsing.value)
  ?? filtered.value.find(provider => provider.id === selectedProvider.value?.id)
  ?? filtered.value[0],
);
const activePreview = computed(() => activeProvider.value?.id.startsWith("api:") ? apiPreview.value : cliPreview.value);

function toggle(next: boolean) {
  open.value = next;
  if (!next) return;
  if (Date.now() - lastLoadedAt >= 30_000) void loadModels();
  search.value = "";
  browsing.value = selectedProvider.value?.id ?? "";
}
function choose(model: Model) {
  emit("update:modelValue", model.selection);
  open.value = false;
}
</script>

<template>
  <v-menu :model-value="open" :close-on-content-click="false" location="bottom start" @update:model-value="toggle">
    <template #activator="{ props: menu }">
      <button v-bind="menu" type="button" class="settings-trigger text-model-trigger" :aria-label="`${label ?? '文本生成模型'}，${triggerTitle}`" :title="triggerTitle">
        <span class="text-model-selection">
          <span>{{ triggerLabel }}</span>
          <small v-if="selectedModel?.accountUsername">{{ selectedModel.accountUsername }}</small>
        </span>
        <v-icon icon="mdi-chevron-down" size="14" />
      </button>
    </template>
    <v-card class="text-model-menu">
      <v-text-field v-model="search" aria-label="搜索提供商或模型" placeholder="搜索提供商或模型"
        prepend-inner-icon="mdi-magnify" variant="outlined" density="compact" hide-details autofocus />
      <v-progress-linear v-if="loading && !providers.length" indeterminate aria-label="正在读取模型" />
      <div v-if="filtered.length" class="text-model-columns">
        <v-list density="compact" aria-label="提供商" class="text-model-list">
          <v-list-subheader>提供商</v-list-subheader>
          <v-list-item v-for="provider in filtered" :key="provider.id" :title="provider.label" :subtitle="provider.detail" class="text-model-provider"
            :active="activeProvider?.id === provider.id" color="primary" append-icon="mdi-chevron-right" @click="browsing = provider.id">
            <template #prepend>
              <span class="text-model-leading-icon" aria-hidden="true">
                <AgentAvatar v-if="provider.agent" :provider="provider.agent" :size="22" />
                <v-icon v-else :icon="provider.icon" size="18" />
              </span>
            </template>
          </v-list-item>
        </v-list>
        <v-list density="compact" aria-label="模型" class="text-model-list">
          <v-list-subheader>模型</v-list-subheader>
          <v-list-subheader v-if="activePreview">上次读取</v-list-subheader>
          <v-list-item v-for="model in activeProvider?.models ?? []" :key="model.id" :title="model.label" :subtitle="model.accountUsername"
            :active="model.id === selectedId" :disabled="activePreview" class="text-model-option" color="primary" @click="choose(model)">
            <template #prepend>
              <span class="text-model-leading-icon" aria-hidden="true"><v-icon icon="mdi-brain" size="17" /></span>
            </template>
          </v-list-item>
        </v-list>
      </div>
      <p v-else-if="!loading && !errors.length" class="text-model-message" role="status">{{ search.trim() ? "没有匹配的模型。" : "没有可用的文本模型。" }}</p>
      <div v-if="errors.length" class="text-model-message" role="status">
        {{ errors.join(" ") }} <v-btn size="small" variant="text" @click="loadModels">重试</v-btn>
      </div>
    </v-card>
  </v-menu>
</template>

<style scoped>
.text-model-trigger { min-width: 0; max-width: 100%; }
.text-model-selection { display: grid; min-width: 0; text-align: start; }
.text-model-selection > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.text-model-leading-icon { display: grid; place-items: center; width: 22px; margin-inline-end: 8px; }
.text-model-list .text-model-provider { padding-inline: 8px; }
.text-model-provider :deep(.v-list-item__append .v-list-item__spacer) { width: 4px; }
.text-model-provider :deep(.v-list-item-title) { white-space: normal; overflow-wrap: anywhere; }
.text-model-option :deep(.v-list-item-subtitle) { display: block; white-space: normal; overflow-wrap: anywhere; }
.text-model-menu { width: min(550px, calc(100vw - 24px)); padding: 8px; }
.text-model-columns { display: grid; grid-template-columns: minmax(0, 42fr) minmax(0, 58fr); gap: 8px; }
.text-model-list { min-width: 0; max-height: min(320px, 42vh); overflow-y: auto; }
.text-model-list + .text-model-list { border-inline-start: 1px solid var(--rr-border); }
.text-model-message { padding: 8px; color: var(--rr-muted); font-size: 13px; }
@media (max-width: 480px) {
  .text-model-columns { grid-template-columns: 1fr; gap: 0; }
  .text-model-list { max-height: 24vh; }
  .text-model-list + .text-model-list { border-inline-start: 0; border-block-start: 1px solid var(--rr-border); }
}
</style>

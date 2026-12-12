<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import AgentAvatar from "../../../../../ribiwebgui/src/components/AgentAvatar.vue";
import WorkbenchTargetMenu from "./WorkbenchTargetMenu.vue";
import { previewAccessDenied } from "../../../../../ribiwebgui/src/readPreviewCache";
import { cachedLocalCliTextProviders, readLocalCliProviders } from "../../../../../ribiwebgui/src/localCliCatalog";
import { cachedWorkbenchChatModels, readWorkbenchChatModels, type WorkbenchAgentEntry, type WorkbenchAgentSelection } from "./workbenchAgentCatalog";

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
const cli = ref(cachedLocalCliTextProviders() ?? []);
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
    readLocalCliProviders(false, true).then(rows => {
      if (controller.signal.aborted) return;
      cli.value = rows;
      cliPreview.value = false;
    }, error => {
      if (controller.signal.aborted) return;
      if (previewAccessDenied(error?.status)) cli.value = [];
      errors.value.push("无法读取本机 CLI 模型。");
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
  <WorkbenchTargetMenu :open="open" v-model:search="search" :label="`${label ?? '文本生成模型'}，${triggerTitle}`"
    :title="triggerTitle" search-label="搜索提供商或模型" @update:open="toggle">
    <template #selection>
      <span>{{ triggerLabel }}</span>
      <small v-if="selectedModel?.accountUsername">{{ selectedModel.accountUsername }}</small>
    </template>
    <template #sources>
      <v-progress-linear v-if="loading && !providers.length" indeterminate aria-label="正在读取模型" />
          <v-list-subheader>提供商</v-list-subheader>
          <v-list-item v-for="provider in filtered" :key="provider.id" :title="provider.label" :subtitle="provider.detail" class="text-model-provider"
            :active="activeProvider?.id === provider.id" color="primary" append-icon="mdi-chevron-right" link @click="browsing = provider.id">
            <template #prepend>
              <span class="text-model-leading-icon" aria-hidden="true">
                <AgentAvatar v-if="provider.agent" :provider="provider.agent" :size="22" />
                <v-icon v-else :icon="provider.icon" size="18" />
              </span>
            </template>
          </v-list-item>
    </template>
    <template #choices>
          <v-list-subheader>模型</v-list-subheader>
          <v-list-subheader v-if="activePreview">上次读取</v-list-subheader>
          <v-list-item v-for="model in activeProvider?.models ?? []" :key="model.id" :title="model.label" :subtitle="model.accountUsername"
            :active="model.id === selectedId" :disabled="activePreview" class="text-model-option" color="primary" link @click="choose(model)">
            <template #prepend>
              <span class="text-model-leading-icon" aria-hidden="true"><v-icon icon="mdi-brain" size="17" /></span>
            </template>
          </v-list-item>
          <p v-if="!filtered.length && !loading && !errors.length" class="text-model-message" role="status">{{ search.trim() ? "没有匹配的模型。" : "没有可用的文本模型。" }}</p>
    </template>
    <template #footer>
      <div v-if="errors.length" class="text-model-message" role="status">
        {{ errors.join(" ") }} <v-btn size="small" variant="text" @click="loadModels">重试</v-btn>
      </div>
    </template>
  </WorkbenchTargetMenu>
</template>

<style scoped>
.text-model-leading-icon { display: grid; place-items: center; width: 22px; margin-inline-end: 8px; }
.text-model-provider { padding-inline: 8px; }
.text-model-provider :deep(.v-list-item__append .v-list-item__spacer) { width: 4px; }
.text-model-provider :deep(.v-list-item-title) { white-space: normal; overflow-wrap: anywhere; }
.text-model-option :deep(.v-list-item-subtitle) { display: block; white-space: normal; overflow-wrap: anywhere; }
.text-model-message { padding: 8px; color: var(--rr-muted); font-size: 13px; }
</style>

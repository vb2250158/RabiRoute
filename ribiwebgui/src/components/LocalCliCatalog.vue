<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "../i18n/index";
import { cachedLocalCliProviders, readLocalCliProviders, type LocalCliProvider } from "../localCliCatalog";
import { managerEventSource } from "../managerApi";
import { pageRefreshEvent } from "../pageRefreshEvent";
import type { CliModelLibraryRow, ModelLibraryCapability } from "./modelLibraryPresentation";
import ModelUsage from "./ModelUsage.vue";
import ModelQuota from "./ModelQuota.vue";

const props = defineProps<{ focusOnOpen: boolean; search: string }>();
defineSlots<{ default(props: { rows: CliModelLibraryRow[]; loading: boolean; details: (id: string, modelId?: string) => void }): unknown }>();
const { isEnglish } = useI18n();
const panel = ref<HTMLElement>();
const providers = ref<LocalCliProvider[]>(cachedLocalCliProviders() ?? []);
const loading = ref(false);
const refreshing = ref(false);
const failed = ref(false);
let events: EventSource | undefined;
let pendingReload: "read" | "refresh" | undefined;
const copy = computed(() => isEnglish.value ? {
  checking: "Checking local CLIs…",
  failed: "Could not check local CLIs.",
  empty: "No local CLIs are listed.",
  ready: "Launch check passed",
  missing: "Not detected",
  cannotLaunch: "Launch check failed",
  install: "Official installation",
  account: "Account access is verified by the connection test.",
  models: "Models",
  close: "Close",
} : {
  checking: "正在检测本机 CLI…",
  failed: "暂时无法检测本机 CLI。",
  empty: "没有可检测的本机 CLI。",
  ready: "启动检查通过",
  missing: "本机未检测到",
  cannotLaunch: "启动检查失败",
  install: "官方安装",
  account: "账号能否使用，以实际连接测试为准。",
  models: "模型",
  close: "关闭",
});
const activeId = ref("");
const active = computed(() => providers.value.find(cli => cli.id === activeId.value));
const selectedModel = ref("");
const rows = computed<CliModelLibraryRow[]>(() => {
  const search = props.search.trim().toLocaleLowerCase();
  const matches = (value: string) => value.toLocaleLowerCase().includes(search);
  return providers.value.flatMap(cli => {
    const providerMatches = matches(cli.label) || matches(cli.id);
    const models = providerMatches ? cli.models : cli.models.filter(model => matches(model.label) || matches(model.id));
    if (!providerMatches && !models.length) return [];
    return [{
      id: cli.id, name: cli.label, runtime: cliStatus(cli), runtimeIcon: "mdi-console",
      modelCount: modelCountLabel(cli),
      models, size: "—", sourceUrl: cli.installUrl, abilities: cliAbilities(cli),
    }];
  });
});

function modelCountLabel(cli: LocalCliProvider): string {
  const count = cli.models.length;
  if (cli.id === "workbuddy" && count > 0 && !cli.models.some(model => model.desktopAuthorized)) {
    return isEnglish.value ? `CLI startup list · ${count}` : `CLI 启动清单 · ${count} 项`;
  }
  return isEnglish.value ? `${count} ${count === 1 ? "model" : "models"}` : `${count} 个模型`;
}

function cliAbilities(cli: LocalCliProvider): ModelLibraryCapability[] {
  const provider = cli.id;
  const capability = (id: string, icon: string, zh: string, en: string, zhDescription: string, enDescription: string) =>
    ({ id, icon, label: isEnglish.value ? en : zh, description: isEnglish.value ? enDescription : zhDescription });
  const dialogue = capability("dialogue", "mdi-chat-processing-outline", "文字对话", "Text dialogue",
    "可在语音助手或工作台 Agent 节点选择这个本机 CLI 提供的模型。",
    "Choose a model from this CLI in Voice Assistant or a Workbench Agent node.");
  if (provider !== "workbuddy" && provider !== "codex") return [dialogue];
  const abilities: ModelLibraryCapability[] = [
    dialogue,
    capability("rabi-tools", "mdi-tools", "Rabi 工具", "Rabi tools",
      "通过语音助手调用已启用的 Rabi 工具，例如查询计划和聊天记录。可用操作取决于当前插件和权限。",
      "Call enabled Rabi tools from Voice Assistant, such as plan and chat history lookup. Available operations depend on plugins and permissions."),
    capability("workspace-files", "mdi-folder-edit-outline", "工作台文件操作", "Workbench files",
      "工作台 Agent 节点可在该工作区读取和编辑文件，范围取决于节点权限。",
      "A Workbench Agent node can read and edit files in its workspace, subject to the node’s permissions."),
  ];
  if (provider === "workbuddy") abilities.splice(1, 0,
    capability("web-search", "mdi-web", "联网搜索", "Web search",
      "语音助手选择跟随对话模型搜索时，使用本机登录的 WorkBuddy 自带搜索。",
      "When Voice Assistant follows its chat model for search, it uses WorkBuddy’s built-in search through the local account."));
  if (cli.imageModels?.length) abilities.splice(provider === "workbuddy" ? 2 : 1, 0, {
    ...capability("image-generation", "mdi-image-plus-outline", "原生生图", "Built-in image generation",
      "在工作台的图片节点选择此 CLI 提供的生图模型，生成结果会直接出现在画布上。",
      "Select this CLI’s image model in a Workbench image node. The generated image appears on the canvas."),
    detail: cli.imageModels.map(model => model.label).join(" · "),
  });
  return abilities;
}

function details(id: string, modelId = "") {
  activeId.value = id;
  selectedModel.value = modelId;
}

async function load(refresh = false) {
  if (loading.value) {
    if (refresh && !refreshing.value) pendingReload = "refresh";
    if (!refresh) pendingReload ??= "read";
    return;
  }
  loading.value = true;
  refreshing.value = refresh;
  failed.value = false;
  try {
    providers.value = await readLocalCliProviders(refresh, true);
  } catch {
    providers.value = cachedLocalCliProviders() ?? [];
    failed.value = true;
  } finally {
    loading.value = false;
    refreshing.value = false;
    const reload = pendingReload;
    pendingReload = undefined;
    if (reload && events) void load(reload === "refresh");
  }
}

function cliStatus(cli: LocalCliProvider) {
  if (!cli.installed) return copy.value.missing;
  if (!cli.ready) return copy.value.cannotLaunch;
  return copy.value.ready;
}

function refreshFromPage() {
  void load(true);
}

onMounted(() => {
  events = managerEventSource("/api/events");
  events.addEventListener("ready", () => { if (!loading.value) void load(); });
  events.addEventListener("plugin_event", event => {
    try {
      const payload = JSON.parse(event.data);
      const update = payload?.data?.instanceId ? payload.data : payload;
      if (update?.instanceId === "manager:video" && update.name === "workbench.cli_catalog_changed") void load();
    } catch { /* The shared stream can carry other plugin events. */ }
  });
  window.addEventListener(pageRefreshEvent, refreshFromPage);
  void load();
});
onBeforeUnmount(() => {
  window.removeEventListener(pageRefreshEvent, refreshFromPage);
  events?.close();
  events = undefined;
});
watch(() => props.focusOnOpen, async focused => {
  if (!focused) return;
  await nextTick();
  panel.value?.focus({ preventScroll: true });
  panel.value?.scrollIntoView({ block: "nearest" });
}, { immediate: true, flush: "post" });
</script>

<template>
  <div ref="panel" class="cli-panel" tabindex="-1">
    <p v-if="refreshing || (loading && !providers.length)" role="status">{{ copy.checking }}</p>
    <v-alert v-else-if="failed" type="error" variant="tonal" density="compact">{{ copy.failed }}</v-alert>
    <p v-else-if="!providers.length">{{ copy.empty }}</p>
    <slot :rows="rows" :loading="loading" :details="details" />
  </div>
  <v-dialog :model-value="Boolean(active)" :aria-label="active?.label" max-width="600"
    @update:model-value="open => { if (!open) activeId = ''; }">
    <v-card v-if="active" :title="active.label" :subtitle="cliStatus(active)">
      <v-card-text class="cli-details">
        <p v-if="active.ready">{{ copy.account }}</p>
        <ModelQuota :key="active.id" :source="active.id === 'codex' ? 'codex' : undefined" />
        <v-autocomplete v-if="active.models.length" v-model="selectedModel" :items="active.models"
          item-title="label" item-value="id" :label="copy.models" />
        <ModelUsage v-if="selectedModel" kind="llm" :model-id="`cli:${active.id}:${selectedModel}`" />
      </v-card-text>
      <v-card-actions>
        <v-btn v-if="!active.installed && active.installUrl" :href="active.installUrl" variant="tonal"
          target="_blank" rel="noopener noreferrer">{{ copy.install }}</v-btn>
        <v-spacer />
        <v-btn @click="activeId = ''">{{ copy.close }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.cli-panel, .cli-details { display: grid; gap: 12px; min-width: 0; }
</style>

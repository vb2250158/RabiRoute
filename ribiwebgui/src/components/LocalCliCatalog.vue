<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { useI18n } from "../i18n/index";
import { cachedLocalCliProviders, readLocalCliProviders, type LocalCliProvider } from "../localCliCatalog";
import type { CliModelLibraryRow } from "./modelLibraryPresentation";
import ModelUsage from "./ModelUsage.vue";

const props = defineProps<{ focusOnOpen: boolean; search: string }>();
defineSlots<{ default(props: { rows: CliModelLibraryRow[]; loading: boolean; details: (id: string) => void }): unknown }>();
const { isEnglish } = useI18n();
const panel = ref<HTMLElement>();
const providers = ref<LocalCliProvider[]>(cachedLocalCliProviders() ?? []);
const loading = ref(false);
const failed = ref(false);
const copy = computed(() => isEnglish.value ? {
  checking: "Checking local CLIs…",
  failed: "Could not check local CLIs.",
  empty: "No local CLIs are listed.",
  ready: "Launch check passed",
  missing: "Not detected",
  cannotLaunch: "Launch check failed",
  install: "Official installation",
  refresh: "Check again",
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
  refresh: "重新检测",
  account: "账号能否使用，以实际连接测试为准。",
  models: "模型",
  close: "关闭",
});
const activeId = ref("");
const active = computed(() => providers.value.find(cli => cli.id === activeId.value));
const selectedModel = ref("");
const rows = computed<CliModelLibraryRow[]>(() => {
  const search = props.search.trim().toLocaleLowerCase();
  return providers.value.filter(cli =>
    [cli.label, cli.id, ...cli.models.flatMap(model => [model.id, model.label])]
      .some(value => value.toLocaleLowerCase().includes(search))
  ).map(cli => ({
    id: cli.id, name: cli.label, runtime: cliStatus(cli), runtimeIcon: "mdi-console",
    modelCount: cli.models.length ? isEnglish.value ? `${cli.models.length} models` : `${cli.models.length} 个模型` : "",
    size: "—", sourceUrl: cli.installUrl,
    abilities: [{ id: "dialogue", label: isEnglish.value ? "Text dialogue" : "文字对话", icon: "mdi-chat-processing-outline",
      description: isEnglish.value ? "Choose a model from this local CLI in Voice Assistant or a Workbench Agent node."
        : "可在语音助手或工作台 Agent 节点选择这个本机 CLI 提供的模型。" }],
  }));
});

function details(id: string) {
  activeId.value = id;
  selectedModel.value = "";
}

async function load(refresh = false) {
  if (loading.value) return;
  loading.value = true;
  failed.value = false;
  try {
    providers.value = await readLocalCliProviders(refresh);
  } catch {
    failed.value = true;
  } finally {
    loading.value = false;
  }
}

function cliStatus(cli: LocalCliProvider) {
  if (!cli.installed) return copy.value.missing;
  if (!cli.ready) return copy.value.cannotLaunch;
  return copy.value.ready;
}

onMounted(() => { if (!cachedLocalCliProviders()) void load(); });
watch(() => props.focusOnOpen, async focused => {
  if (!focused) return;
  await nextTick();
  panel.value?.focus({ preventScroll: true });
  panel.value?.scrollIntoView({ block: "nearest" });
}, { immediate: true, flush: "post" });
</script>

<template>
  <div ref="panel" class="cli-panel" tabindex="-1">
    <div class="cli-header">
      <v-btn variant="text" size="small" prepend-icon="mdi-refresh" :loading="loading" @click="load(true)">
        {{ copy.refresh }}
      </v-btn>
    </div>
    <p v-if="loading" role="status">{{ copy.checking }}</p>
    <v-alert v-else-if="failed" type="error" variant="tonal" density="compact">{{ copy.failed }}</v-alert>
    <p v-else-if="!providers.length">{{ copy.empty }}</p>
    <slot :rows="rows" :loading="loading" :details="details" />
  </div>
  <v-dialog :model-value="Boolean(active)" :aria-label="active?.label" max-width="600"
    @update:model-value="open => { if (!open) activeId = ''; }">
    <v-card v-if="active" :title="active.label" :subtitle="cliStatus(active)">
      <v-card-text class="cli-details">
        <p v-if="active.ready">{{ copy.account }}</p>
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
.cli-header { display: flex; justify-content: flex-end; }
</style>

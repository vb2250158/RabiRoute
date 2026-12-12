<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "../i18n/index";
import { pageRefreshEvent } from "../pageRefreshEvent";
import { cachedAntigravityCliProvider, readAntigravityCliProvider, testAntigravityCliModel } from "../antigravityCliModelService";
import { cliModelLibraryMatches, type CliModelLibraryRow } from "./modelLibraryPresentation";
import ModelQuota from "./ModelQuota.vue";

const props = defineProps<{ search: string }>();
defineSlots<{ default(props: { rows: CliModelLibraryRow[]; loading: boolean; details: (modelId?: string) => void }): unknown }>();
const { isEnglish } = useI18n();
const provider = ref(cachedAntigravityCliProvider());
const loading = ref(false);
const open = ref(false);
const modelId = ref("");
const testing = ref(false);
const result = ref<{ ok: boolean; message: string } | undefined>();
let mounted = false;
let refreshQueued = false;

const copy = computed(() => isEnglish.value ? {
  ready: "Models available", unavailable: "Model list unavailable", models: "Models",
  refreshing: "Refreshing models…", stale: "Showing previous list · Refresh failed",
  dialogue: "Text dialogue", detail: "Run a real connection test through the official Antigravity CLI.",
  test: "Test connection", testing: "Running a real model request…", passed: "Connection passed", failed: "Unexpected model reply",
  requestFailed: "The model list request failed.", close: "Close",
} : {
  ready: "已读取模型", unavailable: "暂未读取到模型", models: "模型",
  refreshing: "正在更新模型…", stale: "上次清单 · 更新失败",
  dialogue: "文字对话", detail: "可选择模型和推理档位，通过官方 Antigravity CLI 发起连接测试。",
  test: "连接测试", testing: "正在实际调用模型…", passed: "连接通过", failed: "模型返回了非预期内容",
  requestFailed: "模型清单请求失败。", close: "关闭",
});

const status = computed(() => {
  if (loading.value && provider.value) return copy.value.refreshing;
  if (provider.value?.catalogState === "refresh-failed") return copy.value.stale;
  if (provider.value?.ready) return copy.value.ready;
  return copy.value.unavailable;
});
const rows = computed<CliModelLibraryRow[]>(() => {
  const cli = provider.value;
  if (!cli) return [];
  const query = props.search.trim().toLocaleLowerCase();
  const matchingModels = cliModelLibraryMatches(cli, query);
  if (!matchingModels) return [];
  const count = cli.models.length;
  return [{ id: cli.id, name: cli.label, runtime: status.value, runtimeIcon: "mdi-console", size: "—", sourceUrl: cli.installUrl,
    matchingModels, modelCount: isEnglish.value ? `${count} ${count === 1 ? "model" : "models"}` : `${count} 个模型`,
    abilities: [{ id: "dialogue", icon: "mdi-chat-processing-outline", label: copy.value.dialogue, description: copy.value.detail }] }];
});

async function load(refresh = false) {
  if (loading.value) {
    refreshQueued ||= refresh;
    return;
  }
  loading.value = true;
  try {
    const current = await readAntigravityCliProvider(refresh ? "refresh" : "latest");
    if (!mounted) return;
    if (current?.catalogState === "refreshing") {
      if (!provider.value || current.models.length) provider.value = current;
      const updated = await readAntigravityCliProvider("wait");
      if (!mounted) return;
      provider.value = updated;
    } else {
      provider.value = current;
    }
    if (!provider.value?.installed) open.value = false;
    if (modelId.value && !provider.value?.models.some(model => model.id === modelId.value)) {
      modelId.value = "";
      result.value = undefined;
    }
  } catch {
    if (!mounted) return;
    const previous = cachedAntigravityCliProvider() ?? provider.value;
    provider.value = previous ? { ...previous, catalogState: "refresh-failed", refreshError: copy.value.requestFailed } : undefined;
  }
  finally {
    loading.value = false;
    if (mounted && refreshQueued) {
      refreshQueued = false;
      void load(true);
    }
  }
}

function details(selected = "") {
  modelId.value = selected || provider.value?.models[0]?.id || "";
  result.value = undefined;
  open.value = true;
}

async function testModel() {
  const selected = modelId.value;
  if (!selected || testing.value) return;
  testing.value = true;
  result.value = undefined;
  try {
    const response = await testAntigravityCliModel(selected);
    if (modelId.value === selected) result.value = {
      ok: response.ok, message: [response.ok ? copy.value.passed : copy.value.failed, response.text.trim()].filter(Boolean).join(" · ")
    };
  } catch (error) {
    if (modelId.value === selected) result.value = { ok: false, message: error instanceof Error ? error.message : String(error) };
  } finally { testing.value = false; }
}

const refresh = () => { void load(true); };
onMounted(() => { mounted = true; window.addEventListener(pageRefreshEvent, refresh); void load(); });
onBeforeUnmount(() => { mounted = false; window.removeEventListener(pageRefreshEvent, refresh); });
</script>

<template>
  <slot :rows="rows" :loading="loading && !provider" :details="details" />
  <v-dialog v-model="open" :aria-label="provider?.label" max-width="600">
    <v-card v-if="provider?.installed" :title="provider.label" :subtitle="status">
      <v-card-text class="d-flex flex-column ga-3">
        <v-alert v-if="provider.refreshError" type="warning" density="compact" variant="tonal">{{ provider.refreshError }}</v-alert>
        <ModelQuota v-if="open" />
        <v-autocomplete v-if="provider.models.length" v-model="modelId" :items="provider.models"
          item-title="label" item-value="id" :label="copy.models" :disabled="testing"
          @update:model-value="result = undefined" />
        <v-btn v-if="provider.ready" variant="tonal" color="primary" :disabled="!modelId" :loading="testing" @click="testModel">{{ copy.test }}</v-btn>
        <p v-if="testing" role="status">{{ copy.testing }}</p>
        <v-alert v-else-if="result" :type="result.ok ? 'success' : 'error'" density="compact" variant="tonal">{{ result.message }}</v-alert>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn @click="open = false">{{ copy.close }}</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

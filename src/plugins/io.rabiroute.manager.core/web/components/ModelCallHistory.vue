<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";

type Call = {
  callId: string;
  startedAt: string;
  pathname?: string;
  operationId?: string;
  method?: string;
  status: string;
  durationMs?: number;
};
type Page = { items: Call[]; recording: { enabled: boolean; lastError?: string } };
const operations = [
  ["/api/speech/tts", "RabiSpeech 合成"],
  ["/api/speech/asr", "RabiSpeech 识别"],
  ["/api/model-services/synthesize", "模型服务语音合成"],
  ["/api/model-services/autodl-speech", "云端语音合成"],
  ["/api/voice-assistant/mobile-tts", "手机语音合成"],
  ["/api/voice-assistant/mobile-asr", "手机语音识别"],
  ["/api/voice-assistant/mobile-transcribe", "手机转写"],
  ["manager.video.jobs.submit", "媒体生成"],
  ["manager.video.compute.job-submit", "远端媒体生成"],
  ["manager.video.workbench.run-create", "画布任务"],
  ["manager.video.workbench.trigger", "工作台触发"]
] as const;
const statusNames: Record<string, string> = {
  running: "进行中", succeeded: "成功", accepted: "已受理",
  failed: "失败", cancelled: "已取消", uncertain: "结果待确认"
};
const { locale, t } = useI18n();
const timeFormat = computed(() => new Intl.DateTimeFormat(locale.value, { dateStyle: "short", timeStyle: "medium" }));
const options = computed(() => operations.map(([value, label]) => ({ value, title: t(label) })));
const operation = ref<string>(operations[0][0]);
const page = ref<Page>();
const loading = ref(false);
const failed = ref(false);
let request: AbortController | undefined;

async function load() {
  request?.abort();
  loading.value = true;
  failed.value = false;
  const selected = operation.value;
  const controller = new AbortController();
  request = controller;
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
  try {
    const query = new URLSearchParams({ query: selected, limit: "50" });
    const response = await fetch("/api/diagnostics/calls?" + query, { signal, cache: "no-store" });
    if (!response.ok) {
      if ([401, 403].includes(response.status) && !controller.signal.aborted) page.value = undefined;
      throw new Error(`HTTP ${response.status}`);
    }
    const body = await response.json() as { code: number; data?: Page };
    if (body.code !== 0 || !body.data?.recording || !Array.isArray(body.data.items)) throw new Error("Invalid call history response");
    const items = body.data.items.filter(call => call?.method === "POST" && typeof call.callId === "string"
      && Number.isFinite(Date.parse(call.startedAt)) && (call.pathname === selected || call.operationId === selected));
    if (!controller.signal.aborted) page.value = { ...body.data, items };
  } catch {
    if (!controller.signal.aborted) failed.value = true;
  } finally {
    if (!controller.signal.aborted) loading.value = false;
  }
}

watch(operation, () => {
  page.value = undefined;
  void load();
}, { immediate: true });
onBeforeUnmount(() => request?.abort());
</script>

<template>
  <section class="model-call-history" :aria-label="t('调用记录')" :aria-busy="loading">
    <div class="model-call-toolbar">
      <v-autocomplete v-model="operation" :items="options" :label="t('调用类型')"
        class="model-call-filter" density="compact" variant="outlined" hide-details />
      <span class="text-caption me-auto">{{ t('当前主机 · 最近 50 条') }}</span>
      <v-btn variant="tonal" prepend-icon="mdi-refresh" :loading="loading" @click="load">{{ t('刷新') }}</v-btn>
    </div>
    <v-alert v-if="failed || page?.recording.lastError" type="warning" variant="tonal" density="compact">
      {{ t(failed ? '未能读取调用记录，请刷新重试。' : '部分调用记录暂不可用，请刷新重试。') }}
    </v-alert>
    <v-alert v-if="page?.recording.enabled === false" type="info" variant="tonal" density="compact">{{ t('记录已关闭') }}</v-alert>
    <v-card class="app-card">
      <v-progress-linear v-if="loading" indeterminate color="primary" />
      <v-table density="compact">
        <thead>
          <tr>
            <th scope="col">{{ t('时间') }}</th>
            <th scope="col">{{ t('接口') }}</th>
            <th scope="col">{{ t('状态') }}</th>
            <th scope="col">{{ t('耗时') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="call in page?.items" :key="call.callId">
            <td class="text-no-wrap">{{ timeFormat.format(new Date(call.startedAt)) }}</td>
            <td data-no-i18n>{{ call.pathname || call.operationId }}</td>
            <td>{{ t(statusNames[call.status] ?? call.status) }}</td>
            <td class="text-no-wrap">{{ call.durationMs == null ? '—' : `${Math.round(call.durationMs)} ms` }}</td>
          </tr>
          <tr v-if="!page?.items.length && !loading && !failed && !page?.recording.lastError">
            <td colspan="4" class="text-center pa-6">{{ t('暂无模型调用记录。') }}</td>
          </tr>
        </tbody>
      </v-table>
    </v-card>
  </section>
</template>

<style scoped>
.model-call-history { display: grid; min-width: 0; gap: 12px; }
.model-call-toolbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.model-call-filter { flex: 1 1 14rem; max-width: 20rem; }
</style>

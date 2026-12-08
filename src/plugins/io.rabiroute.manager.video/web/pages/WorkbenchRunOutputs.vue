<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import { managerResourceUrl } from "../../../../../ribiwebgui/src/managerApi";

const props = defineProps<{ runId: string }>();
type RunOutput = { key: string; label?: string; status: string; files: { artifactId: string; fileName: string; status: string; downloadPath?: string }[] };
const outputs = ref<RunOutput[]>();
const loading = ref(false);
const error = ref("");
let request: AbortController | undefined;

const labels: Record<string, string> = {
  pending: "等待产物", available: "可以下载", missing: "文件已移除", changed: "文件内容已变化",
  unavailable: "文件暂不可用", "not-produced": "本次未产出", partial: "部分文件可以下载",
};
function statusLabel(state: string) { return labels[state] ?? state; }
async function load() {
  if (request) return;
  const controller = new AbortController();
  request = controller;
  const runId = props.runId;
  loading.value = true;
  error.value = "";
  try {
    const response = await fetch(`/api/workbench/v2/runs/${encodeURIComponent(runId)}/artifacts`, {
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || `读取产物失败（HTTP ${response.status}）。`);
    if (result.runId !== runId) throw new Error("产物响应与当前执行不匹配。");
    if (!controller.signal.aborted) outputs.value = result.outputs;
  } catch (cause) {
    if (!controller.signal.aborted) error.value = cause instanceof Error ? cause.message : "读取产物失败。";
  } finally {
    request = undefined;
    loading.value = false;
  }
}

function onToggle(event: Event) {
  if ((event.currentTarget as HTMLDetailsElement).open) void load();
}
onBeforeUnmount(() => request?.abort());
</script>

<template>
  <details class="run-outputs" @toggle="onToggle">
    <summary>对外产物</summary>
    <v-btn size="small" variant="text" :loading="loading" @click="load">刷新产物</v-btn>
    <v-alert v-if="error" type="error" variant="tonal">{{ error }}</v-alert>
    <p v-else-if="outputs?.length === 0">本次执行没有配置对外产物。</p>
    <ul v-if="outputs?.length" class="run-outputs-list">
      <li v-for="output in outputs" :key="output.key">
        <strong>{{ output.label || output.key }}</strong>
        <small>{{ statusLabel(output.status) }}</small>
        <ul v-if="output.files.length">
          <li v-for="file in output.files" :key="file.artifactId">
            <a v-if="file.downloadPath" :href="managerResourceUrl(file.downloadPath)" download>{{ file.fileName }}</a>
            <span v-else>{{ file.fileName }} · {{ statusLabel(file.status) }}</span>
          </li>
        </ul>
      </li>
    </ul>
  </details>
</template>

<style scoped>
.run-outputs { padding: 8px 12px; border: 1px solid var(--rr-border); border-radius: var(--rr-radius-m); }
.run-outputs summary { cursor: pointer; }
.run-outputs-list { padding-inline-start: 18px; }
.run-outputs-list small { margin-inline-start: 8px; color: var(--rr-muted); }
</style>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { translateText as t } from "../../../../../ribiwebgui/src/i18n/index";
import { readWithinDeadline } from "../../../../../ribiwebgui/src/readWithinDeadline";
import { previewAccessDenied } from "../../../../../ribiwebgui/src/readPreviewCache";

const directory = ref("");
const saved = ref("");
const busy = ref(false);
const ready = ref(false);
const error = ref("");
const notice = ref("");
const page = new AbortController();
const endpoint = "/api/resource-cache/settings";

async function readDirectory(response: Response) {
  if (!response.ok) throw Object.assign(new Error(t("无法读取缓存路径。")), { status: response.status });
  const body = await response.json();
  if (typeof body?.directory !== "string" || !body.directory.trim()) throw new Error(t("无法读取缓存路径。"));
  return body.directory as string;
}

async function load() {
  if (busy.value || page.signal.aborted) return;
  busy.value = true;
  error.value = "";
  try {
    const result = await readWithinDeadline(page.signal, 15_000, async signal =>
      readDirectory(await fetch(endpoint, { signal, cache: "no-store" })));
    if (page.signal.aborted) return;
    if (directory.value === saved.value) directory.value = result;
    saved.value = result;
    ready.value = true;
  } catch (reason) {
    if (page.signal.aborted) return;
    ready.value = false;
    if (previewAccessDenied((reason as { status?: number })?.status)) directory.value = saved.value = "";
    error.value = t("无法读取缓存路径。");
  } finally { busy.value = false; }
}

async function save() {
  if (busy.value || !ready.value || !directory.value.trim() || directory.value === saved.value || page.signal.aborted) return;
  busy.value = true;
  error.value = notice.value = "";
  try {
    const response = await fetch(endpoint, { method: "PUT", signal: AbortSignal.timeout(45_000),
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ directory: directory.value }) });
    const committed = await readDirectory(response);
    if (page.signal.aborted) return;
    directory.value = saved.value = committed;
    notice.value = t("已保存，目录可写");
  } catch (reason) {
    if (page.signal.aborted) return;
    ready.value = false;
    if (previewAccessDenied((reason as { status?: number })?.status)) directory.value = saved.value = "";
    error.value = t("未能确认保存结果，请重新读取缓存路径。");
  } finally { busy.value = false; }
}
onMounted(load);
onBeforeUnmount(() => page.abort());
</script>

<template>
  <v-card class="app-card glass-card section-card">
    <div class="section-title">{{ t("资源缓存服务") }}</div>
    <div class="section-note mb-4">{{ t("保存手机上传的录音、录像等资源。是否启用和本地保留时长在手机设置。") }}</div>
    <v-text-field v-model="directory" :label="t('电脑缓存路径')" :disabled="busy || !ready" density="compact" hide-details="auto" />
    <div class="section-note my-3">{{ t("修改后新资源写入新目录，旧资源继续从原目录读取。请保留原目录中的文件。") }}</div>
    <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mb-3">{{ error }}
      <v-btn size="small" variant="text" :disabled="busy" @click="load">{{ t("重新读取") }}</v-btn>
    </v-alert>
    <v-alert v-if="notice" type="success" variant="tonal" density="compact" class="mb-3">{{ notice }}</v-alert>
    <div v-if="busy && !ready" role="status" class="section-note">{{ t("正在读取设置…") }}</div>
    <v-btn v-if="ready" color="primary" variant="tonal" :loading="busy" :disabled="busy || directory === saved || !directory.trim()" @click="save">{{ t("保存路径") }}</v-btn>
  </v-card>
</template>

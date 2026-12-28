<script setup lang="ts">
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { ComputerControlFiles, type ComputerFileCall, type ComputerFileProgress } from "./computerControlFiles";
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";

const { t } = useI18n();
const props = defineProps<{ call: ComputerFileCall; disabled?: boolean }>();
const emit = defineEmits<{ busy: [value: boolean]; progress: [percent: number | undefined] }>();
const lookupUploadId = ref("");
const path = ref("");
const selected = ref<File>();
const busy = ref<"upload" | "download" | "status" | "cancel">();
const error = ref("");
const progress = ref<ComputerFileProgress>();
const downloadUrl = ref("");
const statusLabels: Record<string, string> = {
  submitted: "正在校验本地文件", uploading: "正在上传", committed: "已校验并上传",
  aborted: "上传已取消", absent: "未找到该上传", verified: "已校验，可保存", reading: "正在下载",
  cancelled: "下载已取消", interrupted: "传输中断，请核对状态"
};
const percent = computed(() => {
  const value = progress.value;
  if (!value?.size || !Number.isFinite(value.offset)) return;
  return Math.min(100, Math.floor(value.offset * 100 / value.size));
});
watch(percent, value => emit("progress", value));
let controller: AbortController | undefined;
let disposed = false;

function select(event: Event) { selected.value = (event.target as HTMLInputElement).files?.[0]; }
function releaseFile() {
  if (downloadUrl.value) URL.revokeObjectURL(downloadUrl.value);
  downloadUrl.value = "";
}
function publish(value: ComputerFileProgress) {
  if (disposed) return;
  progress.value = value;
  if (value.uploadId) lookupUploadId.value = value.uploadId;
}
async function run(action: NonNullable<typeof busy.value>, work: (signal: AbortSignal) => Promise<void>) {
  const recovery = action === "status" || action === "cancel";
  if (disposed || (props.disabled && !recovery) || (busy.value && action !== "cancel")) return;
  controller?.abort();
  const current = new AbortController();
  controller = current;
  busy.value = action;
  error.value = "";
  emit("busy", true);
  try {
    await work(current.signal);
  } catch (reason) {
    if (current !== controller || disposed) return;
    if (progress.value && (action === "upload" || action === "download")) {
      progress.value = { ...progress.value, state: current.signal.aborted && action === "download" ? "cancelled" : "interrupted" };
    }
    if (!current.signal.aborted) error.value = userFacingError(reason);
  } finally {
    if (current === controller && !disposed) {
      controller = undefined;
      busy.value = undefined;
      emit("busy", false);
    }
  }
}
function upload() {
  const file = selected.value;
  if (!file || !path.value) return;
  return run("upload", async signal => {
    releaseFile();
    const uploadId = browserUuid();
    // Keep the original reference even when the first reply is lost.
    lookupUploadId.value = uploadId;
    publish({ uploadId, path: path.value, size: file.size, offset: 0, state: "submitted" });
    await new ComputerControlFiles(body => props.call(body, signal))
      .upload(file, path.value, uploadId, signal, value => { if (!signal.aborted) publish(value); });
  });
}
function download() {
  if (!path.value) return;
  return run("download", async signal => {
    releaseFile();
    publish({ path: path.value, size: 0, offset: 0, state: "reading" });
    const blob = await new ComputerControlFiles(body => props.call(body, signal))
      .download(path.value, signal, value => { if (!signal.aborted) publish(value); });
    if (!disposed && !signal.aborted && !props.disabled) {
      if (!blob.size) publish({ path: path.value, size: 0, offset: 0, state: "verified" });
      downloadUrl.value = URL.createObjectURL(blob);
    }
  });
}
function status() {
  const uploadId = lookupUploadId.value.trim();
  if (!uploadId) return;
  return run("status", async signal => {
    const result = await props.call({ action: "upload.status", uploadId }, signal);
    if (!signal.aborted) publish(result as ComputerFileProgress);
  });
}
function cancel() {
  if (busy.value === "download") {
    controller?.abort();
    return;
  }
  const uploadId = lookupUploadId.value.trim();
  if (!uploadId || busy.value === "cancel") return;
  return run("cancel", async signal => {
    const result = await props.call({ action: "upload.abort", uploadId }, signal);
    if (!signal.aborted) publish(result as ComputerFileProgress);
  });
}
const recoverySection = ref<HTMLDetailsElement>();
function lookup(uploadId: string) {
  if (busy.value || disposed) return;
  lookupUploadId.value = uploadId;
  if (recoverySection.value) recoverySection.value.open = true;
  void status();
}
defineExpose({ lookup });
watch(path, releaseFile);
watch(() => props.disabled, value => {
  if (!value) return;
  releaseFile();
  if (busy.value === "upload" || busy.value === "download") controller?.abort();
});
onBeforeUnmount(() => { disposed = true; controller?.abort(); releaseFile(); });
</script>

<template>
  <div class="computer-files">
    <label>{{ t('本地文件') }}<input type="file" :disabled="disabled || !!busy" @change="select" /></label>
    <v-text-field v-model="path" :label="t('目标电脑绝对路径')" variant="outlined"
      :hint="t('上传使用原不覆盖协议；已存在文件不会被替换。')" persistent-hint density="compact" :disabled="!!busy" />
    <div class="file-buttons">
      <v-btn :disabled="disabled || !selected || !path || !!busy" :loading="busy === 'upload'" prepend-icon="mdi-upload"
        variant="flat" color="primary" @click="upload">{{ t('上传') }}</v-btn>
      <v-btn :disabled="disabled || !path || !!busy" :loading="busy === 'download'" prepend-icon="mdi-download"
        variant="outlined" @click="download">{{ t('下载') }}</v-btn>
      <v-btn v-if="downloadUrl" :href="downloadUrl" :download="path.split(/[\\/]/).pop() || 'download'"
        variant="tonal" color="primary">{{ t('保存已校验文件') }}</v-btn>
      <v-btn v-if="busy === 'upload' || busy === 'download'" variant="text" @click="cancel">{{ t('取消传输') }}</v-btn>
    </div>
    <p v-if="progress" role="status">{{ t(statusLabels[progress.state] ?? '状态待确认') }}<template v-if="Number.isFinite(progress.size)"> · {{ progress.offset }} / {{ progress.size }}{{ t(' 字节') }}</template></p>
    <v-progress-linear v-if="progress?.size && (busy === 'upload' || busy === 'download')"
      :model-value="percent" color="primary" />
    <v-alert v-if="error" type="error" variant="tonal">{{ error }}</v-alert>
    <details ref="recoverySection">
      <summary>{{ t('查询已有上传') }}</summary>
      <v-text-field v-model="lookupUploadId" :label="t('原传输标识')" density="compact" :disabled="!!busy"
        :hint="t('保留原标识查询或取消，不会重新创建上传。')" persistent-hint />
      <div class="file-buttons">
        <v-btn :disabled="!!busy || !lookupUploadId.trim()" :loading="busy === 'status'"
          variant="text" @click="status">{{ t('查询原传输') }}</v-btn>
        <v-btn :disabled="!!busy || !lookupUploadId.trim()" :loading="busy === 'cancel'"
          variant="text" @click="cancel">{{ t('取消传输') }}</v-btn>
      </div>
    </details>
  </div>
</template>

<style scoped>
.computer-files { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; padding: 10px 0; min-width: 0; }
.computer-files label { display: grid; gap: 8px; font-size: .9rem; }
.computer-files input { width: 100%; color: var(--rr-muted); text-overflow: ellipsis; }
.computer-files input::file-selector-button {
  border: 1px solid var(--rr-border);
  border-radius: var(--rr-radius-m);
  padding: 7px 12px;
  margin-right: 10px;
  background: var(--rr-subtle);
  color: var(--rr-heading);
  cursor: pointer;
}
.computer-files details { border-block-start: 1px solid var(--rr-border); }
.computer-files summary { font-size: .9rem; color: var(--rr-muted); cursor: pointer; padding-block: 12px; }
.file-buttons { display: flex; flex-wrap: wrap; gap: 8px; }
details .file-buttons { margin-top: 10px; }
</style>

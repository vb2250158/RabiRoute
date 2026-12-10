<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { projectAttachmentType } from "../../workbenchGraph.mjs";

type Entry = { name: string; path: string; directory: boolean };
const props = defineProps<{ projectId: string; importing?: boolean; picker?: boolean }>();
const emit = defineEmits<{ import: [paths: string[]]; changed: [] }>();
const expanded = ref(props.picker === true);
const directory = ref("");
const entries = ref<Entry[]>([]);
const selected = ref<string[]>([]);
const loading = ref(false);
const error = ref("");
const reload = ref(0);
const parent = computed(() => directory.value.split("/").slice(0, -1).join("/"));
const fileInput = ref<HTMLInputElement>();
const uploading = ref(false);
const uploadError = ref("");
const dropTarget = ref<string>();
const resourceBase = computed(() => `/api/workbench/v2/projects/${encodeURIComponent(props.projectId)}/resources`);
let uploadController: AbortController | undefined;
onBeforeUnmount(() => uploadController?.abort());

watch([expanded, directory, reload], async ([open, path], _, onCleanup) => {
  if (!open) return;
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  loading.value = true;
  error.value = "";
  entries.value = [];
  try {
    const query = path ? `?${new URLSearchParams({ path })}` : "";
    const response = await fetch(resourceBase.value + query,
      { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || "无法读取项目资源。");
    if (!controller.signal.aborted) entries.value = data.entries;
  } catch (cause) {
    if (!controller.signal.aborted) error.value = cause instanceof Error ? cause.message : "无法读取项目资源。";
  } finally {
    if (!controller.signal.aborted) loading.value = false;
  }
}, { immediate: true });

function toggle(event: Event) {
  expanded.value = (event.currentTarget as HTMLDetailsElement).open;
}

async function upload(files: File[], target = directory.value || "resources") {
  if (!files.length || uploading.value) return;
  uploading.value = true;
  uploadError.value = "";
  const controller = uploadController = new AbortController();
  const errors: string[] = [];
  let uploaded = false;
  try {
    for (const file of files) {
      try {
        const query = new URLSearchParams({ name: file.name, path: target });
        const response = await fetch(resourceBase.value + "/upload?" + query, {
          method: "POST", headers: { "content-type": "application/octet-stream" }, body: file,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]),
        });
        const entry = await response.json();
        if (!response.ok) throw new Error(entry.message || "上传失败");
        if (!props.picker || projectAttachmentType(entry.path)) selected.value = [...new Set([...selected.value, entry.path])];
        uploaded = true;
      } catch (cause) {
        if (controller.signal.aborted) return;
        errors.push(`${file.name} · ${cause instanceof Error ? cause.message : "上传失败"}`);
      }
    }
    if (uploaded) { directory.value = target; reload.value++; emit("changed"); }
    uploadError.value = errors.join("\n");
  } finally { uploading.value = false; }
}

function fromInput(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  void upload(files);
}
function fromDrop(event: DragEvent, target?: string) {
  dropTarget.value = undefined;
  void upload(Array.from(event.dataTransfer?.files ?? []), target);
}

function markDrop(event: DragEvent, target: string) {
  if (!uploading.value && event.dataTransfer?.types.includes("Files")) dropTarget.value = target;
}
function leaveDrop(event: DragEvent) {
  if (!(event.relatedTarget instanceof Node && (event.currentTarget as HTMLElement).contains(event.relatedTarget))) dropTarget.value = undefined;
}

defineExpose({ clearSelection: () => { selected.value = []; }, refresh: () => { reload.value++; } });
</script>

<template>
  <component :is="picker ? 'section' : 'details'" class="project-resources" :class="{ 'resource-picker': picker }" @toggle="toggle">
    <summary v-if="!picker">项目资源</summary>
    <div class="resource-body" :class="{ 'drag-over': dropTarget === 'list' }"
      @dragover.stop.prevent="markDrop($event, 'list')" @dragleave.stop="leaveDrop" @drop.stop.prevent="fromDrop($event)">
      <div class="resource-actions">
        <v-btn v-if="directory" size="x-small" variant="text" prepend-icon="mdi-arrow-up" @click="directory = parent">上一级</v-btn>
        <span class="resource-path" :title="directory">{{ directory || '项目目录' }}</span>
        <v-btn size="x-small" variant="text" icon="mdi-refresh" aria-label="刷新项目资源" :disabled="loading" @click="reload++" />
      </div>
      <p v-if="loading" role="status">正在读取资源…</p>
      <p v-else-if="error" role="alert">{{ error }}</p>
      <p v-else-if="!entries.length">此目录为空。</p>
      <ul v-else class="resource-list">
        <li v-for="entry in entries" :key="entry.path">
          <button v-if="entry.directory" type="button" class="resource-entry" :title="entry.name" :class="{ 'drag-over': dropTarget === entry.path }"
            @click="directory = entry.path" @dragover.stop.prevent="markDrop($event, entry.path)"
            @dragleave.stop="leaveDrop" @drop.stop.prevent="fromDrop($event, entry.path)">
            <v-icon icon="mdi-folder-outline" size="16" /><span>{{ entry.name }}</span>
          </button>
          <label v-else class="resource-entry" :title="entry.name">
            <input v-model="selected" type="checkbox" :value="entry.path" :disabled="picker && !projectAttachmentType(entry.path)" /><span>{{ entry.name }}</span>
          </label>
        </li>
      </ul>
    </div>
    <div class="upload-area" :class="{ 'drag-over': dropTarget === 'upload' }" @dragover.stop.prevent="markDrop($event, 'upload')"
      @dragleave.stop="leaveDrop" @drop.stop.prevent="fromDrop($event)">
      <button type="button" :disabled="uploading" @click="fileInput?.click()">
        <v-icon icon="mdi-cloud-upload-outline" size="20" />{{ uploading ? '正在上传到项目…' : '拖拽文件到此处，或点击上传到项目' }}
      </button>
      <input ref="fileInput" type="file" multiple hidden @change="fromInput" />
      <p v-if="uploadError" role="alert">{{ uploadError }}</p>
    </div>
    <div v-if="selected.length || picker" class="resource-actions resource-selection">
      <v-btn size="small" variant="tonal" color="primary" :loading="importing" :disabled="!selected.length || uploading"
        @click="emit('import', [...selected])">{{ picker ? '添加附件' : '创建资源节点' }}（{{ selected.length }}）</v-btn>
      <v-btn v-if="selected.length" size="small" variant="text" :disabled="importing" @click="selected = []">清空选择</v-btn>
    </div>
  </component>
</template>

<style scoped>
.project-resources { min-height:0; display:flex; flex-direction:column; background:var(--rr-surface); border:1px solid var(--rr-border); border-radius:var(--rr-radius-m); box-shadow:var(--rr-shadow-card); }
summary { flex:none; padding:8px 12px; font-size:13px; font-weight:600; cursor:pointer; white-space:nowrap; }
summary:hover { color:var(--rr-accent-text); }
.resource-body { min-height:0; max-height:min(30vh, 280px); overflow:auto; overscroll-behavior:contain; touch-action:pan-y; padding:6px 10px; border-top:1px solid var(--rr-border); font-size:13px; }
.resource-body p { margin:8px 0; color:var(--rr-muted); }
.resource-actions { display:flex; align-items:center; gap:6px; min-width:0; flex-wrap:wrap; }
.resource-path { flex:1; min-width:0; color:var(--rr-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.resource-list { list-style:none; margin:0; padding:0; }
.resource-entry { display:flex; align-items:center; gap:8px; width:100%; min-height:32px; padding:4px 6px; border-radius:var(--rr-radius-s); text-align:start; cursor:pointer; }
.resource-entry:hover { background:var(--rr-input); }
.resource-entry span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.resource-entry input { margin:0; accent-color:var(--rr-accent); }
.resource-selection { padding:6px 10px; }
.resource-picker { border:0; box-shadow:none; }
.resource-picker .resource-body { max-height:min(40dvh, 360px); }
.upload-area { margin:10px; border:1px dashed var(--rr-border); border-radius:var(--rr-radius-m); }
.drag-over { outline:1px solid var(--rr-accent); outline-offset:-1px; background:var(--rr-input); }
.upload-area button { display:flex; align-items:center; justify-content:center; gap:8px; width:100%; min-height:68px; padding:8px; color:var(--rr-text); }
.upload-area button:disabled { color:var(--rr-muted); }
.upload-area p { margin:0 10px 8px; color:var(--rr-error-text); white-space:pre-line; font-size:12px; }
</style>

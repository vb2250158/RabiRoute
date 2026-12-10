<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, shallowReactive, watch, type Directive } from "vue";
import { projectAttachmentType } from "../../workbenchGraph.mjs";

type Entry = { name: string; path: string; directory: boolean };
type Directory = { entries: Entry[]; loading: boolean; error: string };
type ResourceRow = Entry & { parent: string; depth: number };
const props = defineProps<{ projectId: string; importing?: boolean; picker?: boolean }>();
const emit = defineEmits<{ import: [paths: string[]]; changed: [] }>();
const expanded = ref(props.picker === true);
const openFolders = reactive(new Set<string>());
const selected = reactive(new Set<string>());
const directories = shallowReactive(new Map<string, Directory>());
const directoryRequests = new Map<string, AbortController>();
const folderEmpty = reactive(new Map<string, boolean>());
const emptyRequests = new Map<string, AbortController>();
const observedFolders = new WeakMap<Element, string>();
const visibleFolders = new Set<string>();
let folderObserver: IntersectionObserver | undefined;
const uploadFolder = ref("");
const fileInput = ref<HTMLInputElement>();
const uploading = ref(false);
const uploadError = ref("");
const dropTarget = ref<string>();
const resourceBase = computed(() => `/api/workbench/v2/projects/${encodeURIComponent(props.projectId)}/resources`);
const root = computed(() => directories.get(""));
const rows = computed(() => {
  const visible: ResourceRow[] = [];
  function append(parent: string, depth: number) {
    for (const entry of directories.get(parent)?.entries ?? []) {
      visible.push({ ...entry, parent, depth });
      if (entry.directory && openFolders.has(entry.path)) append(entry.path, depth + 1);
    }
  }
  append("", 0);
  return visible;
});
let uploadController: AbortController | undefined;
onBeforeUnmount(() => {
  uploadController?.abort();
  folderObserver?.disconnect();
  for (const controller of directoryRequests.values()) controller.abort();
  for (const controller of emptyRequests.values()) controller.abort();
});

async function checkFolder(path: string) {
  if (directoryRequests.has(path) || emptyRequests.has(path)) return;
  const controller = new AbortController();
  emptyRequests.set(path, controller);
  try {
    const query = new URLSearchParams({ path, checkEmpty: "1" });
    const response = await fetch(resourceBase.value + "?" + query,
      { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) });
    if (!response.ok) {
      if (!controller.signal.aborted) folderEmpty.delete(path);
      return;
    }
    const data = await response.json();
    if (!controller.signal.aborted && typeof data.empty === "boolean") folderEmpty.set(path, data.empty);
  } catch {
    if (!controller.signal.aborted) folderEmpty.delete(path);
  } finally { emptyRequests.delete(path); }
}

const vObserveFolder: Directive<HTMLElement, string | undefined> = {
  mounted(element, { value: path }) {
    if (path === undefined || typeof IntersectionObserver === "undefined") return;
    observedFolders.set(element, path);
    folderObserver ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        const folder = observedFolders.get(entry.target);
        if (folder === undefined) continue;
        if (entry.isIntersecting) {
          visibleFolders.add(folder);
          if (!openFolders.has(folder)) void checkFolder(folder);
        } else visibleFolders.delete(folder);
      }
    });
    folderObserver.observe(element);
  },
  unmounted(element) {
    const path = observedFolders.get(element);
    if (path === undefined) return;
    visibleFolders.delete(path);
    observedFolders.delete(element);
    folderObserver?.unobserve(element);
  },
};

async function loadDirectory(path: string, replacePending = false) {
  const pending = directoryRequests.get(path);
  if (pending && !replacePending) return;
  pending?.abort();
  emptyRequests.get(path)?.abort();
  const controller = new AbortController();
  directoryRequests.set(path, controller);
  const entries = directories.get(path)?.entries ?? [];
  directories.set(path, { entries, loading: true, error: "" });
  try {
    const query = path ? `?${new URLSearchParams({ path })}` : "";
    const response = await fetch(resourceBase.value + query,
      { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || "无法读取项目资源。");
    if (!controller.signal.aborted) {
      directories.set(path, { entries: data.entries, loading: false, error: "" });
      folderEmpty.set(path, data.entries.length === 0);
      if (!data.entries.length) openFolders.delete(path);
    }
  } catch (cause) {
    if (!controller.signal.aborted) {
      folderEmpty.delete(path);
      directories.set(path, { entries, loading: false, error: cause instanceof Error ? cause.message : "无法读取项目资源。" });
    }
  } finally {
    if (directoryRequests.get(path) === controller) directoryRequests.delete(path);
  }
}

function refresh() {
  if (!expanded.value) return;
  void loadDirectory("");
  for (const row of rows.value) {
    if (row.directory && openFolders.has(row.path)) void loadDirectory(row.path);
  }
  for (const path of visibleFolders) {
    if (!openFolders.has(path)) void checkFolder(path);
  }
}

watch(expanded, refresh, { immediate: true });

function toggle(event: Event) {
  expanded.value = (event.currentTarget as HTMLDetailsElement).open;
}

function canExpandFolder(path: string) {
  return folderEmpty.get(path) !== true;
}

function selectRow(row: ResourceRow) {
  if (!row.directory) {
    if (selected.has(row.path)) selected.delete(row.path);
    else selected.add(row.path);
    uploadFolder.value = row.parent;
    return;
  }
  if (!canExpandFolder(row.path)) {
    uploadFolder.value = row.path;
    return;
  }
  if (openFolders.has(row.path)) {
    openFolders.delete(row.path);
    uploadFolder.value = row.parent;
  } else {
    openFolders.add(row.path);
    uploadFolder.value = row.path;
    void loadDirectory(row.path);
  }
}

const fileIcons = { text: "mdi-file-document-outline", image: "mdi-file-image-outline", audio: "mdi-file-music-outline", video: "mdi-file-video-outline" };
function resourceIcon(row: ResourceRow) {
  if (row.directory) {
    if (!canExpandFolder(row.path)) return "mdi-folder-outline";
    return openFolders.has(row.path) ? "mdi-folder-open" : "mdi-folder";
  }
  const type = projectAttachmentType(row.path);
  return type ? fileIcons[type.kind] : "mdi-file-outline";
}

async function upload(files: File[], target = uploadFolder.value || "resources") {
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
        emptyRequests.get(target)?.abort();
        folderEmpty.set(target, false);
        if (!props.picker || projectAttachmentType(entry.path)) selected.add(entry.path);
        uploaded = true;
      } catch (cause) {
        if (controller.signal.aborted) return;
        errors.push(`${file.name} · ${cause instanceof Error ? cause.message : "上传失败"}`);
      }
    }
    if (uploaded) {
      uploadFolder.value = target;
      openFolders.add(target);
      await Promise.all([loadDirectory("", true), loadDirectory(target, true)]);
      emit("changed");
    }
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
  if (!uploading.value && event.dataTransfer?.types.includes("Files")) {
    event.dataTransfer.dropEffect = "copy";
    dropTarget.value = target;
  }
}
function leaveDrop(event: DragEvent) {
  if (!(event.relatedTarget instanceof Node && (event.currentTarget as HTMLElement).contains(event.relatedTarget))) dropTarget.value = undefined;
}

defineExpose({ clearSelection: () => selected.clear(), refresh });
</script>

<template>
  <component :is="picker ? 'section' : 'details'" class="project-resources" :class="{ 'resource-picker': picker }" @toggle="toggle">
    <summary v-if="!picker">项目资源</summary>
    <div class="resource-body" :class="{ 'drag-over': dropTarget === '' }"
      @dragover.stop.prevent="markDrop($event, uploadFolder)" @dragleave.stop="leaveDrop" @drop.stop.prevent="fromDrop($event)">
      <p v-if="root?.error" class="resource-status" role="alert">{{ root.error }}</p>
      <p v-else-if="root?.loading && !rows.length" class="resource-status" role="status">正在读取资源…</p>
      <p v-else-if="root && !rows.length" class="resource-status">将文件拖入列表，或点击上传。</p>
      <ul v-if="rows.length" class="resource-list" aria-label="项目文件">
        <li v-for="row in rows" :key="row.path" :style="{ '--resource-indent': row.depth * 16 + 'px' }"
          @dragover.stop.prevent="markDrop($event, row.directory ? row.path : row.parent)"
          @dragleave.stop="leaveDrop" @drop.stop.prevent="fromDrop($event, (row.directory ? row.path : row.parent) || 'resources')">
          <button v-observe-folder="row.directory ? row.path : undefined" type="button" class="resource-entry" :title="row.path"
            :aria-label="row.name" :aria-description="row.directory && folderEmpty.get(row.path) ? '空文件夹' : undefined"
            :aria-expanded="row.directory && canExpandFolder(row.path) ? openFolders.has(row.path) : undefined"
            :aria-pressed="row.directory ? undefined : selected.has(row.path)"
            :class="{ 'drag-over': row.directory && dropTarget === row.path }"
            :disabled="!row.directory && picker && !projectAttachmentType(row.path)" @click="selectRow(row)">
            <v-icon v-if="row.directory && canExpandFolder(row.path)" :icon="openFolders.has(row.path) ? 'mdi-chevron-down' : 'mdi-chevron-right'" size="14" />
            <span v-else class="resource-caret" aria-hidden="true" />
            <v-icon :icon="resourceIcon(row)" size="16" />
            <span class="resource-name">{{ row.name }}</span>
          </button>
          <p v-if="row.directory && openFolders.has(row.path) && directories.get(row.path)?.error" class="resource-status folder-status" role="alert">{{ directories.get(row.path)?.error }}</p>
          <p v-else-if="row.directory && openFolders.has(row.path) && directories.get(row.path)?.loading && !directories.get(row.path)?.entries.length"
            class="resource-status folder-status" role="status">正在读取…</p>
        </li>
      </ul>
    </div>
    <div class="resource-actions">
      <v-btn size="small" variant="text" prepend-icon="mdi-upload" :loading="uploading" :title="uploadFolder || 'resources'"
        @click="fileInput?.click()">上传文件</v-btn>
      <v-btn size="x-small" variant="text" icon="mdi-refresh" aria-label="刷新项目资源" :disabled="root?.loading" @click="refresh" />
      <v-spacer />
      <v-btn v-if="selected.size || picker" size="small" variant="tonal" color="primary" :loading="importing" :disabled="!selected.size || uploading"
        @click="emit('import', [...selected])">{{ picker ? '添加附件' : '创建资源节点' }}（{{ selected.size }}）</v-btn>
      <v-btn v-if="selected.size" size="x-small" variant="text" icon="mdi-close" aria-label="清空选择" :disabled="importing" @click="selected.clear()" />
      <input ref="fileInput" type="file" multiple hidden @change="fromInput" />
    </div>
    <p v-if="uploadError" class="resource-error" role="alert">{{ uploadError }}</p>
  </component>
</template>

<style scoped>
.project-resources { min-height:0; display:flex; flex-direction:column; background:var(--rr-surface); border:1px solid var(--rr-border); border-radius:var(--rr-radius-m); box-shadow:var(--rr-shadow-card); }
summary { flex:none; padding:8px 12px; font-size:13px; font-weight:600; cursor:pointer; white-space:nowrap; }
summary:hover { color:var(--rr-accent-text); }
.resource-body { min-height:78px; max-height:min(34vh, 300px); overflow:auto; overscroll-behavior:contain; touch-action:pan-y; padding:4px; border-top:1px solid var(--rr-border); font-size:13px; }
.resource-actions { display:flex; align-items:center; gap:2px; min-width:0; flex-wrap:wrap; padding:4px 8px; border-top:1px solid var(--rr-border); }
.resource-list { list-style:none; margin:0; padding:0; }
.resource-entry { display:flex; align-items:center; gap:5px; width:100%; min-height:26px; padding:2px 6px 2px calc(6px + var(--resource-indent)); border-radius:var(--rr-radius-s); text-align:start; cursor:pointer; }
.resource-entry:enabled:hover { background:var(--rr-input); }
.resource-entry[aria-pressed="true"] { background:var(--rr-info-surface); color:var(--rr-info-text); }
.resource-entry[aria-pressed="true"]:hover { background:var(--rr-info-surface); }
.resource-entry:focus-visible { outline:1px solid var(--rr-accent); outline-offset:-1px; }
.resource-entry:disabled { color:var(--rr-muted); cursor:default; }
.resource-caret { flex:0 0 14px; }
.resource-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.resource-status { margin:4px 8px; color:var(--rr-muted); }
.folder-status { padding-inline-start:calc(34px + var(--resource-indent)); }
.resource-picker { border:0; box-shadow:none; }
.resource-picker .resource-body { max-height:min(52dvh, 440px); }
.drag-over { outline:1px solid var(--rr-accent); outline-offset:-1px; background:var(--rr-input); }
.resource-error { margin:0 10px 8px; color:var(--rr-error-text); white-space:pre-line; font-size:12px; }
</style>

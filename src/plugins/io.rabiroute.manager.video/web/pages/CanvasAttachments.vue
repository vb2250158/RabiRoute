<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef } from "vue";
import { readFullArtifactText } from "./workbenchArtifactPreview";

export type CanvasAttachment = {
  key: string; name: string; kind: "image" | "video" | "audio" | "text" | "file";
  url?: string; text?: string; textUrl?: string; role?: string;
};
defineProps<{ items: CanvasAttachment[]; accept?: string; disabled?: boolean }>();
const emit = defineEmits<{ remove: [key: string]; add: [files: File[]] }>();
const preview = ref<CanvasAttachment>();
const previewText = ref("");
const previewError = ref("");
const previewRead = shallowRef<AbortController>();
const picker = ref<HTMLInputElement>();
const dialog = ref<HTMLDialogElement>();
function resetPreview() {
  previewRead.value?.abort();
  previewRead.value = undefined;
  preview.value = undefined;
  previewText.value = "";
  previewError.value = "";
}
onBeforeUnmount(resetPreview);
async function open(item: CanvasAttachment) {
  resetPreview();
  preview.value = item;
  previewText.value = item.text ?? "";
  dialog.value?.showModal();
  if (!item.textUrl) return;
  const controller = new AbortController();
  previewRead.value = controller;
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    const text = await readFullArtifactText(item.textUrl, signal);
    if (previewRead.value === controller) previewText.value = text;
  } catch {
    if (previewRead.value === controller) previewError.value = "无法读取附件正文，可关闭后重新打开。";
  } finally {
    if (previewRead.value === controller) previewRead.value = undefined;
  }
}
function picked(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = "";
  if (files.length) emit("add", files);
}
</script>
<template>
  <div v-if="items.length || accept" class="attachment-strip" role="group" aria-label="附件">
    <div v-for="item in items" :key="item.key" class="attachment-tile">
      <button type="button" class="attachment-open" :title="item.name" :aria-label="'预览 '+item.name" @click="open(item)">
        <img v-if="item.kind==='image' && item.url" :src="item.url" alt="">
        <video v-else-if="item.kind==='video' && item.url" :src="item.url" preload="metadata" muted playsinline />
        <v-icon v-else :icon="item.kind==='audio'?'mdi-waveform':item.kind==='text'?'mdi-text-box-outline':'mdi-file-outline'" size="23"/>
        <small v-if="item.role || item.kind==='video'">{{item.role || '▶'}}</small>
      </button>
      <button type="button" class="attachment-remove" :disabled="disabled" :aria-label="'移除 '+item.name" @click.stop="emit('remove',item.key)">×</button>
    </div>
    <button v-if="accept" type="button" class="attachment-add" aria-label="添加附件" :disabled="disabled" @click="picker?.click()">＋</button>
    <input ref="picker" type="file" hidden multiple :accept="accept" @change="picked">
  </div>
  <dialog ref="dialog" class="attachment-preview" :aria-label="preview?.name" @pointerdown.stop @click.stop @keydown.stop @close="resetPreview">
    <template v-if="preview"><header><strong>{{preview.name}}</strong><button type="button" aria-label="关闭预览" @click="dialog?.close()">×</button></header>
      <img v-if="preview.kind==='image' && preview.url" :src="preview.url" :alt="preview.name">
      <video v-else-if="preview.kind==='video' && preview.url" :src="preview.url" controls playsinline/>
      <audio v-else-if="preview.kind==='audio' && preview.url" :src="preview.url" controls/>
      <p v-else-if="previewRead" role="status">正在读取附件正文…</p>
      <p v-else-if="previewError" role="alert">{{ previewError }}</p>
      <pre v-else-if="previewText.trim()">{{ previewText }}</pre>
      <p v-else>尚无可预览的内容。</p>
    </template>
  </dialog>
</template>
<style scoped>
.attachment-strip{display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding:4px 2px}
.attachment-tile,.attachment-add{position:relative;width:53px;height:53px;flex:0 0 53px}
.attachment-open,.attachment-add{border:1px solid var(--rr-border);border-radius:8px;background:var(--rr-subtle);color:var(--rr-text);cursor:pointer}
.attachment-open{display:grid;place-items:center;width:100%;height:100%;padding:0;overflow:hidden}
.attachment-open img,.attachment-open video{width:100%;height:100%;object-fit:cover}.attachment-open small{position:absolute;left:3px;bottom:3px;background:var(--rr-surface);font-size:10px}
.attachment-remove{position:absolute;right:-3px;top:-3px;width:20px;height:20px;line-height:16px;border:1px solid var(--rr-border);border-radius:50%;background:var(--rr-surface);color:var(--rr-text)}
.attachment-add{border-style:dashed}.attachment-preview{margin:auto;width:min(620px,90vw);max-height:85dvh;overflow:auto;padding:16px;border:1px solid var(--rr-border);border-radius:12px;background:var(--rr-surface);color:var(--rr-text)}.attachment-preview::backdrop{background:#0009}.attachment-preview header{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px}.attachment-preview img,.attachment-preview video,.attachment-preview audio{display:block;width:100%;max-height:62dvh;object-fit:contain}.attachment-preview pre{white-space:pre-wrap;overflow-wrap:anywhere}
</style>

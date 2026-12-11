<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from "vue";
import { findAttachmentMentions } from "../../workbenchAttachmentReferences.mjs";

export type PromptAttachment = {
  key: string; name: string; mention: string; parameterName?: string; attached?: boolean;
  kind?: "image" | "video" | "audio" | "text" | "file";
};
const props = defineProps<{ modelValue?: string; placeholder: string; attachments?: PromptAttachment[]; disabled?: boolean }>();
const emit = defineEmits<{
  "update:modelValue": [value: string];
  reference: [value: string, item: PromptAttachment];
  preview: [item: PromptAttachment];
  add: [];
}>();
const input = ref<HTMLTextAreaElement>();
const composing = ref(false);
const inputWidth = ref<number>();
const inputScroll = ref(0);
let inputObserver: ResizeObserver | undefined;
function syncInputViewport() {
  inputWidth.value = input.value?.clientWidth;
  inputScroll.value = input.value?.scrollTop ?? 0;
}
onMounted(() => {
  if (!input.value) return;
  inputObserver = new ResizeObserver(syncInputViewport);
  inputObserver.observe(input.value);
  syncInputViewport();
});
onBeforeUnmount(() => inputObserver?.disconnect());
const menu = ref<HTMLElement>();
const listId = useId();
const anchor = ref<[number, number]>();
const match = ref<{ start: number; end: number; query: string }>();
const active = ref(0);
const choices = computed(() => {
  const query = match.value?.query.toLowerCase();
  if (query === undefined) return [];
  return (props.attachments ?? []).filter(item =>
    item.name.toLowerCase().includes(query) || item.mention.toLowerCase().includes(query));
});
watch(() => match.value?.query, () => { active.value = 0; });
const mediaReferenceIcons = { image: "mdi-image-outline", video: "mdi-video-outline", audio: "mdi-waveform" };
function referenceIcon(item: PromptAttachment) {
  return item.kind === "image" || item.kind === "video" || item.kind === "audio" ? mediaReferenceIcons[item.kind] : undefined;
}
type PromptSpan = { text: string; attachment?: PromptAttachment; icon?: string };
const inlineSpans = computed<PromptSpan[]>(() => {
  if (composing.value) return [];
  const attachments = new Map(props.attachments?.filter(item => item.attached).map(item => [item.mention, item]));
  if (!attachments.size) return [];
  const text = props.modelValue ?? "";
  const parts: PromptSpan[] = [];
  let offset = 0;
  for (const hit of findAttachmentMentions(text)) {
    const attachment = attachments.get(hit[0]);
    if (!attachment) continue;
    if (offset < hit.index) parts.push({ text: text.slice(offset, hit.index) });
    parts.push({ text: hit[0], attachment, icon: referenceIcon(attachment) });
    offset = hit.index + hit[0].length;
  }
  if (!parts.length) return parts;
  if (offset < text.length) parts.push({ text: text.slice(offset) });
  return parts;
});

function positionAtCaret(field: HTMLTextAreaElement, index: number) {
  const style = getComputedStyle(field);
  const mirror = document.createElement("div");
  const rect = field.getBoundingClientRect();
  Object.assign(mirror.style, {
    position: "fixed", left: rect.left + "px", top: rect.top - field.scrollTop + "px",
    visibility: "hidden", pointerEvents: "none", whiteSpace: "pre-wrap", overflowWrap: "break-word",
    width: field.clientWidth + "px", boxSizing: "border-box", padding: style.padding,
    font: style.font, lineHeight: style.lineHeight, letterSpacing: style.letterSpacing, tabSize: style.tabSize,
  });
  const tail = document.createElement("span");
  tail.textContent = field.value.slice(index) || "\u200b";
  mirror.append(field.value.slice(0, index), tail);
  document.body.append(mirror);
  const cursor = tail.getClientRects()[0];
  anchor.value = [cursor?.left ?? rect.left, Math.max(rect.top, Math.min(cursor?.top ?? rect.top, rect.bottom))];
  mirror.remove();
}

function updateMatch() {
  const field = input.value;
  if (!field || !props.attachments || field.selectionStart !== field.selectionEnd) {
    match.value = undefined;
    return;
  }
  const end = field.selectionStart;
  const token = field.value.slice(0, end).match(/(?<![\w@])@([^\s@{}]*)$/);
  match.value = token ? { start: end - token[0].length, end, query: token[1] } : undefined;
  if (match.value) positionAtCaret(field, match.value.start);
}
function update(event: Event) {
  emit("update:modelValue", (event.target as HTMLTextAreaElement).value);
  if (!(event as InputEvent).isComposing) updateMatch();
  syncInputViewport();
}
async function insert(item: PromptAttachment) {
  const field = input.value;
  if (!field) return;
  const { start, end } = match.value ?? { start: field.selectionStart, end: field.selectionEnd };
  const before = field.value.slice(0, start);
  const after = field.value.slice(end);
  const prefix = /[\w@]$/.test(before) ? " " : "";
  const value = before + prefix + item.mention + (after && /^\s/.test(after) ? "" : " ");
  match.value = undefined;
  emit("reference", value + after, item);
  await nextTick();
  field.focus();
  field.setSelectionRange(value.length, value.length);
}
function showAttachments() {
  const field = input.value;
  if (!field) return;
  const { selectionStart: start, selectionEnd: end } = field;
  field.focus();
  match.value = { start, end, query: "" };
  positionAtCaret(field, start);
}
async function keydown(event: KeyboardEvent) {
  if (!match.value || event.isComposing) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    match.value = undefined;
  } else if (choices.value.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
    event.preventDefault();
    active.value = (active.value + (event.key === "ArrowDown" ? 1 : -1) + choices.value.length) % choices.value.length;
    await nextTick();
    menu.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  } else if (["Enter", "Tab"].includes(event.key) && !event.shiftKey && !event.ctrlKey && !event.metaKey && choices.value[active.value]) {
    event.preventDefault();
    void insert(choices.value[active.value]);
  }
}
</script>

<template>
  <div class="workbench-prompt">
    <div class="prompt-editor">
      <textarea ref="input" class="creative-prompt prompt-text" :class="{ 'has-inline-references': inlineSpans.length }"
        :value="modelValue" aria-label="任务要求" rows="2"
        :placeholder="placeholder" @input="update" @compositionstart="composing = true"
        @compositionend="composing = false; updateMatch()" @click="updateMatch" @scroll="syncInputViewport"
        :aria-controls="match ? listId : undefined" :aria-activedescendant="match && choices[active] ? listId + '-' + active : undefined"
        @blur="match = undefined" @keydown="keydown"
        @keyup="['ArrowLeft','ArrowRight','Home','End'].includes($event.key) && updateMatch()"/>
      <div v-if="inlineSpans.length" class="prompt-mirror" :style="{ width: inputWidth + 'px' }" aria-hidden="true">
        <div class="prompt-text" :style="{ transform: 'translateY(-' + inputScroll + 'px)' }">
          <template v-for="(span, index) in inlineSpans" :key="index"><span v-if="span.attachment" class="inline-reference"
            :title="'预览 ' + span.attachment.name" @mousedown.prevent @click.stop="emit('preview', span.attachment)">
            <template v-if="span.icon"><span class="inline-reference-symbol"><span>@</span><v-icon :icon="span.icon" size="1em"/></span>{{ span.text.slice(1) }}</template><template v-else>{{ span.text }}</template>
          </span><template v-else>{{ span.text }}</template></template>
        </div>
      </div>
    </div>
    <div v-if="attachments" class="prompt-actions">
      <button type="button" aria-label="添加附件" :disabled="disabled" @click="emit('add')"><v-icon icon="mdi-plus" size="16"/>附件</button>
      <button type="button" aria-label="引用附件或画布参数" @mousedown.prevent @click="showAttachments">@ 引用</button>
    </div>
    <v-overlay v-if="attachments" :model-value="!!match" :target="anchor" :scrim="false" persistent
      location-strategy="connected" location="top start" origin="bottom start" :offset="8" scroll-strategy="close"
      @update:model-value="open => { if (!open) match = undefined; }">
      <div :id="listId" ref="menu" class="mention-list" role="listbox" aria-label="可引用的附件和画布参数">
        <template v-for="(item, index) in choices" :key="item.key">
          <small v-if="!index || !!choices[index - 1].parameterName !== !!item.parameterName" class="mention-group" role="presentation">
            {{ item.parameterName ? '画布参数' : '已添加附件' }}
          </small>
          <button :id="listId + '-' + index" type="button" role="option" tabindex="-1" :aria-selected="index === active"
            @mousedown.prevent @click="insert(item)">
            <v-icon :icon="referenceIcon(item) || (item.parameterName ? 'mdi-variable' : 'mdi-file-outline')" size="16"/>
            <span>{{ item.name }}</span><small>{{ item.mention }}</small>
          </button>
        </template>
        <p v-if="!choices.length">{{ match?.query ? '没有匹配的候选' : '此节点还没有附件，画布也没有参数。' }}</p>
      </div>
    </v-overlay>
  </div>
</template>

<style scoped>
.workbench-prompt { min-width:0; }
.prompt-editor { position:relative; }
.prompt-text { box-sizing:border-box; margin:0; padding:6px 0; font:inherit; font-size:14px; line-height:1.6;
  letter-spacing:normal; tab-size:4; white-space:pre-wrap; overflow-wrap:break-word; }
.creative-prompt { display:block; width:100%; background:transparent; border:0; border-radius:0; resize:none;
  field-sizing:content; min-height:50px; max-height:28vh; color:var(--rr-text); caret-color:var(--rr-text); }
.creative-prompt:focus { outline:none; }
.creative-prompt.has-inline-references,.creative-prompt.has-inline-references::selection { color:transparent; }
.prompt-mirror { position:absolute; inset:0 auto 0 0; pointer-events:none; overflow:hidden; color:var(--rr-text); }
.inline-reference { color:var(--rr-primary); cursor:pointer; pointer-events:auto; }
.inline-reference:hover { text-decoration:underline; text-underline-offset:2px; }
.inline-reference-symbol { position:relative; }
.inline-reference-symbol > span { visibility:hidden; }
.inline-reference-symbol > .v-icon { position:absolute; inset-inline-start:0; top:50%; transform:translateY(-50%); }
.mention-list { display:grid; width:min(300px, calc(100vw - 24px)); max-height:min(38dvh,224px); overflow:auto;
  border:1px solid var(--rr-border); border-radius:var(--rr-radius-m); box-shadow:var(--rr-shadow-card);
  background:var(--rr-surface); color:var(--rr-text); padding:4px; font-size:13px; }
.mention-list button { display:flex; align-items:center; gap:8px; padding:6px 8px; text-align:left; min-width:0; color:var(--rr-text); }
.mention-list button:hover,.mention-list button[aria-selected="true"] { background:var(--rr-subtle); border-radius:var(--rr-radius-s); }
.mention-list span,.mention-list small { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.mention-list small { margin-inline-start:auto; max-width:46%; color:var(--rr-muted); }
.mention-list .mention-group { margin:4px 8px; max-width:none; }
.mention-list p { margin:4px 8px; color:var(--rr-muted); }
.prompt-actions { display:flex; align-items:center; gap:6px; }
.prompt-actions button { display:inline-flex; align-items:center; gap:4px; padding:3px 7px; min-height:27px;
  border-radius:var(--rr-radius-s); color:var(--rr-muted); font-size:12px; }
.prompt-actions button:hover:not(:disabled) { background:var(--rr-subtle); color:var(--rr-text); }
.prompt-actions button:disabled { opacity:.55; }
</style>

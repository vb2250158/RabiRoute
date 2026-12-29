<script setup lang="ts">
import { ref } from "vue";
import { isRoleChatSendShortcut } from "../../../../../ribiwebgui/src/chatComposerShortcuts";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import type { RoleChatDraft } from "./roleChatDraft";

const props = defineProps<{ draft: RoleChatDraft }>();
const emit = defineEmits<{ send: [] }>();
const { t } = useI18n();
const filePicker = ref<HTMLInputElement>();

function pickFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  if (input.files) props.draft.addFiles(input.files);
  input.value = "";
}

function onPaste(event: ClipboardEvent) {
  if (event.clipboardData?.files.length) props.draft.addFiles(event.clipboardData.files);
}

function onEnter(event: KeyboardEvent) {
  if (!isRoleChatSendShortcut(event)) return;
  event.preventDefault();
  if (!event.repeat) emit("send");
}
</script>

<template>
  <form class="role-chat-composer" @submit.prevent="emit('send')">
    <v-alert v-if="draft.state.error || draft.state.unconfirmed" density="compact" type="warning" variant="tonal">
      {{ draft.state.error || t("消息已保存，Agent 接收状态未确认") }}
    </v-alert>
    <div v-if="draft.state.files.length" class="role-chat-files" role="group" :aria-label="t('附件') + ' ' + draft.state.files.length">
      <!-- A closed chip must not hide the next file when Vue reuses this position. -->
      <v-chip v-for="(file, index) in draft.state.files" :key="index" :disabled="draft.state.sending"
        :title="file.name" :close-label="t('移除') + ' ' + file.name"
        closable :model-value="true" @update:model-value="(visible: boolean) => !visible && draft.removeFile(index)">{{ file.name }}</v-chip>
    </div>
    <div class="role-chat-input">
      <input ref="filePicker" type="file" multiple hidden @change="pickFiles" />
      <v-btn icon variant="text" :disabled="draft.state.sending" :aria-label="t('添加附件')" @click="filePicker?.click()">
        <v-badge :model-value="draft.state.files.length > 1" :content="draft.state.files.length" color="primary" aria-hidden="true">
          <v-icon icon="mdi-paperclip" />
        </v-badge>
      </v-btn>
      <v-textarea :model-value="draft.state.text" @update:model-value="draft.edit" :placeholder="t('输入消息')"
        rows="1" max-rows="5" auto-grow hide-details variant="plain" density="compact"
        @paste="onPaste" @keydown.enter="onEnter" />
      <v-btn type="submit" color="primary" :loading="draft.state.sending"
        :disabled="!draft.state.text.trim() && !draft.state.files.length">{{ t("发送") }}</v-btn>
    </div>
  </form>
</template>

<style scoped>
.role-chat-composer { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; padding: 10px clamp(10px, 2.5cqi, 18px) 15px; background: var(--rr-canvas); }
.role-chat-input {
  display:grid; grid-template-columns:auto minmax(0,1fr) auto; align-items:end; gap:8px; padding:6px 8px;
  border:1px solid var(--rr-border-strong); background:var(--rr-surface); border-radius:var(--rr-radius-l);
}
.role-chat-input:focus-within { border-color:var(--rr-accent); box-shadow:var(--rr-ring-accent); }
.role-chat-input :deep(.v-field) { padding:0; }
.role-chat-input :deep(.v-field__input) { margin:0; padding-block:8px; line-height:22px; }
.role-chat-input :deep(.v-field__input:not(.v-textarea__sizer)) {
  min-height: clamp(38px, calc(var(--v-textarea-control-height, 30px) + 8px), var(--draft-max-height, 126px));
  overflow-y: auto;
}
.role-chat-files {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  max-height: min(7rem, 22dvh);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.role-chat-files :deep(.v-chip__content) { min-width:0; display:block; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.role-chat-files :deep(.v-chip__close) { flex: none; min-width: 32px; min-height: 32px; justify-content: center; }

@media (max-height: 620px) {
  .role-chat-composer { padding-block:4px 6px; gap:4px; }
  .role-chat-input { padding-block:3px; }
  .role-chat-files { flex-wrap:nowrap; overflow:auto hidden; max-height:48px; }
  .role-chat-files :deep(.v-chip) { max-width:78%; flex-shrink:0; }
}
@container role-current (max-height: 330px) {
  .role-chat-input { --draft-max-height: 60px; }
}
@container role-current (max-height: 210px) {
  .role-chat-input { --draft-max-height: 38px; }
}
</style>

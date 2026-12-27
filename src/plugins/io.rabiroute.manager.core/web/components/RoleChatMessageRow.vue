<script setup lang="ts">
import { computed } from "vue";
import ChatRow from "../../../../../ribiwebgui/src/components/ChatRow.vue";
import ChatContent from "../../../../../ribiwebgui/src/components/ChatContent.vue";
import PersonaAvatar from "../../../../../ribiwebgui/src/components/PersonaAvatar.vue";
import { copyTextToClipboard } from "../../../../../ribiwebgui/src/clipboard";
import { notify } from "../../../../../ribiwebgui/src/components/ui/toast";
import ChatMessageBody from "../../../io.rabiroute.manager.persona/web/components/ChatMessageBody.vue";
import SessionProgressGroup from "../../../io.rabiroute.manager.persona/web/components/SessionProgressGroup.vue";
import { formatRoleChatTime } from "./roleChatPreview";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { usePersonaService } from "../../../io.rabiroute.manager.persona/web/persona/personaServiceClient";
import type { DisplayRow } from "./roleChatProgress";

const props = defineProps<{
  message: DisplayRow;
  roleId: string;
  title: string;
  avatarUrl?: string;
  dayStart: number;
  previous: boolean;
  next: boolean;
  expanded: ReadonlySet<string>;
}>();
const emit = defineEmits<{ toggle: [id: string] }>();
const { t } = useI18n();
const service = usePersonaService();
const time = computed(() => formatRoleChatTime(new Date(props.message.time).toISOString(), new Date(props.dayStart), t("昨天")));

async function copyMessage(text: string) {
  try {
    await copyTextToClipboard(text);
    notify(t("已复制"));
  } catch {
    notify(t("当前浏览器不允许自动复制，请手动选择文本复制。"), "warning");
  }
}
</script>

<template>
  <ChatRow :entry-id="message.id"
    :class="{ 'role-with-progress': !!message.progress }"
    :mine="message.direction === 'user'" :self="message.direction === 'user'"
    :name="message.direction === 'assistant' ? title : undefined"
    :time="time"
    :previous="previous" :next="next">
    <template v-if="message.direction === 'assistant'" #avatar>
      <PersonaAvatar :role-id="title || roleId" :avatar-url="avatarUrl" :size="36" />
    </template>
    <SessionProgressGroup v-if="message.progress" :updates="message.progress.updates" :running="message.progress.running"
      :open="expanded.has('turn:' + message.replyToMessageId)" :expanded="expanded"
      @toggle="emit('toggle', 'turn:' + message.replyToMessageId)" @body="emit('toggle', $event)" />
    <div v-if="!message.progressOnly" class="role-chat-body">
      <ChatMessageBody v-if="message.text" :expanded="expanded.has(message.id)" @toggle="emit('toggle', message.id)">
        <ChatContent :text="message.text" />
      </ChatMessageBody>
      <ChatContent v-if="message.attachments.length" :attachments="message.attachments.map(file => ({
        ...file, url: file.url?.startsWith('/api/') ? service.resource(file.url) : file.url
      }))" />
    </div>
    <template v-if="message.text" #actions>
      <v-btn class="chat-actions" icon="mdi-content-copy" size="x-small" variant="text"
        :aria-label="t('复制消息')" :title="t('复制消息')" @click="copyMessage(message.text)" />
    </template>
  </ChatRow>
</template>

<style scoped>
.role-with-progress :deep(.bubble) { padding:0; background:transparent; }
.role-with-progress .role-chat-body { width:fit-content; max-width:100%; margin-block-start:7px; padding:9px 13px; border-radius:inherit; background:var(--rr-surface); border:1px solid var(--rr-border); }
@container role-chat (max-width: 760px) { .role-with-progress .role-chat-body { padding-inline:11px; } }
</style>

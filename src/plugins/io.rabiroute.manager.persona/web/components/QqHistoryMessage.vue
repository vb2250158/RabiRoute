<script setup lang="ts">
import ChatRow from '../../../../../ribiwebgui/src/components/ChatRow.vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import type { QqHistoryRecord, QqSelection, QqHistoryMessage } from '../../../../../ribiwebgui/src/qqMessagePresentation';
import QqAvatar from './QqAvatar.vue';
import QqMessageContent from './QqMessageContent.vue';
import ChatMessageBody from './ChatMessageBody.vue';

defineProps<{ record: QqHistoryRecord; avatarId?: string; senderName?: string; selection?: QqSelection; names?: Record<string, string>; active: boolean; readable?:boolean; expanded: boolean; joinsPrevious?: boolean; joinsNext?: boolean }>();
defineEmits<{ expand: []; details: []; image:[{blob:Blob;name:string}];quote:[QqHistoryMessage] }>();
const { t } = useI18n();
</script>

<template>
  <ChatRow :mine="record.direction==='outbound'" :name="senderName || avatarId || t('用户')"
    :previous="joinsPrevious" :next="joinsNext" :entry-id="record.id" bubble-class="history-record qq-bubble"
    @contextmenu.prevent="$emit('details')">
    <template #avatar><QqAvatar :id="avatarId" :name="senderName" :size="36" /></template>
    <ChatMessageBody :expanded="expanded" @toggle="$emit('expand')">
          <QqMessageContent :text="record.text" :structured-parts="record.qqParts" :message-id="record.messageId" :reply-to-message-id="record.replyToMessageId" :selection="selection" :names="names" :attachments="record.attachments" :active="active" :readable="readable" @image="$emit('image',$event)" @quote="$emit('quote',$event)" />
    </ChatMessageBody>
    <template #actions>
      <v-btn class="chat-actions" icon="mdi-dots-horizontal" size="x-small" variant="text" :aria-label="t('消息详情')" :title="t('消息详情')" @click="$emit('details')" />
    </template>
  </ChatRow>
</template>

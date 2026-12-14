<script setup lang="ts">
import ChatRow from '../../../../../ribiwebgui/src/components/ChatRow.vue';
import ChatContent from '../../../../../ribiwebgui/src/components/ChatContent.vue';
import type { MessageContextRecord } from '../../../../messageContextStore';
import ChatMessageBody from './ChatMessageBody.vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
defineProps<{record:MessageContextRecord;entryId:string;senderName?:string;expanded:boolean;joinsPrevious?:boolean;joinsNext?:boolean}>();
defineEmits<{expand:[]}>();
const {t}=useI18n();
</script>
<template>
  <ChatRow :mine="record.direction==='outbound'" :entry-id="entryId" bubble-class="history-record"
    :notice="record.direction==='system'||record.adapter==='system'||record.adapter==='heartbeat'"
    :provider="record.direction==='outbound' ? record.provider : undefined"
    :name="senderName || record.sender || (record.direction==='outbound' ? record.provider || 'Agent' : record.direction==='system' ? t('系统') : t('用户'))"
    :previous="joinsPrevious" :next="joinsNext">
    <template #meta><small v-if="record.status">{{ record.status }}</small></template>
    <ChatMessageBody :expanded="expanded" @toggle="$emit('expand')">
      <ChatContent :text="record.text" :attachments="record.attachments" />
    </ChatMessageBody>
    <template #actions>
      <v-menu>
        <template #activator="{ props }"><v-btn v-bind="props" class="chat-actions" icon="mdi-dots-horizontal" size="x-small" variant="text" :aria-label="t('消息详情')" /></template>
        <v-card class="pa-3 text-caption" max-width="360" data-no-i18n>
          <div>{{ new Date(record.time * 1000).toLocaleString() }} · {{ record.direction }} · {{ record.status }}</div>
          <div>{{ record.sender }} → {{ record.target }}</div>
          <div>{{ record.gatewayId }} · {{ record.instanceId }}</div>
          <div>{{ record.messageId || record.id }}</div><div>{{ record.conversationKey }}</div>
        </v-card>
      </v-menu>
    </template>
  </ChatRow>
</template>

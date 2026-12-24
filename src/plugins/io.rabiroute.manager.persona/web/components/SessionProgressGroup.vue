<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import type { AgentSessionMessage } from '../../../../../ribiwebgui/src/agentSessionHistory';
import ChatContent from '../../../../../ribiwebgui/src/components/ChatContent.vue';
import ChatMessageBody from './ChatMessageBody.vue';

const props = defineProps<{
  updates: readonly AgentSessionMessage[];
  running?: boolean;
  open: boolean;
  expanded: ReadonlySet<string>;
}>();
defineEmits<{ toggle: []; body: [id: string] }>();
const { t, locale } = useI18n();
const timeFormat = computed(() => new Intl.DateTimeFormat(locale.value, { hour: '2-digit', minute: '2-digit' }));
const visible = computed(() => props.open ? props.updates : props.running ? props.updates.slice(-1) : []);
function progressLabel(count: number) {
  return count === 1 ? t('1 条进展') : t('{count} 条进展').replace('{count}', String(count));
}
</script>

<template>
  <div class="session-progress-group" :class="{ 'is-running': running }">
    <button type="button" class="session-progress-toggle" :aria-expanded="open" @click="$emit('toggle')">
      <v-icon icon="mdi-chevron-right" size="16" aria-hidden="true" />
      <span v-if="running">{{ t('进行中') }} · </span>{{ progressLabel(updates.length) }}
    </button>
    <div v-for="update in visible" :key="update.id" class="session-progress-item" :data-entry-id="update.id"
      :title="update.time ? timeFormat.format(new Date(update.time)) : undefined">
      <ChatMessageBody :expanded="expanded.has(update.id)" @toggle="$emit('body', update.id)">
        <ChatContent :text="update.text" :attachments="update.attachments" />
      </ChatMessageBody>
    </div>
  </div>
</template>

<style scoped>
.session-progress-toggle{display:inline-flex;align-items:center;gap:5px;min-height:30px;margin-inline-start:-6px;padding:3px 7px 3px 4px;border-radius:var(--rr-radius-s);font-size:var(--rr-text-sm);color:var(--rr-muted);}
.is-running .session-progress-toggle,.session-progress-toggle:hover{color:var(--rr-accent-text);}
.session-progress-toggle:hover{background:var(--rr-subtle);}
.session-progress-toggle:focus-visible{outline:2px solid var(--rr-accent-text);outline-offset:1px;}
.session-progress-toggle .v-icon{transition:transform var(--rr-duration-fast) var(--rr-ease-out);}
.session-progress-toggle[aria-expanded=true] .v-icon{transform:rotate(90deg);}
.session-progress-item{position:relative;padding:0 0 10px 23px;font-size:var(--rr-text-md);line-height:1.65;color:var(--rr-muted);}
.session-progress-toggle+.session-progress-item{margin-block-start:4px;}
.session-progress-item:last-child{padding-bottom:4px;}
.session-progress-item:not(:last-child)::before{content:'';position:absolute;left:5.5px;top:.83em;height:100%;width:1px;background:var(--rr-accent-border);}
.session-progress-item::after{content:'';position:absolute;left:2px;top:calc(.83em - 4px);width:8px;height:8px;border-radius:50%;background:var(--rr-surface);border:1px solid var(--rr-accent-text);box-shadow:0 0 0 3px var(--rr-surface);}
.is-running .session-progress-item:last-child{color:var(--rr-text);}
.is-running .session-progress-item:last-child::after{background:var(--rr-accent);border-color:var(--rr-accent);box-shadow:var(--rr-ring-accent);}
@media(max-width:760px){
  .session-progress-toggle{min-height:36px;}
  .session-progress-item{padding-inline-start:19px;}
}
</style>

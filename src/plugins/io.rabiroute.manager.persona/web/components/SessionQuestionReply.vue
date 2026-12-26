<script setup lang="ts">
import type { SessionQuestionReply } from '../persona/agentWebChatHistory';

defineProps<{ replies: readonly SessionQuestionReply[] }>();
</script>

<template>
  <div class="session-question-reply" data-no-i18n>
    <div v-for="(reply, index) in replies" :key="index" class="reply">
      <blockquote v-if="reply.question" dir="auto">{{ reply.question }}</blockquote>
      <p dir="auto">{{ reply.answer }}</p>
    </div>
  </div>
</template>

<style scoped>
.session-question-reply { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
.reply + .reply { margin-block-start: 10px; padding-block-start: 10px; border-block-start: 1px solid var(--rr-border-soft); }
blockquote { margin: 0 0 4px; border-inline-start: 2px solid var(--rr-accent); padding-inline-start: 8px; color: var(--rr-muted); font-size: var(--rr-text-sm); line-height: 1.5; }
p { margin: 0; }
</style>

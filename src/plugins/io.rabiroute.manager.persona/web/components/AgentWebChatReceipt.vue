<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { userFacingError } from '../../../../../ribiwebgui/src/userFacingError';
import type { Outgoing, SendState, WebChatProgress } from '../persona/agentWebChatOutbox';

const props = defineProps<{
  progress: WebChatProgress & Partial<Pick<Outgoing, 'files' | 'attachments'>>;
  enabled: boolean;
  refreshing: boolean;
  checkProgress: () => Promise<boolean | void>;
}>();
const emit = defineEmits<{ act: []; edit: [] }>();
const { t, locale } = useI18n();
const checking = ref(false), checkedAt = ref('');
async function inspect() {
  checking.value = true;
  checkedAt.value = '';
  try {
    if (await props.checkProgress()) {
      checkedAt.value = new Date().toLocaleTimeString(locale.value, { hour:'2-digit', minute:'2-digit', second:'2-digit' });
    }
  } finally { checking.value = false; }
}
const states: Record<SendState, [string, string]> = {
  waiting: ['mdi-clock-outline', '等待发送'], sending: ['mdi-loading', '发送中'],
  checking: ['mdi-loading', '正在核对回执'], uncertain: ['mdi-help-circle-outline', '回执待确认'],
  accepted: ['mdi-check', '已接收'], queued: ['mdi-clock-outline', '已排队'],
  processing: ['mdi-loading', '处理中'], paused: ['mdi-clock-alert-outline', '待处理'],
  interrupted: ['mdi-alert-circle-outline', '处理未完成'],
  finished: ['mdi-check-all', '已处理'], failed: ['mdi-alert-circle-outline', '未送达'], retry: ['mdi-alert-circle-outline', '未送达']
};
const state = computed(() => props.progress.state);
const retry = computed(() => state.value === 'failed' || state.value === 'retry');
const missingFiles = computed(() => props.progress.attachments?.length && !props.progress.files?.length);
const canInspect = computed(() => state.value === 'queued' || state.value === 'paused' || state.value === 'processing'
  || state.value === 'interrupted' || state.value === 'accepted' && !!props.progress.attachments);
const detail = computed(() => {
  if (retry.value && missingFiles.value) return '请重新选择附件后发送。';
  if (retry.value && props.progress.reason === 'codexDesktopUnavailable') return '无法连接目标电脑上的 Codex Desktop。请在该电脑上打开桌面端并检查直连，再重试原消息。';
  if (state.value === 'uncertain') return '暂未收到回执，请先查询原消息。';
  if (state.value === 'paused' || state.value === 'interrupted') return props.progress.message;
  if (retry.value) return props.progress.message ? userFacingError(props.progress.message) : '消息发送失败。';
  if (checkedAt.value && state.value === 'queued') return '消息仍在 Agent 队列中，无需重发。';
  if (checkedAt.value && state.value === 'accepted') return '已收到发送回执，等待会话更新。';
  return '';
});
</script>

<template>
  <div class="send-receipt" :data-delivery-state="state" :class="{ warning: state === 'paused' || state === 'interrupted' || state === 'uncertain', failed: retry }">
    <div class="receipt-line">
      <span role="status">
        <v-icon :icon="states[state][0]" :class="{ rotating: states[state][0] === 'mdi-loading' }" size="14" />
        {{ t(states[state][1]) }}
      </span>
      <button v-if="enabled && state === 'uncertain'" type="button" @click="emit('act')">{{ t('查询发送回执') }}</button>
      <button v-else-if="enabled && retry" type="button" @click="missingFiles ? emit('edit') : emit('act')">{{ t(missingFiles ? '重新编辑' : '重试原消息') }}</button>
      <button v-else-if="canInspect" type="button" :disabled="refreshing || checking"
        @click="inspect">{{ t(checking ? '正在更新' : '查看进度') }}</button>
    </div>
    <div v-if="detail" class="receipt-detail" data-no-i18n>{{ t(detail) }}</div>
    <div v-if="checkedAt && canInspect" class="receipt-checked" role="status">{{ t('上次检查') }} {{ checkedAt }}</div>
  </div>
</template>

<style scoped>
.send-receipt{max-width:100%;color:var(--rr-muted);font-size:var(--rr-text-xs);line-height:1.6;}
.receipt-line,.receipt-line span{display:flex;align-items:center;justify-content:flex-end;gap:4px;}
.receipt-line{flex-wrap:wrap;gap:8px;}
.receipt-line button{min-height:24px;color:var(--rr-accent-text);border-radius:var(--rr-radius-s);font-weight:var(--rr-weight-medium);}
.receipt-line button:hover{text-decoration:underline;}
.receipt-line button:focus-visible{outline:2px solid var(--rr-accent-text);outline-offset:1px;}
.receipt-checked{text-align:end;color:var(--rr-muted);margin-top:2px;font-variant-numeric:tabular-nums;}
.receipt-detail{max-width:min(100%,38rem);overflow-wrap:anywhere;padding:5px 9px;margin-top:3px;background:var(--rr-subtle);border-radius:var(--rr-radius-m);}
.warning{color:var(--rr-warning-text);}
.warning .receipt-detail{background:var(--rr-warning-surface);}
.failed{color:var(--rr-error-text);}
.failed .receipt-detail{background:var(--rr-error-surface);}
@media(pointer:coarse){.receipt-line button{min-height:36px;padding-inline:6px;}}
@media(prefers-reduced-motion:no-preference){
  .rotating{animation:receipt-spin var(--rr-duration-spin) linear infinite;}
  @keyframes receipt-spin{to{transform:rotate(360deg)}}
}
</style>

<script setup lang="ts">
import { computed, inject } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { activeCallSeconds, callHistoryClock, callStageProgress, isActiveCall, type RunTiming } from './modelCallActivity';

const props = defineProps<{ call: RunTiming & { finishedAt?: string | null }; statusLabel: string;
  observedAt?: number; clockOffset?: number; connected: boolean }>();
const { isEnglish, locale, t } = useI18n();
const clock = inject(callHistoryClock);
const copy = (zh: string, en: string) => isEnglish.value ? en : zh;
const number = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }));
const active = computed(() => isActiveCall(props.call.status));
const stale = computed(() => active.value && (!props.connected || (props.observedAt != null
  && (clock?.value ?? Date.now()) - props.observedAt > 45000)));
const step = computed(() => callStageProgress(props.call));
const duration = computed(() => {
  const { call } = props;
  if (!active.value) {
    if (!call.finishedAt) return '';
    const seconds = (Date.parse(call.finishedAt) - Date.parse(call.executionStartedAt || call.startedAt)) / 1000;
    return Number.isFinite(seconds) && seconds >= 0 ? number.value.format(seconds) + ' s' : '';
  }
  const now = (stale.value && props.observedAt != null ? props.observedAt : clock?.value ?? Date.now()) - (props.clockOffset ?? 0);
  const seconds = activeCallSeconds(call, now);
  const sinceSubmission = seconds === undefined && call.status === 'running';
  const value = seconds ?? (sinceSubmission ? activeCallSeconds({ ...call, status: 'queued' }, now) : undefined);
  if (value === undefined) return copy('时长未上报', 'Time not reported');
  const units = value < 60 ? `${value}s` : value < 3600 ? `${Math.floor(value / 60)}m ${value % 60}s`
    : `${Math.floor(value / 3600)}h ${Math.floor(value / 60) % 60}m`;
  const prefix = sinceSubmission ? copy('提交后', 'Since submission') : call.status === 'queued'
    ? copy('已等待', 'Queued for') : copy('已运行', 'Running for');
  return prefix + ' ' + units;
});
const stage = computed(() => props.call.progressStage ? t(props.call.progressStage)
  : copy('进度未上报', 'Progress not reported'));
</script>

<template>
  <div class="call-run-status">
    <span :class="'call-status--' + call.status">{{ statusLabel }}</span>
    <span v-if="stale" class="text-caption text-medium-emphasis ms-1">{{ copy('上次状态', 'Last seen') }}</span>
    <div v-if="duration" class="text-caption text-medium-emphasis">{{ duration }}</div>
    <div v-if="call.status === 'queued' && call.queuePosition" class="text-caption text-medium-emphasis">
      {{ copy(`所在电脑队列第 ${call.queuePosition} 位`, `Position ${call.queuePosition} in that computer’s queue`) }}
    </div>
    <template v-if="call.status === 'running' && (call.progressStage || step || ['image', 'video'].includes(call.kind))">
      <div class="text-caption text-medium-emphasis">{{ stage }}<template v-if="step">
        · {{ number.format(step.value) }} / {{ number.format(step.max) }} {{ call.progressUnit ? t(call.progressUnit) : '' }}
      </template></div>
      <v-progress-linear v-if="step" :model-value="step.percent" :aria-label="copy('当前阶段进度', 'Current stage progress')"
        height="3" color="primary" class="mt-1" />
    </template>
  </div>
</template>

<style scoped>
.call-run-status { min-width: 7rem; }
.call-status--succeeded { color: var(--rr-success-text); }
.call-status--failed { color: var(--rr-error-text); }
</style>

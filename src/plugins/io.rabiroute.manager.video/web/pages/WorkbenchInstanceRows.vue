<script setup lang="ts">
import { computed } from "vue";
import { managerResourceUrl } from "../../../../../ribiwebgui/src/managerApi";
import type { WorkbenchInstance } from "./workbenchEditor";

const props = defineProps<{
  rows: WorkbenchInstance[]; runId: string; list?: boolean; expanded?: boolean; reason?: string;
  waits?: number[]; retryable?: boolean; busy?: boolean; labels?: Record<string, { label: string; terminal?: boolean }>;
}>();
defineEmits<{ retry: [row: WorkbenchInstance]; recheck: [] }>();
const finished = computed(() => props.rows.filter(row => props.labels?.[row.state]?.terminal).length);
const validator = computed(() => props.rows.filter(row => row.maxRounds).at(-1));
const reasonLabels: Record<string, string> = { item_list_stopped: "已停止派发", item_list_empty: "清单为空" };
function artifactHref(id: string) {
  return managerResourceUrl(`/api/video/v2/runs/${encodeURIComponent(props.runId)}/artifacts?artifact=${encodeURIComponent(id)}`);
}
</script>

<template>
  <section class="instance-results" @pointerdown.stop @dblclick="($event.target as HTMLElement).closest('button,a,summary') && $event.stopPropagation()" @wheel.stop>
    <template v-if="list">
      <progress v-if="rows.length" :max="rows.length" :value="finished" :aria-label="`已完成 ${finished} / ${rows.length} 项`" />
      <p v-else>{{ reason ? reasonLabels[reason] ?? reason : expanded ? '清单为空' : '等待读取清单' }}</p>
    </template>
    <template v-else-if="validator">
      <strong>第 {{ validator.instanceKey }} 轮 / 最多 {{ validator.maxRounds }} 轮</strong>
      <p v-if="validator.repairFeedback">第 {{ validator.repairFeedback.round }} 轮校验报错已回传给返修节点</p>
      <pre v-if="validator.repairFeedback">{{ validator.repairFeedback.error }}</pre>
      <button v-if="validator.state === 'failed' && Number(validator.instanceKey) === validator.maxRounds && retryable" type="button" :disabled="busy" @click="$emit('recheck')">编辑草案后重验</button>
    </template>
    <ul v-if="rows.length">
      <li v-for="row in rows" :key="row.id" :data-state="row.state">
        <span>{{ list ? `${(row.index ?? 0) + 1}. ${row.instanceKey}` : `第 ${row.instanceKey} 轮` }}</span>
        <strong>{{ labels?.[row.state]?.label ?? row.state }}</strong>
        <button v-if="list && retryable && ['failed', 'blocked'].includes(row.state)" type="button" :disabled="busy" @click="$emit('retry', row)">只重跑这一项</button>
        <a v-if="row.mediaPath" :href="managerResourceUrl(row.mediaPath)" target="_blank" rel="noopener">{{ row.mediaPath }}</a>
        <a v-for="file in row.artifacts" :key="file.artifactId" :href="artifactHref(file.artifactId)" target="_blank" rel="noopener">{{ file.path }}</a>
        <pre v-if="row.reason">{{ reasonLabels[row.reason] ?? row.reason }}</pre>
        <details v-if="row.outputText"><summary>输出文本</summary><pre>{{ row.outputText }}</pre></details>
      </li>
    </ul>
    <small v-if="list">下游等待{{ waits?.length ? '全部成功，或按连线等待前 ' + waits.join(' / ') + ' 项' : '全部成功' }}</small>
  </section>
</template>

<style scoped>
.instance-results { position:relative; z-index:1; width:100%; min-width:0; padding:.45rem; color:var(--rr-text); font-size:.75rem; }
.instance-results progress { width:100%; height:.35rem; accent-color:var(--rr-accent); }
.instance-results ul { list-style:none; padding:0; margin:.25rem 0; max-height:12rem; overflow:auto; }
.instance-results li { display:flex; flex-wrap:wrap; gap:.25rem .5rem; align-items:baseline; padding:.3rem 0; border-bottom:1px solid var(--rr-border); }
.instance-results strong { color:var(--rr-muted); }
.instance-results [data-state="running"] strong { color:var(--rr-accent); }
.instance-results [data-state="succeeded"] strong { color:rgb(var(--v-theme-success)); }
.instance-results [data-state="failed"] strong { color:rgb(var(--v-theme-error)); }
.instance-results :is(a,button) { color:var(--rr-accent); text-align:left; text-decoration:underline; }
.instance-results :is(a,pre,details) { width:100%; margin:0; white-space:pre-wrap; overflow-wrap:anywhere; }
.instance-results button:disabled { opacity:.55; }
</style>

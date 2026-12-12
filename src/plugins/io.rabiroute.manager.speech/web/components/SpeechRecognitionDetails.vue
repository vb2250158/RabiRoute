<script setup lang="ts">
import { computed } from "vue";
import type { SpeechRecognitionMetadata, SpeechTranscriptSegment } from "@shared/speechControlContract";
import RrDataTable from "../../../../../ribiwebgui/src/components/ui/RrDataTable.vue";

type TableHeader = { key: string; title: string; align?: "start" | "center" | "end" };

const props = defineProps<{ result: SpeechRecognitionMetadata & { segments?: SpeechTranscriptSegment[] } }>();
const emotions = computed(() => [...new Set([
  ...(props.result.emotion ? [props.result.emotion] : []),
  ...(props.result.emotionLabels || [])
])]);
const words = computed(() => props.result.segments?.flatMap(segment => segment.words || []) || []);
const wordRows = computed(() => words.value.map((word, index) => ({
  key: `${index}-${word.word}`,
  word: word.word,
  start: word.start,
  end: word.end,
  confidence: word.probability ?? word.confidence
})));
const wordHeaders: TableHeader[] = [
  { key: "word", title: "词" },
  { key: "start", title: "开始（秒）", align: "end" },
  { key: "end", title: "结束（秒）", align: "end" },
  { key: "confidence", title: "词概率 / 置信度", align: "end" }
];
function seconds(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? value.toFixed(3) : "-";
}
</script>

<template>
  <div class="speech-recognition-details">
    <div v-if="emotions.length || result.audioEvents?.length || result.confidence != null" class="recognition-observations">
      <span v-if="emotions.length">模型情绪：<b data-no-i18n>{{ emotions.join(" / ") }}</b></span>
      <span v-if="result.audioEvents?.length">音频事件：<b data-no-i18n>{{ result.audioEvents.join(" / ") }}</b></span>
      <span v-if="result.confidence != null">整句置信度：<b>{{ result.confidence.toFixed(3) }}</b></span>
    </div>
    <details v-if="result.rawTags?.length">
      <summary>原始标签（{{ result.rawTags.length }}）</summary>
      <code data-no-i18n>{{ result.rawTags.join(" ") }}</code>
    </details>
    <details v-if="words.length">
      <summary>逐词时间（{{ words.length }}）</summary>
      <div class="recognition-word-table">
        <RrDataTable :headers="wordHeaders" :items="wordRows" row-key="key" max-height="260px">
          <template #cell-start="{ value }">{{ seconds(value) }}</template>
          <template #cell-end="{ value }">{{ seconds(value) }}</template>
          <template #cell-confidence="{ value }">{{ seconds(value) }}</template>
        </RrDataTable>
      </div>
    </details>
  </div>
</template>

<style scoped>
.speech-recognition-details { display: grid; gap: 7px; margin-top: 7px; font-size: 12px; }
.recognition-observations { display: flex; flex-wrap: wrap; gap: 7px 16px; color: var(--rr-muted); }
.recognition-observations b { color: var(--rr-text); }
summary { cursor: pointer; color: var(--rr-muted); }
code { display: block; margin-top: 6px; white-space: pre-wrap; overflow-wrap: anywhere; }
.recognition-word-table { margin-top: 6px; }
</style>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { formatWorkbenchHistoryTime, fullWorkbenchHistoryTime } from "./workbenchHistoryTime";

const props = defineProps<{
  versions: readonly {
    id: string;
    createdAt: string;
    file?: string;
    available?: boolean;
    preview?: boolean;
    source?: "generated" | "edited";
  }[];
  selectedId?: string;
  currentId?: string;
  pendingId?: string;
  loading?: boolean;
  loadingMore?: boolean;
  hasMore?: boolean;
  error?: string;
}>();

const emit = defineEmits<{
  select: [id: string];
  loadMore: [];
  retry: [];
}>();

const now = ref(new Date());
const versionsNewestFirst = computed(() => props.versions
  .map(version => {
    const time = Date.parse(version.createdAt);
    return { version, time: Number.isNaN(time) ? -Infinity : time };
  })
  .sort((left, right) => right.time - left.time)
  .map(row => row.version));
let clock: number | undefined;
// event-driven-allow: local display clock; re-renders relative timestamps only, no business state.
onMounted(() => { clock = window.setInterval(() => { now.value = new Date(); }, 30_000); });
onBeforeUnmount(() => { if (clock !== undefined) window.clearInterval(clock); });
</script>

<template>
  <aside class="artifact-history" aria-label="产物版本历史" @wheel.stop>
    <h3 class="history-title">版本历史</h3>
    <div class="history-scroll" :aria-busy="!!(loading || loadingMore)">
      <ol v-if="versionsNewestFirst.length" class="history-versions">
        <li v-for="version in versionsNewestFirst" :key="version.id">
          <button
            type="button"
            class="history-version"
            :aria-pressed="version.id === selectedId"
            :aria-busy="version.id === pendingId"
            :aria-disabled="(version.available === false && !version.preview) || version.id === pendingId"
            :disabled="version.available === false && !version.preview"
            :title="[version.file, fullWorkbenchHistoryTime(version.createdAt)].filter(Boolean).join('\n')"
            @click="(version.available !== false || version.preview) && version.id !== pendingId && emit('select', version.id)"
          >
            <span class="history-version-main" :class="{ 'has-file': version.file }">
              <span v-if="version.file" class="history-file">{{ version.file }}</span>
              <time :datetime="version.createdAt">{{ formatWorkbenchHistoryTime(version.createdAt, now) }}</time>
            </span>
            <small v-if="version.id === pendingId" role="status">读取中…</small>
            <small v-else-if="version.preview">仅可预览</small>
            <small v-else-if="version.available === false">不可读取</small>
            <small v-else-if="version.id === currentId">当前版本</small>
            <small v-else-if="version.source === 'edited'">已编辑</small>
          </button>
        </li>
      </ol>
      <p v-else-if="loading" class="history-status" role="status">正在读取版本…</p>
      <p v-else-if="!error" class="history-status">暂无版本</p>
      <div v-if="error" class="history-error">
        <p class="history-status" role="alert">{{ error }}</p>
        <button type="button" class="history-action" @click="emit('retry')">重试</button>
      </div>
      <button
        v-else-if="hasMore"
        type="button"
        class="history-action"
        :disabled="!!(loading || loadingMore)"
        @click="emit('loadMore')"
      >{{ loadingMore ? "正在加载…" : "加载更多版本" }}</button>
    </div>
  </aside>
</template>

<style scoped>
.artifact-history {
  display:flex; flex-direction:column; min-width:0; min-height:0;
  border-inline-start:1px solid var(--rr-border); background:var(--rr-surface);
}
.history-title { margin:0; padding:13px 14px 8px; color:var(--rr-heading); font-size:13px; font-weight:600; }
.history-scroll { min-height:0; overflow:auto; overscroll-behavior:contain; padding:4px 8px 10px; }
.history-versions { display:grid; gap:3px; padding:0; margin:0; list-style:none; }
.history-version {
  display:flex; align-items:center; justify-content:space-between; gap:8px; width:100%; min-height:34px;
  padding:5px 8px; border:1px solid transparent; border-radius:7px; color:var(--rr-text); text-align:left; font-size:12px;
}
.history-version-main { display:grid; min-width:0; }
.history-file { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.history-version time { overflow-wrap:anywhere; font-variant-numeric:tabular-nums; }
.history-version-main.has-file time { color:var(--rr-muted); font-size:10px; }
.history-version small { flex:none; color:var(--rr-muted); font-size:10px; }
.history-version:not(:disabled):hover,.history-action:hover { background:var(--rr-subtle); }
.history-version:focus-visible,.history-action:focus-visible { outline:2px solid var(--rr-accent); outline-offset:-2px; }
.history-version[aria-pressed="true"] { border-color:var(--rr-accent-border); background:var(--rr-accent-surface); color:var(--rr-heading); }
.history-version[aria-busy="true"],.history-action:disabled { cursor:wait; }
.history-version:disabled { color:var(--rr-muted); cursor:default; }
.history-status { margin:4px 6px; color:var(--rr-muted); font-size:12px; overflow-wrap:anywhere; }
.history-error .history-status { color:var(--rr-error-text); }
.history-action { display:block; margin:5px 0 0; padding:4px 7px; border-radius:6px; color:var(--rr-muted); font-size:12px; }
</style>

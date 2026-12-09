<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { peerManagerPath } from '../../../../../ribiwebgui/src/peerManagerTarget';
import { previewAccessDenied, readPreview, writePreview } from '../../../../../ribiwebgui/src/readPreviewCache';
import PeerServerSelect from '../../../../../ribiwebgui/src/components/PeerServerSelect.vue';

const props = defineProps<{ deviceId: string }>();
const emit = defineEmits<{ changed: [deviceId: string] }>();
const { locale, isEnglish } = useI18n();
const label = (zh: string, en: string) => isEnglish.value ? en : zh;
const sources = computed(() => ({
  '': label('全部来源', 'All sources'), api: 'API', workbench: label('工作台', 'Workbench'),
  voice: label('语音助手', 'Voice assistant'), 'model-library': label('模型库', 'Model library'),
}));
const choices = computed(() => Object.entries(sources.value).map(([value, title]) => ({ value, title })));
const statuses = computed<Record<string, string>>(() => ({
  queued: label('排队中', 'Queued'), running: label('运行中', 'Running'), succeeded: label('成功', 'Succeeded'),
  accepted: label('已转交', 'Dispatched'), failed: label('失败', 'Failed'), cancelled: label('已取消', 'Cancelled'),
  interrupted: label('已中断', 'Interrupted'), uncertain: label('结果待确认', 'Outcome unknown'),
}));
const kinds = computed<Record<string, string>>(() => ({ llm: label('文字', 'Text'), search: label('搜索', 'Search'),
  asr: label('语音识别', 'Transcription'), tts: label('语音合成', 'Speech synthesis'),
  image: label('图片', 'Image'), video: label('视频', 'Video') }));
type Metric = 'inputTokens' | 'outputTokens' | 'cachedTokens' | 'credits' | 'audioSeconds';
type Call = { id: string; source: keyof typeof sources.value; startedAt: string; executionStartedAt?: string;
  finishedAt?: string | null; status: string; model: string; kind: string; provider: string; device: string;
  caller: string; reference: string; usage: Partial<Record<Metric, number>> };
const time = computed(() => new Intl.DateTimeFormat(locale.value, { dateStyle: 'short', timeStyle: 'medium' }));
const number = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 }));
const source = ref('');
const rows = ref<Call[]>([]);
const cursor = ref<string | null>(null);
const loading = ref(false);
const error = ref('');
const previewKey = () => ['model-call-history', props.deviceId, source.value];
let request: AbortController | undefined;

async function load(append = false) {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  const key = previewKey();
  loading.value = true;
  error.value = '';
  try {
    const query = new URLSearchParams({ limit: '50' });
    if (source.value) query.set('source', source.value);
    if (append && cursor.value) query.set('cursor', cursor.value);
    const url = peerManagerPath(props.deviceId, '/api/model-services/api-management/calls?' + query);
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) });
    if (request === controller && previewAccessDenied(response.status)) {
      rows.value = [];
      cursor.value = null;
      writePreview(key, undefined);
    }
    if (response.status === 404) throw Error('unsupported');
    if (!response.ok) throw Error('unavailable');
    const page = await response.json() as { items: Call[]; nextCursor: string | null };
    if (!Array.isArray(page.items)) throw Error('unavailable');
    if (request === controller) {
      rows.value = append ? [...rows.value, ...page.items] : page.items;
      cursor.value = page.nextCursor;
      if (!append) writePreview(key, page.items);
    }
  } catch (cause) {
    if (request === controller) error.value = cause instanceof Error && cause.message === 'unsupported'
      ? label('所选电脑尚未提供统一调用记录。', 'The selected computer does not offer unified call history yet.')
      : label('未能读取调用记录，请刷新重试。', 'Could not load call history. Refresh to try again.');
  } finally {
    if (request === controller) loading.value = false;
  }
}
watch([source, () => props.deviceId], () => {
  rows.value = readPreview<Call[]>(previewKey()) ?? [];
  cursor.value = null;
  void load();
}, { immediate: true });
onBeforeUnmount(() => { request?.abort(); request = undefined; });

function usage(call: Call) {
  const fields: Array<[Metric, string]> = [
    ['inputTokens', label('输入 Token', 'Input tokens')], ['outputTokens', label('输出 Token', 'Output tokens')],
    ['cachedTokens', label('缓存 Token', 'Cached tokens')], ['credits', label('额度', 'Credits')],
    ['audioSeconds', label('音频秒数', 'Audio seconds')],
  ];
  return fields.flatMap(([key, title]) => {
    const value = call.usage[key];
    return value === undefined ? [] : [`${title} ${number.value.format(value)}`];
  });
}
function elapsed(call: Call) {
  if (!call.finishedAt) return '';
  const seconds = (Date.parse(call.finishedAt) - Date.parse(call.executionStartedAt || call.startedAt)) / 1000;
  return Number.isFinite(seconds) && seconds >= 0 ? `${number.value.format(seconds)} s` : '';
}
</script>

<template>
  <section class="model-call-history" :aria-busy="loading">
    <div class="model-call-toolbar">
      <PeerServerSelect class="model-call-filter" :model-value="deviceId" @changed="emit('changed', $event)" />
      <v-autocomplete v-model="source" class="model-call-filter" :items="choices" :label="label('来源', 'Source')"
        density="compact" variant="outlined" hide-details />
      <v-btn variant="tonal" prepend-icon="mdi-refresh" :loading="loading" @click="load()">{{ label('刷新', 'Refresh') }}</v-btn>
    </div>
    <v-alert v-if="error" type="warning" variant="tonal" density="compact">{{ error }}</v-alert>
    <v-card class="app-card">
      <v-progress-linear v-if="loading && !rows.length" indeterminate color="primary" />
      <v-table density="compact">
        <thead><tr>
          <th scope="col">{{ label('时间', 'Time') }}</th>
          <th scope="col">{{ label('来源 / 调用方', 'Source / caller') }}</th>
          <th scope="col">{{ label('模型', 'Model') }}</th>
          <th scope="col">{{ label('执行位置', 'Execution location') }}</th>
          <th scope="col">{{ label('状态 / 耗时', 'Status / duration') }}</th>
          <th scope="col">{{ label('已知用量', 'Reported usage') }}</th>
        </tr></thead>
        <tbody>
          <tr v-for="call in rows" :key="call.id">
            <td class="text-no-wrap">{{ time.format(new Date(call.startedAt)) }}</td>
            <td>{{ sources[call.source] }}<div v-if="call.caller" class="text-caption">{{ call.caller }}</div>
              <div v-if="call.reference" :title="call.reference" class="text-caption">{{ call.reference.slice(0, 8) }}</div>
            </td>
            <td>{{ call.model || kinds[call.kind] || '—' }}<div v-if="call.provider" class="text-caption">{{ call.provider }}</div></td>
            <td>{{ call.device || (call.provider === 'ComfyUI' || call.provider === 'RabiSpeech' ? (deviceId || label('本机', 'This computer')) : call.provider === 'AutoDL' ? label('云端', 'Cloud') : '—') }}</td>
            <td>{{ statuses[call.status] || call.status }}<div v-if="elapsed(call)" class="text-caption">{{ elapsed(call) }}</div></td>
            <td>{{ usage(call).join(' · ') || '—' }}</td>
          </tr>
          <tr v-if="!rows.length && !loading && !error"><td colspan="6" class="text-center pa-6">{{ label('暂无模型调用记录。', 'No model calls recorded yet.') }}</td></tr>
        </tbody>
      </v-table>
      <v-card-actions v-if="cursor" class="justify-center">
        <v-btn :loading="loading" @click="load(true)">{{ label('加载更多', 'Load more') }}</v-btn>
      </v-card-actions>
    </v-card>
  </section>
</template>

<style scoped>
.model-call-history { display: grid; min-width: 0; gap: 12px; }
.model-call-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.model-call-filter { flex: 1 1 14rem; max-width: 20rem; }
.model-call-toolbar > :last-child { margin-inline-start: auto; }
</style>

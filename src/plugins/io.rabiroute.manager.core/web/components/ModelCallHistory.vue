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
const sources = computed<Record<string, string>>(() => ({
  api: 'API', workbench: label('工作台', 'Workbench'), voice: label('语音助手', 'Voice assistant'), 'model-library': label('模型库', 'Model library'),
}));
const statuses = computed<Record<string, string>>(() => ({
  queued: label('排队中', 'Queued'), running: label('运行中', 'Running'), succeeded: label('成功', 'Succeeded'),
  accepted: label('已转交', 'Dispatched'), failed: label('失败', 'Failed'), cancelled: label('已取消', 'Cancelled'),
  interrupted: label('已中断', 'Interrupted'), uncertain: label('结果待确认', 'Outcome unknown'),
}));
const kinds = computed<Record<string, string>>(() => ({
  llm: label('文字', 'Text'), search: label('搜索', 'Search'), asr: label('语音识别', 'Transcription'),
  tts: label('语音合成', 'Speech synthesis'), speaker: label('说话人识别', 'Speaker recognition'),
  image: label('图片', 'Image'), video: label('视频', 'Video'),
}));
const choices = (values: Record<string, string>) => [{ value: '', title: label('全部', 'All') },
  ...Object.entries(values).map(([value, title]) => ({ value, title }))];
type Metric = 'inputTokens' | 'outputTokens' | 'cachedTokens' | 'credits' | 'audioSeconds';
type Call = { id: string; source: string; startedAt: string; executionStartedAt?: string;
  finishedAt?: string | null; status: string; model: string; kind: string; provider: string; device: string;
  caller: string; reference: string; connection?: string; channel?: string; media?: 'available' | 'removed';
  references?: number; inputs?: { id: string; kind: 'image' | 'video' }[]; usage: Partial<Record<Metric, number>> };
type Storage = { maxBytes: number | null; usedBytes: number };
const time = computed(() => new Intl.DateTimeFormat(locale.value, { dateStyle: 'short', timeStyle: 'medium' }));
const number = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 }));
const source = ref('');
const status = ref('');
const kind = ref('');
const search = ref('');
const query = ref('');
const rows = ref<Call[]>([]);
const cursor = ref<string | null>(null);
const loading = ref(false);
const live = ref(false);
const unavailablePreviews = ref(new Set<string>());
const error = ref('');
const selected = ref<Call>();
const detailLive = ref(false);
const detailError = ref('');
const storageOpen = ref(false);
const storage = ref<Storage>();
const storageError = ref('');
const storageBusy = ref(false);
const maxGiB = ref('');
const gibibyte = 1024 ** 3;
const scope = computed(() => [props.deviceId, source.value, kind.value, status.value, query.value]);
const api = (suffix: string) => peerManagerPath(props.deviceId, '/api/model-services/api-management' + suffix);
const previewKey = () => ['model-call-history', ...scope.value];
const detailPath = (id: string) => '/calls/' + encodeURIComponent(id);
const content = (id: string, assetId?: string) => api(detailPath(id) + '/media' + (assetId ? '/' + encodeURIComponent(assetId) : ''));
const capacity = computed(() => maxGiB.value.trim() ? Number(maxGiB.value) : null);
const validCapacity = computed(() => capacity.value === null || (Number.isInteger(capacity.value) && capacity.value >= 1 && capacity.value <= Math.floor(Number.MAX_SAFE_INTEGER / gibibyte)));
let request: AbortController | undefined;
let detailRequest: AbortController | undefined;
let storageRequest: AbortController | undefined;

watch(search, (value, _old, cleanup) => {
  const timer = window.setTimeout(() => { query.value = value.trim(); }, 250);
  cleanup(() => window.clearTimeout(timer));
});

function clearPreview(key: string[]) {
  rows.value = [];
  cursor.value = null;
  live.value = false;
  writePreview(key, undefined);
}

async function load(append = false) {
  request?.abort();
  const controller = new AbortController();
  request = controller;
  const key = previewKey();
  loading.value = true;
  error.value = '';
  try {
    const params = new URLSearchParams({ limit: '50' });
    for (const [name, value] of Object.entries({ source: source.value, kind: kind.value, status: status.value, q: query.value })) {
      if (value) params.set(name, value);
    }
    if (append && cursor.value) params.set('cursor', cursor.value);
    const response = await fetch(api('/calls?' + params), { cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) });
    if (request === controller && previewAccessDenied(response.status)) clearPreview(key);
    if (response.status === 404) throw Error('unsupported');
    if (!response.ok) throw Error('unavailable');
    const page = await response.json() as { items: Call[]; nextCursor: string | null };
    if (!Array.isArray(page.items)) throw Error('unavailable');
    if (request === controller) {
      rows.value = append ? [...rows.value, ...page.items] : page.items;
      cursor.value = page.nextCursor;
      live.value = true;
      if (!append) {
        unavailablePreviews.value.clear();
        writePreview(key, page.items);
      }
    }
  } catch (cause) {
    if (request === controller) error.value = cause instanceof Error && cause.message === 'unsupported'
      ? label('所选电脑尚未提供统一调用记录。', 'The selected computer does not offer unified call history yet.')
      : label('未能读取调用记录，请刷新重试。', 'Could not load call history. Refresh to try again.');
  } finally {
    if (request === controller) loading.value = false;
  }
}

function closeDetail() {
  detailRequest?.abort();
  detailRequest = undefined;
  selected.value = undefined;
  detailError.value = '';
  detailLive.value = false;
}
async function openDetail(call: Call) {
  closeDetail();
  selected.value = call;
  const controller = new AbortController();
  detailRequest = controller;
  try {
    const response = await fetch(api(detailPath(call.id)), { cache: 'no-store', signal: controller.signal });
    if (detailRequest !== controller) return;
    if (response.status === 401 || response.status === 403) {
      closeDetail();
      clearPreview(previewKey());
      error.value = label('调用记录访问权限已失效，请重新打开页面。', 'Access expired. Open the page again.');
      return;
    }
    if (!response.ok) throw Error('unavailable');
    const value = await response.json() as Call;
    if (detailRequest === controller && value.id === call.id) {
      selected.value = value;
      detailLive.value = true;
    }
  } catch {
    if (detailRequest === controller) detailError.value = label('详情暂不可读取，以下是列表记录。', 'Details are unavailable. The list summary is shown.');
  }
}

async function openStorage() {
  storageOpen.value = true;
  await requestStorage(false);
}
async function requestStorage(save: boolean) {
  storageRequest?.abort();
  const controller = new AbortController();
  storageRequest = controller;
  storageBusy.value = true;
  storageError.value = '';
  if (!save) storage.value = undefined;
  try {
    const response = await fetch(api('/media-storage'), { cache: 'no-store', signal: controller.signal,
      ...(save ? { method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ maxGiB: capacity.value }) } : {}) });
    if (!response.ok) throw Error('unavailable');
    const value = await response.json() as Storage;
    if (storageRequest !== controller) return;
    storage.value = value;
    maxGiB.value = value.maxBytes === null ? '' : String(value.maxBytes / gibibyte);
    if (save) void load();
  } catch {
    if (storageRequest === controller) storageError.value = save
      ? label('容量设置未确认，请重新打开核对。', 'Update not confirmed. Reopen storage settings to check.')
      : label('暂时无法读取媒体容量。', 'Could not read media storage.');
  } finally { if (storageRequest === controller) storageBusy.value = false; }
}
watch(scope, () => {
  closeDetail();
  rows.value = readPreview<Call[]>(previewKey()) ?? [];
  cursor.value = null;
  live.value = false;
  void load();
}, { immediate: true });
watch(() => props.deviceId, () => {
  storageOpen.value = false;
  storageRequest?.abort();
});
onBeforeUnmount(() => { request?.abort(); request = undefined; closeDetail(); storageRequest?.abort(); storageRequest = undefined; });

function usage(call: Call) {
  const fields: Array<[Metric, string]> = [
    ['inputTokens', label('输入', 'Input')], ['outputTokens', label('输出', 'Output')],
    ['cachedTokens', label('缓存', 'Cached')], ['credits', label('额度', 'Credits')],
    ['audioSeconds', label('音频秒数', 'Audio seconds')],
  ];
  return fields.flatMap(([key, title]) => {
    const value = call.usage[key];
    return value === undefined ? [] : [{ key, title, value: number.value.format(value) }];
  });
}
function elapsed(call: Call) {
  if (!call.finishedAt) return '';
  const seconds = (Date.parse(call.finishedAt) - Date.parse(call.executionStartedAt || call.startedAt)) / 1000;
  return Number.isFinite(seconds) && seconds >= 0 ? number.value.format(seconds) + ' s' : '';
}
const date = (value?: string | null) => value && Number.isFinite(Date.parse(value)) ? time.value.format(new Date(value)) : '—';
const model = (call: Call) => call.model || (call.channel === 'CLI' ? label('默认模型', 'Default model') : kinds.value[call.kind]) || '—';
const provider = (call: Call) => [call.connection, call.provider].filter((value, index, all) => value && all.indexOf(value) === index).join(' · ');
const device = (call: Call) => call.device || (['ComfyUI', 'RabiSpeech'].includes(call.provider) ? (props.deviceId || label('本机', 'This computer')) : call.provider === 'AutoDL' ? label('云端', 'Cloud') : '—');
const mediaError = ref(false);
watch(selected, () => { mediaError.value = false; });
</script>

<template>
  <section class="model-call-history" :aria-busy="loading">
    <div class="model-call-toolbar">
      <PeerServerSelect class="target-filter" :model-value="deviceId" @changed="emit('changed', $event)" />
      <v-autocomplete v-model="source" class="model-call-filter" :items="choices(sources)" :label="label('调用来源', 'Source')" density="compact" variant="outlined" hide-details />
      <v-autocomplete v-model="kind" class="model-call-filter" :items="choices(kinds)" :label="label('模型类型', 'Model type')" density="compact" variant="outlined" hide-details />
      <v-autocomplete v-model="status" class="model-call-filter" :items="choices(statuses)" :label="label('状态', 'Status')" density="compact" variant="outlined" hide-details />
      <v-text-field v-model="search" class="search-filter" prepend-inner-icon="mdi-magnify" maxlength="128"
        :label="label('搜索调用方、模型或提供方', 'Search caller, model or provider')" density="compact" variant="outlined" hide-details />
      <v-btn variant="tonal" prepend-icon="mdi-refresh" :loading="loading" @click="load()">{{ label('刷新', 'Refresh') }}</v-btn>
      <v-btn variant="text" prepend-icon="mdi-harddisk" @click="openStorage">{{ label('媒体容量', 'Media storage') }}</v-btn>
    </div>
    <v-alert v-if="error" type="warning" variant="tonal" density="compact">{{ error }}</v-alert>
    <v-card class="app-card">
      <v-progress-linear v-if="loading && !rows.length" indeterminate color="primary" />
      <v-table density="compact" class="model-call-table">
        <thead><tr>
          <th scope="col">{{ label('时间', 'Time') }}</th>
          <th scope="col">{{ label('调用方', 'Caller') }}</th>
          <th scope="col">{{ label('模型 / 提供方', 'Model / provider') }}</th>
          <th scope="col">{{ label('执行位置', 'Execution location') }}</th>
          <th scope="col">{{ label('状态 / 耗时', 'Status / duration') }}</th>
          <th scope="col">{{ label('用量', 'Usage') }}</th>
          <th scope="col">{{ label('详细信息', 'Details') }}</th>
        </tr></thead>
        <tbody>
          <tr v-for="call in rows" :key="call.id">
            <td class="text-no-wrap">{{ date(call.startedAt) }}</td>
            <td>{{ call.caller || label('未记录调用方', 'Caller not recorded') }}<div class="text-caption text-medium-emphasis">{{ sources[call.source] || call.source }}<template v-if="call.channel === 'CLI'"> · CLI</template></div></td>
            <td>{{ model(call) }}<div v-if="provider(call)" class="text-caption text-medium-emphasis">{{ provider(call) }}</div></td>
            <td>{{ device(call) }}</td>
            <td class="text-no-wrap"><span :class="'call-status--' + call.status">{{ statuses[call.status] || call.status }}</span>
              <div v-if="elapsed(call)" class="text-caption text-medium-emphasis">{{ elapsed(call) }}</div>
            </td>
            <td>
              <div v-for="part in usage(call)" :key="part.key" class="text-caption text-no-wrap">{{ part.title }} {{ part.value }}{{ part.key.endsWith('Tokens') ? ' Token' : '' }}</div>
              <span v-if="!usage(call).length">—</span>
            </td>
            <td>
              <button v-if="live && call.media === 'available'" type="button" class="media-preview"
                :aria-label="label('预览媒体并查看详情', 'Preview media and open details')" @click="openDetail(call)">
                <img v-if="call.kind === 'image' && !unavailablePreviews.has(call.id)" :src="content(call.id)" alt="" loading="lazy" @error="unavailablePreviews.add(call.id)" />
                <v-icon v-else :icon="call.kind === 'video' ? 'mdi-play-circle-outline' : 'mdi-image-outline'" />
              </button>
              <v-btn v-else size="small" variant="text" :title="call.reference || call.id" @click="openDetail(call)">
                {{ call.media === 'removed' ? label('已清理 · 详情', 'Removed · Details') : label('查看详情', 'View details') }}
              </v-btn>
            </td>
          </tr>
          <tr v-if="!rows.length && !loading && !error"><td colspan="7" class="text-center pa-6">{{ label('没有符合条件的调用记录。', 'No matching calls.') }}</td></tr>
        </tbody>
      </v-table>
      <v-card-actions v-if="cursor" class="justify-center">
        <v-btn :loading="loading" @click="load(true)">{{ label('加载更多', 'Load more') }}</v-btn>
      </v-card-actions>
    </v-card>

    <v-dialog :model-value="Boolean(selected)" max-width="760" @update:model-value="open => { if (!open) closeDetail(); }">
      <v-card v-if="selected">
        <v-card-title>{{ label('调用详情', 'Call details') }}</v-card-title>
        <v-card-text>
          <v-alert v-if="detailError" type="warning" variant="tonal" density="compact">{{ detailError }}</v-alert>
          <dl class="detail-summary">
            <dt>{{ label('调用方', 'Caller') }}</dt><dd>{{ [selected.caller, sources[selected.source] || selected.source, selected.channel].filter(Boolean).join(' · ') }}</dd>
            <dt>{{ label('模型', 'Model') }}</dt><dd>{{ [model(selected), provider(selected)].filter(Boolean).join(' · ') }}</dd>
            <dt>{{ label('执行位置', 'Execution location') }}</dt><dd>{{ device(selected) }}</dd>
            <dt>{{ label('开始 / 结束', 'Started / finished') }}</dt><dd>{{ date(selected.executionStartedAt || selected.startedAt) }} → {{ date(selected.finishedAt) }}</dd>
            <dt>{{ label('状态 / 耗时', 'Status / duration') }}</dt>
            <dd><span :class="'call-status--' + selected.status">{{ statuses[selected.status] || selected.status }}</span> · {{ elapsed(selected) || '—' }}</dd>
            <dt>{{ label('用量', 'Usage') }}</dt>
            <dd>{{ usage(selected).map(part => part.title + ' ' + part.value + (part.key.endsWith('Tokens') ? ' Token' : '')).join(' · ') || label('未上报', 'Not reported') }}</dd>
            <dt>{{ label('记录编号', 'Call ID') }}</dt><dd>{{ selected.id }}</dd>
            <template v-if="selected.reference && selected.reference !== selected.id"><dt>{{ label('来源编号', 'Source reference') }}</dt><dd>{{ selected.reference }}</dd></template>
          </dl>
          <template v-if="detailLive && selected.media === 'available' && !mediaError">
            <img v-if="selected.kind === 'image'" class="detail-media" :src="content(selected.id)" :alt="label('生成结果', 'Generated output')" @error="mediaError = true" />
            <video v-else class="detail-media" :src="content(selected.id)" controls playsinline preload="metadata" @error="mediaError = true" />
          </template>
          <p v-if="mediaError || selected.media === 'removed'" class="text-medium-emphasis">{{ label('生成文件已清理或暂不可读取。', 'The generated file was removed or is unavailable.') }}</p>
          <details v-if="detailLive && selected.inputs?.length">
            <summary>{{ label('参考素材', 'Reference media') }}</summary>
            <div class="reference-media">
              <template v-for="(asset, index) in selected.inputs" :key="asset.id">
                <img v-if="asset.kind === 'image'" :src="content(selected.id, asset.id)" :alt="label('参考图片 ', 'Reference image ') + (index + 1)" loading="lazy" />
                <video v-else :src="content(selected.id, asset.id)" controls playsinline preload="none" />
              </template>
            </div>
          </details>
        </v-card-text>
        <v-card-actions><v-spacer /><v-btn @click="closeDetail">{{ label('关闭', 'Close') }}</v-btn></v-card-actions>
      </v-card>
    </v-dialog>

    <v-dialog v-model="storageOpen" :persistent="storageBusy" max-width="480">
      <v-card>
        <v-card-title>{{ label('API 图片与视频容量', 'API image and video storage') }}</v-card-title>
        <v-card-text>
          <v-progress-linear v-if="storageBusy && !storage" indeterminate color="primary" />
          <v-alert v-if="storageError" type="warning" variant="tonal" density="compact">{{ storageError }}</v-alert>
          <template v-if="storage">
            <p class="mb-3">{{ label('已占用', 'Used') }} {{ number.format(storage.usedBytes / (1024 ** 2)) }} MiB</p>
            <v-text-field v-model="maxGiB" type="number" min="1" step="1" variant="outlined" density="compact"
              suffix="GiB" :label="label('最大容量', 'Maximum storage')" :hint="label('留空则长期保留。超过限制时先清理最早的媒体，保留调用记录。', 'Leave blank to keep files indefinitely. Oldest media is removed first while call records are kept.')"
              persistent-hint />
          </template>
        </v-card-text>
        <v-card-actions><v-spacer /><v-btn :disabled="storageBusy" @click="storageOpen = false">{{ label('关闭', 'Close') }}</v-btn>
          <v-btn v-if="storage" color="primary" variant="tonal" :loading="storageBusy" :disabled="!validCapacity" @click="requestStorage(true)">{{ label('保存并应用', 'Save and apply') }}</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </section>
</template>

<style scoped>
.model-call-history { display: grid; min-width: 0; gap: 12px; }
.model-call-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.target-filter { flex: 1 1 13rem; }
.model-call-filter { flex: 1 1 8rem; max-width: 16rem; }
.search-filter { flex: 1 1 15rem; }
.model-call-table :deep(table) { min-width: 58rem; }
.model-call-table :deep(tbody td) { padding-block: 6px; }
.call-status--succeeded { color: var(--rr-success-text); }
.call-status--failed { color: var(--rr-error-text); }
.media-preview { width: 5rem; aspect-ratio: 16 / 9; display: grid; place-items: center; overflow: hidden; border-radius: 6px; background: var(--rr-canvas); }
.media-preview img { width: 100%; height: 100%; object-fit: cover; }
.detail-summary { display: grid; grid-template-columns: auto 1fr; gap: 8px 16px; margin-bottom: 14px; overflow-wrap: anywhere; }
.detail-media { display: block; width: 100%; max-height: min(480px, 55vh); object-fit: contain; background: var(--rr-canvas); }
.reference-media { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: 8px; margin-top: 8px; }
.reference-media > * { width: 100%; max-height: 22rem; object-fit: contain; }
</style>

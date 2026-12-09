<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { peerManagerPath } from '../../../../../ribiwebgui/src/peerManagerTarget';
import { managerEventSource, managerResourceUrl } from '../../../../../ribiwebgui/src/managerApi';
import { mediaLibraryName } from '../../../../../ribiwebgui/src/components/modelLibraryPresentation';
import { clearPreviewPrefix, previewAccessDenied, readPreview, writePreview } from '../../../../../ribiwebgui/src/readPreviewCache';
import type { SpeechServerDirectory } from '../../../../shared/peerTunnelContract';
import ModelCallMediaPreview from './ModelCallMediaPreview.vue';
import ModelCallRunStatus from './ModelCallRunStatus.vue';
import { allCallDevices, callPageSize, compareCalls, mergeCallPage, readCallDevices,
  type CachedCallPage, type CallPage } from './modelCallHistoryPages';
import { callHistoryClock, isActiveCall, legacyMatches, type RunTiming } from './modelCallActivity';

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
type Parameter = string | number | boolean;
type Call = RunTiming & { id: string; source: string;
  finishedAt?: string | null; status: string; model: string; kind: string; provider: string; device: string;
  catalogModelId?: string; catalogModelName?: string; parameters?: Record<string, Parameter>;
  caller: string; callerIp?: string; reference: string; connection?: string; channel?: string; media?: 'available' | 'removed';
  references?: number; inputs?: { id: string; kind: 'image' | 'video' }[]; usage: Partial<Record<Metric, number>> };
type Storage = { maxBytes: number | null; usedBytes: number };
type CallRow = Call & { historyDeviceId: string };
type Directory = SpeechServerDirectory['peers'];
type Activity = { items: Call[]; ids: ReadonlySet<string>; at: number; clockOffset: number; partial: boolean };
const time = computed(() => new Intl.DateTimeFormat(locale.value, { dateStyle: 'short', timeStyle: 'medium' }));
const number = computed(() => new Intl.NumberFormat(locale.value, { maximumFractionDigits: 2 }));
const source = ref('');
const status = ref('');
const kind = ref('');
const search = ref('');
const query = ref('');
const directoryKey = ['model-call-history-directory'];
const peers = shallowRef<Directory>(readPreview<Directory>(directoryKey) ?? []);
const targets = computed(() => props.deviceId === allCallDevices
  ? [...new Set(['', ...peers.value.map(peer => peer.deviceId)])] : [props.deviceId]);
const peerById = computed(() => new Map(peers.value.map(peer => [peer.deviceId, peer])));
function canReadDevice(id: string) {
  const peer = peerById.value.get(id);
  return !peer || (peer.online && peer.supported);
}
const deviceOptions = computed<{ title: string; value: string; subtitle?: string }[]>(() => [
  { title: label('全部机器', 'All computers'), value: allCallDevices },
  { title: label('本机', 'This computer'), value: '' },
  ...peers.value.map(peer => ({ title: peer.name, value: peer.deviceId, subtitle: !peer.online
    ? label('离线 · 已缓存记录', 'Offline · cached records') : undefined })),
  ...(![allCallDevices, ''].includes(props.deviceId) && !peerById.value.has(props.deviceId)
    ? [{ title: props.deviceId, value: props.deviceId }] : []),
]);
const pages = shallowRef(new Map<string, CachedCallPage<Call>>());
const activity = shallowRef(new Map<string, Activity>());
const activityFailures = shallowRef(new Set<string>());
const activityLoading = ref(false);
const liveDevices = shallowRef(new Set<string>());
const unavailable = shallowRef(new Set<string>());
const includesActivity = computed(() => !status.value || isActiveCall(status.value));
const now = ref(Date.now());
provide(callHistoryClock, now);
const rows = computed(() => targets.value.flatMap(id =>
  (pages.value.get(id)?.items ?? []).map(call => ({ ...call, historyDeviceId: id }))).sort(compareCalls));
const activeRows = computed(() => {
  if (!includesActivity.value) return [];
  return targets.value.flatMap(id => {
    const snapshot = activity.value.get(id);
    const history = pages.value.get(id)?.items.filter(row => isActiveCall(row.status)) ?? [];
    const items = snapshot?.items ?? history;
    const uncovered = snapshot?.partial ? history.filter(row => !snapshot.ids.has(row.id)) : [];
    return [...items, ...uncovered].map(row => ({ ...row, historyDeviceId: id }));
  }).sort((a, b) => {
    if (a.status !== b.status) return a.status === 'running' ? -1 : 1;
    if (a.status === 'running') return compareCalls(a, b);
    return a.historyDeviceId.localeCompare(b.historyDeviceId)
      || (a.queuePosition && b.queuePosition ? a.queuePosition - b.queuePosition : -compareCalls(a, b));
  });
});
const runningCount = computed(() => activeRows.value.filter(row => row.status === 'running').length);
const activityPartial = computed(() => targets.value.some(id => activity.value.get(id)?.partial));
const historicalRows = computed(() => rows.value.filter(row => !isActiveCall(row.status)));
const visibleLimit = ref(callPageSize);
const visibleRows = computed(() => [...activeRows.value, ...historicalRows.value.slice(0, visibleLimit.value)]);
const cursor = computed(() => !isActiveCall(status.value) && targets.value.some(id => canReadDevice(id) && pages.value.get(id)?.nextCursor));
const partial = computed(() => targets.value.filter(id => unavailable.value.has(id) || !canReadDevice(id)
  || (includesActivity.value && activityFailures.value.has(id))).length);
const loading = ref(false);
const error = ref('');
const selected = ref<CallRow>();
const detailVideo = ref<HTMLVideoElement | null>(null);
const videoLoop = ref(false);
const detailLive = ref(false);
const detailError = ref('');
const storageOpen = ref(false);
const storage = ref<Storage>();
const storageError = ref('');
const storageBusy = ref(false);
const maxGiB = ref('');
const gibibyte = 1024 ** 3;
const scope = computed(() => [source.value, kind.value, status.value, query.value]);
const api = (deviceId: string, suffix: string) => peerManagerPath(deviceId, '/api/model-services/api-management' + suffix);
const pageKey = (deviceId: string) => ['model-call-pages', deviceId, ...scope.value];
const detailKey = (row: CallRow) => ['model-call-details', row.historyDeviceId, row.id, row.finishedAt ?? row.status, 2];
const detailPath = (id: string) => '/calls/' + encodeURIComponent(id);
const content = (row: CallRow, assetId?: string) => managerResourceUrl(api(row.historyDeviceId,
  detailPath(row.id) + '/media' + (assetId ? '/' + encodeURIComponent(assetId) : '')));
const storageDevice = computed(() => props.deviceId === allCallDevices ? '' : props.deviceId);
const capacity = computed(() => maxGiB.value.trim() ? Number(maxGiB.value) : null);
const validCapacity = computed(() => capacity.value === null || (Number.isInteger(capacity.value) && capacity.value >= 1 && capacity.value <= Math.floor(Number.MAX_SAFE_INTEGER / gibibyte)));
let request: AbortController | undefined;
let activityRequest: AbortController | undefined;
let directoryRequest: AbortController | undefined;
let detailRequest: AbortController | undefined;
let storageRequest: AbortController | undefined;
let activityDeadline: ReturnType<typeof setTimeout> | undefined;
let elapsedDeadline: ReturnType<typeof setTimeout> | undefined;
let jobChangeDeadline: ReturnType<typeof setTimeout> | undefined;
const jobStreams = new Map<string, EventSource>();
const changedDevices = new Set<string>();
let mounted = false;
let queueNewTargets = false;
const activityCheckedAt = new Map<string, number>();
const legacyUntil = new Map<string, number>();
const pendingHistoryRefresh = new Set<string>();
const refreshMs = 60_000;

watch(search, (value, _old, cleanup) => {
  const timer = window.setTimeout(() => { query.value = value.trim(); }, 250);
  cleanup(() => window.clearTimeout(timer));
});

function forgetDevice(id: string) {
  clearPreviewPrefix(['model-call-pages', id]);
  clearPreviewPrefix(['model-call-details', id]);
  const next = new Map(pages.value);
  next.delete(id);
  pages.value = next;
  const updates = new Map(activity.value);
  updates.delete(id);
  activity.value = updates;
  liveDevices.value = new Set([...liveDevices.value].filter(device => device !== id));
  if (selected.value?.historyDeviceId === id) closeDetail();
}

async function readDirectory() {
  if (directoryRequest) return;
  const controller = new AbortController();
  directoryRequest = controller;
  try {
    const response = await fetch('/api/rabilink/peer/servers', { cache: 'no-store',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
    if (controller.signal.aborted) return;
    if (previewAccessDenied(response.status)) {
      for (const peer of peers.value) forgetDevice(peer.deviceId);
      peers.value = [];
      writePreview(directoryKey, undefined);
    }
    if (!response.ok) return;
    const directory = await response.json() as SpeechServerDirectory;
    if (!controller.signal.aborted && Array.isArray(directory.peers)) {
      const retained = new Set(directory.peers.map(peer => peer.deviceId));
      for (const peer of peers.value) if (!retained.has(peer.deviceId)) forgetDevice(peer.deviceId);
      peers.value = directory.peers;
      writePreview(directoryKey, directory.peers);
    }
  } catch { /* Cached device names and records remain available. */ }
  finally { if (directoryRequest === controller) directoryRequest = undefined; }
}

function callFilters(limit: number) {
  const params = new URLSearchParams({ limit: String(limit) });
  for (const [name, value] of Object.entries({ source: source.value, kind: kind.value, status: status.value, q: query.value })) {
    if (value) params.set(name, value);
  }
  return params;
}

function flushActivityHistory() {
  if (request || !pendingHistoryRefresh.size) return;
  const devices = new Set(pendingHistoryRefresh);
  pendingHistoryRefresh.clear();
  void load(false, true, undefined, devices);
}

async function load(append = false, force = false, boundary?: CallRow, only?: Set<string>) {
  if (request || isActiveCall(status.value)) return;
  const wanted = targets.value.filter(id => {
    const previous = pages.value.get(id);
    if (!canReadDevice(id) || (only && !only.has(id))) return false;
    if (append) {
      const last = previous?.items.at(-1);
      return Boolean(previous?.nextCursor && (!boundary || !last || compareCalls(last, boundary) <= 0));
    }
    return force || !previous || Date.now() - previous.checkedAt >= refreshMs;
  });
  if (!wanted.length) return;
  const controller = new AbortController();
  request = controller;
  loading.value = true;
  error.value = '';
  const filters = callFilters(callPageSize);
  try {
    await readCallDevices(wanted, controller.signal, async id => {
      const key = pageKey(id);
      const previous = pages.value.get(id);
      const params = new URLSearchParams(filters);
      if (append && previous?.nextCursor) params.set('cursor', previous.nextCursor);
      try {
        const response = await fetch(api(id, '/calls?' + params), { cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) });
        if (controller.signal.aborted || !targets.value.includes(id)) return;
        if (previewAccessDenied(response.status)) forgetDevice(id);
        if (!response.ok) throw Error('unavailable');
        const page = await response.json() as CallPage<Call>;
        if (controller.signal.aborted || !targets.value.includes(id)) return;
        if (!Array.isArray(page.items) || (page.nextCursor !== null && typeof page.nextCursor !== 'string')) throw Error('unavailable');
        const next = mergeCallPage(previous, page, append);
        pages.value = new Map(pages.value).set(id, next);
        liveDevices.value = new Set(liveDevices.value).add(id);
        unavailable.value = new Set([...unavailable.value].filter(device => device !== id));
        if (next.items.length <= 150) writePreview(key, next);
        else if (!append) writePreview(key, { ...page, checkedAt: next.checkedAt });
      } catch {
        if (!controller.signal.aborted) unavailable.value = new Set(unavailable.value).add(id);
      }
    });
  } finally {
    if (request === controller) {
      request = undefined;
      loading.value = false;
      if (queueNewTargets) {
        queueNewTargets = false;
        void load();
      }
      flushActivityHistory();
    }
  }
}

async function loadActivity(force = false) {
  if (activityRequest || !includesActivity.value || document.hidden) return;
  const time = Date.now();
  const wanted = targets.value.filter(id => {
    if (!canReadDevice(id)) return false;
    const active = activity.value.get(id)?.items.length;
    const interval = (legacyUntil.get(id) ?? 0) > time ? 30_000 : active ? 8_000 : 20_000;
    return force || time - (activityCheckedAt.get(id) ?? 0) >= interval;
  });
  if (!wanted.length) return;
  const controller = new AbortController();
  activityRequest = controller;
  activityLoading.value = true;
  const filters = callFilters(100);
  try {
    await readCallDevices(wanted, controller.signal, async id => {
      activityCheckedAt.set(id, Date.now());
      try {
        const requestOptions = { cache: 'no-store' as const, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(9000)]) };
        let legacy = (legacyUntil.get(id) ?? 0) > Date.now();
        let response: Response | undefined;
        if (!legacy) {
          response = await fetch(api(id, '/calls/active?' + filters), requestOptions);
          if (response.status === 404) {
            legacyUntil.set(id, Date.now() + 5 * 60_000);
            legacy = true;
          }
        }
        if (legacy) response = await fetch(api(id, '/calls?limit=100'), requestOptions);
        if (!response || controller.signal.aborted || !targets.value.includes(id)) return;
        if (previewAccessDenied(response.status)) forgetDevice(id);
        if (!response.ok) throw Error('unavailable');
        const payload = await response.json() as CallPage<Call> & { observedAt?: string; hasMore?: boolean };
        if (controller.signal.aborted || !targets.value.includes(id) || !Array.isArray(payload.items)) return;
        const at = Date.now();
        const observedAt = Date.parse(payload.observedAt ?? '');
        const items = payload.items.filter(row => legacy ? legacyMatches(row, filters) : isActiveCall(row.status));
        const partial = legacy ? Boolean(payload.nextCursor) : Boolean(payload.hasMore);
        const ids = new Set(items.map(row => row.id));
        const previous = activity.value.get(id)?.items ?? pages.value.get(id)?.items.filter(row => isActiveCall(row.status));
        if (!partial && previous?.some(row => !ids.has(row.id))) pendingHistoryRefresh.add(id);
        activity.value = new Map(activity.value).set(id, { items, ids, at, partial, clockOffset: Number.isFinite(observedAt) ? at - observedAt : 0 });
        activityFailures.value = new Set([...activityFailures.value].filter(device => device !== id));
      } catch {
        if (!controller.signal.aborted) activityFailures.value = new Set(activityFailures.value).add(id);
      }
    });
  } finally {
    if (activityRequest === controller) {
      activityRequest = undefined;
      activityLoading.value = false;
      scheduleActivityCheck();
      scheduleJobRefresh();
    }
    if (!controller.signal.aborted) flushActivityHistory();
  }
}

function closeDetail() {
  detailRequest?.abort();
  detailRequest = undefined;
  selected.value = undefined;
  videoLoop.value = false;
  detailError.value = '';
  detailLive.value = false;
}
async function openDetail(call: CallRow) {
  closeDetail();
  const key = detailKey(call);
  const fresh = readPreview<Call>(key, refreshMs);
  const cached = fresh ?? readPreview<Call>(key);
  selected.value = cached ? { ...cached, historyDeviceId: call.historyDeviceId } : call;
  detailLive.value = Boolean(cached);
  if (fresh || !canReadDevice(call.historyDeviceId)) return;
  const controller = new AbortController();
  detailRequest = controller;
  try {
    const response = await fetch(api(call.historyDeviceId, detailPath(call.id)), { cache: 'no-store',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) });
    if (detailRequest !== controller) return;
    if (response.status === 401 || response.status === 403) {
      forgetDevice(call.historyDeviceId);
      error.value = label('调用记录访问权限已失效，请重新打开页面。', 'Access expired. Open the page again.');
      return;
    }
    if (response.status === 404) {
      writePreview(key, undefined);
      selected.value = call;
      detailLive.value = false;
    }
    if (!response.ok) throw Error('unavailable');
    const value = await response.json() as Call;
    if (detailRequest === controller && value.id === call.id) {
      selected.value = { ...value, historyDeviceId: call.historyDeviceId };
      detailLive.value = true;
      writePreview(key, value);
    }
  } catch {
    if (detailRequest === controller && !detailLive.value) detailError.value = label('详情暂不可读取，以下是列表记录。', 'Details are unavailable. The list summary is shown.');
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
    const response = await fetch(api(storageDevice.value, '/media-storage'), { cache: 'no-store', signal: controller.signal,
      ...(save ? { method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ maxGiB: capacity.value }) } : {}) });
    if (!response.ok) throw Error('unavailable');
    const value = await response.json() as Storage;
    if (storageRequest !== controller) return;
    storage.value = value;
    maxGiB.value = value.maxBytes === null ? '' : String(value.maxBytes / gibibyte);
    if (save) void load(false, true);
  } catch {
    if (storageRequest === controller) storageError.value = save
      ? label('容量设置未确认，请重新打开核对。', 'Update not confirmed. Reopen storage settings to check.')
      : label('暂时无法读取媒体容量。', 'Could not read media storage.');
  } finally { if (storageRequest === controller) storageBusy.value = false; }
}
function hydrateTargets() {
  const current = new Map(pages.value);
  for (const id of targets.value) {
    if (current.has(id)) continue;
    const cached = readPreview<CachedCallPage<Call>>(pageKey(id));
    if (cached) current.set(id, cached);
  }
  pages.value = current;
}
function refresh(force = false) {
  void readDirectory();
  void load(false, force);
  if (force) void loadActivity(true);
}
function scheduleActivityCheck() {
  clearTimeout(activityDeadline);
  if (!mounted || document.hidden || !includesActivity.value) return;
  const time = Date.now();
  const deadlines = targets.value.flatMap(id => {
    if (!canReadDevice(id) || !activity.value.get(id)?.items.length) return [];
    const interval = (legacyUntil.get(id) ?? 0) > time ? 30_000 : 8_000;
    return [(activityCheckedAt.get(id) ?? time) + interval];
  });
  if (deadlines.length) activityDeadline = setTimeout(() => { void loadActivity(); }, Math.max(0, Math.min(...deadlines) - time));
}
function updateElapsedClock() {
  clearTimeout(elapsedDeadline);
  if (!mounted || document.hidden || !activeRows.value.length) return;
  now.value = Date.now();
  elapsedDeadline = setTimeout(updateElapsedClock, 1000);
}
function scheduleJobRefresh() {
  if (!mounted || document.hidden || activityRequest || jobChangeDeadline !== undefined || !changedDevices.size) return;
  jobChangeDeadline = setTimeout(() => {
    jobChangeDeadline = undefined;
    if (!mounted || document.hidden || activityRequest) return;
    for (const id of changedDevices) activityCheckedAt.delete(id);
    changedDevices.clear();
    if (includesActivity.value) void loadActivity();
    else void load(false, true);
  }, 500);
}
function syncJobStreams() {
  const wanted = new Set(mounted && !document.hidden ? targets.value.filter(canReadDevice) : []);
  for (const [id, stream] of jobStreams) {
    if (wanted.has(id)) continue;
    stream.close();
    jobStreams.delete(id);
  }
  for (const id of wanted) {
    if (jobStreams.has(id)) continue;
    const stream = managerEventSource(id ? peerManagerPath(id, '/api/video/compute/events') : '/api/events');
    jobStreams.set(id, stream);
    stream.addEventListener(id ? 'compute' : 'plugin_event', event => {
      try {
        const payload = JSON.parse((event as MessageEvent).data);
        const job = id ? payload : payload.data?.instanceId ? payload.data : payload;
        if ((!id && job.instanceId !== 'manager:video') || job.name !== 'video.changed') return;
        changedDevices.add(id);
        scheduleJobRefresh();
      } catch { /* Malformed owner notifications do not affect the current list. */ }
    });
  }
}
function visibilityChanged() {
  syncJobStreams();
  updateElapsedClock();
  if (!document.hidden) {
    refresh();
    void loadActivity();
    scheduleJobRefresh();
  }
  scheduleActivityCheck();
}
async function loadMore() {
  const filters = scope.value;
  const deviceId = props.deviceId;
  const limit = visibleLimit.value + callPageSize;
  await load(true, false, historicalRows.value[limit - 1]);
  if (filters === scope.value && deviceId === props.deviceId) visibleLimit.value = limit;
}
watch([scope, () => props.deviceId], () => {
  request?.abort();
  request = undefined;
  activityRequest?.abort();
  activityRequest = undefined;
  activityLoading.value = false;
  activityCheckedAt.clear();
  pendingHistoryRefresh.clear();
  loading.value = false;
  error.value = '';
  queueNewTargets = false;
  visibleLimit.value = callPageSize;
  closeDetail();
  pages.value = new Map();
  activity.value = new Map();
  activityFailures.value = new Set();
  liveDevices.value = new Set();
  unavailable.value = new Set();
  hydrateTargets();
  void load();
  void loadActivity();
}, { immediate: true });
watch(peers, () => {
  hydrateTargets();
  if (request) queueNewTargets = true;
  else void load();
  void loadActivity();
});
watch(() => props.deviceId, () => {
  storageOpen.value = false;
  storageRequest?.abort();
});
watch([targets, peers], syncJobStreams);
watch(() => activeRows.value.length, updateElapsedClock);
onMounted(() => {
  mounted = true;
  void readDirectory();
  document.addEventListener('visibilitychange', visibilityChanged);
  syncJobStreams();
  updateElapsedClock();
});
onBeforeUnmount(() => {
  mounted = false;
  document.removeEventListener('visibilitychange', visibilityChanged);
  syncJobStreams();
  clearTimeout(activityDeadline);
  clearTimeout(elapsedDeadline);
  clearTimeout(jobChangeDeadline);
  request?.abort(); request = undefined;
  activityRequest?.abort(); activityRequest = undefined;
  directoryRequest?.abort();
  closeDetail();
  storageRequest?.abort(); storageRequest = undefined;
});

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
const observed = (row: CallRow) => activity.value.get(row.historyDeviceId)?.at ?? pages.value.get(row.historyDeviceId)?.checkedAt;
const offset = (row: CallRow) => activity.value.get(row.historyDeviceId)?.clockOffset;
const activityConnected = (row: CallRow) => canReadDevice(row.historyDeviceId) && !activityFailures.value.has(row.historyDeviceId)
  && (activity.value.get(row.historyDeviceId)?.ids.has(row.id) ?? true);
const date = (value?: string | null) => value && Number.isFinite(Date.parse(value)) ? time.value.format(new Date(value)) : '—';
const provider = (call: Call) => [call.connection, call.provider].filter((value, index, all) => value && all.indexOf(value) === index).join(' · ');
const historyDevice = (id: string) => id ? peerById.value.get(id)?.name ?? id : label('本机', 'This computer');
const host = (call: CallRow) => historyDevice(call.device || call.historyDeviceId);
const modelField = (call: Call) => call.catalogModelId || call.model;
const modelName = (call: Call) => mediaLibraryName(modelField(call), call.catalogModelName, isEnglish.value)
  || (call.channel === 'CLI' && !modelField(call) ? label('默认模型', 'Default model') : '');
const caller = (call: Call) => call.caller || label('未记录调用方', 'Caller not recorded');
const callerSource = (call: Call) => [sources.value[call.source] || call.source, call.channel === 'CLI' ? 'CLI' : '', call.callerIp].filter(Boolean).join(' · ');
const parameterNames = computed<Record<string, string>>(() => ({
  workflowId: label('工作流', 'Workflow'), width: label('宽度', 'Width'), height: label('高度', 'Height'),
  frames: label('帧数', 'Frames'), fps: label('帧率', 'Frame rate'), seed: label('随机种子', 'Seed'),
  samplingSteps: label('采样步数', 'Sampling steps'), generateAudio: label('生成音频', 'Generate audio'),
  firstFrame: label('首帧', 'First frame'), lastFrame: label('尾帧', 'Last frame'), duration: label('时长（秒）', 'Duration (seconds)'),
  resolution: label('分辨率', 'Resolution'),
}));
const formatParameter = (value: Parameter) => typeof value === 'boolean' ? (value ? label('是', 'Yes') : label('否', 'No')) : String(value);
const mediaError = ref(false);
watch(selected, () => { mediaError.value = false; });

function toggleVideoLoop() {
  const video = detailVideo.value;
  if (!video) return;
  videoLoop.value = !videoLoop.value;
  if (videoLoop.value && video.ended) {
    video.currentTime = 0;
    void video.play().catch(() => {});
  }
}
</script>

<template>
  <section class="model-call-history" :aria-busy="(loading || activityLoading) && !visibleRows.length">
    <div class="model-call-toolbar">
      <v-autocomplete class="target-filter" :model-value="deviceId" :items="deviceOptions" :label="label('模型服务电脑', 'Model service computer')"
        density="compact" variant="outlined" hide-details @update:model-value="emit('changed', $event ?? allCallDevices)">
        <template #item="{ props: itemProps, item }"><v-list-item v-bind="itemProps" :subtitle="item.raw.subtitle" /></template>
      </v-autocomplete>
      <v-autocomplete v-model="source" class="model-call-filter" :items="choices(sources)" :label="label('调用来源', 'Source')" density="compact" variant="outlined" hide-details />
      <v-autocomplete v-model="kind" class="model-call-filter" :items="choices(kinds)" :label="label('模型类型', 'Model type')" density="compact" variant="outlined" hide-details />
      <v-autocomplete v-model="status" class="model-call-filter" :items="choices(statuses)" :label="label('状态', 'Status')" density="compact" variant="outlined" hide-details />
      <v-text-field v-model="search" class="search-filter" prepend-inner-icon="mdi-magnify" maxlength="128"
        :label="label('搜索调用方、模型或提供方', 'Search caller, model or provider')" density="compact" variant="outlined" hide-details />
      <v-btn variant="tonal" prepend-icon="mdi-refresh" @click="refresh(true)">{{ label('刷新', 'Refresh') }}</v-btn>
      <v-btn variant="text" prepend-icon="mdi-harddisk" @click="openStorage">{{ deviceId === allCallDevices ? label('本机媒体容量', 'Local media storage') : label('媒体容量', 'Media storage') }}</v-btn>
    </div>
    <v-alert v-if="error" type="warning" variant="tonal" density="compact">{{ error }}</v-alert>
    <div v-if="partial || activeRows.length || activityPartial" class="model-call-summary text-caption text-medium-emphasis">
      <span v-if="partial" role="status">
        {{ label(`${partial} 台电脑暂时无法更新，已保留可用记录。`, `${partial} computers could not refresh. Available records are shown.`) }}
      </span>
      <span v-if="activeRows.length || activityPartial">
        {{ label(`运行中 ${runningCount} · 排队中 ${activeRows.length - runningCount}`, `Running ${runningCount} · Queued ${activeRows.length - runningCount}`) }}
        <template v-if="activityPartial"> · {{ label('部分电脑仅返回部分记录', 'Some computers returned a partial list') }}</template>
      </span>
    </div>
    <v-card class="app-card">
      <v-progress-linear v-if="(loading || activityLoading) && !visibleRows.length" indeterminate color="primary" />
      <v-table density="compact" class="model-call-table">
        <thead><tr>
          <th scope="col">{{ label('时间', 'Time') }}</th>
          <th scope="col">{{ label('调用方', 'Caller') }}</th>
          <th scope="col">{{ label('提供方', 'Provider') }}</th>
          <th scope="col">{{ label('状态 / 耗时', 'Status / duration') }}</th>
          <th scope="col">{{ label('用量', 'Usage') }}</th>
          <th scope="col">{{ label('详细信息', 'Details') }}</th>
        </tr></thead>
        <tbody>
          <tr v-for="call in visibleRows" :key="JSON.stringify([call.historyDeviceId, call.id])">
            <td class="text-no-wrap">{{ date(call.startedAt) }}</td>
            <td>{{ caller(call) }}<div class="text-caption text-medium-emphasis">{{ callerSource(call) }}</div></td>
            <td class="call-provider">
              {{ provider(call) || host(call) }}
              <div class="text-caption text-medium-emphasis">{{ [provider(call) ? host(call) : '', modelName(call) || modelField(call)].filter(Boolean).join(' · ') }}</div>
            </td>
            <td>
              <ModelCallRunStatus :call="call" :status-label="statuses[call.status] || call.status"
                :observed-at="observed(call)" :clock-offset="offset(call)" :connected="activityConnected(call)" />
            </td>
            <td>
              <div v-for="part in usage(call)" :key="part.key" class="text-caption text-no-wrap">{{ part.title }} {{ part.value }}{{ part.key.endsWith('Tokens') ? ' Token' : '' }}</div>
              <span v-if="!usage(call).length">—</span>
            </td>
            <td>
              <button v-if="call.media === 'available'" type="button" class="media-preview"
                :aria-label="label('预览媒体并查看详情', 'Preview media and open details')" @click="openDetail(call)">
                <ModelCallMediaPreview :src="content(call)" :identity="JSON.stringify([call.historyDeviceId, call.id, call.finishedAt])"
                  :video="call.kind === 'video'" :fetch-allowed="canReadDevice(call.historyDeviceId) && (liveDevices.has(call.historyDeviceId)
                    || Date.now() - (pages.get(call.historyDeviceId)?.checkedAt ?? 0) < refreshMs)" />
              </button>
              <v-btn v-else size="small" variant="text" :title="call.reference || call.id" @click="openDetail(call)">
                {{ call.media === 'removed' ? label('已清理 · 详情', 'Removed · Details') : label('查看详情', 'View details') }}
              </v-btn>
            </td>
          </tr>
          <tr v-if="!visibleRows.length && !loading && !activityLoading && !error && !partial"><td colspan="6" class="text-center pa-6">{{ label('没有符合条件的调用记录。', 'No matching calls.') }}</td></tr>
        </tbody>
      </v-table>
      <v-card-actions v-if="cursor || historicalRows.length > visibleLimit" class="justify-center">
        <v-btn :loading="loading" @click="loadMore">{{ label('加载更多', 'Load more') }}</v-btn>
      </v-card-actions>
    </v-card>

    <v-dialog :model-value="Boolean(selected)" max-width="760" @update:model-value="open => { if (!open) closeDetail(); }">
      <v-card v-if="selected">
        <v-card-title>{{ label('调用详情', 'Call details') }}</v-card-title>
        <v-card-text>
          <v-alert v-if="detailError" type="warning" variant="tonal" density="compact">{{ detailError }}</v-alert>
          <div class="detail-party">
            <span>{{ label('调用方', 'Caller') }}</span>
            <strong>{{ caller(selected) }}</strong>
            <small v-if="callerSource(selected)">{{ callerSource(selected) }}</small>
          </div>
          <div class="detail-party">
            <span>{{ label('提供方', 'Provider') }}</span>
            <strong>{{ provider(selected) || '—' }}</strong>
          </div>
          <dl class="detail-summary">
            <dt>{{ label('主机', 'Host') }}</dt><dd>{{ host(selected) }}</dd>
            <dt>{{ label('模型字段', 'Model ID') }}</dt><dd><code v-if="modelField(selected)">{{ modelField(selected) }}</code><span v-else>—</span></dd>
            <dt>{{ label('模型显示名', 'Display name') }}</dt><dd>{{ modelName(selected) || label('未记录', 'Not recorded') }}</dd>
            <dt>{{ label('参数', 'Parameters') }}</dt>
            <dd>
              <dl v-if="selected.parameters && Object.keys(selected.parameters).length" class="detail-parameters">
                <template v-for="(value, key) in selected.parameters" :key="key">
                  <dt>{{ parameterNames[key] || key }}</dt><dd>{{ formatParameter(value) }}</dd>
                </template>
              </dl>
              <span v-else class="text-medium-emphasis">{{ label('未记录', 'Not recorded') }}</span>
            </dd>
          </dl>
          <template v-if="detailLive && selected.media === 'available' && !mediaError">
            <img v-if="selected.kind === 'image'" class="detail-media" :src="content(selected)" :alt="label('生成结果', 'Generated output')" @error="mediaError = true" />
            <template v-else>
              <video ref="detailVideo" class="detail-media" :src="content(selected)" :loop="videoLoop"
                controls playsinline preload="metadata" @error="mediaError = true" />
              <div v-if="selected.kind === 'video'" class="detail-video-controls">
                <v-btn size="small" :variant="videoLoop ? 'tonal' : 'text'" :color="videoLoop ? 'primary' : undefined"
                  prepend-icon="mdi-repeat" :aria-pressed="videoLoop" @click="toggleVideoLoop">
                  {{ label('循环播放', 'Loop playback') }}
                </v-btn>
              </div>
            </template>
          </template>
          <p v-if="mediaError || selected.media === 'removed'" class="text-medium-emphasis">{{ label('生成文件已清理或暂不可读取。', 'The generated file was removed or is unavailable.') }}</p>
          <details v-if="detailLive && selected.inputs?.length">
            <summary>{{ label('参考素材', 'Reference media') }}</summary>
            <div class="reference-media">
              <template v-for="(asset, index) in selected.inputs" :key="asset.id">
                <img v-if="asset.kind === 'image'" :src="content(selected, asset.id)" :alt="label('参考图片 ', 'Reference image ') + (index + 1)" loading="lazy" />
                <video v-else :src="content(selected, asset.id)" controls playsinline preload="none" />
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
.model-call-summary { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 16px; }
.target-filter { flex: 1 1 13rem; }
.model-call-filter { flex: 1 1 8rem; max-width: 16rem; }
.search-filter { flex: 1 1 15rem; }
.model-call-table :deep(table) { min-width: 52rem; }
.model-call-table :deep(tbody td) { padding-block: 6px; }
.call-provider { overflow-wrap: anywhere; }
.media-preview { width: 7rem; aspect-ratio: 16 / 9; display: grid; overflow: hidden; border-radius: 6px; background: var(--rr-canvas); }
.detail-party { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; margin-bottom: 8px; overflow-wrap: anywhere; }
.detail-party span, .detail-party small { color: var(--rr-muted); }
.detail-summary, .detail-parameters { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 6px 16px; overflow-wrap: anywhere; }
.detail-summary { margin: 4px 0 14px; padding: 10px 12px; border: 1px solid var(--rr-border); border-radius: 6px; }
.detail-parameters { row-gap: 3px; }
.detail-media { display: block; width: 100%; max-height: min(480px, 55vh); object-fit: contain; background: var(--rr-canvas); }
.detail-video-controls { display: flex; justify-content: flex-end; margin-top: 4px; }
.reference-media { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: 8px; margin-top: 8px; }
.reference-media > * { width: 100%; max-height: 22rem; object-fit: contain; }
</style>

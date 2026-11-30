<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { userFacingError } from '../../../../../ribiwebgui/src/userFacingError';
import { ComputerControlFiles } from '../../../io.rabiroute.manager.core/web/computer/computerControlFiles';
import { usePersonaService } from '../persona/personaServiceClient';

type Call = {
  callId: string;
  startedAt: string;
  source: string;
  agentType?: string;
  pathname?: string;
  status: string;
  statusCode?: number;
  businessCode?: string;
  summary?: string;
};
type CallPage = { items: Call[]; nextCursor: string | null; recording: { enabled: boolean; lastError?: string } };
type ComputerTarget = { kind: 'computer'; instanceId: string; ownerDeviceId?: string };
type RecordingLink = { recordingId?: string; coverage: string; operationStartedAt?: number; operationEndedAt?: number };
type RecordingFile = { path: string; size: number; startedAt: number; mimeType: string };
type RecordingReceipt = { state: string; files?: RecordingFile[] };
type Stage = {
  spanId: string;
  boundary: string;
  request?: { body?: { action?: string; requestId?: string; target?: { kind?: string; instanceId?: string; ownerDeviceId?: string; deviceId?: string; bridgeId?: string } } };
  response?: { body?: { data?: { state?: string; recording?: RecordingLink } } };
};

const props = defineProps<{ version: number }>();
const { fetch } = usePersonaService();
const { t } = useI18n();
const callsPath = '/api/diagnostics/calls';
const sources = [
  { title: '统一设备入口', value: 'manager.device-control.execute' },
  { title: '电脑控制入口', value: 'manager.lan-agent.computer.execute' },
];
const sourceItems = computed(() => sources.map(({ title, value }) => ({ title: t(title), value })));
const statusLabels: Record<string, string> = {
  running: '进行中', succeeded: '成功', accepted: '已受理', failed: '失败', cancelled: '已取消', uncertain: '结果待确认',
};
const source = ref(sources[0]!.value);
const result = ref<CallPage>();
const pageCursors = ref<string[]>(['']);
const page = ref(0);
const loading = ref(false);
const error = ref('');
const selected = ref<Call>();
const stage = ref<Stage>();
const detailLoading = ref(false);
const detailError = ref('');
const replayError = ref('');
const replayLoading = ref(false);
const recording = ref<RecordingReceipt>();
const operationReceipt = ref<{ recording?: RecordingLink; operationData?: unknown }>();
const video = ref<{ url: string; seek: number }>();
let listRequest: AbortController | undefined;
let detailRequest: AbortController | undefined;
let replayRequest: AbortController | undefined;

async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal });
  const body = await response.json();
  if (!response.ok || body.code !== 0) throw new Error(body.message || `HTTP ${response.status}`);
  return body.data;
}

async function load(index = 0, cursor = '') {
  listRequest?.abort();
  const controller = new AbortController();
  listRequest = controller;
  loading.value = true;
  error.value = '';
  const params = new URLSearchParams({ query: source.value, limit: '25' });
  if (cursor) params.set('cursor', cursor);
  try {
    const data = await read<CallPage>(`${callsPath}?${params}`, controller.signal);
    if (controller.signal.aborted) return;
    result.value = data;
    page.value = index;
    if (!index) pageCursors.value = [''];
    else pageCursors.value[index] = cursor;
  } catch (failure) {
    if (!controller.signal.aborted) error.value = userFacingError(failure);
  } finally {
    if (listRequest === controller) loading.value = false;
  }
}

function closeDetail() {
  detailRequest?.abort();
  replayRequest?.abort();
  if (video.value) URL.revokeObjectURL(video.value.url);
  video.value = undefined;
  recording.value = undefined;
  operationReceipt.value = undefined;
  replayError.value = '';
  replayLoading.value = false;
  selected.value = undefined;
}

async function openDetail(call: Call) {
  closeDetail();
  const controller = new AbortController();
  detailRequest = controller;
  selected.value = call;
  stage.value = undefined;
  detailError.value = '';
  detailLoading.value = true;
  const path = `${callsPath}/${encodeURIComponent(call.callId)}`;
  try {
    const directory = await read<{ stages: Stage[] }>(path, controller.signal);
    if (controller.signal.aborted) return;
    const server = directory.stages.find(item => item.boundary === 'server');
    if (!server) return;
    const params = new URLSearchParams({ spanId: server.spanId, boundary: server.boundary });
    const detail = await read<{ stages: Stage[] }>(`${path}?${params}`, controller.signal);
    if (!controller.signal.aborted) stage.value = detail.stages[0];
  } catch (failure) {
    if (!controller.signal.aborted) detailError.value = userFacingError(failure);
  } finally {
    if (detailRequest === controller) detailLoading.value = false;
  }
}

const time = (value: string) => new Date(value).toLocaleString();
const operation = computed(() => stage.value?.request?.body?.action);
const legacyInstanceId = computed(() => selected.value?.pathname?.match(/^\/api\/lan-agent\/instances\/([^/]+)\/computer$/)?.[1]);
const target = computed(() => {
  const value = stage.value?.request?.body?.target;
  if (value) return [value.kind, value.instanceId || value.deviceId || value.bridgeId].filter(Boolean).join(' · ');
  return legacyInstanceId.value;
});
const computer = computed<ComputerTarget | undefined>(() => {
  const value = stage.value?.request?.body?.target;
  if (value?.kind === 'computer' && value.instanceId) return { kind: 'computer', instanceId: value.instanceId, ownerDeviceId: value.ownerDeviceId };
  return legacyInstanceId.value ? { kind: 'computer', instanceId: legacyInstanceId.value } : undefined;
});
const deviceState = computed(() => stage.value?.response?.body?.data?.state);
const recordingLink = computed(() => operationReceipt.value?.recording ?? stage.value?.response?.body?.data?.recording);
const canReadRecording = computed(() => computer.value && (recordingLink.value?.recordingId || stage.value?.request?.body?.requestId));
const recordedRequest = computed(() => {
  const value = operationReceipt.value?.operationData ?? stage.value?.request?.body;
  return value && typeof value === 'object' && !Object.hasOwn(value, 'captured') ? JSON.stringify(value, null, 2) : '';
});

async function computerRead<T>(target: ComputerTarget, action: Record<string, unknown>, signal: AbortSignal): Promise<T> {
  const response = await fetch('/api/device-control/execute', { method: 'POST', signal,
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ target, ...action }) });
  const body = await response.json();
  if (!response.ok || body.code !== 0) throw new Error(body.message || `HTTP ${response.status}`);
  return body.data;
}

async function replay(work: (target: ComputerTarget, signal: AbortSignal) => Promise<void>) {
  const target = computer.value;
  if (!target || replayLoading.value) return;
  const controller = new AbortController();
  replayRequest = controller;
  replayLoading.value = true;
  replayError.value = '';
  try { await work(target, controller.signal); }
  catch (failure) { if (!controller.signal.aborted) replayError.value = userFacingError(failure); }
  finally { if (replayRequest === controller) replayLoading.value = false; }
}

function readRecording() {
  void replay(async (target, signal) => {
    const requestId = stage.value?.request?.body?.requestId;
    if (requestId && !recordingLink.value?.recordingId) {
      const receipt = await computerRead<NonNullable<typeof operationReceipt.value>>(target, { action: 'input.status', requestId }, signal);
      if (signal.aborted) return;
      operationReceipt.value = receipt;
    }
    const id = recordingLink.value?.recordingId;
    if (!id) return;
    const result = await computerRead<RecordingReceipt>(target, { action: 'recording.status', recordingId: id }, signal);
    if (!signal.aborted) recording.value = result;
  });
}

function play(file: RecordingFile) {
  void replay(async (target, signal) => {
    if (file.size > 128 * 1024 ** 2) throw new Error(t('此片段超过网页回放大小上限'));
    const files = new ComputerControlFiles(body => computerRead(target, body, signal));
    const blob = await files.download(file.path, signal, () => {});
    if (signal.aborted) return;
    if (video.value) URL.revokeObjectURL(video.value.url);
    video.value = { url: URL.createObjectURL(new Blob([blob], { type: file.mimeType })),
      seek: Math.max(0, ((recordingLink.value?.operationStartedAt ?? file.startedAt) - file.startedAt) / 1000) };
  });
}

function seekOperation(event: Event) {
  const player = event.currentTarget as HTMLVideoElement;
  if (video.value && video.value.seek < player.duration) player.currentTime = video.value.seek;
}

watch(source, () => {
  closeDetail();
  result.value = undefined;
  void load();
}, { immediate: true });
watch(() => props.version, () => { void load(); });
onBeforeUnmount(() => { listRequest?.abort(); closeDetail(); });
</script>

<template>
  <section class="device-history" :aria-label="t('设备操控')">
    <div class="device-history-toolbar">
      <v-autocomplete v-model="source" :items="sourceItems" :label="t('操控入口')"
        variant="outlined" density="compact" hide-details class="device-history-source" />
      <v-btn prepend-icon="mdi-refresh" variant="text" :loading="loading" @click="load()">{{ t('刷新') }}</v-btn>
    </div>
    <v-alert v-if="error || result?.recording.lastError" type="error" variant="tonal">{{ error || result?.recording.lastError }}</v-alert>
    <v-alert v-if="result?.recording.enabled === false" type="info" variant="tonal">{{ t('调用记录已关闭') }}</v-alert>
    <v-progress-linear v-if="loading && !result" indeterminate />
    <v-card v-if="result" class="app-card">
      <v-table>
        <thead><tr><th>{{ t('时间') }}</th><th>{{ t('来源') }}</th><th>{{ t('调用状态') }}</th><th>{{ t('详情') }}</th></tr></thead>
        <tbody>
          <tr v-for="call in result.items" :key="call.callId">
            <td class="text-no-wrap">{{ time(call.startedAt) }}</td>
            <td>{{ call.source.toUpperCase() }}<template v-if="call.agentType"> · {{ call.agentType }}</template><div v-if="call.summary" class="text-caption device-history-summary">{{ call.summary }}</div></td>
            <td>{{ t(statusLabels[call.status] || call.status) }}</td>
            <td><v-btn variant="text" size="small" @click="openDetail(call)">{{ t('查看详情') }}</v-btn></td>
          </tr>
          <tr v-if="!result.items.length"><td colspan="4" class="text-center pa-6">{{ t('暂无设备操控记录') }}</td></tr>
        </tbody>
      </v-table>
      <div v-if="page || result.nextCursor" class="device-history-pagination">
        <v-btn variant="text" :disabled="!page || loading" @click="load(page - 1, pageCursors[page - 1])">{{ t('上一页') }}</v-btn>
        <span>{{ page + 1 }}</span>
        <v-btn variant="text" :disabled="!result.nextCursor || loading" @click="load(page + 1, result.nextCursor || '')">{{ t('下一页') }}</v-btn>
      </div>
    </v-card>
    <v-dialog :model-value="Boolean(selected)" max-width="520" scrollable @update:model-value="value => { if (!value) closeDetail(); }">
      <v-card v-if="selected">
        <v-card-title>{{ t('设备操控详情') }}</v-card-title>
        <v-card-text class="device-history-detail">
          <dl>
            <dt>{{ t('调用 ID') }}</dt><dd>{{ selected.callId }}</dd>
            <dt>{{ t('调用状态') }}</dt><dd>{{ t(statusLabels[selected.status] || selected.status) }}<template v-if="selected.statusCode"> · HTTP {{ selected.statusCode }}</template><template v-if="selected.businessCode && selected.businessCode !== '0'"> · {{ selected.businessCode }}</template></dd>
            <template v-if="operation"><dt>{{ t('操作') }}</dt><dd>{{ operation }}</dd></template>
            <template v-if="target"><dt>{{ t('目标设备') }}</dt><dd>{{ target }}</dd></template>
            <template v-if="deviceState"><dt>{{ t('设备回执状态') }}</dt><dd>{{ deviceState }}</dd></template>
            <dt>{{ t('录像') }}</dt><dd>
              <span v-if="recordingLink?.coverage === 'startup-pending'">{{ t('录像启动时尚未确认首帧') }}</span>
              <span v-else-if="recordingLink?.coverage === 'unavailable'">{{ t('录像启动未确认，操控可继续') }}</span>
              <span v-else-if="recordingLink?.recordingId && !recording">{{ t('已关联录像') }}</span>
              <span v-else-if="!recordingLink?.recordingId">{{ t('此条记录没有关联录像') }}</span>
              <span v-if="recording">{{ t(({ completed: '录像已保存', expired: '录像已清理', failed: '录屏失败',
                recording: '录屏中', cancelled: '录屏已取消', absent: '未找到录像' } as Record<string, string>)[recording.state] || recording.state) }}</span>
              <v-btn v-if="canReadRecording" variant="text" size="small" :loading="replayLoading" @click="readRecording">{{ t('读取录像') }}</v-btn>
            </dd>
          </dl>
          <v-progress-linear v-if="detailLoading" indeterminate />
          <v-alert v-else-if="detailError" type="error" variant="tonal">{{ detailError }}</v-alert>
          <template v-else>
            <v-alert v-if="replayError" type="error" variant="tonal" density="compact">{{ replayError }}</v-alert>
            <v-btn v-for="(file, index) in recording?.files || []" :key="file.path" variant="tonal" size="small"
              :disabled="replayLoading" @click="play(file)">{{ t('回放') }} {{ index + 1 }}</v-btn>
            <video v-if="video" :key="video.url" :src="video.url" controls preload="metadata" @loadedmetadata="seekOperation" />
            <details v-if="recordedRequest" class="device-history-payload">
              <summary>{{ t('已记录的操作数据') }}</summary>
              <pre>{{ recordedRequest }}</pre>
            </details>
            <p v-else class="text-medium-emphasis">{{ t('此条记录没有可读取的操作数据') }}</p>
          </template>
        </v-card-text>
        <v-card-actions><v-spacer /><v-btn @click="closeDetail">{{ t('关闭') }}</v-btn></v-card-actions>
      </v-card>
    </v-dialog>
  </section>
</template>

<style scoped>
.device-history { overflow: auto; padding: 2px; }
.device-history > * + * { margin-top: 12px; }
.device-history-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.device-history-source { flex: 0 1 240px; }
.device-history-pagination { display: flex; justify-content: end; align-items: center; gap: 8px; padding: 8px; }
.device-history-detail dl { display: grid; grid-template-columns: auto 1fr; gap: 8px 16px; margin-bottom: 12px; }
.device-history-detail dd { margin: 0; overflow-wrap: anywhere; }
.device-history-payload pre { margin-top: 8px; max-height: 280px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.device-history-detail video { display: block; width: 100%; margin-block: 12px; }
.device-history-summary { overflow-wrap: anywhere; }
</style>

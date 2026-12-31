<script setup lang="ts">
import { computed, type ObjectDirective, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import { userFacingError } from '../../../../../ribiwebgui/src/userFacingError';
import { pageRefreshEvent } from '../../../../../ribiwebgui/src/managerApi';
import { getTimeoutMs } from '../../../../../ribiwebgui/src/timeoutSettingsClient';
import { deviceSystemIcon } from '../../../../../ribiwebgui/src/deviceSystem';
import AgentAvatar from '../../../../../ribiwebgui/src/components/AgentAvatar.vue';
import { ComputerControlFiles } from './computerControlFiles';
import ControlTypeList from './ControlTypeList.vue';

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
  intent?: string;
  targetKey?: string;
  controllerDeviceId?: string;
  agentName?: string;
  sessionId?: string;
  groupKey?: string;
  stepCount?: number;
  actionTypes?: string[];
  targetKeys?: string[];
};
type Controller = { key: string; deviceId?: string; agentType?: string; agentName?: string; sessionId?: string; source: string };
type CallPage = { items: Call[]; controllers?: Controller[]; actions?: string[]; nextCursor: string | null; recording: { enabled: boolean; lastError?: string } };
type ComputerTarget = { kind: 'computer'; instanceId: string; ownerDeviceId?: string };
type DeviceTarget = ComputerTarget | { kind: 'phone'; deviceId: string } | { kind: 'android-display'; bridgeId: string; ownerDeviceId?: string };
type DirectoryEntry = { target: DeviceTarget; name: string; platform?: string };
type RecordingLink = { recordingId?: string; coverage: string; operationStartedAt?: number; operationEndedAt?: number };
type RecordingFile = { path: string; size: number; startedAt: number; endedAt?: number; mimeType: string };
type PreviewImage = { mimeType?: string; data?: string };
type RecordingReceipt = { state: string; files?: RecordingFile[]; preview?: PreviewImage };
type OperationData = { action?: string; maxWidth?: number; actions?: Record<string, unknown>[]; frames?: Record<string, unknown>[]; requestId?: string; target?: DeviceTarget };
type OperationReceipt = { recording?: RecordingLink; operationData?: OperationData;
  results?: { index: number; startedAt?: number; endedAt?: number; state?: string }[] };
type ControlResult = OperationReceipt & PreviewImage & { state?: string; capture?: PreviewImage; preview?: PreviewImage; files?: RecordingFile[] };
type RowPreview = { images: string[]; recording?: RecordingReceipt; devicePreview?: boolean };
type Stage = {
  spanId: string;
  boundary: string;
  operationId?: string;
  pathname?: string;
  request?: { body?: OperationData };
  response?: { body?: { data?: ControlResult } };
};

const props = defineProps<{ version: number }>();
const { t } = useI18n();
const callsPath = '/api/diagnostics/calls';
const replayActions = new Set(['input.perform', 'input.execute', 'input.background', 'input.gamepad', 'windows.activate']);
const previewActions = new Set([...replayActions, 'input.status', 'screen.capture', 'screen.capture.background', 'screen.wait', 'recording.status']);
const controllerFilter = ref('all');
const targetFilter = ref('all');
const actionFilter = ref('all');
const actions = ref<string[]>([]);
const directory = ref<DirectoryEntry[]>([]);
const controllers = ref<Controller[]>([]);
const deviceKey = (target: DeviceTarget) => target.kind === 'computer' ? `computer:${target.instanceId}`
  : target.kind === 'phone' ? `phone:${target.deviceId}` : `android-display:${target.bridgeId}`;
const devices = computed(() => new Map(directory.value.map(entry => [deviceKey(entry.target), entry])));
const controllersByDevice = computed(() => new Map(directory.value.flatMap(entry => entry.target.kind === 'computer'
  ? [[entry.target.ownerDeviceId || entry.target.instanceId, entry] as const, [entry.target.instanceId, entry] as const] : [])));
const all = () => ({ title: t('全部'), value: 'all' });
const localControllerId = ref('');
const sessionTitles = ref(new Map<string, string>());
type ControllerIdentity = Pick<Call, 'agentName' | 'agentType' | 'sessionId' | 'source'>;
const titleKey = (item: ControllerIdentity, deviceId?: string) => JSON.stringify([deviceId, item.agentType, item.sessionId]);
function controllerAgent(item: ControllerIdentity, deviceId?: string) {
  if (item.agentName) return item.agentName;
  if (item.agentType || item.sessionId) return sessionTitles.value.get(titleKey(item, deviceId)) || t(sessionTitles.value.has(titleKey(item, deviceId)) ? '未命名会话' : '会话名称未记录');
  return item.source === 'webgui' ? 'WebGUI' : `${t('未记录 Agent')} · ${item.source.toUpperCase()}`;
}
// Only visible rows and visible picker options need missing local titles.
const titleQueue = new Map<string, { agentType: string; sessionId: string }>();
const titleReads = new Map<string, AbortController>();
const controllerPickerOpen = ref(false);
const controllersByKey = computed(() => new Map(controllers.value.map(item => [item.key, item])));
const visibleOptions = new Map<Element, string>();
const failedTitles = new Set<string>();
let titleAccessDenied = false;
const titleConcurrency = 2;
let disposed = false;
let titlesQueued = false;

function refreshTitleReads() {
  if (titlesQueued || disposed || titleAccessDenied) return;
  titlesQueued = true;
  void Promise.resolve().then(() => {
    titlesQueued = false;
    if (disposed || titleAccessDenied) return;
    titleQueue.clear();
    function include(item: ControllerIdentity, deviceId?: string) {
      if (!item.sessionId || !item.agentType || item.agentName || !localControllerId.value
        || localControllerId.value !== deviceId) return;
      const key = titleKey(item, deviceId);
      if (!sessionTitles.value.has(key) && !failedTitles.has(key)) titleQueue.set(key, { agentType: item.agentType, sessionId: item.sessionId });
    }
    if (result.value) {
      for (const call of visibleCalls.values()) include(call, call.controllerDeviceId);
      if (controllerPickerOpen.value) {
        for (const key of visibleOptions.values()) {
          const entry = controllersByKey.value.get(key);
          if (entry) include(entry, entry.deviceId);
        }
      }
    }
    for (const [key, request] of titleReads) {
      if (titleQueue.delete(key)) continue;
      titleReads.delete(key);
      request.abort();
    }
    readNextTitles();
  });
}

function readNextTitles() {
  while (!disposed && titleReads.size < titleConcurrency && titleQueue.size) {
    const [key, item] = titleQueue.entries().next().value!;
    titleQueue.delete(key);
    const owner = new AbortController();
    titleReads.set(key, owner);
    void readTitle(key, item.agentType, item.sessionId, owner);
  }
}

async function readTitle(key: string, adapter: string, sessionId: string, owner: AbortController) {
  try {
    const signal = AbortSignal.any([owner.signal, AbortSignal.timeout(getTimeoutMs('webgui.deviceHistory.title', 15_000))]);
    const response = await fetch('/api/agent/threads', { method: 'POST', signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'read', agentAdapter: adapter, threadId: sessionId }) });
    if (signal.aborted) return;
    if (accessDenied(response)) {
      // A denied metadata lookup leaves the recorded actions available.
      stopTitleReads();
      titleAccessDenied = true;
      sessionTitles.value.clear();
      return;
    }
    if (!response.ok) return;
    const { thread } = await response.json();
    if (!signal.aborted && thread?.id === sessionId) {
      sessionTitles.value.set(key, thread.name?.trim() || thread.title?.trim() || '');
    }
  } catch { /* A missing title does not prevent reading the recorded action. */ }
  finally {
    if (titleReads.get(key) === owner) {
      // Retry missing sessions and transient failures on the next page refresh.
      if (!sessionTitles.value.has(key)) failedTitles.add(key);
      titleReads.delete(key);
      readNextTitles();
    }
  }
}

function stopTitleReads() {
  titleQueue.clear();
  for (const owner of titleReads.values()) owner.abort();
  titleReads.clear();
}

function resetTitleReads() {
  stopTitleReads();
  titleAccessDenied = false;
  failedTitles.clear();
  sessionTitles.value.clear();
}

const controllerItems = computed<{ title: string; value: string; agentType?: string }[]>(() => [all(), ...controllers.value.map(item => ({
  title: [item.deviceId ? controllersByDevice.value.get(item.deviceId)?.name ?? item.deviceId : t('发起设备未记录'),
    controllerAgent(item, item.deviceId)].join(' · '),
  value: item.key, agentType: item.agentType,
}))]);
const targetItems = computed(() => [
  { ...all(), icon: 'mdi-filter-variant' },
  ...Array.from(devices.value, ([value, entry]) => ({ title: entry.name, value, icon: icon(entry) })),
]);
const statusLabels: Record<string, string> = {
  running: '进行中', succeeded: '成功', accepted: '已受理', failed: '失败', cancelled: '已取消', uncertain: '结果待确认',
};
const actionPresentation: Partial<Record<string, { label: string; icon: string }>> = {
  'control.begin': { label: '开始控制', icon: 'mdi-monitor-share' },
  'control.end': { label: '结束控制', icon: 'mdi-monitor-off' },
  'control.status': { label: '查询控制状态', icon: 'mdi-monitor-eye' },
  'file.list': { label: '列出文件', icon: 'mdi-folder-outline' },
  'file.stat': { label: '查看文件信息', icon: 'mdi-file-document-outline' },
  'file.read': { label: '读取文件', icon: 'mdi-file-eye-outline' },
  'upload.begin': { label: '开始上传', icon: 'mdi-upload' },
  'upload.write': { label: '上传文件分块', icon: 'mdi-file-upload-outline' },
  'upload.commit': { label: '完成上传', icon: 'mdi-file-check-outline' },
  'upload.status': { label: '查询上传进度', icon: 'mdi-progress-upload' },
  'upload.abort': { label: '取消上传', icon: 'mdi-cancel' },
  'input.gamepad.status': { label: '查询手柄状态', icon: 'mdi-gamepad-variant-outline' },
  'input.gamepad.close': { label: '关闭手柄', icon: 'mdi-power' },
  'input.cancel': { label: '取消输入', icon: 'mdi-cancel' },
  'annotation.show': { label: '显示标注', icon: 'mdi-draw' },
  'annotation.update': { label: '更新标注', icon: 'mdi-pencil-outline' },
  'annotation.status': { label: '查询标注状态', icon: 'mdi-comment-eye-outline' },
  'annotation.clear': { label: '清除标注', icon: 'mdi-eraser' },
  'annotation.track.start': { label: '开始跟踪标注', icon: 'mdi-crosshairs-gps' },
  'annotation.track.status': { label: '查询标注跟踪状态', icon: 'mdi-crosshairs' },
  'annotation.track.stop': { label: '停止跟踪标注', icon: 'mdi-crosshairs-off' },
  'displays.list': { label: '列出显示器', icon: 'mdi-monitor-multiple' },
  'recording.clip': { label: '截取录像片段', icon: 'mdi-content-cut' },
  'recording.pause': { label: '暂停录屏', icon: 'mdi-pause-circle-outline' },
  'recording.resume': { label: '继续录屏', icon: 'mdi-play-circle-outline' },
  'recording.save': { label: '保存录像', icon: 'mdi-content-save-outline' },
  'recording.status': { label: '查询录像状态', icon: 'mdi-video-outline' },
  'recording.cache.status': { label: '查询录像缓存', icon: 'mdi-database-outline' },
  'recording.start': { label: '开始录屏', icon: 'mdi-record-circle-outline' },
  'recording.stop': { label: '结束录屏', icon: 'mdi-stop-circle-outline' },
  'screen.capture': { label: '截取画面', icon: 'mdi-camera-outline' },
  'screen.capture.background': { label: '后台截图', icon: 'mdi-camera-lock-outline' },
  'screen.wait': { label: '等待画面变化', icon: 'mdi-timer-sand' },
  'screen.status': { label: '查询屏幕状态', icon: 'mdi-monitor-eye' },
  'windows.list': { label: '查看窗口列表', icon: 'mdi-dock-window' },
  'windows.activate': { label: '切换窗口', icon: 'mdi-swap-horizontal' },
  'input.perform': { label: '执行键鼠输入', icon: 'mdi-keyboard-outline' },
  'input.execute': { label: '执行键鼠输入', icon: 'mdi-keyboard-outline' },
  'input.background': { label: '执行后台输入', icon: 'mdi-keyboard-variant' },
  'input.gamepad': { label: '发送手柄输入', icon: 'mdi-gamepad-variant-outline' },
  'input.status': { label: '查询输入结果', icon: 'mdi-clipboard-check-outline' },
  'screen.ocr': { label: '识别屏幕文字', icon: 'mdi-text-recognition' },
  'screen.match-template': { label: '匹配画面模板', icon: 'mdi-image-search-outline' },
  ocr: { label: '识别屏幕文字', icon: 'mdi-text-recognition' },
  template: { label: '匹配画面模板', icon: 'mdi-image-search-outline' },
  script: { label: '运行脚本', icon: 'mdi-script-text-outline' },
  wait: { label: '等待', icon: 'mdi-timer-outline' },
  'shortcut.complete': { label: '完成判定', icon: 'mdi-flag-checkered' },
  'apps.list': { label: '列出应用', icon: 'mdi-apps' },
  'apps.open': { label: '打开应用', icon: 'mdi-application-outline' },
  'display.open': { label: '打开显示会话', icon: 'mdi-monitor-share' },
  'display.close': { label: '关闭显示会话', icon: 'mdi-monitor-off' },
  'location.read': { label: '读取设备位置', icon: 'mdi-map-marker-outline' },
  'location.settings.read': { label: '查看定位设置', icon: 'mdi-map-marker-check-outline' },
  'location.settings.update': { label: '更新定位设置', icon: 'mdi-map-marker-plus-outline' },
};
const formatAction = (action: string) => {
  const presentation = actionPresentation[action];
  return presentation ? t(presentation.label) : action;
};
const actionIcon = (action = '') => actionPresentation[action]?.icon ?? 'mdi-gesture-tap';
const summaryTypes: Record<string, string> = {
  'screen.capture': '截图', 'screen.capture.background': '后台截图', 'screen.wait': '等待画面', 'input.background': '后台输入',
  'input.perform': '前台输入', 'input.execute': '前台输入', 'windows.activate': '切前台', 'input.gamepad': '手柄',
  'screen.ocr': 'OCR', 'screen.match-template': '模板匹配', script: '脚本',
};
// Legacy and shortcut-specific command names share the same visible type.
const summaryTypeAliases: Record<string, string> = { 'input.execute': 'input.perform', ocr: 'screen.ocr', template: 'screen.match-template' };
function operationTypes(call: Call) {
  const types = (call.actionTypes?.length ? call.actionTypes : [actionName(call)]).filter((action): action is string => Boolean(action) && action !== 'shortcut.complete');
  const items = new Map<string, { label: string; title: string; icon: string; actions: Set<string> }>();
  for (const action of types) {
    const type = summaryTypeAliases[action] ?? action;
    const existing = items.get(type);
    if (existing) existing.actions.add(action);
    else items.set(type, { label: summaryTypes[type] ? t(summaryTypes[type]) : formatAction(type),
      title: formatAction(type), icon: actionIcon(type), actions: new Set([action]) });
  }
  return Array.from(items.values(), ({ label, title, icon, actions }) => ({ label, icon, title: `${title} (${Array.from(actions).join(', ')})` }));
}
const actionItems = computed(() => [
  { ...all(), icon: 'mdi-filter-variant' },
  ...actions.value.filter(value => value !== 'control.begin' && value !== 'control.end').map(value => ({
    title: actionPresentation[value] ? `${formatAction(value)} (${value})` : value,
    value,
    icon: actionIcon(value),
  })),
]);
const result = ref<CallPage>();
const headers = computed(() => [
  { key: 'startedAt', title: t('时间'), width: '10.5rem' },
  { key: 'controller', title: t('控制方'), width: '17%' },
  { key: 'target', title: t('被控方'), width: '16%' },
  { key: 'summary', title: t('操控内容') },
  { key: 'status', title: t('状态'), width: '6rem' },
  { key: 'preview', title: t('详细信息'), width: '11rem' },
]);
const table = ref<{ scrollToIndex: (index: number) => void }>();
const loading = ref(false);
const error = ref('');
const selected = ref<Call>();
const selectedGroup = ref<Call>();
const groupCalls = ref<Call[]>([]);
const groupError = ref('');
const playingAt = ref<number>();
let groupRequest: AbortController | undefined;
const stage = ref<Stage>();
const detailLoading = ref(false);
const detailError = ref('');
const replayError = ref('');
const replayLoading = ref(false);
const recording = ref<RecordingReceipt>();
const operationReceipt = ref<OperationReceipt>();
const video = ref<{ url: string; path: string; targetKey: string; seek: number; autoplay: boolean; startedAt: number }>();
const videoPlayer = ref<HTMLVideoElement>();
const previews = ref<Record<string, RowPreview | null>>({});
const visibleCalls = new Map<string, Call>();
const pendingPreviews = new Map<string, Call>();
let previewRead: { id: string; controller: AbortController } | undefined;
const previewRows = new WeakMap<Element, Call>();
let previewObserver: IntersectionObserver | undefined;
let directoryRead: AbortController | undefined;
let listRequest: AbortController | undefined;
let detailRequest: AbortController | undefined;
let replayRequest: AbortController | undefined;

function accessDenied(error: unknown) {
  const status = (error as { status?: number } | undefined)?.status;
  return status === 401 || status === 403;
}
function revokeHistory() {
  resetTitleReads();
  visibleOptions.clear();
  controllers.value = [];
  actions.value = [];
  result.value = undefined;
  visibleCalls.clear();
  clearPreviews();
  closeDetail();
}

async function read<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal });
  if (accessDenied(response)) throw Object.assign(new Error(t('请检查登录状态和访问权限，然后重试。')), { status: response.status });
  const body = await response.json();
  if (!response.ok || body.code !== 0) throw new Error(body.message || `HTTP ${response.status}`);
  return body.data;
}

async function load(cursor = '', refreshTitles = false) {
  if (cursor && loading.value) return;
  listRequest?.abort();
  const controller = new AbortController();
  listRequest = controller;
  loading.value = true;
  error.value = '';
  if (!cursor) {
    table.value?.scrollToIndex(0);
    clearPreviews();
  }
  const params = new URLSearchParams({ deviceControl: '1', grouped: '1', limit: '25' });
  if (controllerFilter.value !== 'all') params.set('controller', controllerFilter.value);
  if (targetFilter.value !== 'all') params.set('targetKey', targetFilter.value);
  if (actionFilter.value !== 'all') params.set('action', actionFilter.value);
  if (cursor) params.set('cursor', cursor);
  try {
    const data = await read<CallPage>(`${callsPath}?${params}`, controller.signal);
    if (controller.signal.aborted) return;
    if (cursor && result.value) {
      result.value.items.push(...data.items);
      result.value.nextCursor = data.nextCursor;
    } else {
      if (refreshTitles) resetTitleReads();
      result.value = data;
      const current = new Map(data.items.map(call => [call.callId, call]));
      for (const id of visibleCalls.keys()) {
        const call = current.get(id);
        if (!call) { visibleCalls.delete(id); continue; }
        visibleCalls.set(id, call);
        queuePreview(call);
      }
    }
    if (data.actions) actions.value = data.actions;
    if (data.controllers) controllers.value = data.controllers;
    refreshTitleReads();
  } catch (failure) {
    if (controller.signal.aborted) return;
    if (accessDenied(failure)) revokeHistory();
    error.value = userFacingError(failure);
  } finally {
    if (listRequest === controller) loading.value = false;
  }
}

async function loadDirectory() {
  directoryRead?.abort();
  const controller = new AbortController();
  directoryRead = controller;
  try {
    const data = await read<{ targets: DirectoryEntry[]; localComputerId?: string | null }>('/api/device-control/targets', controller.signal);
    if (controller.signal.aborted) return;
    directory.value = data.targets;
    if (data.localComputerId !== undefined) setLocalController(data.localComputerId ?? '');
    else if (!localControllerId.value) await readLegacyLocalController(controller.signal);
  } catch (failure) {
    if (controller.signal.aborted) return;
    if (accessDenied(failure)) {
      directory.value = [];
      setLocalController('');
      return;
    }
    // Keep the last device names and keep history usable when the directory is unavailable.
    if (!controller.signal.aborted && !localControllerId.value) await readLegacyLocalController(controller.signal);
  }
}

function setLocalController(id: string) {
  if (localControllerId.value !== id) {
    resetTitleReads();
    localControllerId.value = id;
  }
  refreshTitleReads();
}

async function readLegacyLocalController(signal: AbortSignal) {
  try {
    const data = await read<{ computers: { local?: boolean; instanceId: string }[] }>('/api/computers', signal);
    if (!signal.aborted) setLocalController(data.computers.find(item => item.local)?.instanceId || '');
  } catch { /* Older hosts can still display recorded names. */ }
}
function refresh() {
  void load('', true);
  void loadDirectory();
}

function clearVideo() {
  if (video.value) URL.revokeObjectURL(video.value.url);
  video.value = undefined;
  playingAt.value = undefined;
}

function clearSelectedCall(keepVideo = false) {
  detailRequest?.abort();
  replayRequest?.abort();
  if (!keepVideo) clearVideo();
  recording.value = undefined;
  operationReceipt.value = undefined;
  replayError.value = '';
  replayLoading.value = false;
  selected.value = undefined;
}

function closeDetail() {
  groupRequest?.abort();
  selectedGroup.value = undefined;
  groupCalls.value = [];
  groupError.value = '';
  clearSelectedCall();
}

async function readStage(call: Call, signal: AbortSignal) {
  const path = `${callsPath}/${encodeURIComponent(call.callId)}`;
  const stages = await read<{ stages: Stage[] }>(path, signal);
  // A CLI call can fetch the operation contract before executing it under the same call ID.
  for (const server of [...stages.stages].reverse()) {
    if (server.boundary !== 'server') continue;
    const params = new URLSearchParams({ spanId: server.spanId, boundary: server.boundary });
    const detail = (await read<{ stages: Stage[] }>(`${path}?${params}`, signal)).stages[0];
    if (detail && (detail.operationId === 'manager.device-control.execute'
      || detail.operationId === 'manager.lan-agent.computer.execute'
      || !detail.operationId && (detail.pathname === '/api/device-control/execute'
        || /^\/api\/lan-agent\/instances\/[^/]+\/computer$/.test(detail.pathname ?? '')))) {
      return detail;
    }
  }
}

async function readGroup(call: Call) {
  const controller = groupRequest = new AbortController();
  try {
    const items: Call[] = [];
    let cursor: string | null = null;
    do {
      const params = new URLSearchParams({ deviceControl: '1', groupKey: call.groupKey!, limit: '100' });
      if (cursor) params.set('cursor', cursor);
      const page: CallPage = await read<CallPage>(`${callsPath}?${params}`, controller.signal);
      items.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor && !controller.signal.aborted);
    if (!controller.signal.aborted) groupCalls.value = items.sort((left, right) => Date.parse(left.startedAt) - Date.parse(right.startedAt));
  } catch (error) {
    if (!controller.signal.aborted) groupError.value = userFacingError(error);
  }
}

async function openDetail(call: Call, inGroup = false) {
  if (inGroup) clearSelectedCall(true);
  else {
    closeDetail();
    selectedGroup.value = call;
    groupCalls.value = [call];
    if (call.groupKey && (call.stepCount ?? 0) > 1) void readGroup(call);
  }
  const controller = new AbortController();
  detailRequest = controller;
  selected.value = call;
  stage.value = undefined;
  detailError.value = '';
  detailLoading.value = true;
  try {
    const detail = await readStage(call, controller.signal);
    if (controller.signal.aborted) return;
    stage.value = detail;
    recording.value = stageRecording(detail);
    if (canReadRecording.value) await readRecording();
    if (!controller.signal.aborted && inGroup) {
      const file = videoAt(callMoment.value);
      if (file && callMoment.value !== undefined) {
        if (video.value?.path !== file.path || (computer.value && video.value?.targetKey !== deviceKey(computer.value))) clearVideo();
        await replay((target, signal) => loadVideo(target, file, signal, callMoment.value));
      } else clearVideo();
    }
  } catch (failure) {
    if (!controller.signal.aborted) {
      clearVideo();
      if (accessDenied(failure)) forgetPreview(call);
      detailError.value = userFacingError(failure);
    }
  } finally {
    if (detailRequest === controller) detailLoading.value = false;
  }
}

const time = (value: string) => new Date(value).toLocaleString();
const operation = computed(() => stage.value?.request?.body?.action);
const actionName = (call: Call) => call.summary?.split(' · ')[0];
function isDevicePreview(call: Call, detail?: Stage) {
  const body = detail?.request?.body;
  // DeviceCardPreview sends this two-field WebGUI request. Desktop frames include a session token.
  return call.source === 'webgui' && (call.stepCount ?? 1) === 1 && body?.action === 'screen.capture'
    && body.maxWidth === 320 && Object.keys(body).length === 2;
}
const actionLabel = (call: Call) => {
  if (previews.value[call.callId]?.devicePreview) return t('自动刷新设备预览');
  const action = actionName(call);
  return action ? formatAction(action) : '';
};
const legacyInstanceId = (call: Call) => call.pathname?.match(/^\/api\/lan-agent\/instances\/([^/]+)\/computer$/)?.[1];
function targetKey(call: Call) {
  if (call.targetKey) return call.targetKey;
  const instanceId = legacyInstanceId(call);
  if (instanceId) return `computer:${instanceId}`;
  const [, kind, id] = call.summary?.split(' · ') ?? [];
  return id && ['computer', 'phone', 'android-display'].includes(kind ?? '') ? `${kind}:${id}` : '';
}
const targetDevice = (call: Call) => devices.value.get(targetKey(call));
const targetLabel = (call: Call) => targetDevice(call)?.name || targetKey(call).split(':').slice(1).join(':') || '—';
const controllerDevice = (call: Call) => controllersByDevice.value.get(call.controllerDeviceId || '');
const webGuiWithoutDevice = (call: Call) => call.source === 'webgui' && !call.controllerDeviceId;
const controllerLabel = (call: Call) => controllerDevice(call)?.name || call.controllerDeviceId
  || (webGuiWithoutDevice(call) ? 'WebGUI' : t('发起设备未记录'));
const controllerContext = (call: Call) => webGuiWithoutDevice(call) ? t('发起设备未记录') : controllerAgent(call, call.controllerDeviceId);
const icon = (entry?: DirectoryEntry, fallback?: string) => deviceSystemIcon({
  ...entry, deviceKind: entry?.target.kind === 'android-display' ? 'phone' : entry?.target.kind ?? (fallback?.startsWith('phone:') ? 'phone' : undefined),
});
function computerTarget(call: Call, details?: Stage): ComputerTarget | undefined {
  const target = details?.request?.body?.target ?? targetDevice(call)?.target;
  if (target?.kind === 'computer') return target;
  const instanceId = legacyInstanceId(call);
  return instanceId ? { kind: 'computer', instanceId } : undefined;
}
const computer = computed(() => selected.value ? computerTarget(selected.value, stage.value) : undefined);
const deviceState = computed(() => stage.value?.response?.body?.data?.state);
const deviceStateLabel = computed(() => {
  const code = deviceState.value;
  if (!code) return "";
  const label = code === "completed" ? "已完成" : Object.hasOwn(statusLabels, code) ? statusLabels[code] : "";
  return label ? t(label) : "";
});
const detailImages = computed(() => stageImages(stage.value));
const recordingLink = computed(() => operationReceipt.value?.recording ?? stage.value?.response?.body?.data?.recording);
const playableFiles = computed(() => recording.value?.files?.filter(file => file.mimeType === 'video/mp4').sort((left, right) => left.startedAt - right.startedAt) ?? []);
const operationVideo = computed(() => videoAt(callMoment.value) ?? playableFiles.value[0]);
const canReadRecording = computed(() => computer.value && (recordingLink.value?.recordingId || selected.value && replayActions.has(actionName(selected.value) || '') && stage.value?.request?.body?.requestId));
const operationData = computed(() => operationReceipt.value?.operationData
  ?? stage.value?.response?.body?.data?.operationData ?? stage.value?.request?.body);
const steps = computed(() => operationData.value?.actions ?? operationData.value?.frames ?? []);
const stepReceipts = computed(() => operationReceipt.value?.results ?? stage.value?.response?.body?.data?.results ?? []);
const callMoment = computed(() => recordingLink.value?.operationStartedAt ?? (selected.value ? Date.parse(selected.value.startedAt) : undefined));
const relativeTime = (value: number | undefined) => {
  if (value === undefined || !selectedGroup.value || !Number.isFinite(value)) return t('时间未记录');
  const elapsed = Math.max(0, Math.round(value - Date.parse(selectedGroup.value.startedAt)));
  const minutes = Math.floor(elapsed / 60000), seconds = Math.floor(elapsed / 1000) % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(elapsed % 1000).padStart(3, '0')}`;
};
const callEvents = computed(() => groupCalls.value.map(call => ({
  call, at: selected.value?.callId === call.callId ? callMoment.value : Date.parse(call.startedAt),
})));
const stepTimes = computed(() => new Map(stepReceipts.value.map(step => [step.index, step.startedAt])));
const stepEvents = computed(() => steps.value.flatMap((step, index) => {
  const at = stepTimes.value.get(index);
  return at === undefined || !Number.isFinite(at) ? [] : [{ index, at, label: stepName(step) }];
}));
const timeline = computed(() => {
  const start = Date.parse(selectedGroup.value?.startedAt ?? '');
  if (!Number.isFinite(start)) return;
  const calls = callEvents.value.filter((event): event is { call: Call; at: number } => Number.isFinite(event.at));
  const steps = stepEvents.value;
  let end = start;
  for (const { at } of [...calls, ...steps]) end = Math.max(end, at);
  for (const { endedAt } of playableFiles.value) {
    if (endedAt !== undefined && Number.isFinite(endedAt)) end = Math.max(end, endedAt);
  }
  const span = Math.max(4, end - start);
  return { calls, steps, ticks: Array.from({ length: 5 }, (_, index) => start + span * index / 4),
    offset: (at: number) => `${Math.min(100, Math.max(0, (at - start) / span * 100))}%` };
});
function activateCall(call: Call) {
  if (selected.value?.callId === call.callId) playStep(callMoment.value);
  else void openDetail(call, true);
}
function lastAt<T>(entries: T[], match: (entry: T) => boolean) {
  for (let index = entries.length - 1; index >= 0; index--) if (match(entries[index])) return entries[index];
}
const activeSubstep = computed(() => playingAt.value === undefined ? undefined : lastAt(stepReceipts.value, step => step.startedAt !== undefined && step.startedAt <= playingAt.value!)?.index);
const activeCall = computed(() => playingAt.value === undefined ? selected.value?.callId : lastAt(groupCalls.value, call =>
  targetKey(call) === (selected.value ? targetKey(selected.value) : undefined) && Date.parse(call.startedAt) <= playingAt.value!)?.callId);
const stepNames: Record<string, string> = { move: '移动鼠标', click: '点击', scroll: '滚动', drag: '拖动', press: '按下鼠标', release: '松开鼠标',
  wait: '等待', text: '输入文字', key: '按键', keyDown: '按下按键', keyUp: '松开按键', longPress: '长按', swipe: '滑动', back: '返回' };
const stepName = (step: Record<string, unknown>) => typeof step.type === 'string' ? t(stepNames[step.type] ?? step.type) : t('手柄帧');
const recordedRequest = computed(() => operationData.value && !Object.hasOwn(operationData.value, 'captured') ? JSON.stringify(operationData.value, null, 2) : '');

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

async function readReplay(call: Call, detail: Stage | undefined, target: ComputerTarget, signal: AbortSignal) {
  const requestId = detail?.request?.body?.requestId;
  let link = detail?.response?.body?.data?.recording;
  const receipt = requestId && !link?.recordingId && replayActions.has(actionName(call) || '')
    ? await computerRead<OperationReceipt>(target, { action: 'input.status', requestId }, signal) : undefined;
  link = receipt?.recording ?? link;
  const video = link?.recordingId ? await computerRead<RecordingReceipt>(target, {
    action: 'recording.status', recordingId: link.recordingId,
    previewAt: link.operationStartedAt ?? Date.parse(call.startedAt),
  }, signal) : undefined;
  return { video, receipt };
}

async function readRecording() {
  await replay(async (target, signal) => {
    if (!selected.value) return;
    const call = selected.value;
    const result = await readReplay(call, stage.value, target, signal);
    if (signal.aborted) return;
    operationReceipt.value = result.receipt;
    recording.value = result.video;
    if (result.video && visibleCalls.has(call.callId)) {
      previews.value[call.callId] = { ...previews.value[call.callId], images: detailImages.value, recording: result.video };
    }
  });
}

async function loadVideo(target: ComputerTarget, file: RecordingFile, signal: AbortSignal, at = recordingLink.value?.operationStartedAt ?? file.startedAt) {
  const seek = Math.max(0, (at - file.startedAt) / 1000);
  if (video.value?.path === file.path && video.value.targetKey === deviceKey(target)) {
    video.value.seek = seek;
    if (videoPlayer.value && seek < videoPlayer.value.duration) {
      videoPlayer.value.currentTime = seek;
      void videoPlayer.value.play().catch(() => {});
    }
    return;
  }
  if (file.size > 128 * 1024 ** 2) throw new Error(t('此片段超过网页回放大小上限'));
  const files = new ComputerControlFiles(body => computerRead(target, body, signal));
  const blob = await files.download(file.path, signal, () => {});
  if (signal.aborted) return;
  if (video.value) URL.revokeObjectURL(video.value.url);
  video.value = { url: URL.createObjectURL(new Blob([blob], { type: file.mimeType })), path: file.path,
    targetKey: deviceKey(target), autoplay: true, startedAt: file.startedAt, seek };
}

const play = (file: RecordingFile) => replay((target, signal) => loadVideo(target, file, signal,
  videoAt(callMoment.value) === file ? callMoment.value : file.startedAt));
function videoAt(at: number | undefined) {
  return at === undefined ? undefined : playableFiles.value.find(file => file.startedAt <= at && (file.endedAt === undefined || at < file.endedAt));
}
function playStep(at: number | undefined) {
  const file = videoAt(at);
  if (file && at !== undefined) void replay((target, signal) => loadVideo(target, file, signal, at));
}

function clearPreviews() {
  previewRead?.controller.abort();
  pendingPreviews.clear();
  previews.value = {};
}

async function nextPreview() {
  if (previewRead) return;
  const call = pendingPreviews.values().next().value;
  if (!call) return;
  pendingPreviews.delete(call.callId);
  const controller = new AbortController();
  const { signal } = controller;
  previewRead = { id: call.callId, controller };
  try {
    const detail = await readStage(call, signal);
    if (signal.aborted) return;
    const images = stageImages(detail);
    const preview = { images, recording: stageRecording(detail), devicePreview: isDevicePreview(call, detail) };
    previews.value[call.callId] = preview;
    const target = computerTarget(call, detail);
    if (target && (detail?.response?.body?.data?.recording?.recordingId || replayActions.has(actionName(call) || ''))) {
      const receipt = await readReplay(call, detail, target, signal);
      if (!signal.aborted && receipt.video) previews.value[call.callId] = { ...preview, recording: receipt.video };
    }
  } catch {
    // Opening the detail retries an unavailable thumbnail.
  } finally {
    previewRead = undefined;
    void nextPreview();
  }
}

function queuePreview(call: Call) {
  if (!previewActions.has(actionName(call) || '') || Object.hasOwn(previews.value, call.callId)) return;
  previews.value[call.callId] = null;
  pendingPreviews.set(call.callId, call);
  void nextPreview();
}

function forgetPreview(call: Call) {
  visibleCalls.delete(call.callId);
  pendingPreviews.delete(call.callId);
  if (previewRead?.id === call.callId) previewRead.controller.abort();
  delete previews.value[call.callId];
}

const controllerOptions = new WeakMap<Element, string>();
function observeHistoryItem(el: Element) {
  previewObserver ??= new IntersectionObserver(entries => {
    if (disposed) return;
    for (const entry of entries) {
      const option = controllerOptions.get(entry.target);
      if (option !== undefined) {
        if (entry.isIntersecting) visibleOptions.set(entry.target, option);
        else visibleOptions.delete(entry.target);
        continue;
      }
      const call = previewRows.get(entry.target);
      if (!call || !result.value) continue;
      if (entry.isIntersecting) {
        visibleCalls.set(call.callId, call);
        queuePreview(call);
      } else forgetPreview(call);
    }
    refreshTitleReads();
  });
  previewObserver.observe(el);
}

const vControllerOption: ObjectDirective<HTMLElement, string> = {
  mounted(el, { value }) {
    controllerOptions.set(el, value);
    observeHistoryItem(el);
  },
  updated(el, { value, oldValue }) {
    if (value === oldValue) return;
    controllerOptions.set(el, value);
    if (visibleOptions.has(el)) {
      visibleOptions.set(el, value);
      refreshTitleReads();
    }
  },
  unmounted(el) {
    previewObserver?.unobserve(el);
    controllerOptions.delete(el);
    if (visibleOptions.delete(el)) refreshTitleReads();
  },
};

const vPreviewRow: ObjectDirective<HTMLElement, Call> = {
  mounted(el, { value }) {
    previewRows.set(el, value);
    observeHistoryItem(el);
  },
  updated(el, { value, oldValue }) {
    if (value === oldValue) return;
    // A refreshed call can keep its ID with different controller metadata.
    previewRows.set(el, value);
    if (visibleCalls.has(value.callId)) {
      visibleCalls.set(value.callId, value);
      refreshTitleReads();
    }
  },
  unmounted(el, { value }) {
    previewObserver?.unobserve(el);
    previewRows.delete(el);
    forgetPreview(value);
    refreshTitleReads();
  },
};

function loadMore(visible: boolean) {
  if (visible && !error.value && result.value?.nextCursor) void load(result.value.nextCursor);
}

function imageUrl(image?: PreviewImage) {
  return image && /^(image\/(png|jpeg|webp))$/.test(image.mimeType ?? '')
    && typeof image.data === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(image.data)
    ? `data:${image.mimeType};base64,${image.data}` : undefined;
}

function stageImages(detail?: Stage) {
  const data = detail?.response?.body?.data;
  return Array.from(new Set([imageUrl(data), imageUrl(data?.capture)].filter((url): url is string => Boolean(url))));
}

function stageRecording(detail?: Stage): RecordingReceipt | undefined {
  const data = detail?.response?.body?.data;
  if (detail?.request?.body?.action === 'recording.status' && data?.state) return { state: data.state, files: data.files, preview: data.preview };
}

function poster(receipt?: RecordingReceipt) {
  return imageUrl(receipt?.preview);
}

function seekOperation(event: Event) {
  const player = event.currentTarget as HTMLVideoElement;
  if (video.value && video.value.seek < player.duration) player.currentTime = video.value.seek;
  if (video.value?.autoplay) void player.play().catch(() => {});
}

function updatePlayhead(event: Event) {
  if (video.value) playingAt.value = video.value.startedAt + (event.currentTarget as HTMLVideoElement).currentTime * 1000;
}

watch(controllerPickerOpen, refreshTitleReads);
watch([controllerFilter, targetFilter, actionFilter], () => {
  stopTitleReads();
  visibleCalls.clear();
  closeDetail();
  result.value = undefined;
  void load();
}, { immediate: true });
watch(() => props.version, refresh);
onMounted(() => { void loadDirectory(); window.addEventListener(pageRefreshEvent, refresh); });
onBeforeUnmount(() => {
  disposed = true;
  resetTitleReads();
  window.removeEventListener(pageRefreshEvent, refresh);
  directoryRead?.abort();
  listRequest?.abort();
  clearPreviews();
  visibleCalls.clear();
  visibleOptions.clear();
  previewObserver?.disconnect();
  closeDetail();
});
</script>

<template>
  <section class="device-history" :aria-label="t('设备操控')">
    <div class="device-history-toolbar">
      <v-autocomplete v-model="controllerFilter" v-model:menu="controllerPickerOpen" :items="controllerItems" :label="t('控制方')"
        variant="outlined" density="compact" hide-details class="device-history-filter" >
        <template #item="{ item, props: optionProps }">
          <v-list-item v-bind="optionProps" v-controller-option="item.value">
            <template v-if="item.raw.agentType" #prepend>
              <AgentAvatar :provider="item.raw.agentType" :size="20" />
            </template>
          </v-list-item>
        </template>
      </v-autocomplete>
      <v-autocomplete v-model="targetFilter" :items="targetItems" :label="t('被控方')"
        variant="outlined" density="compact" hide-details class="device-history-filter">
        <template #item="{ item, props: optionProps }">
          <v-list-item v-bind="optionProps">
            <template #prepend>
              <v-icon size="18" :icon="item.raw.icon" aria-hidden="true" />
            </template>
          </v-list-item>
        </template>
        <template #selection="{ item }">
          <span class="device-history-action-selection">
            <v-icon size="18" :icon="item.raw.icon" aria-hidden="true" />
            <span class="text-truncate">{{ item.title }}</span>
          </span>
        </template>
      </v-autocomplete>
      <v-autocomplete v-model="actionFilter" :items="actionItems" :label="t('操作类型')"
        variant="outlined" density="compact" hide-details class="device-history-filter">
        <template #item="{ item, props: optionProps }">
          <v-list-item v-bind="optionProps">
            <template #prepend>
              <v-icon size="18" :icon="item.raw.icon" aria-hidden="true" />
            </template>
          </v-list-item>
        </template>
        <template #selection="{ item }">
          <span class="device-history-action-selection">
            <v-icon size="18" :icon="item.raw.icon" aria-hidden="true" />
            <span class="text-truncate">{{ item.title }}</span>
          </span>
        </template>
      </v-autocomplete>
    </div>
    <v-alert v-if="error || result?.recording.lastError" type="error" variant="tonal">{{ error || result?.recording.lastError }}</v-alert>
    <v-alert v-if="result?.recording.enabled === false" type="info" variant="tonal">{{ t('调用记录已关闭') }}</v-alert>
    <v-progress-linear v-if="loading && !result" indeterminate />
    <v-card v-if="result" class="app-card">
      <v-data-table-virtual ref="table" class="device-history-table" :items="result.items" :headers="headers"
        item-value="callId" fixed-header disable-sort :item-height="60" :no-data-text="t('暂无设备操控记录')"
        height="clamp(14rem, calc(100dvh - 18rem), 100dvh)">
        <template #item="{ item: call, itemRef }">
          <tr :key="call.callId" :ref="itemRef" v-preview-row="call" class="device-history-record">
            <td class="device-history-time">{{ time(call.startedAt) }}</td>
            <td class="device-history-controller">
              <span class="device-history-identity"><v-icon size="17" :icon="webGuiWithoutDevice(call) ? 'mdi-web' : icon(controllerDevice(call))" />
                <span class="device-history-session" :title="controllerLabel(call)">{{ controllerLabel(call) }}</span>
              </span>
              <span v-if="call.agentName || call.agentType" class="device-history-identity">
                <AgentAvatar :provider="call.agentType" :size="20" />
                <span class="device-history-session" data-no-i18n :title="controllerAgent(call, call.controllerDeviceId)">{{ controllerAgent(call, call.controllerDeviceId) }}</span>
              </span>
              <span v-else class="text-caption text-medium-emphasis">{{ controllerContext(call) }}</span>
              <span aria-hidden="true" class="device-history-direction">→</span>
            </td>
            <td class="device-history-target"><span class="device-history-identity"><v-icon size="17" :icon="icon(targetDevice(call), targetKey(call))" />
              <span class="device-history-session" :title="targetLabel(call)">{{ targetLabel(call) }}</span>
              <span v-if="(call.targetKeys?.length ?? 0) > 1" class="text-caption">+{{ call.targetKeys!.length - 1 }}</span>
            </span></td>
            <td class="device-history-summary">
              <div class="device-history-intent" :title="call.intent || actionLabel(call)">{{ call.intent || actionLabel(call) || '—' }}</div>
              <ControlTypeList :items="operationTypes(call)" />
            </td>
            <td class="device-history-status"><span :class="'call-status--' + call.status">{{ t(statusLabels[call.status] || call.status) }}</span></td>
            <td class="device-history-open">
              <button v-if="poster(previews[call.callId]?.recording) || previews[call.callId]?.images.length"
                class="device-history-media-link" type="button" :aria-label="t('查看详情')" @click="openDetail(call)">
                <span v-if="poster(previews[call.callId]?.recording)" class="device-history-preview">
                  <img :src="poster(previews[call.callId]?.recording)" width="80" height="45" alt="" /><v-icon icon="mdi-play-circle" />
                </span>
                <span v-for="src in previews[call.callId]?.images" :key="src" class="device-history-preview">
                  <img :src="src" width="80" height="45" alt="" />
                </span>
              </button>
              <v-btn v-else variant="text" size="small"
                :prepend-icon="previews[call.callId]?.recording?.files?.some(file => file.mimeType === 'video/mp4') ? 'mdi-video-outline' : undefined"
                @click="openDetail(call)">{{ previews[call.callId]?.recording?.state === 'expired' ? t('视频已删除') : t('查看详情') }}</v-btn>
            </td>
          </tr>
        </template>
        <template #tfoot>
          <tfoot v-if="result.nextCursor"><tr><td colspan="6">
            <div :key="result.nextCursor" v-intersect="loadMore" class="device-history-load-more">
              <v-btn v-if="error" variant="text" @click="load(result.nextCursor)">{{ t('重试') }}</v-btn>
              <v-progress-linear v-else-if="loading" indeterminate />
            </div>
          </td></tr></tfoot>
        </template>
      </v-data-table-virtual>
    </v-card>
    <v-dialog :model-value="Boolean(selectedGroup)" max-width="920" scrollable @update:model-value="value => { if (!value) closeDetail(); }">
      <v-card v-if="selected">
        <v-card-title>{{ t('设备操控详情') }}</v-card-title>
        <v-card-text class="device-history-detail">
          <v-progress-linear v-if="detailLoading || replayLoading" indeterminate />
          <v-alert v-if="detailError || replayError" type="error" variant="tonal" density="compact">{{ detailError || replayError }}</v-alert>
          <section v-if="video || poster(recording) || playableFiles.length || detailImages.length" class="device-history-media">
            <video v-if="video" ref="videoPlayer" :key="video.url" :src="video.url" controls playsinline preload="metadata" @loadedmetadata="seekOperation"
              @timeupdate="updatePlayhead" @seeked="updatePlayhead" />
            <button v-else-if="poster(recording) && operationVideo"
              class="device-history-preview device-history-preview-large" type="button"
              :aria-label="t('播放录像')" :disabled="replayLoading" @click="play(operationVideo)">
              <img :src="poster(recording)" alt="" /><v-icon icon="mdi-play-circle" size="42" />
            </button>
            <img v-else-if="poster(recording)" :src="poster(recording)" :alt="t('录像')" />
            <div v-if="playableFiles.length && (playableFiles.length > 1 || !video && !poster(recording))" class="device-history-segments">
              <v-btn v-for="(file, index) in playableFiles" :key="file.path" variant="tonal" size="small"
                :disabled="replayLoading" @click="play(file)">{{ t('回放') }} {{ index + 1 }}</v-btn>
            </div>
            <img v-for="src in detailImages" :key="src" :src="src" :alt="t('截取画面')" />
          </section>
          <section v-if="selectedGroup" class="device-history-steps" :aria-label="t('时间轴')">
            <div v-if="timeline" class="timeline-dock device-history-ruler">
              <div class="time-ruler" role="group" :aria-label="t('时间轴')">
                <div class="time-ticks" aria-hidden="true">
                  <time v-for="tick in timeline.ticks" :key="tick" :style="{ left: timeline.offset(tick) }">{{ relativeTime(tick) }}</time>
                </div>
                <div class="source-lane" role="group" :aria-label="t('调用')">
                  <span class="lane-name" aria-hidden="true">{{ t('调用') }}</span>
                  <button v-for="{ call, at } in timeline.calls" :key="call.callId" type="button" class="timeline-event"
                    :class="{ selected: activeCall === call.callId }" :style="{ left: timeline.offset(at) }"
                    :title="`${relativeTime(at)} · ${call.intent || actionLabel(call)}`"
                    :aria-label="`${relativeTime(at)} · ${call.intent || actionLabel(call)}`"
                    :aria-current="activeCall === call.callId ? 'true' : undefined" @click="activateCall(call)" />
                </div>
                <div v-if="timeline.steps.length" class="source-lane device-step-lane" role="group" :aria-label="t('操作步骤')">
                  <span class="lane-name" aria-hidden="true">{{ t('操作步骤') }}</span>
                  <button v-for="{ index, at, label } in timeline.steps" :key="index" type="button" class="timeline-event"
                    :class="{ selected: activeSubstep === index }" :style="{ left: timeline.offset(at) }"
                    :title="`${relativeTime(at)} · ${index + 1}. ${label}`"
                    :aria-label="`${relativeTime(at)} · ${index + 1}. ${label}`"
                    :aria-current="activeSubstep === index ? 'step' : undefined" :disabled="!videoAt(at)" @click="playStep(at)" />
                </div>
                <div v-if="playingAt !== undefined" class="timeline-cursor" :style="{ left: timeline.offset(playingAt) }" />
              </div>
            </div>
            <v-alert v-if="groupError" type="warning" variant="tonal" density="compact">{{ groupError }}</v-alert>
          </section>
          <dl>
            <dt>{{ t('调用 ID') }}</dt><dd>{{ selected.callId }}</dd>
            <dt>{{ t('控制方') }}</dt><dd>{{ controllerLabel(selected) }} · <AgentAvatar v-if="selected.agentType" :provider="selected.agentType" :size="20" /> {{ controllerContext(selected) }}</dd>
            <dt>{{ t('被控方') }}</dt><dd>{{ targetLabel(selected) }}</dd>
            <template v-if="selected.intent"><dt>{{ t('操作说明') }}</dt><dd>{{ selected.intent }}</dd></template>
            <dt>{{ t('调用状态') }}</dt><dd><span :class="'call-status--' + selected.status">{{ t(statusLabels[selected.status] || selected.status) }}</span><template v-if="selected.statusCode"> · HTTP {{ selected.statusCode }}</template><template v-if="selected.businessCode && selected.businessCode !== '0'"> · {{ selected.businessCode }}</template></dd>
            <template v-if="operation || actionName(selected)"><dt>{{ t('操作') }}</dt><dd>{{ isDevicePreview(selected, stage) ? t('自动刷新设备预览') : formatAction(operation || actionName(selected) || '') }}</dd></template>
            <template v-if="deviceState"><dt>{{ t('设备回执状态') }}</dt><dd>
              <span v-if="deviceStateLabel && deviceStateLabel !== deviceState">{{ deviceStateLabel }} · </span><code data-no-i18n>{{ deviceState }}</code>
            </dd></template>
            <template v-if="!detailLoading">
            <dt>{{ t('录像') }}</dt><dd>
              <span v-if="recording">{{ t(({ completed: '录像已保存', expired: '视频已删除', failed: '录屏失败',
                recording: '录屏中', cancelled: '录屏已取消', absent: '未找到录像' } as Record<string, string>)[recording.state] || recording.state) }}</span>
              <span v-else-if="recordingLink?.coverage === 'startup-pending'">{{ t('录像启动时尚未确认首帧') }}</span>
              <span v-else-if="recordingLink?.coverage === 'unavailable'">{{ t('录像启动未确认，操控可继续') }}</span>
              <span v-else-if="recordingLink?.recordingId && !recording">{{ t('已关联录像') }}</span>
              <span v-else>{{ t('此条记录没有关联录像') }}</span>
              <span v-if="recording?.state === 'completed' && playableFiles.length && !videoAt(callMoment)"> · {{ t('此步骤不在录像范围内') }}</span>
              <v-btn v-if="canReadRecording && (!recording || recording.state === 'recording')" variant="text" size="small"
                :loading="replayLoading" @click="readRecording()">{{ t('读取录像') }}</v-btn>
            </dd></template>
          </dl>
          <template v-if="!detailLoading && !detailError">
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

<style scoped src="../../../../../ribiwebgui/src/components/timelineRuler.css"></style>
<style scoped>
.device-history { min-width: 0; max-width: 100%; padding: 2px; container: history / inline-size; }
.device-history-time, .device-history-status { white-space: nowrap; }
.device-history-direction { display: none; }
.call-status--succeeded { color: var(--rr-success-text); }
.call-status--failed { color: var(--rr-error-text); }
.device-history > * + * { margin-top: 12px; }
.device-history-toolbar { display: flex; flex-wrap: wrap; gap: 12px; padding-block-start: 10px; }
.device-history-filter { flex: 0 1 14rem; min-width: min(100%, 10rem); }
.device-history-session { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.device-history-identity :deep(.agent-avatar), .device-history-identity :deep(.v-icon) { flex: none; }
.device-history-identity { display: flex; align-items: center; min-width: 0; gap: 6px; }
.device-history-media-link { display: flex; align-items: center; max-width: 100%; overflow: hidden; gap: 4px; cursor: pointer; }
.device-history-preview { display: grid; place-items: center; position: relative; overflow: hidden;
  width: 4rem; aspect-ratio: 16 / 9; border-radius: 6px; background: var(--rr-canvas); }
.device-history-media-link .device-history-preview:only-child { width: 5rem; }
.device-history-preview img { width: 100%; height: 100%; object-fit: contain; }
.device-history-preview .v-icon { position: absolute; color: white; filter: drop-shadow(0 1px 3px #000); }
.device-history-preview-large { width: min(100%, 480px); margin-inline: auto; cursor: pointer; }
.device-history-media { display: grid; gap: 8px; margin-bottom: 8px; }
.device-history-media > img { display: block; max-width: 100%; max-height: min(480px, 55vh); margin-inline: auto; object-fit: contain; }
.device-history-segments { display: flex; flex-wrap: wrap; gap: 8px; margin-block: 8px; }
.device-history-steps { margin-bottom: 12px; }
.device-history-ruler {
  margin-bottom: 8px;
  --timeline-border: var(--rr-border-soft);
  --timeline-lane-divider: var(--rr-border-soft);
  --timeline-shadow: var(--rr-shadow-card);
  --timeline-focus: rgb(var(--v-theme-on-surface));
  --timeline-playhead: rgb(var(--v-theme-on-surface));
}
.device-history-ruler .time-ruler { margin-inline: 5rem 16px; cursor: default; }
.device-history-ruler .lane-name { right: calc(100% + 10px); line-height: 21px; }
.device-history-ruler .time-ticks { font-variant-numeric: tabular-nums; }
.device-history-ruler .time-ticks time { position: absolute; transform: translateX(-50%); }
.device-history-ruler .time-ticks time:first-child { transform: none; }
.device-history-ruler .time-ticks time:last-child { transform: translateX(-100%); }
.device-history-ruler .timeline-event { transform: translateX(-50%); --event-color: rgb(var(--v-theme-primary)); }
.device-history-ruler .device-step-lane .timeline-event { --event-color: rgb(var(--v-theme-secondary)); }
.device-history-ruler .timeline-event:disabled { cursor: default; opacity: .45; }
@media (max-width: 560px) {
  .device-history-ruler .time-ticks time:nth-child(even) { display: none; }
}
.device-history-table :deep(.v-table__wrapper) { overflow-x: auto; overscroll-behavior-inline: contain; }
.device-history-table :deep(table) { width: 100%; min-width: 52rem; table-layout: fixed; }
.device-history-table :deep(thead th) { white-space: nowrap; background: rgb(var(--v-theme-surface)); }
.device-history-table :deep(tbody td) { height: 60px; }
.device-history-load-more { min-height: 4px; text-align: center; }
.device-history-detail dl { display: grid; grid-template-columns: auto 1fr; gap: 8px 16px; margin-bottom: 12px; }
.device-history-detail dd { margin: 0; overflow-wrap: anywhere; }
.device-history-payload pre { margin-top: 8px; max-height: 280px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.device-history-detail video { display: block; width: 100%; max-height: min(360px, 45vh); background: var(--rr-canvas); }
.device-history-summary { min-width: 158px; overflow-wrap: anywhere; white-space: pre-wrap; }
.device-history-action-selection { display: flex; align-items: center; gap: 8px; min-width: 0; }
.device-history-intent { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* Reflow the same measured rows. Keep Vuetify's virtual spacers and preview observers intact. */
@container history (max-width: 52rem) {
  .device-history-toolbar { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
  .device-history-filter { min-width: 0; }
  .device-history-table :deep(table), .device-history-table :deep(tbody) { display: block; width: 100%; min-width: 0; }
  /* Override the fixed header only here. A sticky header still sizes every hidden column. */
  .device-history-table :deep(.v-table__wrapper > table > thead) {
    display: block; position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%);
  }
  .device-history-table .device-history-record {
    display: grid; grid-template-columns: minmax(0, 1fr) 1.75rem minmax(0, 1fr);
    grid-template-areas: "time time status" "controller . target" "summary summary open";
    align-items: center; row-gap: 6px; padding: 12px 14px;
  }
  .device-history-record + .device-history-record { border-top: 1px solid var(--rr-border-soft); }
  .device-history-table :deep(.v-table__wrapper > table > tbody > tr.device-history-record > td) {
    height: auto; padding: 0; border: 0; min-width: 0; overflow-wrap: anywhere; white-space: normal;
  }
  .device-history-time { grid-area: time; color: var(--rr-muted); font-size: 0.8125rem; font-variant-numeric: tabular-nums; }
  .device-history-status { grid-area: status; text-align: end; }
  .device-history-controller { grid-area: controller; position: relative; align-self: start; }
  .device-history-target { grid-area: target; align-self: start; }
  .device-history-direction {
    display: block; position: absolute; top: 0; inset-inline-end: -1.75rem; width: 1.75rem;
    color: var(--rr-muted); text-align: center;
  }
  .device-history-summary { grid-area: summary; }
  .device-history-open { grid-area: open; display: flex; justify-content: flex-end; }
  .device-history-open :deep(.v-btn) { min-height: 40px; max-width: 100%; padding-inline: 8px; color: rgb(var(--v-theme-primary)); }
  .device-history-open :deep(.v-btn__content) { white-space: normal; line-height: 1.3; text-align: center; }
}
@container history (max-width: 31rem) {
  .device-history-toolbar { grid-template-columns: repeat(2, minmax(0, 1fr)); row-gap: 12px; }
  .device-history-filter:last-child { grid-column: 1 / -1; }
}
</style>

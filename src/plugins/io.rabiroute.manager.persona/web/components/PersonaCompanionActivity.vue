<script setup lang="ts">
import PersonaAvatar from "../../../../../ribiwebgui/src/components/PersonaAvatar.vue";
import { getTimeoutMs } from "../../../../../ribiwebgui/src/timeoutSettingsClient";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { CompanionSession, CompanionSnapshot } from "@shared/companionActivity";
import { companionRequest as requestCompanion, setCompanionMode as changeCompanionMode } from "../../../../../ribiwebgui/src/companionActivityClient";
import { usePersonaService } from "../../../../../ribiwebgui/src/roleClient/personaServiceClient";
import { createSpeechControlClient } from "../../../io.rabiroute.manager.speech/web/speech/speechControlClient";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";

const props = defineProps<{ roleId: string; roleName?: string; avatarUrl?: string; device?: string; gatewayId: string }>();
const emit = defineEmits<{ "session-changed": [session: CompanionSession | null] }>();
const personaService = usePersonaService();
const fetch = personaService.fetch;
const managerEventSource = personaService.events;
const speechControlClient = createSpeechControlClient(fetch);
const companionRequest = (...args: Parameters<typeof requestCompanion>) => requestCompanion(args[0], args[1], args[2], args[3], fetch);
const setCompanionMode = (...args: Parameters<typeof changeCompanionMode>) => changeCompanionMode(args[0], args[1], args[2], args[3], fetch);
const snapshot = ref<CompanionSnapshot>({ presets: [], session: null });
const session = computed(() => snapshot.value.session);
watch(session, value => emit("session-changed", value), { immediate: true });
const active = computed(() => !!session.value && session.value.status !== "ended");
const busy = ref(false), error = ref(""), mode = ref("adaptive"), title = ref(""), discussion = ref("");
const working = computed(() => session.value?.activityKind === "work"
  || snapshot.value.presets.find(preset => preset.id === mode.value)?.activityKind === "work");
const voice = ref(false), saveSummary = ref(false);
const deliveryMode = ref<"system" | "voice">("system");
const voiceLinked = computed(() => active.value && session.value?.voiceLinked === true);
const voiceLinkAvailable = computed(() => snapshot.value.voiceLinkAvailable === true);
const assistantStartFailed = ref(false);
type RecordingPart = {
  sequence: number; start_s: number; end_s: number; state: "ready" | "gap";
  media?: ("video" | "audio" | "storyboard")[];
};
type RecordingRange = { start_s: number; end_s: number; reason?: string };
const recording = computed(() => snapshot.value.recording);
const recordingLabel = computed(() => ({
  "awaiting-window": "等待前台窗口", starting: "录制正在启动", recording: "正在录制",
  paused: "录制已暂停", stopping: "正在结束录制", stopped: "录制已结束", unavailable: "连续录制暂不可用",
}[recording.value?.state ?? "awaiting-window"]));
const reviewStart = ref("0"), reviewEnd = ref(""), recordingBusy = ref(false), recordingError = ref("");
const recordingParts = ref<{ offset: number; part: RecordingPart }[]>([]), recordingGaps = ref<RecordingRange[]>([]);
const preview = ref<{ kind: "video" | "audio" | "storyboard"; url: string }>();
function releasePreview() {
  if (preview.value) URL.revokeObjectURL(preview.value.url);
  preview.value = undefined;
}
watch(() => session.value?.id, () => {
  releasePreview(); recordingParts.value = []; recordingGaps.value = []; reviewStart.value = "0"; reviewEnd.value = "";
  recordingError.value = "";
});
function recordingPath(action: "review" | "part", query: Record<string, string>) {
  return `/api/roles/${encodeURIComponent(props.roleId)}/companion/recording/${action}?${new URLSearchParams(query)}`;
}
const recordingTime = (seconds: number) => Number(seconds.toFixed(2));
async function lookupRecording() {
  const id = session.value?.id;
  const through = recording.value?.acknowledgedThroughSeconds ?? 0;
  if (!id || recordingBusy.value) return;
  const end = reviewEnd.value.trim() ? Number(reviewEnd.value) : through;
  const start = reviewEnd.value.trim() || reviewStart.value !== "0" ? Number(reviewStart.value) : Math.max(0, through - 30);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
    recordingError.value = "请输入有效的开始和结束秒数"; return;
  }
  recordingBusy.value = true; recordingError.value = ""; releasePreview();
  try {
    const response = await fetch(recordingPath("review", { sessionId: id, startSeconds: String(start), endSeconds: String(end) }),
      { signal: AbortSignal.timeout(getTimeoutMs("webgui.companion.request", 15000)) });
    const result = await response.json();
    if (!response.ok || result.code !== 0) throw new Error(result.message || `HTTP ${response.status}`);
    if (!alive || session.value?.id !== id) return;
    const data = result.data as { expired?: RecordingRange; gaps?: RecordingRange[]; spans: { offset_s: number; data: { items: RecordingPart[]; expired?: RecordingRange } }[] };
    recordingParts.value = data.spans.flatMap(span => span.data.items.map(part => ({ offset: span.offset_s, part })));
    const expiredSpans = data.spans.flatMap(span => span.data.expired ?
      [{ start_s: span.offset_s + span.data.expired.start_s, end_s: span.offset_s + span.data.expired.end_s }] : []);
    const expired = [...(data.expired ? [data.expired] : []), ...expiredSpans];
    const visibleGaps = (data.gaps ?? []).filter(gap => gap.reason !== "retention_expired" &&
      !recordingParts.value.some(({ offset, part }) => part.state === "gap" && Math.abs(offset + part.start_s - gap.start_s) < .001));
    recordingGaps.value = [...expired, ...visibleGaps].sort((left, right) => left.start_s - right.start_s);
    if (!recordingParts.value.length && !recordingGaps.value.length) recordingError.value = "这段时间暂无可回看的录制";
  } catch (cause) { if (alive && session.value?.id === id) recordingError.value = userFacingError(cause); }
  finally { recordingBusy.value = false; }
}
async function loadRecordingPart(offset: number, part: RecordingPart, kind: "video" | "audio" | "storyboard") {
  const id = session.value?.id;
  if (!id || recordingBusy.value) return;
  recordingBusy.value = true; recordingError.value = ""; releasePreview();
  try {
    const response = await fetch(recordingPath("part", { sessionId: id, offsetSeconds: String(offset), sequence: String(part.sequence),
      startSeconds: String(part.start_s), endSeconds: String(part.end_s), kind }),
    { signal: AbortSignal.timeout(getTimeoutMs("webgui.companion.request", 15000)) });
    if (!response.ok) throw new Error(response.status === 404 ? "这段录制已过期" : `HTTP ${response.status}`);
    const blob = await response.blob();
    if (alive && session.value?.id === id) preview.value = { kind, url: URL.createObjectURL(blob) };
  } catch (cause) { if (alive && session.value?.id === id) recordingError.value = userFacingError(cause); }
  finally { recordingBusy.value = false; }
}
const video = ref<HTMLVideoElement | null>(null), fileInput = ref<HTMLInputElement | null>(null), subtitleInput = ref<HTMLInputElement | null>(null);
const videoUrl = ref(""), subtitleUrl = ref(""), source = ref<"window" | "player" | null>(null);
const lastSummary = ref<CompanionSession | null>(null), microphoneRecording = ref(false);
const previousActivity = computed(() => {
  const last = lastSummary.value;
  if (!last) return null;
  const name = typeof last.title === "string" ? last.title.trim() : "";
  const presetId = typeof last.presetId === "string" ? last.presetId.trim() : "";
  const label = name || snapshot.value.presets.find(preset => preset.id === presetId)?.label || presetId;
  if (!label) return null;
  const position = last.positionSeconds;
  const seconds = typeof position === "number" && Number.isFinite(position) && position >= 0 ? Math.floor(position) : null;
  return { label, seconds };
});
const companionState = computed(() => {
  if (!active.value) return { label: "未开始" };
  if (session.value?.status === "paused") return { label: "已暂停", color: "warning" };
  return source.value || session.value?.observationOwner === "desktop"
    ? { label: "正在陪伴", color: "success" }
    : { label: "来源已中断", color: "warning" };
});
const reviewLabel = computed(() => ({
  dispatching: voiceLinked.value ? "正在交给语音助手" : "正在交给 Agent",
  delivered: "Agent 已接收，等待回应", replied: session.value?.review?.outcome === "quiet" ? "保持安静" : "已回应",
  failed: "投递失败", expired: "上一段回应已过期"
}[session.value?.review?.status || "replied"]));
let events: EventSource | null = null, stream: MediaStream | null = null, micStream: MediaStream | null = null;
let micDeadline: ReturnType<typeof setTimeout> | undefined;
let recorder: MediaRecorder | null = null, frameHandle = 0, sequence = 0, epoch = 0, alive = true;
let lastCaptureAt = 0, captureBusy = false;
let commandQueue: Promise<unknown> = Promise.resolve();
const canvas = document.createElement("canvas");
let unloadHandler: (() => void) | null = null;

function accept(next: CompanionSnapshot) {
  if (!alive) return;
  if (next.session?.id === session.value?.id && next.session && session.value && next.session.revision < session.value.revision) return;
  if (next.session?.id === session.value?.id && next.session && session.value && next.session.version < session.value.version) return;
  snapshot.value = next;
  if (next.session && next.session.status !== "ended") mode.value = next.session.presetId;
  else if (!next.presets.some(preset => preset.id === mode.value)) mode.value = next.presets[0]?.id || "";
  if (active.value) deliveryMode.value = next.session?.voiceLinked ? "voice" : "system";
  else if (next.deliveryMode) deliveryMode.value = next.deliveryMode === "voice" && voiceLinkAvailable.value ? "voice" : "system";
  else if (!voiceLinkAvailable.value) deliveryMode.value = "system";
}
async function refresh() {
  accept(await companionRequest(props.roleId));
}
async function changeDelivery(value: "system" | "voice" | null) {
  if (!value || busy.value || value === "voice" && !voiceLinkAvailable.value) return;
  const s = session.value;
  busy.value = true; error.value = ""; assistantStartFailed.value = false;
  try {
    const next = s && s.status !== "ended" ? await companionRequest(props.roleId, "command", {
      sessionId: s.id, revision: s.revision, action: "set-voice-link", voiceLinked: value === "voice"
    }) : await companionRequest(props.roleId, "delivery", {
      mode: value, presetId: mode.value, gatewayId: props.gatewayId
    });
    accept(next);
  } catch (cause) {
    await refresh().catch(() => undefined);
    if (alive) {
      error.value = userFacingError(cause);
      assistantStartFailed.value = value === "voice" && voiceLinked.value;
    }
  } finally { busy.value = false; }
}
async function changeMode(presetId: string) {
  if (busy.value) return;
  if (!active.value) {
    if (deliveryMode.value === "voice") await changeDelivery("voice");
    return;
  }
  busy.value = true; error.value = "";
  const work = commandQueue.catch(() => undefined).then(async () => {
    const s = session.value;
    if (!s || s.status === "ended" || s.presetId === presetId) return;
    const next = await setCompanionMode(props.roleId, s, presetId);
    sequence = 0; epoch++; accept(next);
  });
  commandQueue = work;
  try { await work; }
  catch (cause) { mode.value = session.value?.presetId || mode.value; error.value = userFacingError(cause); }
  finally { busy.value = false; }
}
async function action(name: "pause" | "resume" | "seek" | "stop" | "interrupt", positionSeconds?: number) {
  const work = commandQueue.catch(() => undefined).then(async () => {
    if (!active.value) return;
    const s = session.value!;
    const next = await companionRequest(props.roleId, "command", { sessionId: s.id, revision: s.revision, action: name, positionSeconds });
    sequence = 0; epoch++; accept(next);
  });
  commandQueue = work; return work;
}
function releaseSource() {
  epoch++;
  if (video.value && frameHandle) video.value.cancelVideoFrameCallback(frameHandle);
  frameHandle = 0;
  const previous = stream; stream = null;
  previous?.getTracks().forEach(track => { track.onended = null; track.onmute = null; track.stop(); });
  if (video.value) { video.value.pause(); video.value.srcObject = null; }
  source.value = null;
  if (videoUrl.value) URL.revokeObjectURL(videoUrl.value);
  if (subtitleUrl.value) URL.revokeObjectURL(subtitleUrl.value);
  videoUrl.value = ""; subtitleUrl.value = "";
}
async function begin() {
  const next = await companionRequest(props.roleId, "start", { requestId: browserUuid(), gatewayId: props.gatewayId,
    presetId: mode.value, title: title.value, autoReview: true, voice: voice.value, saveSummary: saveSummary.value,
    voiceLinked: voiceLinkAvailable.value && deliveryMode.value === "voice" });
  accept(next); sequence = 0;
}
async function shareWindow() {
  if (busy.value) return;
  busy.value = true; error.value = "";
  try {
    if (active.value && session.value?.observationOwner === "desktop") { await action("resume"); return; }
    if (active.value) await action("stop");
    releaseSource();
    accept(await companionRequest(props.roleId, "start", { requestId: browserUuid(), gatewayId: props.gatewayId,
      presetId: mode.value, title: title.value, autoReview: true, voice: voice.value, saveSummary: saveSummary.value,
      voiceLinked: voiceLinkAvailable.value && deliveryMode.value === "voice", observationOwner: "desktop" }));
  } catch (cause) {
    await refresh().catch(() => undefined);
    error.value = userFacingError(cause);
    assistantStartFailed.value = voiceLinked.value;
  }
  finally { busy.value = false; }
}
async function chooseFile(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  busy.value = true; error.value = "";
  try {
    if (active.value) await action("stop");
    releaseSource(); source.value = "player"; title.value ||= file.name;
    videoUrl.value = URL.createObjectURL(file);
    await nextTick(); video.value!.load();
    await begin();
  } catch (cause) { releaseSource(); error.value = userFacingError(cause); }
  finally { busy.value = false; (event.target as HTMLInputElement).value = ""; }
}
function chooseSubtitles(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  if (!file.name.toLowerCase().endsWith(".vtt") || file.size > 1024 * 1024) { error.value = "请选择不超过 1 MiB 的 WebVTT 字幕"; return; }
  if (subtitleUrl.value) URL.revokeObjectURL(subtitleUrl.value);
  subtitleUrl.value = URL.createObjectURL(file);
  (event.target as HTMLInputElement).value = "";
}
function subtitleText() {
  const lines: string[] = [];
  if (source.value === "player" && video.value) {
    for (const track of Array.from(video.value.textTracks)) {
      if (track.mode === "disabled") track.mode = "hidden";
      for (const cue of Array.from(track.activeCues || [])) if ("text" in cue) lines.push(String(cue.text));
    }
  }
  return lines.join("\n").slice(0, 2000);
}
async function capture(force = false) {
  if (captureBusy || !active.value || !video.value || video.value.readyState < 2 || !source.value) return;
  if (!force && session.value?.status !== "active") return;
  const localEpoch = epoch, s = session.value!, element = video.value, capturedSource = source.value;
  captureBusy = true;
  try {
    const width = Math.min(960, element.videoWidth), height = Math.round(width * element.videoHeight / element.videoWidth);
    if (!width || !height) return;
    canvas.width = width; canvas.height = height; canvas.getContext("2d")!.drawImage(element, 0, 0, width, height);
    const jpeg = canvas.toDataURL("image/jpeg", 0.72).split(",")[1];
    if (!alive || localEpoch !== epoch) return;
    const next = await companionRequest(props.roleId, "observation", { sessionId: s.id, revision: s.revision,
      observation: { sequence: ++sequence, capturedAt: Date.now(), source: capturedSource, jpeg, subtitle: subtitleText(),
        ...(capturedSource === "player" ? { positionSeconds: element.currentTime, paused: element.paused } : {}) } });
    if (localEpoch === epoch) accept(next);
  } catch (cause) { if (alive && localEpoch === epoch) error.value = userFacingError(cause); }
  finally { captureBusy = false; }
}
function scheduleFrames() {
  if (!video.value || !source.value || !alive) return;
  if (frameHandle) video.value.cancelVideoFrameCallback(frameHandle);
  frameHandle = video.value.requestVideoFrameCallback(() => {
    frameHandle = 0;
    if (Date.now() - lastCaptureAt >= 1000) { lastCaptureAt = Date.now(); void capture(); }
    scheduleFrames();
  });
}
async function playerEvent(name: "pause" | "resume" | "seek") {
  if (source.value !== "player" || !active.value || busy.value) return;
  try {
    if (name === "seek") await action("seek", video.value?.currentTime);
    else if ((name === "pause") !== (session.value?.status === "paused")) await action(name);
    await capture(true); if (name !== "pause") scheduleFrames();
  } catch (cause) { error.value = userFacingError(cause); }
}
async function togglePause() {
  if (!active.value) return;
  try {
    const resume = session.value?.status === "paused";
    await action(resume ? "resume" : "pause");
    if (source.value === "player") { if (resume) await video.value?.play(); else video.value?.pause(); }
    await capture(true); scheduleFrames();
  } catch (cause) { error.value = userFacingError(cause); }
}
async function stop() {
  busy.value = true;
  try { await action("stop"); releaseSource(); }
  catch (cause) { error.value = userFacingError(cause); }
  finally { busy.value = false; }
}
async function ask() {
  if (!discussion.value.trim() || !active.value || busy.value || voiceLinked.value) return;
  busy.value = true; error.value = "";
  try {
    if (session.value?.observationOwner !== "desktop") { await action("interrupt"); await capture(true); }
    const s = session.value!; const text = discussion.value;
    accept(await companionRequest(props.roleId, "review", { sessionId: s.id, revision: s.revision, text }));
    discussion.value = "";
  } catch (cause) { error.value = userFacingError(cause); }
  finally { busy.value = false; }
}
async function toggleMicrophone() {
  if (recorder && microphoneRecording.value) { recorder.stop(); microphoneRecording.value = false; return; }
  try {
    if (session.value?.observationOwner !== "desktop") await action("interrupt");
    const selected = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    micStream = selected; const chunks: Blob[] = []; const localEpoch = epoch;
    recorder = new MediaRecorder(selected);
    const recording = recorder; let bytes = 0;
    recorder.ondataavailable = event => { if (event.data.size) { bytes += event.data.size; if (bytes <= 5 * 1024 * 1024) chunks.push(event.data); else if (recording.state === "recording") recording.stop(); } };
    recorder.onstop = () => {
      clearTimeout(micDeadline); microphoneRecording.value = false;
      selected.getTracks().forEach(track => track.stop()); micStream = null;
      void (async () => {
        if (!alive || epoch !== localEpoch) return;
        const status = await speechControlClient.status();
        if (status.state !== "online" || !status.defaults.asr) throw new Error("请先在语音服务中启用 ASR 模型");
        const result = await speechControlClient.transcribe(new Blob(chunks, { type: recording.mimeType || "audio/webm" }), "companion-user.webm", status.defaults.asr);
        if (!alive || epoch !== localEpoch) return;
        discussion.value = result.text; await ask();
      })().catch(cause => { if (alive) error.value = userFacingError(cause); });
    };
    recorder.start(1000); microphoneRecording.value = true;
    micDeadline = setTimeout(() => { if (recording.state === "recording") recording.stop(); }, getTimeoutMs("webgui.companion.recordingMax", 30000));
  } catch (cause) { micStream?.getTracks().forEach(track => track.stop()); error.value = userFacingError(cause); }
}
onMounted(async () => {
  try {
    events = managerEventSource("/api/events");
    events.addEventListener("companion_changed", event => {
      const update = JSON.parse((event as MessageEvent).data);
      if (update.roleId === props.roleId) accept({ ...snapshot.value, session: update.session,
        recording: recording.value?.activityId === update.session?.id ? recording.value : undefined });
    });
    events.addEventListener("companion_recording", event => {
      const update = JSON.parse((event as MessageEvent).data);
      if (update.roleId === props.roleId && update.recording?.activityId === session.value?.id) {
        snapshot.value = { ...snapshot.value, recording: update.recording };
      }
    });
    events.onopen = () => { void refresh().catch(cause => { if (alive) error.value = userFacingError(cause); }); };
    events.addEventListener("plugin_catalog_changed", () => { void refresh().catch(() => undefined); });
    await refresh();
    const response = await fetch(`/api/roles/${encodeURIComponent(props.roleId)}/companion/last`, { signal: AbortSignal.timeout(getTimeoutMs("webgui.companion.last", 12000)) });
    if (!alive) return;
    if (response.ok) lastSummary.value = (await response.json()).data;
    unloadHandler = () => { stream?.getTracks().forEach(track => track.stop()); micStream?.getTracks().forEach(track => track.stop()); };
    window.addEventListener("pagehide", unloadHandler);
  } catch (cause) { error.value = userFacingError(cause); }
});
onBeforeUnmount(() => {
  const s = session.value;
  alive = false; events?.close(); if (unloadHandler) window.removeEventListener("pagehide", unloadHandler);
  clearTimeout(micDeadline); micStream?.getTracks().forEach(track => track.stop()); if (recorder?.state === "recording") recorder.stop();
  releaseSource();
  releasePreview();
  if (s && s.status === "active" && s.observationOwner === "browser") void companionRequest(props.roleId, "command", { sessionId: s.id, revision: s.revision, action: "pause" }).catch(() => undefined);
});
</script>

<template>
  <v-card class="app-card glass-card section-card companion-panel app-card--flat">
    <div class="companion-head">
      <PersonaAvatar :role-id="roleId" :avatar-url="avatarUrl" :size="50" />
      <div class="companion-identity" data-no-i18n>
        <strong>{{ roleName || roleId }}</strong>
        <span v-if="device">{{ device }}</span>
      </div>
      <v-chip :color="companionState.color" variant="tonal">{{ companionState.label }}</v-chip>
    </div>
    <v-alert v-if="error || session?.error" type="error" variant="tonal" class="my-3">{{ error || session?.error }}</v-alert>
    <div class="companion-settings">
      <v-autocomplete v-model="mode" :items="snapshot.presets" item-title="label" item-value="id" label="陪伴方式"
        variant="outlined" density="comfortable" hide-details :disabled="busy" @update:model-value="changeMode" />
      <v-text-field v-model="title" label="活动名称（可选）" maxlength="200" hide-details :disabled="active" />
    </div>
    <div class="companion-preferences">
      <v-radio-group :model-value="deliveryMode" :disabled="busy" inline hide-details @update:model-value="changeDelivery">
        <v-radio value="system" label="系统自动投递" />
        <v-radio v-if="voiceLinkAvailable" value="voice" label="联动语音助手" />
      </v-radio-group>
      <p v-if="voiceLinked && !voiceLinkAvailable" class="section-note">语音助手暂不可用。采集仍在继续，可切换到系统自动投递。</p>
      <v-btn v-if="assistantStartFailed && voiceLinked && voiceLinkAvailable" variant="text" :disabled="busy" @click="changeDelivery('voice')">重试开启语音助手</v-btn>
      <div v-if="!active" class="companion-options">
        <v-checkbox v-if="deliveryMode === 'system'" v-model="voice" label="使用角色语音" hide-details />
        <v-checkbox v-model="saveSummary" label="结束时保存进度与本次讨论" hide-details />
      </div>
    </div>
    <p class="section-note companion-scope"><v-icon size="17" aria-hidden="true">mdi-monitor-eye</v-icon>{{ deliveryMode === 'voice'
      ? '观察会按陪伴方式交给当前语音助手。唤醒角色时会同时开启陪伴，开口后会带上近期画面。'
      : '采集跟随前台窗口，按陪伴方式把观察交给角色 Agent。' }}</p>
    <div class="companion-controls">
      <v-btn v-if="!active" color="primary" :loading="busy" :disabled="!snapshot.presets.length" @click="shareWindow">开启陪伴模式</v-btn>
      <v-btn :disabled="busy" variant="tonal" prepend-icon="mdi-video-outline" @click="fileInput?.click()">打开本地视频</v-btn>
      <v-btn v-if="source === 'player'" @click="subtitleInput?.click()">加载 VTT 字幕</v-btn>
      <v-btn v-if="active" :disabled="busy" @click="togglePause">{{ session?.status === 'paused' ? '继续' : '暂停' }}</v-btn>
      <v-btn v-if="active" :disabled="busy" @click="stop">结束</v-btn>
    </div>
    <details v-if="recording" class="companion-recording">
      <summary>{{ recordingLabel }} · 回看</summary>
      <p class="section-note">时间从开启陪伴起算。最近 60 秒可回看，结束后保留最后 60 秒录制至一分钟后。</p>
      <div class="recording-range">
        <v-text-field v-model="reviewStart" type="number" min="0" step="0.1" label="开始（秒）" hide-details />
        <v-text-field v-model="reviewEnd" type="number" min="0" step="0.1" label="结束（秒，可留空）" hide-details />
        <v-btn :loading="recordingBusy" :disabled="!recording.acknowledgedThroughSeconds" @click="lookupRecording">查看片段</v-btn>
      </div>
      <p v-if="recordingError" role="status">{{ recordingError }}</p>
      <p v-for="gap in recordingGaps" :key="`${gap.reason}-${gap.start_s}-${gap.end_s}`">{{ recordingTime(gap.start_s) }}–{{ recordingTime(gap.end_s) }} 秒 · {{ gap.reason ? "录制缺口" : "已过期" }}</p>
      <div class="recording-parts">
        <div v-for="{ offset, part } in recordingParts" :key="`${offset}-${part.sequence}`" class="recording-part">
          <span>{{ recordingTime(offset + part.start_s) }}–{{ recordingTime(offset + part.end_s) }} 秒{{ part.state === "gap" ? " · 录制缺口" : "" }}</span>
          <v-btn v-if="part.media?.includes('storyboard')" size="small" variant="text" :disabled="recordingBusy" @click="loadRecordingPart(offset, part, 'storyboard')">画面</v-btn>
          <v-btn v-if="part.media?.includes('video')" size="small" variant="text" :disabled="recordingBusy" @click="loadRecordingPart(offset, part, 'video')">视频</v-btn>
          <v-btn v-if="part.media?.includes('audio')" size="small" variant="text" :disabled="recordingBusy" @click="loadRecordingPart(offset, part, 'audio')">原音</v-btn>
        </div>
      </div>
      <template v-if="preview">
        <img v-if="preview.kind === 'storyboard'" :src="preview.url" alt="陪伴录制画面" class="companion-video" />
        <audio v-else-if="preview.kind === 'audio'" :src="preview.url" controls />
        <template v-else>
          <video :src="preview.url" controls playsinline class="companion-video" />
          <v-btn :href="preview.url" download="companion.mkv" variant="text">下载视频</v-btn>
        </template>
      </template>
    </details>
    <input ref="fileInput" type="file" accept="video/*" hidden @change="chooseFile" />
    <input ref="subtitleInput" type="file" accept=".vtt" hidden @change="chooseSubtitles" />
    <video ref="video" class="companion-video" :class="{ 'companion-video-empty': !source }" :src="videoUrl || undefined"
      :controls="source === 'player'" playsinline @play="playerEvent('resume')" @pause="playerEvent('pause')" @seeked="playerEvent('seek')" @loadeddata="capture(true)" @ended="stop">
      <track v-if="subtitleUrl" :src="subtitleUrl" kind="subtitles" label="字幕" default />
    </video>
    <p v-if="active && session?.review" class="section-note">{{ reviewLabel }}</p>
    <v-alert v-if="session?.review?.error" type="warning" variant="tonal">{{ session.review.error }}</v-alert>
    <div v-if="active && !voiceLinked" class="companion-discussion">
      <v-text-field v-model="discussion" :label="working ? '需要帮忙时告诉我' : '和我聊刚才的内容'" :disabled="busy" @keyup.enter="ask" hide-details />
      <v-btn :disabled="busy || (!source && session?.observationOwner !== 'desktop')" :color="microphoneRecording ? 'error' : undefined" @click="toggleMicrophone">{{ microphoneRecording ? '说完了' : '说话' }}</v-btn>
      <v-btn color="secondary" :disabled="busy || !discussion.trim() || (!source && session?.observationOwner !== 'desktop')" @click="ask">聊聊</v-btn>
    </div>
    <div v-if="session?.notes.length" class="companion-notes" aria-live="polite">
      <p v-for="(note, index) in session.notes.slice(-8)" :key="`${session.id}-${note.at}-${index}`"><b>{{ note.speaker === 'user' ? '你' : '回应' }}</b> {{ note.text }}</p>
    </div>
    <p v-if="!active && previousActivity" class="section-note companion-previous">上次：<span data-no-i18n>{{ previousActivity.label }}</span><span v-if="previousActivity.seconds !== null"> · {{ previousActivity.seconds }} 秒</span>。开启陪伴模式后继续。</p>
  </v-card>
</template>

<style scoped>
.companion-panel { container:companion / inline-size; }
.companion-head { display:flex; align-items:center; gap:12px; }
.companion-identity { flex:1; display:grid; min-width:0; overflow-wrap:anywhere; }
.companion-identity strong { font-size:18px; color:var(--rr-heading); }
.companion-identity span { font-size:13px; color:var(--rr-muted); }
.companion-preferences { display:flex; flex-wrap:wrap; gap:8px 24px; align-items:start; margin-block:14px; }
.companion-preferences > * { flex:1 1 310px; min-width:0; }
.companion-scope {
  display:flex; align-items:baseline; gap:10px; padding:12px 14px; background:var(--rr-subtle);
  border-radius:var(--rr-radius-m); color:var(--rr-muted); font-size:13px; line-height:1.65;
}
.companion-scope .v-icon { color:var(--rr-accent-text); }
.companion-settings { display: grid; grid-template-columns: minmax(180px, 1fr) minmax(240px, 2fr); gap: 16px; margin-top: 20px; }
.companion-previous { overflow-wrap:anywhere; }
.companion-options { display:grid; gap:2px; }
.companion-controls { display:flex; flex-wrap:wrap; gap:10px; align-items:center; }
.companion-controls { margin: 16px 0; }
.companion-video { display: block; width: 100%; max-height: 55vh; background: #111; border-radius: 12px; }
.companion-video-empty { display: none; }
.companion-discussion { display: flex; align-items: center; gap: 12px; margin-top: 16px; }
.companion-notes { max-height: 260px; overflow: auto; margin-top: 16px; }
.companion-notes p { margin: 10px 0; white-space: pre-wrap; }
.companion-recording { margin:16px 0; border-top:1px solid var(--rr-border); }
.companion-recording summary { cursor:pointer; padding-block:13px; color:var(--rr-heading); font-weight:600; }
.companion-recording summary:hover, .companion-recording[open] summary { color:var(--rr-accent-text); }
.recording-range { display: grid; grid-template-columns: 1fr 1fr auto; align-items: center; gap: 10px; }
.recording-parts { margin: 8px 0; max-height: 240px; overflow: auto; }
.recording-part { display: flex; flex-wrap: wrap; align-items: center; column-gap: 8px; }
@container companion (max-width:700px) {
  .companion-settings { grid-template-columns:minmax(0,1fr); gap:16px; }
  .recording-range { grid-template-columns:minmax(0,1fr); gap:0; }
  .companion-discussion { flex-wrap:wrap; }
}
</style>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import type { DesktopVideoLink } from "./desktopVideoLink";
import { rememberDesktopFrame } from "./deviceCardPreview";
import { DesktopVideoReceiver } from "./desktopVideoReceiver";
import { DesktopMp4Receiver } from "./desktopMp4Receiver";
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import { ComputerControlRequestError, type ComputerControlClient } from "./computerControlClient";
import type { ComputerControlEvents } from "./computerControlEvents";
import { computerRecordingQuality, type ComputerTarget } from "./computerControlPresentation";

const { t } = useI18n();
const props = defineProps<{ previewKey?: string; target: ComputerTarget; client: ComputerControlClient; events?: ComputerControlEvents; quality?: { maxWidth: number } }>();
const emit = defineEmits<{ close: [completion: Promise<boolean>]; reconnect: [] }>();
const target = { ...props.target };
const previewKey = props.previewKey;
const webSessionId = browserUuid();
const beginId = browserUuid();
const stop = new AbortController();
const viewport = ref<HTMLElement>();
const desktop = ref<HTMLImageElement>();
const video = ref<HTMLVideoElement>();
const videoBox = ref<{ width: string; height: string }>();
const videoPlaying = ref(false);
const videoResolution = ref("");
const videoLink = shallowRef<DesktopVideoLink>({ route: "未知" });
let lastLinkSampleAt = -Infinity;
let linkSample: Promise<void> | undefined;
const frameRates = [5, 10, 15, 24, 30, 60];
const streamKey = "rabi.remoteDesktop.streamFps." + JSON.stringify([target.ownerDeviceId || "", target.instanceId]);
function savedTargetFps() {
  try { const value = Number(localStorage.getItem(streamKey)); return frameRates.includes(value) ? value : 60; }
  catch { return 60; }
}
const targetFps = ref(savedTargetFps());
function setTargetFps(value: number) {
  if (!frameRates.includes(value) || targetFps.value === value) return;
  targetFps.value = value;
  try { localStorage.setItem(streamKey, String(value)); } catch { /* The active dialog keeps the preference. */ }
  if (receiver || mp4Receiver) restartVideo();
}
function updateVideoLink(candidate: DesktopVideoReceiver | DesktopMp4Receiver, at: number) {
  if (candidate !== (receiver ?? mp4Receiver) || linkSample || at - lastLinkSampleAt < 1000) return;
  lastLinkSampleAt = at;
  const sample = candidate.readLink(target.address).then(link => {
    if (linkSample === sample) videoLink.value = link;
  }, () => { /* Keep the previous metrics if this read fails. */ }).finally(() => {
    if (linkSample === sample) linkSample = undefined;
  });
  linkSample = sample;
}
let receiver: DesktopVideoReceiver | undefined;
let mp4Receiver: DesktopMp4Receiver | undefined;
let preferPeerVideo = false;
let retryVideoAt = 0;
let videoRetryDelay = 750;
let answerAt = 0;
let videoLayout: unknown;
let videoMetadataSupported = false;
let videoMetadataDisabled = false;
let conditionalCaptureDisabled = false;
const phase = ref<"connecting" | "connected" | "reconnecting" | "ended" | "interrupted">("connecting");
const awaitingVisibleFrame = ref(false);
const issue = ref("");
const inputIssue = ref("");
const paused = ref(false);
const focused = ref(false);
const pasteOpen = ref(false);
const pasteText = ref("");
const qualityOpen = ref(false);
const closing = ref(false);
const session = ref("");
const liveInput = ref(false);
let enableInputChannel = false;
const displays = ref<{ title: string; value: string }[]>([]);
const displayId = ref("");
type Source = Record<string, unknown>;
type Frame = { url: string; mimeType: "image/jpeg" | "image/png"; source: Source; width: number; height: number; metadataOnly?: boolean; hash?: string };
type VideoInput = { receiver: DesktopVideoReceiver; epoch: number; source: Source; confirmed: boolean };
let videoInput: VideoInput | undefined;
let videoFrameDeadline: ReturnType<typeof setTimeout> | undefined;
type Point = { x: number; y: number };
type Command = Record<string, unknown>;
const frame = shallowRef<Frame>();
const visibleFrame = shallowRef<Frame>();
const resolution = computed(() => {
  if (videoPlaying.value) return videoResolution.value || "—";
  const image = visibleFrame.value;
  return image ? image.width + " × " + image.height : "—";
});
const frameStats = ref<{ fps?: number; latencyMs: number; bitrateKbps?: number }>();
const captureTransport = shallowRef<string[]>([]);
const captureTransportLabel = computed(() => captureTransport.value.map(label => t(label)).join(" + ") || t("未知"));
const frameTimes: { at: number; latencyMs: number; bytes: number }[] = [];
const bitrate = computed(() => {
  const kbps = videoPlaying.value ? videoLink.value.bitrateKbps : frameStats.value?.bitrateKbps;
  if (kbps === undefined) return "—";
  return kbps >= 1000 ? (kbps / 1000).toFixed(2) + " Mbps" : kbps.toFixed(1) + " Kbps";
});
const actualFps = computed(() => videoPlaying.value ? videoLink.value.presentedFps : frameStats.value?.fps);
const frameTime = computed(() => videoLink.value.processingMs ?? videoLink.value.decodeMs);
let lastStatsAt = 0;
const inputAvailable = computed(() => phase.value === "connected" && !paused.value && !closing.value);
const awaitingPointerLayout = ref(false);
const interactive = computed(() => inputAvailable.value && !awaitingVisibleFrame.value
  && !!visibleFrame.value && (!visibleFrame.value.metadataOnly || videoPlaying.value));
const keyboardInteractive = computed(() => interactive.value
  || (liveInput.value && inputAvailable.value && awaitingPointerLayout.value));
const fullscreen = ref(false);
const recordingExit = ref(false);
const keyboardCapture = ref<"idle" | "requesting" | "active" | "unavailable">("idle");
type KeyboardLock = { lock(): Promise<void>; unlock(): void };
let keyboardLock: { keyboard: KeyboardLock } | undefined;

type ExitShortcut = Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;
const defaultExitShortcut: ExitShortcut = { code: "Enter", ctrlKey: true, altKey: true, shiftKey: false, metaKey: false };
const exitShortcutStorageKey = "rabi.remoteDesktop.exitShortcut";
function usableShortcutCode(code: unknown): code is string {
  return typeof code === "string" && /^[A-Za-z][A-Za-z0-9]+$/.test(code)
    && !/^(?:Unidentified|(?:Control|Alt|Shift|Meta)(?:Left|Right))$/.test(code);
}
function savedExitShortcut(): ExitShortcut {
  try {
    const saved = JSON.parse(localStorage.getItem(exitShortcutStorageKey) ?? "null");
    if (usableShortcutCode(saved?.code) && typeof saved.ctrlKey === "boolean" && typeof saved.altKey === "boolean"
      && typeof saved.shiftKey === "boolean" && typeof saved.metaKey === "boolean") return saved;
  } catch { /* The default works without browser storage. */ }
  return defaultExitShortcut;
}
const exitShortcut = ref(savedExitShortcut());
const exitShortcutLabel = computed(() => {
  const { ctrlKey, altKey, shiftKey, metaKey, code } = exitShortcut.value;
  return [ctrlKey && "Ctrl", altKey && "Alt", shiftKey && "Shift", metaKey && "Meta",
    code.replace(/^(?:Key|Digit)(?=[A-Z0-9]$)/, "")].filter(Boolean).join("+");
});
function setExitShortcut(shortcut: ExitShortcut) {
  exitShortcut.value = shortcut;
  recordingExit.value = false;
  try { localStorage.setItem(exitShortcutStorageKey, JSON.stringify(shortcut)); } catch { /* Keep it for this connection. */ }
}
function recordExitShortcut(event: KeyboardEvent) {
  if (!recordingExit.value) return;
  event.preventDefault();
  const { code, ctrlKey, altKey, shiftKey, metaKey } = event;
  if (!event.repeat && !event.isComposing && !event.getModifierState("AltGraph") && usableShortcutCode(code)) {
    setExitShortcut({ code, ctrlKey, altKey, shiftKey, metaKey });
  }
}
function exitKeyDown(event: KeyboardEvent) {
  if (closing.value || recordingExit.value || event.isComposing || event.getModifierState("AltGraph")) return;
  const { code, ctrlKey, altKey, shiftKey, metaKey } = exitShortcut.value;
  if (event.code !== code || event.ctrlKey !== ctrlKey || event.altKey !== altKey
    || event.shiftKey !== shiftKey || event.metaKey !== metaKey) return;
  if (!focused.value && !ctrlKey && !altKey && !metaKey && !/^F\d+$/.test(code)) return;
  event.preventDefault();
  event.stopPropagation();
  if (!event.repeat) void close();
}
const statusLabel = computed(() => t({
  connecting: "正在连接远程桌面",
  connected: "已连接",
  reconnecting: "画面连接中断，正在恢复",
  ended: "远程控制已结束",
  interrupted: "远程连接中断"
}[phase.value]));
const call = (body: Command, signal?: AbortSignal, keepalive = false) =>
  props.client.remoteDesktop(target, webSessionId, body, signal, keepalive);

let timer: ReturnType<typeof setTimeout> | undefined;
let frameRead: AbortController | undefined;
let captureReady = false;
let release: Promise<boolean> | undefined;
let pendingBegin: Promise<Command> | undefined;
let pendingSessionRelease: { id: string; result: Promise<boolean> } | undefined;
let statusRead: AbortController | undefined;
let statusReadQueued = false;
let unsubscribeStatus: (() => void) | undefined;
const moveIntervalMs = 16;
let lastMoveAt = -Infinity;
let failedFrames = 0;
let outageStartedAt: number | undefined;
let sending = false;
const inputs: { source?: Source; actions: Command[]; move?: boolean; cleanup?: boolean; releaseAfterMove?: Command }[] = [];
let gesture: { pointer: number; button: string; frame: Frame; start: Point; clientX: number; clientY: number; press?: Command; lastPoint: Point } | undefined;
let holdTimer: ReturnType<typeof setTimeout> | undefined;
let pressTimer: ReturnType<typeof setTimeout> | undefined;
let hoverTimer: ReturnType<typeof setTimeout> | undefined;
let hover: { position: Point; frame: Frame } | undefined;
function cancelHover() {
  clearTimeout(hoverTimer);
  hoverTimer = undefined;
  hover = undefined;
}
const heldKeys = new Map<string, string>();

function markVisible() {
  if (frame.value && desktop.value?.getAttribute("src") === frame.value.url) {
    visibleFrame.value = frame.value;
    awaitingVisibleFrame.value = false;
    awaitingPointerLayout.value = false;
  }
}

function updateFrameStats(started: number, received: number, bytes: number) {
  if (received - (frameTimes.at(-1)?.at ?? received) > 2500) frameTimes.length = 0;
  while (frameTimes.length > 1 && received - frameTimes[0]!.at > 2500) frameTimes.shift();
  frameTimes.push({ at: received, latencyMs: received - started, bytes });
  if (frameStats.value && received - lastStatsAt < 750) return;
  const span = received - frameTimes[0]!.at;
  const window = frameTimes.slice(1);
  frameStats.value = {
    ...(span > 0 ? { fps: 1000 * window.filter(value => value.bytes > 0).length / span,
      bitrateKbps: window.reduce((sum, value) => sum + value.bytes * 8, 0) / span } : {}),
    latencyMs: Math.round(frameTimes.reduce((sum, value) => sum + value.latencyMs, 0) / frameTimes.length)
  };
  lastStatsAt = received;
}

function resetFrameStats() {
  frameTimes.length = 0;
  frameStats.value = undefined;
  captureTransport.value = [];
}

function closeVideo(retryDelay = 0, preserveKeyboard = false) {
  clearTimeout(videoFrameDeadline);
  videoFrameDeadline = undefined;
  const hadLiveCoordinates = videoInput?.confirmed === true;
  videoInput = undefined;
  if (hadLiveCoordinates) {
    awaitingVisibleFrame.value = true;
    awaitingPointerLayout.value = preserveKeyboard;
  } else if (!preserveKeyboard) awaitingPointerLayout.value = false;
  linkSample = undefined;
  lastLinkSampleAt = -Infinity;
  receiver?.close();
  receiver = undefined;
  mp4Receiver?.close();
  mp4Receiver = undefined;
  preferPeerVideo = false;
  answerAt = 0;
  videoPlaying.value = false;
  videoResolution.value = "";
  videoLink.value = { route: "未知" };
  videoLayout = undefined;
  videoMetadataSupported = false;
  retryVideoAt = performance.now() + retryDelay;
  if (hadLiveCoordinates || visibleFrame.value?.metadataOnly) discardInput(preserveKeyboard);
}

function restartVideo() {
  const wasEventDriven = videoInput?.confirmed === true;
  closeVideo(0, true);
  if (wasEventDriven) scheduleFrameRefresh(0);
}

function retryVideo() {
  const wasRtc = !!receiver;
  const wasEventDriven = videoInput?.confirmed === true;
  closeVideo(videoRetryDelay);
  preferPeerVideo = wasRtc;
  videoRetryDelay = Math.min(12_000, videoRetryDelay * 2);
  if (wasEventDriven) scheduleFrameRefresh(0);
}

watch([displayId, () => props.quality?.maxWidth], restartVideo, { flush: "sync" });
watch(desktop, (image, _previous, cleanup) => {
  if (!image) return;
  const observer = new ResizeObserver(([entry]) => {
    videoBox.value = { width: entry.contentRect.width + "px", height: entry.contentRect.height + "px" };
  });
  observer.observe(image);
  cleanup(() => observer.disconnect());
});

function tryVideo() {
  const player = video.value;
  // The first capture can return the WebRTC answer and the preview together.
  // Waiting for a preview first could prevent any direct attempt on a slow relay.
  if (receiver || !session.value || document.hidden || performance.now() < retryVideoAt ||
    !player?.requestVideoFrameCallback || typeof RTCPeerConnection === "undefined") return;
  try {
    const candidate = new DesktopVideoReceiver(player, size => {
      if (candidate !== receiver) return;
      videoRetryDelay = 750;
      videoPlaying.value = true;
      videoResolution.value = size;
    }, () => { if (candidate === receiver) retryVideo(); }, enableInputChannel, at => updateVideoLink(candidate, at));
    receiver = candidate;
    return candidate;
  } catch { closeVideo(60_000); }
}

function tryPeerVideo(display: string, maxWidth: number) {
  const player = video.value, controlSessionId = session.value, previous = frame.value;
  if (!player?.requestVideoFrameCallback || !controlSessionId || !previous ||
    typeof MediaSource === "undefined" || !MediaSource.isTypeSupported('video/mp4; codecs="avc1.42e01f"')) return false;
  const candidate = new DesktopMp4Receiver(player, size => {
    if (candidate !== mp4Receiver) return;
    videoRetryDelay = 750;
    videoPlaying.value = true;
    videoResolution.value = size;
    videoMetadataSupported = true;
  }, at => updateVideoLink(candidate, at));
  mp4Receiver = candidate;
  videoLayout = previous.source.layoutRevision;
  const streamId = browserUuid();
  void candidate.play(signal => props.client.remoteDesktopVideo(target, webSessionId, {
    streamId, controlSessionId, fps: targetFps.value, maxWidth, ...(display ? { displayId: display } : {})
  }, signal)).catch(() => { if (candidate === mp4Receiver) retryVideo(); });
  return true;
}

function errorCode(error: unknown) {
  return error instanceof ComputerControlRequestError && (error.payload as { errorCode?: unknown } | null)?.errorCode;
}

function connectionInterrupted(error: unknown) {
  const code = errorCode(error);
  return code === "LAN_AGENT_MANAGEMENT_NOT_SENT" || code === "LAN_AGENT_MANAGEMENT_TIMEOUT"
    || error instanceof Error && (error.name === "TimeoutError" || error.name === "TypeError");
}

function acceptVideoInput(candidate: DesktopVideoReceiver, image: Source, frame: Frame) {
  if (!props.events || !liveInput.value || candidate !== receiver ||
      !Number.isSafeInteger(image.desktopLayoutEpoch) || Number(image.desktopLayoutEpoch) < 0) return;
  const source = image.desktopVideoInputSource as Source | undefined;
  if (!source || typeof source.desktopCoordinateId !== "string" || !source.desktopCoordinateId ||
      source.kind !== "desktop" || source.coordinateSpace !== "capture" || source.coordinateVariant !== "image" ||
      typeof source.frameId !== "string" || !source.frameId || typeof source.imageItemId !== "string" || !source.imageItemId ||
      typeof source.layoutRevision !== "string" || !source.layoutRevision ||
      source.width !== frame.width || source.height !== frame.height ||
      !["instanceId", "frameId", "imageItemId", "scope", "displayId", "layoutRevision"].every(key => source[key] === frame.source[key])) return;
  videoInput = { receiver: candidate, epoch: Number(image.desktopLayoutEpoch), source, confirmed: false };
  void refreshControlStatus();
}

function observeVideoDeadline(input: VideoInput) {
  const frameMissingAfter = 6500;
  const check = () => {
    if (videoInput !== input || input.receiver !== receiver || stop.signal.aborted || document.hidden) return;
    const remaining = frameMissingAfter - (performance.now() - (input.receiver.lastFrameAt || answerAt));
    if (remaining <= 0) retryVideo();
    else videoFrameDeadline = setTimeout(check, remaining);
  };
  clearTimeout(videoFrameDeadline);
  check();
}

async function refreshControlStatus() {
  const id = session.value;
  if (!id || stop.signal.aborted || document.hidden) return;
  if (statusRead) {
    statusReadQueued = true;
    return;
  }
  const controller = new AbortController();
  statusRead = controller;
  const input = videoInput;
  const signal = AbortSignal.any([stop.signal, controller.signal, AbortSignal.timeout(7500)]);
  try {
    const state = await call({ action: "control.status", controlSessionId: id }, signal);
    if (signal.aborted || session.value !== id) return;
    if (state.state !== "active") {
      phase.value = "ended";
      void endSession();
    } else if (input && videoInput === input) {
      if (state.controlSessionId === id && state.desktopVideoInputEpoch === input.epoch) {
        if (!input.confirmed) {
          input.confirmed = true;
          clearTimeout(timer);
          timer = undefined;
          observeVideoDeadline(input);
        }
      } else if (input.confirmed) restartVideo();
      else videoInput = undefined;
    }
  } catch {
    if (!controller.signal.aborted && !stop.signal.aborted && input?.confirmed && videoInput === input) restartVideo();
  }
  finally {
    if (statusRead === controller) {
      statusRead = undefined;
      if (statusReadQueued) {
        statusReadQueued = false;
        void refreshControlStatus();
      }
    }
  }
}

function stopStatusRead() {
  unsubscribeStatus?.();
  unsubscribeStatus = undefined;
  statusRead?.abort();
  statusRead = undefined;
  statusReadQueued = false;
}

function scheduleFrameRefresh(delay: number) {
  if (stop.signal.aborted || document.hidden) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    timer = undefined;
    void refresh();
  }, delay);
}

async function refresh() {
  if (stop.signal.aborted || document.hidden || frameRead || videoInput?.confirmed) return;
  clearTimeout(timer);
  timer = undefined;
  const controller = new AbortController();
  frameRead = controller;
  const signal = AbortSignal.any([stop.signal, controller.signal]);
  let negotiatingReceiver: DesktopVideoReceiver | undefined;
  let metadataReceiver: DesktopVideoReceiver | DesktopMp4Receiver | undefined;
  let previousHash: string | undefined;
  try {
    const display = displayId.value;
    const quality = props.quality ?? computerRecordingQuality();
    if (receiver && answerAt && performance.now() - (receiver.lastFrameAt || answerAt) > 6500) retryVideo();
    if (mp4Receiver && performance.now() - mp4Receiver.lastFrameAt > 10000) retryVideo();
    if (!receiver && !mp4Receiver && !document.hidden && performance.now() >= retryVideoAt &&
      (preferPeerVideo || typeof RTCPeerConnection === "undefined")) tryPeerVideo(display, quality.maxWidth);
    const candidate = !mp4Receiver ? tryVideo() : undefined;
    let offer: string | undefined;
    if (candidate) {
      try { offer = await candidate.offer(); }
      catch { if (candidate === receiver) retryVideo(); }
    }
    if (signal.aborted) return;
    const negotiating = !!offer && candidate === receiver;
    if (negotiating) negotiatingReceiver = candidate;
    if (!negotiating && videoMetadataSupported && !videoMetadataDisabled) metadataReceiver = receiver ?? mp4Receiver;
    const captureStarted = performance.now();
    const capture = display ? { scope: "display", displayId: display } : { scope: "virtual" };
    if (!metadataReceiver && !negotiating && !conditionalCaptureDisabled) previousHash = frame.value?.hash;
    const { image, transportLabels } = await props.client.remoteDesktopFrame(target, webSessionId, { ...capture, maxWidth: quality.maxWidth,
      desktopImageFormat: "jpeg",
      ...(receiver || mp4Receiver ? { controlSessionId: session.value } : {}),
      ...(previousHash ? { desktopPreviousFrameHash: previousHash } : {}),
      ...(negotiating ? { desktopVideoOffer: { sdp: offer, fps: targetFps.value } } : {}),
      ...(metadataReceiver ? { desktopVideoMetadata: true } : {}) },
      AbortSignal.any([signal, AbortSignal.timeout(negotiating ? 15000 : 7500)]));
    const received = performance.now();
    if (signal.aborted) return;
    if (display !== displayId.value) {
      scheduleFrameRefresh(0);
      return;
    }
    const width = Number(image.width), height = Number(image.height);
    const mimeType = image.mimeType;
    if ((mimeType !== "image/jpeg" && mimeType !== "image/png") || typeof image.data !== "string" || !image.source
      || typeof image.source !== "object" || width < 1 || height < 1 || !Number.isFinite(width + height)) {
      throw new Error(t("未收到远端画面"));
    }
    const metadata = image.desktopVideoMetadata === true;
    const previousFrame = frame.value;
    if (metadata && (!metadataReceiver || metadataReceiver !== (receiver ?? mp4Receiver) || !previousFrame)) {
      scheduleFrameRefresh(0);
      return;
    }
    const hash = typeof image.desktopFrameHash === "string" && /^[0-9a-f]{64}$/.test(image.desktopFrameHash) ? image.desktopFrameHash : undefined;
    const unchanged = image.desktopFrameUnchanged === true;
    if (unchanged && (!hash || hash !== previousHash || hash !== previousFrame?.hash || mimeType !== previousFrame.mimeType
      || width !== previousFrame.width || height !== previousFrame.height)) {
      throw new Error(t("未收到远端画面"));
    }
    if (!metadata && !unchanged && !image.data) throw new Error(t("未收到远端画面"));
    const reusedFrame = metadata || unchanged ? previousFrame : undefined;
    const nextFrame = { url: reusedFrame?.url ?? `data:${mimeType};base64,${image.data}`,
      mimeType: reusedFrame?.mimeType ?? mimeType, source: image.source as Source, width, height, metadataOnly: metadata, hash };
    if (negotiating && candidate && candidate === receiver) {
      try {
        videoLayout = nextFrame.source.layoutRevision;
        videoMetadataSupported = image.desktopVideoMetadataSupported === true;
        answerAt = performance.now();
        await candidate.answer(image.desktopVideoAnswer);
        acceptVideoInput(candidate, image, nextFrame);
      } catch { if (candidate === receiver) retryVideo(); }
      if (signal.aborted) return;
      if (display !== displayId.value) { scheduleFrameRefresh(0); return; }
    } else if ((receiver || mp4Receiver) && (videoLayout !== nextFrame.source.layoutRevision ||
      nextFrame.width !== frame.value?.width || nextFrame.height !== frame.value?.height)) {
      discardInput(true);
      closeVideo(0, true);
    }
    // An unchanged image does not emit another load event, but still has a fresh native source.
    if (visibleFrame.value?.url === nextFrame.url) {
      visibleFrame.value = nextFrame;
      awaitingVisibleFrame.value = false;
      awaitingPointerLayout.value = false;
    }
    frame.value = nextFrame;
    captureTransport.value = transportLabels;
    if (!metadata) updateFrameStats(captureStarted, received, image.data.length);
    failedFrames = 0;
    outageStartedAt = undefined;
    issue.value = "";
    phase.value = "connected";
    const interval = metadataReceiver || videoPlaying.value ? 800 : 1000 / targetFps.value;
    if (!videoInput?.confirmed) scheduleFrameRefresh(Math.max(0, interval - (received - captureStarted)));
  } catch (error) {
    if (signal.aborted) return;
    if (negotiatingReceiver && negotiatingReceiver === receiver && error instanceof ComputerControlRequestError && error.status === 400) {
      retryVideo();
      scheduleFrameRefresh(0);
      return;
    }
    if (previousHash && error instanceof ComputerControlRequestError && error.status === 400) {
      conditionalCaptureDisabled = true;
      scheduleFrameRefresh(0);
      return;
    }
    if (metadataReceiver) {
      if (error instanceof ComputerControlRequestError && error.status === 400) videoMetadataDisabled = true;
      scheduleFrameRefresh(videoMetadataDisabled ? 0 : 400);
      return;
    }
    if (receiver || mp4Receiver) retryVideo();
    resetFrameStats();
    const interrupted = connectionInterrupted(error);
    const now = performance.now();
    outageStartedAt ??= now;
    failedFrames++;
    phase.value = (interrupted ? now - outageStartedAt >= 30_000 : failedFrames >= 4) ? "interrupted" : "reconnecting";
    issue.value = interrupted ? t(phase.value === "interrupted" ? "设备暂不可用，请重新连接" : "设备连接暂不可用，正在恢复")
      : error instanceof Error ? error.message : String(error);
    discardInput();
    if (phase.value === "interrupted") void endSession();
    else scheduleFrameRefresh(Math.min(2000, 400 * failedFrames));
  } finally {
    if (frameRead === controller) frameRead = undefined;
  }
}

async function connect() {
  // Keep the original begin alive so leaving while connecting can close the returned session.
  // A cold peer can use the Manager's full 30-second request budget to select its route.
  const beginTimeout = target.ownerDeviceId ? 32_000 : 18_000;
  pendingBegin = call({ action: "control.begin", requestId: beginId, captureAfter: false }, AbortSignal.timeout(beginTimeout));
  try {
    const result = await pendingBegin;
    if (result.state !== "active" || typeof result.controlSessionId !== "string") {
      throw new Error(t("远端未进入控制状态"));
    }
    if (result.webLiveInput === true) {
      session.value = result.controlSessionId;
      liveInput.value = true;
      enableInputChannel = result.webInputChannel === true;
    } else {
      // An older executor has one foreground owner. Keep the picture open and take that owner only per batch.
      if (!await releaseControl(result.controlSessionId)) throw new Error(t("远端退出状态待确认"));
      pendingBegin = undefined;
    }
  } catch (error) {
    if (stop.signal.aborted) return;
    if (errorCode(error) === "COMPUTER_CONTROL_BUSY") pendingBegin = undefined;
    else {
      issue.value = connectionInterrupted(error) ? t("设备暂不可用，请重新连接") : error instanceof Error ? error.message : String(error);
      phase.value = "interrupted";
      void endSession();
      return;
    }
  }
  if (!stop.signal.aborted) {
    captureReady = true;
    visibilityChanged();
    void readDisplays();
  }
}

async function readDisplays() {
  // A cold peer answers the first read far later than a local executor; give the owning
  // Manager room for the peer hop and retry, so the switcher is not silently lost.
  const budget = target.ownerDeviceId ? 12_000 : 4_500;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 1_500));
    if (stop.signal.aborted) return;
    const result = await call({ action: "displays.list" }, AbortSignal.any([stop.signal, AbortSignal.timeout(budget)])).catch(() => undefined);
    if (stop.signal.aborted) return;
    if (!Array.isArray(result?.displays) || result.displays.length < 2) continue;
    displays.value = result.displays.flatMap((display, index) => typeof display?.displayId === "string"
      ? [{ title: `${t("显示器")} ${index + 1}`, value: display.displayId }] : []);
    const primary = result.displays.find(display => display?.primary === true);
    displayId.value = primary?.displayId || displays.value[0]?.value || "";
    return;
  }
}

function selectDisplay(value: string) {
  if (!value || value === displayId.value) return;
  discardInput();
  resetFrameStats();
  visibleFrame.value = undefined;
  frame.value = undefined;
  displayId.value = value;
}

function discardInput(pointerOnly = false) {
  if (!pointerOnly) awaitingPointerLayout.value = false;
  cancelHover();
  const button = pressTimer === undefined ? gesture?.button : undefined;
  clearTimeout(pressTimer);
  pressTimer = undefined;
  gesture = undefined;
  clearTimeout(holdTimer);
  holdTimer = undefined;
  const cleanup = inputs.flatMap(item => item.cleanup || (pointerOnly && isKeyboardBatch(item.actions))
    ? [item] : item.releaseAfterMove ? [{ actions: [item.releaseAfterMove], cleanup: true }] : []);
  const keys = pointerOnly ? [] : Array.from(heldKeys.values()).reverse();
  if (!pointerOnly) heldKeys.clear();
  inputs.length = 0;
  if (!stop.signal.aborted && liveInput.value) {
    inputs.push(...cleanup);
    if (button) inputs.push({ actions: [{ type: "release", button }], cleanup: true });
    if (keys.length) inputs.push({ actions: [{ type: "keyUp", keys }], cleanup: true });
    void send();
  }
}

function discardInputOnBlur() { discardInput(); }

function releaseControl(id: string) {
  if (pendingSessionRelease?.id === id) return pendingSessionRelease.result;
  const result = (async () => {
    const end = () => call({ action: "control.end", controlSessionId: id }, AbortSignal.timeout(7000), true).catch(() => undefined);
    const status = () => call({ action: "control.status", controlSessionId: id }, AbortSignal.timeout(3500), true).catch(() => undefined);
    const ended = (reply: Command | undefined) => reply?.state === "ended" || reply?.state === "absent";
    if (ended(await end())) return true;
    const previous = await status();
    if (ended(previous)) return true;
    if (previous?.state === "active" && ended(await end())) return true;
    return ended(await status());
  })();
  pendingSessionRelease = { id, result };
  void result.then(confirmed => {
    if (!confirmed && pendingSessionRelease?.result === result) pendingSessionRelease = undefined;
  });
  return result;
}

function endSession() {
  if (release) return release;
  // Copy the displayed pixels before aborting the stream. Encoding never delays release.
  if (!stop.signal.aborted && previewKey && previewKey === props.previewKey) {
    rememberDesktopFrame(previewKey, videoPlaying.value ? video.value : undefined, desktop.value);
  }
  releaseKeyboardLock();
  if (viewport.value && document.fullscreenElement === viewport.value) void document.exitFullscreen().catch(() => {});
  stop.abort();
  stopStatusRead();
  closeVideo();
  clearTimeout(timer);
  discardInput();
  resetFrameStats();
  pasteOpen.value = false;
  qualityOpen.value = false;
  recordingExit.value = false;
  pasteText.value = "";
  release = (async () => {
    let id = session.value;
    if (!id && pendingBegin) {
      try { id = String((await pendingBegin).controlSessionId || ""); }
      catch {
        // A lost begin response may still have opened the original intent.
        const status = await call({ action: "control.status" }, AbortSignal.timeout(3500), true).catch(() => undefined);
        if (!status) return false;
        if (status?.requestId === beginId) id = String(status.controlSessionId || "");
      }
    }
    return id ? releaseControl(id) : true;
  })().then(confirmed => {
    if (!confirmed) release = undefined;
    return confirmed;
  });
  return release;
}

async function close(reconnect = false) {
  if (closing.value) return;
  closing.value = true;
  const completion = endSession();
  if (!reconnect) {
    emit("close", completion);
    return;
  }
  if (await completion) emit("reconnect");
  else {
    issue.value = t("远端退出状态待确认");
    closing.value = false;
  }
}

function point(event: Pick<MouseEvent, "clientX" | "clientY">, current: Frame): Point {
  const bounds = desktop.value!.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(current.width - 1, Math.floor((event.clientX - bounds.left) * current.width / bounds.width))),
    y: Math.max(0, Math.min(current.height - 1, Math.floor((event.clientY - bounds.top) * current.height / bounds.height)))
  };
}

function isKeyboardBatch(actions: Command[]) {
  return actions.every(({ type }) => type === "key" || type === "keyDown" || type === "keyUp" || type === "text" || type === "wait");
}

function queue(actions: Command[], current = visibleFrame.value, move = false) {
  const keyboard = liveInput.value && isKeyboardBatch(actions);
  if (keyboard ? !keyboardInteractive.value : !interactive.value || !current) return;
  flushPress();
  const source = keyboard ? undefined : videoInput?.confirmed && videoPlaying.value ? videoInput.source : current?.source;
  const next = { actions, source, move };
  if (move && inputs.at(-1)?.move) inputs[inputs.length - 1] = next;
  else inputs.push(next);
  void send();
}

function flushPress() {
  if (pressTimer === undefined) return;
  clearTimeout(pressTimer);
  pressTimer = undefined;
  if (gesture?.press) queue([gesture.press], gesture.frame);
}

function liveBatchLimit() {
  const settings = props.target.computerSettings?.input as { maxActions?: number } | undefined;
  return Math.min(12, settings?.maxActions ?? 1);
}

async function send() {
  if (sending) return;
  sending = true;
  let releaseOnFailure: Command | undefined;
  let layoutRetainedKeyboard = false;
  try {
    while (!stop.signal.aborted && inputs.length && (interactive.value || inputs[0].cleanup
      || (keyboardInteractive.value && isKeyboardBatch(inputs[0].actions)))) {
      const { source, actions, releaseAfterMove } = inputs.shift()!;
      releaseOnFailure = releaseAfterMove;
      // Consecutive clicks on the same captured frame can share one native batch.
      // Never cross a key, drag, cleanup, or a change of coordinate source.
      if (liveInput.value && actions.length === 1 && actions[0]?.type === "click") {
        const limit = liveBatchLimit();
        while (actions.length + 2 <= limit && inputs[0]?.source === source && inputs[0]?.actions[0]?.type === "click") {
          // Let Windows deliver the previous button-up before starting another click.
          actions.push({ type: "wait", durationMs: 16 }, ...inputs.shift()!.actions);
        }
      }
      const requestId = browserUuid();
      const command = liveInput.value
        ? { action: "input.execute", controlSessionId: session.value, webLiveInput: true }
        : { action: "input.perform" };
      const input = { ...command, requestId, source, actions, inputMode: "shared" };
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(8500)]);
      const direct = liveInput.value ? receiver?.sendInput?.(input, signal) : undefined;
      const result = direct ? await direct.catch(error => {
        // Delivery is unknown. Release the original session before taking another input path.
        if (!stop.signal.aborted) {
          phase.value = "interrupted";
          inputIssue.value = t("本次键鼠操作未确认");
          void endSession();
        }
        throw error;
      }) : await call(input, signal);
      if (result.state !== "injected" && result.state !== "completed") {
        layoutRetainedKeyboard = result.errorCode === "COMPUTER_DESKTOP_LAYOUT_CHANGED" && result.releaseState === "held";
        throw new Error(String(result.reason || result.state));
      }
      releaseOnFailure = undefined;
      inputIssue.value = "";
    }
  } catch (error) {
    if (releaseOnFailure && !layoutRetainedKeyboard) inputs.unshift({ actions: [releaseOnFailure], cleanup: true });
    discardInput(layoutRetainedKeyboard);
    if (!stop.signal.aborted) inputIssue.value = errorCode(error) === "COMPUTER_CONTROL_BUSY" ? t("设备正处理另一条键鼠操作，请稍后再试")
      : connectionInterrupted(error) ? t("本次键鼠操作未确认") : error instanceof Error ? error.message : String(error);
  } finally {
    sending = false;
    updateHoldTimer();
    if (!stop.signal.aborted && inputs[0]
      && (inputs[0].cleanup || (keyboardInteractive.value && isKeyboardBatch(inputs[0].actions)))) void send();
  }
}

function pointerDown(event: PointerEvent) {
  const mouseButton = ["left", "middle", "right"][event.button];
  if (!interactive.value || !visibleFrame.value || gesture || !mouseButton) return;
  cancelHover();
  event.preventDefault();
  desktop.value?.focus({ preventScroll: true });
  desktop.value?.setPointerCapture(event.pointerId);
  const start = point(event, visibleFrame.value);
  gesture = { pointer: event.pointerId, button: mouseButton, frame: visibleFrame.value, start, lastPoint: start, clientX: event.clientX, clientY: event.clientY };
  if (liveInput.value) {
    // A press carries its own position and supersedes an unsent hover.
    if (inputs.at(-1)?.actions[0]?.type === "move" && inputs.at(-1)?.move) inputs.pop();
    gesture.press = { type: "press", ...start, button: mouseButton };
    // A short click uses the same atomic click command as an Agent. Movement, a
    // keyboard event or a sustained hold sends the down edge immediately.
    pressTimer = setTimeout(flushPress, 32);
    updateHoldTimer();
  }
}

function updateHoldTimer() {
  clearTimeout(holdTimer);
  holdTimer = undefined;
  const holdingPointer = Boolean(gesture && interactive.value);
  const holdingKeys = Boolean(heldKeys.size && keyboardInteractive.value);
  if (!liveInput.value || sending || (!holdingPointer && !holdingKeys)) return;
  holdTimer = setTimeout(() => {
    holdTimer = undefined;
    // Real input already renews the hold. A keepalive must never replace a queued move.
    if (!sending && !inputs.length) queue([{ type: "wait", durationMs: 0 }]);
  }, 600);
}

function cursorUpdateDue() {
  const now = performance.now();
  if (now - lastMoveAt < moveIntervalMs) return false;
  lastMoveAt = now;
  return true;
}

function movePointer(clientX: number, clientY: number, force = false) {
  const current = visibleFrame.value;
  if (!current || !gesture || !liveInput.value) return;
  if (current.source.layoutRevision !== gesture.frame.source.layoutRevision) {
    discardInput(true);
    return;
  }
  gesture.clientX = clientX;
  gesture.clientY = clientY;
  const end = point({ clientX, clientY }, current);
  if (end.x === gesture.lastPoint.x && end.y === gesture.lastPoint.y) return;
  if (force || cursorUpdateDue()) {
    gesture.lastPoint = end;
    const move = { type: "move", ...end };
    if (pressTimer !== undefined && gesture.press && gesture.frame.source === current.source && liveBatchLimit() >= 2) {
      clearTimeout(pressTimer);
      pressTimer = undefined;
      queue([gesture.press, move], current);
    } else {
      queue([move], current, true);
    }
  }
}

function pointerMove(event: PointerEvent) {
  if (gesture?.pointer === event.pointerId) movePointer(event.clientX, event.clientY);
  else if (!gesture && liveInput.value && interactive.value && focused.value && visibleFrame.value) {
    hover = { position: point(event, visibleFrame.value), frame: visibleFrame.value };
    const remaining = moveIntervalMs - (performance.now() - lastMoveAt);
    if (remaining <= 0) flushHover();
    else if (hoverTimer === undefined) hoverTimer = setTimeout(flushHover, remaining);
  }
}

function flushHover() {
  const pending = hover;
  cancelHover();
  if (!pending || pending.frame.source.layoutRevision !== visibleFrame.value?.source.layoutRevision) return;
  lastMoveAt = performance.now();
  queue([{ type: "move", ...pending.position }], pending.frame, true);
}

function pointerUp(event: PointerEvent) {
  const previous = gesture, current = visibleFrame.value;
  if (!previous || previous.pointer !== event.pointerId) return;
  if (liveInput.value) {
    if (pressTimer !== undefined && current && current.source.layoutRevision === previous.frame.source.layoutRevision) {
      const end = point(event, current);
      if (end.x === previous.start.x && end.y === previous.start.y) {
        clearTimeout(pressTimer);
        pressTimer = undefined;
        gesture = undefined;
        updateHoldTimer();
        queue([{ type: "click", ...end, button: previous.button }], current);
        return;
      }
    }
    movePointer(event.clientX, event.clientY, true);
    if (gesture) {
      flushPress();
      gesture = undefined;
      updateHoldTimer();
      const tail = inputs.at(-1);
      if (previous.press && tail?.actions[0] === previous.press) {
        if (tail.actions.length === 1) {
          // Both edges are still local. The native click applies them in order.
          tail.actions = [{ ...previous.press, type: "click" }];
        } else {
          queueRelease(previous.button, tail);
        }
      } else {
        queueRelease(previous.button, tail);
      }
      void send();
    }
    return;
  }
  gesture = undefined;
  if (!current || current.source.layoutRevision !== previous.frame.source.layoutRevision
    || current.width !== previous.frame.width || current.height !== previous.frame.height) return;
  const { start, button, clientX, clientY } = previous;
  const end = point(event, current);
  queue([Math.hypot(event.clientX - clientX, event.clientY - clientY) > 5
    ? { type: "drag", ...start, toX: end.x, toY: end.y, button, durationMs: 140 }
    : { type: "click", ...end, button }], current);
}

function queueRelease(button: string, tail: (typeof inputs)[number] | undefined) {
  const release = { type: "release", button };
  if (tail?.actions.at(-1)?.type === "move" && tail.actions.length < liveBatchLimit()) {
    // Keep the final position and button-up in native order, sharing one acknowledgement.
    tail.actions.push(release);
    tail.move = false;
    tail.releaseAfterMove = release;
  } else {
    inputs.push({ actions: [release], cleanup: true });
  }
}

function scroll(event: WheelEvent) {
  if (!interactive.value || !visibleFrame.value) return;
  event.preventDefault();
  const unit = event.deltaMode === 0 ? 100 : event.deltaMode === 1 ? 3 : 1;
  const ticks = (delta: number) => Math.max(-6, Math.min(6, delta / unit));
  queue([{ type: "scroll", ...point(event, visibleFrame.value), deltaX: ticks(event.deltaX), deltaY: ticks(-event.deltaY) }]);
}

const namedKeys: Record<string, string> = {
  Escape: "Escape", Enter: "Enter", Tab: "Tab", Backspace: "Backspace", Delete: "Delete", Home: "Home", End: "End",
  PageUp: "PageUp", PageDown: "PageDown", ArrowLeft: "Left", ArrowRight: "Right", ArrowUp: "Up", ArrowDown: "Down"
};
const physicalKeys: Record<string, string> = {
  Space: "Space", Control: "Ctrl", Shift: "Shift", Alt: "Alt", Meta: "Win",
  Backquote: "OEM3", Minus: "OEM_MINUS", Equal: "OEM_PLUS", BracketLeft: "OEM4", BracketRight: "OEM6",
  Backslash: "OEM5", Semicolon: "OEM1", Quote: "OEM7", Comma: "OEM_COMMA", Period: "OEM_PERIOD", Slash: "OEM2"
};
function keyDown(event: KeyboardEvent) {
  if (!keyboardInteractive.value || event.isComposing) return;
  const modifiers = [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Win"].filter(Boolean);
  const shortcut = event.ctrlKey || event.altKey || event.metaKey;
  const named = namedKeys[event.key] ?? (/^F(?:[1-9]|1\d|2[0-4])$/.test(event.key) ? event.key : "");
  const physical = physicalKeys[event.code] ?? (/^(?:Key[A-Z]|Digit[0-9])$/.test(event.code) ? event.code.at(-1) : "");
  if (liveInput.value) {
    const name = named || physical || physicalKeys[event.key];
    if (!name) return;
    event.preventDefault();
    if (heldKeys.has(event.code)) return;
    if (heldKeys.size >= 16) return;
    heldKeys.set(event.code, name);
    queue([{ type: "keyDown", keys: [name] }]);
    updateHoldTimer();
    return;
  }
  const shortcutKey = shortcut && !["Ctrl", "Alt", "Shift", "Win"].includes(physical ?? "") ? physical : "";
  if (named || shortcutKey) {
    event.preventDefault();
    queue([{ type: "key", keys: [...modifiers, named || shortcutKey] }]);
  } else if (!shortcut && Array.from(event.key).length === 1) {
    event.preventDefault();
    queue([{ type: "text", text: event.key }]);
  }
}

function keyUp(event: KeyboardEvent) {
  const name = heldKeys.get(event.code);
  if (!name) return;
  event.preventDefault();
  heldKeys.delete(event.code);
  updateHoldTimer();
  if (!Array.from(heldKeys.values()).includes(name)) {
    flushPress();
    inputs.push({ actions: [{ type: "keyUp", keys: [name] }], cleanup: true });
    void send();
  }
}

function paste() {
  if (!keyboardInteractive.value || !pasteText.value) return;
  queue([{ type: "text", text: pasteText.value.replace(/\r\n?/g, "\n") }]);
  pasteText.value = "";
  pasteOpen.value = false;
  desktop.value?.focus();
}

function releaseKeyboardLock() {
  const request = keyboardLock;
  keyboardLock = undefined;
  request?.keyboard.unlock();
  keyboardCapture.value = "idle";
}

function browserKeyboard() {
  return (navigator as Navigator & { keyboard?: KeyboardLock }).keyboard;
}

async function captureKeyboard() {
  const keyboard = browserKeyboard();
  if (!keyboard?.lock) {
    keyboardCapture.value = "unavailable";
    return;
  }
  const request = { keyboard };
  keyboardLock = request;
  keyboardCapture.value = "requesting";
  try {
    await keyboard.lock();
    if (keyboardLock === request) keyboardCapture.value = "active";
    else if (!keyboardLock) keyboard.unlock();
  } catch {
    if (keyboardLock === request) keyboardCapture.value = "unavailable";
  }
}
watch(() => fullscreen.value && !stop.signal.aborted && !closing.value
    && (interactive.value && focused.value || recordingExit.value),
  capture => { if (capture) void captureKeyboard(); else releaseKeyboardLock(); }, { flush: "sync" });

function fullscreenChanged() {
  const active = !!viewport.value && document.fullscreenElement === viewport.value;
  if (fullscreen.value && !active) discardInput();
  fullscreen.value = active;
}

async function enterFullscreen(element: HTMLElement, reportFailure: boolean) {
  try {
    await element.requestFullscreen();
    if (closing.value || stop.signal.aborted || document.fullscreenElement !== element) return;
    const focusTarget = interactive.value && desktop.value ? desktop.value : element;
    focusTarget.focus({ preventScroll: true });
  } catch (error) {
    if (reportFailure) inputIssue.value = String(error);
  }
}

// The viewport is teleported by the dialog after the user clicks Remote control.
watch(viewport, element => {
  if (element && navigator.userActivation?.isActive && browserKeyboard()?.lock && typeof element.requestFullscreen === "function") {
    void enterFullscreen(element, false);
  }
}, { flush: "post", once: true });
watch([interactive, desktop], ([ready, image]) => {
  if (ready && image && fullscreen.value && document.activeElement === viewport.value) {
    image.focus({ preventScroll: true });
  }
}, { flush: "post" });

async function fullScreen() {
  const element = viewport.value;
  try {
    if (fullscreen.value) await document.exitFullscreen();
    else if (element) await enterFullscreen(element, true);
  } catch (error) { inputIssue.value = String(error); }
}

function pauseInput() {
  paused.value = !paused.value;
  discardInput();
  if (!paused.value) desktop.value?.focus();
}

function pageHide() {
  phase.value = "ended";
  void endSession();
}
function visibilityChanged() {
  if (document.hidden) {
    awaitingVisibleFrame.value = true;
    clearTimeout(timer);
    timer = undefined;
    frameRead?.abort();
    frameRead = undefined;
    stopStatusRead();
    discardInput();
    closeVideo();
    return;
  }
  if (!captureReady || stop.signal.aborted) return;
  if (!unsubscribeStatus && session.value) unsubscribeStatus = props.events?.subscribe(target, () => { void refreshControlStatus(); });
  void refreshControlStatus();
  void refresh();
}
onMounted(() => {
  window.addEventListener("pagehide", pageHide);
  window.addEventListener("blur", discardInputOnBlur);
  window.addEventListener("keydown", exitKeyDown, true);
  document.addEventListener("visibilitychange", visibilityChanged);
  document.addEventListener("fullscreenchange", fullscreenChanged);
  void connect();
});
onBeforeUnmount(() => {
  window.removeEventListener("pagehide", pageHide);
  window.removeEventListener("blur", discardInputOnBlur);
  window.removeEventListener("keydown", exitKeyDown, true);
  document.removeEventListener("visibilitychange", visibilityChanged);
  document.removeEventListener("fullscreenchange", fullscreenChanged);
  void endSession();
});
</script>

<template>
  <v-dialog :model-value="true" fullscreen persistent :retain-focus="false">
    <section ref="viewport" class="remote-desktop" tabindex="-1">
      <header class="remote-desktop-toolbar">
        <div class="remote-desktop-title">
          <v-icon icon="mdi-monitor" />
          <div><strong>{{ target.name }}</strong><div role="status">{{ statusLabel }}</div></div>
        </div>
        <div class="remote-desktop-tools">
          <v-autocomplete v-if="displays.length > 1" class="remote-desktop-displays" :items="displays"
            :model-value="displayId" :label="t('显示器')" density="compact" variant="outlined" hide-details
            @update:model-value="selectDisplay" />
          <v-btn size="small" variant="text" :disabled="phase !== 'connected'" @click="pauseInput">{{ paused ? t('恢复键鼠') : t('暂停键鼠') }}</v-btn>
          <v-btn size="small" variant="text" :disabled="!interactive" @click="pasteOpen = !pasteOpen">{{ t('输入文字') }}</v-btn>
          <v-menu :attach="viewport">
            <template #activator="{ props: menu }">
              <v-btn v-bind="menu" size="small" variant="text" :disabled="!interactive">{{ t('发送快捷键') }}</v-btn>
            </template>
            <v-list density="compact">
              <v-list-item title="Alt+Tab" @click="queue([{ type: 'key', keys: ['Alt', 'Tab'] }])" />
              <v-list-item title="Win" @click="queue([{ type: 'key', keys: ['Win'] }])" />
              <v-list-item title="Ctrl+Esc" @click="queue([{ type: 'key', keys: ['Ctrl', 'Esc'] }])" />
            </v-list>
          </v-menu>
          <v-btn size="small" variant="text" @click="fullScreen">{{ fullscreen ? t('退出全屏') : t('全屏接管快捷键') }}</v-btn>
          <v-btn size="small" variant="text" :aria-pressed="recordingExit" @click="recordingExit = !recordingExit"
            @keydown="recordExitShortcut" @blur="recordingExit = false">
            {{ recordingExit ? t('按下新的退出快捷键') : t('退出快捷键') + ' · ' + exitShortcutLabel }}
          </v-btn>
          <v-btn v-if="exitShortcutLabel !== 'Ctrl+Alt+Enter'" size="small" variant="text"
            @click="setExitShortcut(defaultExitShortcut)">{{ t('重置退出快捷键') }}</v-btn>
          <v-btn v-if="$slots.quality" size="small" variant="text" :aria-expanded="qualityOpen" @click="qualityOpen = !qualityOpen">{{ t('画质设置') }}</v-btn>
          <v-btn v-if="phase === 'ended' || phase === 'interrupted'" size="small" color="primary" variant="tonal" :loading="closing" @click="close(true)">{{ t('重新连接') }}</v-btn>
          <v-btn size="small" color="error" variant="tonal" :loading="closing" @click="close()">{{ t('断开连接') }}</v-btn>
        </div>
        <dl v-if="phase === 'connected'" class="remote-desktop-stats">
          <div class="remote-desktop-connection" :title="t('连接方式')">
            <dt class="remote-desktop-stat-label">{{ t('连接方式') }}</dt>
            <dd v-if="videoPlaying"><template v-if="videoLink.protocol">{{ videoLink.protocol }} · </template>{{ t(videoLink.route) }} <span class="remote-desktop-stat-detail">H.264</span></dd>
            <dd v-else>{{ captureTransportLabel }}<template v-if="frame"> · {{ frame.mimeType === "image/jpeg" ? "JPEG" : "PNG" }}</template></dd>
          </div>
          <div :title="t('实际帧率') + ' / ' + t('目标帧率')">
            <dt class="remote-desktop-stat-label">{{ t('实际帧率') + ' / ' + t('目标帧率') }}</dt>
            <dd>{{ actualFps?.toFixed(1) ?? '—' }} <span class="remote-desktop-stat-detail">/ {{ targetFps }}</span> FPS</dd>
          </div>
          <div :title="t('画面码率')"><dt class="remote-desktop-stat-label">{{ t('画面码率') }}</dt><dd>{{ bitrate }}</dd></div>
          <div v-if="videoPlaying"><dt>{{ t('往返时延') }}</dt><dd>{{ videoLink.rttMs === undefined ? '—' : videoLink.rttMs + ' ms' }}</dd></div>
          <div v-else><dt>{{ t('截图请求耗时') }}</dt><dd>{{ frameStats ? frameStats.latencyMs + ' ms' : '—' }}</dd></div>
          <div v-if="videoPlaying" :title="videoLink.processingMs === undefined ? t('帧解码耗时') : t('从首个视频包到该帧解码完成')">
            <dt>{{ t(videoLink.processingMs === undefined ? '帧解码耗时' : '帧处理') }}</dt>
            <dd>{{ frameTime === undefined ? '—' : frameTime.toFixed(1) + ' ms' }}</dd>
          </div>
          <div v-if="videoPlaying"><dt>{{ t('丢包率') }}</dt><dd>{{ videoLink.lossPercent === undefined ? '—' : videoLink.lossPercent.toFixed(2) + '%' }}</dd></div>
          <div :title="t('分辨率')"><dt class="remote-desktop-stat-label">{{ t('分辨率') }}</dt><dd>{{ resolution }}</dd></div>
        </dl>
      </header>
      <v-alert v-if="issue || inputIssue" class="remote-desktop-alert" density="compact" type="warning" variant="tonal">{{ issue || inputIssue }}</v-alert>
      <div v-if="qualityOpen" class="remote-desktop-quality">
        <v-autocomplete :model-value="targetFps" :items="frameRates" :label="t('目标帧率 (FPS)')" density="compact"
          variant="outlined" hide-details @update:model-value="setTargetFps" />
        <slot name="quality" />
      </div>
      <div v-if="pasteOpen" class="remote-desktop-paste">
        <v-textarea v-model="pasteText" :label="t('发往远端窗口的文字')" rows="2" maxlength="2048" autofocus hide-details />
        <v-btn :disabled="!pasteText || !interactive" @click="paste">{{ t('发送') }}</v-btn>
      </div>
      <div class="remote-desktop-stage">
        <video ref="video" autoplay muted playsinline aria-hidden="true" class="remote-desktop-video"
          :style="videoBox" :class="{ 'remote-desktop-video-live': videoPlaying }" />
        <img v-if="frame" ref="desktop" :src="frame.url" :width="frame.width" :height="frame.height"
          :alt="t('远端桌面')" class="remote-desktop-image"
          tabindex="0" draggable="false" @load="markVisible" @focus="focused = true"
          @blur="focused = false; discardInput()" @contextmenu.prevent @keydown="keyDown" @keyup="keyUp"
          @pointerdown="pointerDown" @pointermove="pointerMove" @pointerup="pointerUp"
          @pointercancel="discardInput(true)" @lostpointercapture="gesture && discardInput(true)" @wheel="scroll" />
        <div v-else class="remote-desktop-message">
          <v-progress-circular v-if="phase === 'connecting' || phase === 'reconnecting'" indeterminate color="primary" />
          <span>{{ statusLabel }}</span>
        </div>
      </div>
      <footer class="remote-desktop-footer" aria-live="polite">
        {{ paused ? t('键鼠已暂停') : focused ? t('键鼠已接入') : t('点击画面后使用键鼠') }}
        <template v-if="focused && !paused">
          <template v-if="keyboardCapture === 'active'"> · {{ t('浏览器已接管快捷键') }}</template>
          <template v-else-if="keyboardCapture === 'requesting'"> · {{ t('等待浏览器接管键盘') }}</template>
          <template v-else-if="keyboardCapture === 'unavailable'"> · {{ t('浏览器保留的快捷键可能无法发送') }}</template>
          <template v-else-if="!fullscreen"> · {{ t('全屏接管 Alt+Tab 等快捷键') }}</template>
        </template>
      </footer>
    </section>
  </v-dialog>
</template>

<style scoped>
.remote-desktop { width: 100%; height: 100dvh; display: flex; flex-direction: column; background: var(--rr-surface); color: var(--rr-text); }
.remote-desktop-toolbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 12px; padding: 8px 16px; }
.remote-desktop-title, .remote-desktop-tools, .remote-desktop-paste { display: flex; align-items: center; gap: 10px; }
.remote-desktop-tools { flex-wrap: wrap; }
.remote-desktop-alert, .remote-desktop-quality { flex: 0 0 auto; margin: 0 16px 8px; }
.remote-desktop-alert { max-block-size: 22vh; overflow: auto; overflow-wrap: anywhere; }
.remote-desktop-quality { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.remote-desktop-quality :deep(.v-input) { flex: 0 1 180px; min-inline-size: 125px; }
.remote-desktop-displays { min-width: 140px; }
.remote-desktop-title [role="status"], .remote-desktop-footer, .remote-desktop-stats { font-size: .82rem; color: var(--rr-muted); }
.remote-desktop-title { flex-wrap: wrap; min-inline-size: 0; }
.remote-desktop-stats { display: flex; flex: 0 0 100%; flex-wrap: wrap; align-items: baseline; gap: 4px 16px; min-inline-size: 0; margin: 0; padding-block: 5px 0; border-block-start: 1px solid var(--rr-border); font-variant-numeric: tabular-nums; }
.remote-desktop-stats > div { display: inline-flex; align-items: baseline; gap: 4px; white-space: nowrap; }
.remote-desktop-stat-label { position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden; clip-path: inset(50%); }
.remote-desktop-stats dd { margin: 0; color: var(--rr-text); }
.remote-desktop-stat-detail { color: var(--rr-muted); margin-inline-start: 3px; font-weight: 400; }
.remote-desktop-connection { font-weight: 600; }
.remote-desktop-stage { display: grid; grid-template: minmax(0, 1fr) / minmax(0, 1fr); place-items: center; flex: 1; min-height: 0; overflow: hidden; background: rgb(var(--v-theme-background)); }
.remote-desktop-stage > * { grid-area: 1 / 1; }
.remote-desktop-video { opacity: 0; pointer-events: none; object-fit: fill; max-width: 100%; max-height: 100%; z-index: 1; }
.remote-desktop-video-live { opacity: 1; }
.remote-desktop-image { display: block; width: auto; height: auto; max-width: 100%; max-height: 100%; user-select: none; touch-action: none; cursor: default; }
.remote-desktop-image:focus-visible { outline: 2px solid rgb(var(--v-theme-primary)); outline-offset: -2px; }
.remote-desktop-message { display: flex; align-items: center; gap: 14px; padding: 16px; }
.remote-desktop-paste { padding: 10px 16px; }
.remote-desktop-footer { padding: 6px 16px; text-align: center; }
</style>

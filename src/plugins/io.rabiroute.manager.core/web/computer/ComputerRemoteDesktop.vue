<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from "vue";
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";
import type { ComputerControlClient } from "./computerControlClient";
import type { ComputerTarget } from "./computerControlPresentation";

const { t } = useI18n();
const props = defineProps<{ target: ComputerTarget; client: ComputerControlClient }>();
const emit = defineEmits<{ close: []; reconnect: [] }>();
const target = { ...props.target };
const webSessionId = browserUuid();
const beginId = browserUuid();
const stop = new AbortController();
const viewport = ref<HTMLElement>();
const desktop = ref<HTMLImageElement>();
const panel = ref<HTMLElement>();
const phase = ref<"connecting" | "connected" | "reconnecting" | "ended">("connecting");
const issue = ref("");
const inputIssue = ref("");
const paused = ref(false);
const focused = ref(false);
const pasteOpen = ref(false);
const pasteText = ref("");
const closing = ref(false);
const session = ref("");
const liveInput = ref(false);
const displays = ref<{ title: string; value: string }[]>([]);
const displayId = ref("");
type Source = Record<string, unknown>;
type Frame = { url: string; source: Source; width: number; height: number };
type Point = { x: number; y: number };
type Command = Record<string, unknown>;
const frame = shallowRef<Frame>();
const visibleFrame = shallowRef<Frame>();
const interactive = computed(() => phase.value === "connected" && !paused.value && !closing.value && !!visibleFrame.value);
const statusLabel = computed(() => t({
  connecting: "正在连接远程桌面",
  connected: "已连接",
  reconnecting: "画面连接中断，正在恢复",
  ended: "远程控制已结束"
}[phase.value]));
const call = (body: Command, signal?: AbortSignal, keepalive = false) =>
  props.client.remoteDesktop(target, webSessionId, body, signal, keepalive);

let timer: ReturnType<typeof setTimeout> | undefined;
let release: Promise<void> | undefined;
let pendingBegin: Promise<Command> | undefined;
let lastStatusAt = 0;
let lastMoveAt = 0;
let failedFrames = 0;
let sending = false;
const inputs: { source?: Source; actions: Command[]; move?: boolean; cleanup?: boolean }[] = [];
let gesture: { pointer: number; button: string; frame: Frame; start: Point; clientX: number; clientY: number } | undefined;
let holdTimer: ReturnType<typeof setTimeout> | undefined;
const heldKeys = new Map<string, string>();

function markVisible() {
  if (desktop.value?.getAttribute("src") === frame.value?.url) visibleFrame.value = frame.value;
}

async function refresh() {
  if (stop.signal.aborted) return;
  try {
    if (Date.now() - lastStatusAt > 2500) {
      const state = await call({ action: "control.status", controlSessionId: session.value }, AbortSignal.any([stop.signal, AbortSignal.timeout(7500)]));
      lastStatusAt = Date.now();
      if (state.state !== "active") {
        phase.value = "ended";
        void endSession();
        return;
      }
    }
    const display = displayId.value;
    const capture = display ? { scope: "display", displayId: display } : { scope: "desktop" };
    const image = await call({ action: "screen.capture", ...capture, maxWidth: 1440 }, AbortSignal.any([stop.signal, AbortSignal.timeout(7500)]));
    if (stop.signal.aborted) return;
    if (display !== displayId.value) {
      timer = setTimeout(refresh, 0);
      return;
    }
    const width = Number(image.width), height = Number(image.height);
    if (image.mimeType !== "image/png" || typeof image.data !== "string" || !image.source
      || typeof image.source !== "object" || width < 1 || height < 1 || !Number.isFinite(width + height)) {
      throw new Error(t("未收到远端画面"));
    }
    const nextFrame = { url: `data:image/png;base64,${image.data}`, source: image.source as Source, width, height };
    // An unchanged image does not emit another load event, but still has a fresh native source.
    if (visibleFrame.value?.url === nextFrame.url) visibleFrame.value = nextFrame;
    frame.value = nextFrame;
    failedFrames = 0;
    issue.value = "";
    phase.value = "connected";
    timer = setTimeout(refresh, document.hidden ? 1400 : 240);
  } catch (error) {
    if (stop.signal.aborted) return;
    issue.value = error instanceof Error ? error.message : String(error);
    phase.value = ++failedFrames >= 4 ? "ended" : "reconnecting";
    discardInput();
    if (phase.value === "ended") void endSession();
    else timer = setTimeout(refresh, Math.min(2000, 400 * failedFrames));
  }
}

async function connect() {
  // Keep the original begin alive so leaving while connecting can close the returned session.
  pendingBegin = call({ action: "control.begin", requestId: beginId, captureAfter: false }, AbortSignal.timeout(18000));
  try {
    const result = await pendingBegin;
    if (result.state !== "active" || typeof result.controlSessionId !== "string") {
      throw new Error(t("远端未进入控制状态"));
    }
    session.value = result.controlSessionId;
    liveInput.value = result.webLiveInput === true;
    if (!stop.signal.aborted) {
      void refresh();
      void readDisplays();
    }
  } catch (error) {
    if (stop.signal.aborted) return;
    issue.value = error instanceof Error ? error.message : String(error);
    phase.value = "ended";
    void endSession();
  }
}

async function readDisplays() {
  const result = await call({ action: "displays.list" }, AbortSignal.any([stop.signal, AbortSignal.timeout(4500)])).catch(() => undefined);
  if (stop.signal.aborted || !Array.isArray(result?.displays) || result.displays.length < 2) return;
  displays.value = result.displays.flatMap((display, index) => typeof display?.displayId === "string"
    ? [{ title: `${t("显示器")} ${index + 1}`, value: display.displayId }] : []);
  const primary = result.displays.find(display => display?.primary === true);
  displayId.value = primary?.displayId || displays.value[0]?.value || "";
}

function selectDisplay(value: string) {
  if (!value || value === displayId.value) return;
  discardInput();
  visibleFrame.value = undefined;
  frame.value = undefined;
  displayId.value = value;
}

function discardInput() {
  const button = gesture?.button;
  gesture = undefined;
  clearTimeout(holdTimer);
  holdTimer = undefined;
  const cleanup = inputs.filter(item => item.cleanup);
  const keys = Array.from(heldKeys.values()).reverse();
  heldKeys.clear();
  inputs.length = 0;
  if (!stop.signal.aborted && liveInput.value) {
    inputs.push(...cleanup);
    if (button) inputs.push({ actions: [{ type: "release", button }], cleanup: true });
    if (keys.length) inputs.push({ actions: [{ type: "keyUp", keys }], cleanup: true });
    void send();
  }
}

function endSession() {
  if (release) return release;
  stop.abort();
  clearTimeout(timer);
  discardInput();
  release = (async () => {
    let id = session.value;
    if (!id && pendingBegin) {
      try { id = String((await pendingBegin).controlSessionId || ""); }
      catch {
        // A lost begin response may still have opened the original intent.
        const status = await call({ action: "control.status" }, AbortSignal.timeout(3500), true).catch(() => undefined);
        if (status?.requestId === beginId) id = String(status.controlSessionId || "");
      }
    }
    if (!id) return;
    const result = await call({ action: "control.end", controlSessionId: id }, AbortSignal.timeout(7000), true);
    if (result.state !== "ended" && result.state !== "absent") throw new Error(t("远端退出状态待确认"));
  })().catch(error => {
    issue.value = error instanceof Error ? error.message : String(error);
    phase.value = "ended";
    closing.value = false;
    release = undefined;
    throw error;
  });
  // The caller can await the same attempt. Unload and visibility cleanup have no UI callback.
  void release.catch(() => undefined);
  return release;
}

async function close(reconnect = false) {
  closing.value = true;
  try {
    await endSession();
    if (reconnect) emit("reconnect");
    else emit("close");
  } catch {
    // Leave the original session ID available for another explicit exit attempt.
  }
}

function point(event: Pick<MouseEvent, "clientX" | "clientY">, current: Frame): Point {
  const bounds = desktop.value!.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(current.width - 1, Math.floor((event.clientX - bounds.left) * current.width / bounds.width))),
    y: Math.max(0, Math.min(current.height - 1, Math.floor((event.clientY - bounds.top) * current.height / bounds.height)))
  };
}

function queue(actions: Command[], current = visibleFrame.value, move = false) {
  if (!interactive.value || !current) return;
  const next = { actions, source: current.source, move };
  if (move && inputs.at(-1)?.move) inputs[inputs.length - 1] = next;
  else if (inputs.length < 12) inputs.push(next);
  void send();
}

async function send() {
  if (sending) return;
  sending = true;
  try {
    while (!stop.signal.aborted && inputs.length && (interactive.value || inputs[0]?.cleanup)) {
      const { source, actions } = inputs.shift()!;
      const requestId = browserUuid();
      const result = await call({ action: "input.execute", requestId, controlSessionId: session.value, source, actions,
        ...(liveInput.value ? { inputMode: "shared", webLiveInput: true } : {}) },
        AbortSignal.any([stop.signal, AbortSignal.timeout(8500)]));
      if (result.state !== "injected" && result.state !== "completed") throw new Error(String(result.reason || result.state));
      inputIssue.value = "";
    }
  } catch (error) {
    discardInput();
    if (!stop.signal.aborted) inputIssue.value = error instanceof Error ? error.message : String(error);
  } finally {
    sending = false;
    updateHoldTimer();
    if (!stop.signal.aborted && inputs[0]?.cleanup) void send();
  }
}

function pointerDown(event: PointerEvent) {
  const mouseButton = ["left", "middle", "right"][event.button];
  if (!interactive.value || !visibleFrame.value || gesture || !mouseButton) return;
  event.preventDefault();
  desktop.value?.focus({ preventScroll: true });
  desktop.value?.setPointerCapture(event.pointerId);
  gesture = { pointer: event.pointerId, button: mouseButton, frame: visibleFrame.value, start: point(event, visibleFrame.value), clientX: event.clientX, clientY: event.clientY };
  if (liveInput.value) {
    queue([{ type: "press", ...gesture.start, button: mouseButton }]);
    updateHoldTimer();
  }
}

function updateHoldTimer() {
  clearTimeout(holdTimer);
  holdTimer = undefined;
  if (sending || !interactive.value || (!gesture && !heldKeys.size)) return;
  holdTimer = setTimeout(() => {
    holdTimer = undefined;
    queue([{ type: "wait", durationMs: 0 }], visibleFrame.value, true);
  }, 600);
}

function cursorUpdateDue() {
  const now = performance.now();
  if (now - lastMoveAt < 65) return false;
  lastMoveAt = now;
  return true;
}

function movePointer(clientX: number, clientY: number, force = false) {
  const current = visibleFrame.value;
  if (!current || !gesture || !liveInput.value) return;
  if (current.source.layoutRevision !== gesture.frame.source.layoutRevision) {
    discardInput();
    return;
  }
  gesture.clientX = clientX;
  gesture.clientY = clientY;
  if (force || cursorUpdateDue()) queue([{ type: "move", ...point({ clientX, clientY }, current) }], current, true);
}

function pointerMove(event: PointerEvent) {
  if (gesture?.pointer === event.pointerId) movePointer(event.clientX, event.clientY);
  else if (!gesture && liveInput.value && focused.value && visibleFrame.value && cursorUpdateDue()) {
    queue([{ type: "move", ...point(event, visibleFrame.value) }], visibleFrame.value, true);
  }
}

function pointerUp(event: PointerEvent) {
  const previous = gesture, current = visibleFrame.value;
  if (!previous || previous.pointer !== event.pointerId) return;
  if (liveInput.value) {
    movePointer(event.clientX, event.clientY, true);
    if (gesture) {
      gesture = undefined;
      updateHoldTimer();
      inputs.push({ actions: [{ type: "release", button: previous.button }], cleanup: true });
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
  if (!interactive.value || event.isComposing) return;
  if (event.key === "F8") {
    event.preventDefault();
    panel.value?.focus();
    return;
  }
  const modifiers = [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Win"].filter(Boolean);
  const shortcut = event.ctrlKey || event.altKey || event.metaKey;
  const named = namedKeys[event.key] ?? (/^F(?:[1-9]|1\d|2[0-4])$/.test(event.key) ? event.key : "");
  if (liveInput.value) {
    const name = named || physicalKeys[event.code] || physicalKeys[event.key]
      || (/^(?:Key[A-Z]|Digit[0-9])$/.test(event.code) ? event.code.at(-1) : "");
    if (!name) return;
    event.preventDefault();
    if (heldKeys.has(event.code)) return;
    if (heldKeys.size >= 16) return;
    heldKeys.set(event.code, name);
    queue([{ type: "keyDown", keys: [name] }]);
    updateHoldTimer();
    return;
  }
  if (named || shortcut && /^(?:Key[A-Z]|Digit[0-9])$/.test(event.code) || shortcut && event.key === " ") {
    event.preventDefault();
    queue([{ type: "key", keys: [...modifiers, named || (event.key === " " ? "Space" : event.code.at(-1))] }]);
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
    inputs.push({ actions: [{ type: "keyUp", keys: [name] }], cleanup: true });
    void send();
  }
}

function paste() {
  if (!interactive.value || !pasteText.value) return;
  queue([{ type: "text", text: pasteText.value.replace(/\r\n?/g, "\n") }]);
  pasteText.value = "";
  pasteOpen.value = false;
  desktop.value?.focus();
}

function fullScreen() {
  const element = viewport.value;
  const result = document.fullscreenElement ? document.exitFullscreen() : element?.requestFullscreen?.();
  void result?.catch(error => { inputIssue.value = String(error); });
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
  if (document.hidden) discardInput();
}
onMounted(() => {
  window.addEventListener("pagehide", pageHide);
  window.addEventListener("blur", discardInput);
  document.addEventListener("visibilitychange", visibilityChanged);
  void connect();
});
onBeforeUnmount(() => {
  window.removeEventListener("pagehide", pageHide);
  window.removeEventListener("blur", discardInput);
  document.removeEventListener("visibilitychange", visibilityChanged);
  void endSession();
});
</script>

<template>
  <v-dialog :model-value="true" fullscreen persistent :retain-focus="false">
    <section ref="viewport" class="remote-desktop">
      <header ref="panel" tabindex="-1" class="remote-desktop-toolbar">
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
          <v-menu>
            <template #activator="{ props: menu }">
              <v-btn v-bind="menu" size="small" variant="text" :disabled="!interactive">{{ t('发送快捷键') }}</v-btn>
            </template>
            <v-list density="compact">
              <v-list-item title="Alt+Tab" @click="queue([{ type: 'key', keys: ['Alt', 'Tab'] }])" />
              <v-list-item title="Win" @click="queue([{ type: 'key', keys: ['Win'] }])" />
              <v-list-item title="Ctrl+Esc" @click="queue([{ type: 'key', keys: ['Ctrl', 'Esc'] }])" />
            </v-list>
          </v-menu>
          <v-btn size="small" variant="text" @click="fullScreen">{{ t('切换全屏') }}</v-btn>
          <v-btn v-if="phase === 'ended'" size="small" color="primary" variant="tonal" :disabled="closing" @click="close(true)">{{ t('重新连接') }}</v-btn>
          <v-btn size="small" color="error" variant="tonal" :loading="closing" @click="close()">{{ t('断开连接') }}</v-btn>
        </div>
      </header>
      <v-alert v-if="issue || inputIssue" density="compact" type="warning" variant="tonal">{{ issue || inputIssue }}</v-alert>
      <div v-if="pasteOpen" class="remote-desktop-paste">
        <v-textarea v-model="pasteText" :label="t('发往远端窗口的文字')" rows="2" maxlength="2048" autofocus hide-details />
        <v-btn :disabled="!pasteText || !interactive" @click="paste">{{ t('发送') }}</v-btn>
      </div>
      <div class="remote-desktop-stage">
        <img v-if="frame" ref="desktop" :src="frame.url" :width="frame.width" :height="frame.height"
          :alt="t('远端桌面')" class="remote-desktop-image" :class="{ 'remote-desktop-interactive': interactive }"
          tabindex="0" draggable="false" @load="markVisible" @focus="focused = true"
          @blur="focused = false; discardInput()" @contextmenu.prevent @keydown="keyDown" @keyup="keyUp"
          @pointerdown="pointerDown" @pointermove="pointerMove" @pointerup="pointerUp"
          @pointercancel="discardInput" @lostpointercapture="gesture && discardInput()" @wheel="scroll" />
        <div v-else class="remote-desktop-message">
          <v-progress-circular v-if="phase === 'connecting' || phase === 'reconnecting'" indeterminate color="primary" />
          <span>{{ statusLabel }}</span>
        </div>
      </div>
      <footer class="remote-desktop-footer" aria-live="polite">
        {{ paused ? t('键鼠已暂停') : focused ? t('键鼠已接入 · F8 返回工具栏') : t('点击画面后使用键鼠') }}
      </footer>
    </section>
  </v-dialog>
</template>

<style scoped>
.remote-desktop { width: 100%; height: 100dvh; display: flex; flex-direction: column; background: var(--rr-surface); color: var(--rr-text); }
.remote-desktop-toolbar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; padding: 10px 16px; }
.remote-desktop-title, .remote-desktop-tools, .remote-desktop-paste { display: flex; align-items: center; gap: 10px; }
.remote-desktop-tools { flex-wrap: wrap; }
.remote-desktop-displays { min-width: 140px; }
.remote-desktop-title [role="status"], .remote-desktop-footer { font-size: .82rem; color: var(--rr-muted); }
.remote-desktop-stage { display: grid; place-items: center; flex: 1; min-height: 0; overflow: hidden; background: rgb(var(--v-theme-background)); }
.remote-desktop-image { display: block; width: auto; height: auto; max-width: 100%; max-height: 100%; user-select: none; touch-action: none; }
.remote-desktop-interactive { cursor: crosshair; }
.remote-desktop-image:focus-visible { outline: 2px solid rgb(var(--v-theme-primary)); outline-offset: -2px; }
.remote-desktop-message { display: flex; align-items: center; gap: 14px; padding: 16px; }
.remote-desktop-paste { padding: 10px 16px; }
.remote-desktop-footer { padding: 6px 16px; text-align: center; }
</style>

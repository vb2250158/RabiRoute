<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from "vue";
import { useI18n } from "../i18n/index";

/**
 * Shared browser-login panel for platforms whose sign-in requires a real browser session.
 *
 * Rabi owns the browser: this panel only starts a session, follows its state and releases it.
 * The Manager closes the window automatically on success, failure, cancellation or idle timeout.
 */
const props = withDefaults(defineProps<{
  platform: string;
  label: string;
  /** Called with the captured cookies once the platform confirms the sign-in. */
  onAuthorized?: (cookies: Record<string, string>) => void | Promise<void>;
  active?: boolean;
}>(), { active: true });

const { t } = useI18n();
type View = { state: string; qrCodeDataUrl?: string; scanned?: boolean; hint?: string;
  methods?: string[]; message?: string };
const view = ref<View>();
const problem = ref("");
const busy = ref(false);
const authorized = ref(false);
const methods = computed(() => view.value?.methods ?? ["qr"]);

let stop: (() => void) | undefined;
/** The session this panel started, so closing it can release the Manager's browser. */
let activeSession: { id: string; base: string } | undefined;
function closeStream() { stop?.(); stop = undefined; }

async function follow(sessionId: string, signal: AbortSignal) {
  const base = "/api/message/login-browser/" + encodeURIComponent(props.platform) + "/sessions/" + sessionId;  try {
    const response = await fetch(base + "/events", { signal, redirect: "error",
      headers: { accept: "text/event-stream" } });
    if (!response.ok || !response.body) throw new Error();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split("\n\n");
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        const line = frame.split("\n").find(part => part.startsWith("data:"));
        if (!line) continue;
        let next: View;
        try { next = JSON.parse(line.slice(5).trim()); } catch { continue; }
        view.value = next;
        if (next.state === "ready") { await handOff(next, signal); return; }
        if (next.state === "failed" || next.state === "cancelled") { problem.value = next.message ?? ""; return; }
      }
    }
  } catch {
    if (signal.aborted) return;
    // Fall back to polling the same original session when streaming is unavailable.
    while (!signal.aborted) {
      const response = await fetch(base + "/status", { signal, redirect: "error" }).catch(() => undefined);
      const result = response?.ok ? await response.json().catch(() => undefined) : undefined;
      if (signal.aborted) return;
      if (!result || result.code !== 0) { problem.value = t("登录状态读取失败，请重新开始。"); return; }
      const next = result.data as View;
      view.value = next;
      if (next.state === "ready") { await handOff(next, signal); return; }
      if (next.state === "failed" || next.state === "cancelled") { problem.value = next.message ?? ""; return; }
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
  }
}

async function handOff(next: View & { cookies?: Record<string, string> }, signal: AbortSignal) {
  if (!next.cookies || signal.aborted) return;
  try {
    await props.onAuthorized?.(next.cookies);
    if (!signal.aborted) authorized.value = true;
  } catch {
    if (!signal.aborted) problem.value = t("登录成功，但保存本机凭据失败。");
  }
}

async function start() {
  if (busy.value) return;
  closeStream();
  const request = new AbortController();
  stop = () => request.abort();
  busy.value = true;
  problem.value = ""; authorized.value = false;
  view.value = { state: "starting", methods: ["qr"] };
  try {
    const sessionId = crypto.randomUUID().replace(/-/g, "").slice(0, 24);
    activeSession = { id: sessionId,
      base: "/api/message/login-browser/" + encodeURIComponent(props.platform) + "/sessions/" + sessionId };
    const response = await fetch(activeSession.base, { method: "POST", signal: request.signal, redirect: "error" });
    const result = await response.json();
    if (request.signal.aborted) return;
    if (!response.ok || result.code !== 0) throw new Error();
    view.value = result.data;
    busy.value = false;
    await follow(sessionId, request.signal);
  } catch {
    if (!request.signal.aborted) {
      problem.value = t("无法打开登录窗口，请确认本机已安装 Chrome 或 Edge。");
      view.value = undefined;
    }
  } finally {
    if (!request.signal.aborted) busy.value = false;
  }
}

function reset() {
  closeStream();
  // Closing the panel must release the browser, not just stop reading its state.
  if (activeSession) void cancel(activeSession.id, activeSession.base);
  activeSession = undefined;
  view.value = undefined;
  busy.value = false;
}

/** Tell the Manager to release the browser; the reader alone would leave it running. */
async function cancel(id: string | undefined, base: string) {
  if (!id) return;
  await fetch(base + "/cancel", { method: "DELETE", redirect: "error" }).catch(() => undefined);
}

watch(() => props.active, open => { if (!open) reset(); });

onScopeDispose(reset);
</script>

<template>
  <div class="login-browser">
    <p class="text-body-2">{{ t("由 Rabi 打开浏览器登录，成功后自动关闭窗口并保存本机凭据。") }}</p>
    <p v-if="problem" class="text-error text-body-2" role="alert">{{ problem }}</p>

    <template v-if="view && (view.state === 'starting' || view.state === 'waiting')">
      <div v-if="view.qrCodeDataUrl" class="qr">
        <img :src="view.qrCodeDataUrl" :alt="t('登录二维码')" width="208" height="208" />
        <p role="status">{{ view.scanned ? t("已扫码，请在手机上确认。") : (view.hint || t("请用手机 App 扫码。")) }}</p>
      </div>
      <p v-else role="status">{{ view.hint || t("正在打开登录页…") }}</p>
      <p v-if="methods.includes('sms') || methods.includes('password')" class="text-caption">
        {{ t("也可以在弹出的浏览器窗口里用手机号验证码或密码登录。") }}
      </p>
      <v-btn variant="text" size="small" :disabled="busy" @click="start">{{ t("重新开始") }}</v-btn>
    </template>

    <p v-else-if="authorized" class="text-success" role="status">{{ t("已登录并保存本机凭据。") }}</p>
    <v-btn v-else color="primary" variant="tonal" :loading="busy" @click="start">{{ t("浏览器登录") }}</v-btn>
  </div>
</template>

<style scoped>
.login-browser { display: grid; gap: 10px; justify-items: start; }
.login-browser .qr { display: grid; gap: 8px; justify-items: center; }
.login-browser .qr img { border-radius: 8px; background: var(--rr-qr-paper); }
</style>

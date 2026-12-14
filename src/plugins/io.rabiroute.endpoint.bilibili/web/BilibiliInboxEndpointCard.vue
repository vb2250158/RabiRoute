<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from "vue";
import { useI18n } from "../../../../ribiwebgui/src/i18n/index";
import { useGatewayStore } from "../../../../ribiwebgui/src/stores/gatewayStore";
import type { MessageEndpointCardContext } from "../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext";
const emit = defineEmits<{ account: [uid: string] }>();
const props = defineProps<{ context?: MessageEndpointCardContext }>();
const store = useGatewayStore();
const { t } = useI18n();
const routeId = computed(() => props.context?.routeId || store.selectedGateway?.id || "");
const state = computed(() => {
  const runtime = store.runtimeFor(routeId.value);
  return runtime.running && runtime.pid === runtime.gatewayStatus?.pid
    ? (runtime.gatewayStatus?.messageAdapters?.bilibili?.inbox as { message?: string } | undefined)
    : undefined;
});
const account = ref(""), problem = ref(""), busy = ref(false);
const uid = ref(""), sessdata = ref("");
const manual = ref(false);
const qr = ref<{ state: string; qrCodeDataUrl?: string; scanned?: boolean; accountLabel?: string; message?: string }>();
let stop: (() => void) | undefined;

function closeStream() { stop?.(); stop = undefined; }

async function readAccount(signal: AbortSignal) {
  const id = routeId.value;
  if (!id || !store.isSavedGateway(id)) return;
  try {
    const response = await fetch("/api/message/bilibili/routes/" + encodeURIComponent(id) + "/authorization",
      { signal, redirect: "error" });
    const result = await response.json();
    if (signal.aborted || !response.ok || result.code !== 0) return;
    account.value = result.data?.accountLabel || "";
    emit("account", result.data?.uid || "");
  } catch { /* a missing credential is a normal first-run state */ }
}

/** Follow the original QR session until it reaches a terminal state. */
async function followQr(id: string, sessionId: string, signal: AbortSignal) {
  const base = "/api/message/bilibili/routes/" + encodeURIComponent(id) + "/authorization/qr/"
    + encodeURIComponent(sessionId);
  try {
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
        try { qr.value = JSON.parse(line.slice(5).trim()); } catch { continue; }
        if (qr.value?.state && qr.value.state !== "waiting") {
          if (qr.value.state === "ready") { void readAccount(signal); manual.value = false; }
          return;
        }
      }
    }
  } catch {
    if (!signal.aborted) {
      // Fall back to polling the same original session when streaming is unavailable.
      while (!signal.aborted) {
        const response = await fetch(base, { signal, redirect: "error" }).catch(() => undefined);
        const result = response?.ok ? await response.json().catch(() => undefined) : undefined;
        if (signal.aborted) return;
        if (!result || result.code !== 0) { problem.value = t("扫码状态读取失败，请重新扫码。"); return; }
        qr.value = result.data;
        if (result.data?.state !== "waiting") {
          if (result.data?.state === "ready") { void readAccount(signal); manual.value = false; }
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
    }
  }
}

async function startQr() {
  const id = routeId.value;
  if (!id || !store.isSavedGateway(id) || busy.value) return;
  closeStream();
  const request = new AbortController();
  stop = () => request.abort();
  busy.value = true;
  problem.value = "";
  qr.value = { state: "waiting" };
  try {
    const sessionId = crypto.randomUUID().replace(/-/g, "").slice(0, 24);
    const response = await fetch("/api/message/bilibili/routes/" + encodeURIComponent(id)
      + "/authorization/qr/" + sessionId, { method: "POST", signal: request.signal, redirect: "error" });
    const result = await response.json();
    if (request.signal.aborted) return;
    if (!response.ok || result.code !== 0) throw new Error();
    qr.value = result.data;
    busy.value = false;
    await followQr(id, sessionId, request.signal);
  } catch {
    if (!request.signal.aborted) { problem.value = t("无法开始扫码登录，请重试。"); qr.value = undefined; }
  } finally {
    if (!request.signal.aborted) busy.value = false;
  }
}

async function saveManual() {
  const id = routeId.value;
  if (!id || !store.isSavedGateway(id) || busy.value) return;
  busy.value = true;
  problem.value = "";
  try {
    const response = await fetch("/api/message/bilibili/routes/" + encodeURIComponent(id) + "/authorization",
      { method: "PUT", redirect: "error", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uid: uid.value.trim(), sessdata: sessdata.value.trim() }) });
    const result = await response.json();
    if (!response.ok || result.code !== 0) {
      problem.value = result?.message || t("请检查账号、授权和连接。");
      return;
    }
    account.value = result.data?.accountLabel || "";
    emit("account", result.data?.uid || "");
    manual.value = false;
    sessdata.value = "";
  } catch {
    problem.value = t("请检查账号、授权和连接。");
  } finally { busy.value = false; }
}

async function removeAuthorization() {
  const id = routeId.value;
  if (!id || busy.value) return;
  busy.value = true;
  try {
    await fetch("/api/message/bilibili/routes/" + encodeURIComponent(id) + "/authorization",
      { method: "DELETE", redirect: "error" });
    account.value = "";
    emit("account", "");
  } catch { problem.value = t("移除本机授权失败，请重试。"); }
  finally { busy.value = false; }
}

watch([routeId, () => store.isSavedGateway(routeId.value)], (_, __, cleanup) => {
  const request = new AbortController();
  cleanup(() => request.abort());
  closeStream();
  account.value = problem.value = uid.value = sessdata.value = "";
  qr.value = undefined; manual.value = false; busy.value = false;
  emit("account", "");
  void readAccount(request.signal);
}, { immediate: true });
onScopeDispose(closeStream);
</script>
<template>
  <div class="bili-inbox text-body-2">
    <template v-if="routeId && store.isSavedGateway(routeId)">
      <div v-if="account" class="d-flex align-center flex-wrap ga-2">
        <span>{{ account }}</span>
        <v-btn variant="text" size="small" :disabled="busy" @click="removeAuthorization">{{ t("移除本机授权") }}</v-btn>
      </div>
      <template v-else>
        <p>{{ t("用手机 B 站扫码登录，登录凭据仅在本机加密保存。") }}</p>
        <p v-if="problem" role="alert">{{ problem }}</p>
        <template v-if="!manual">
          <div v-if="qr?.state === 'waiting' && qr.qrCodeDataUrl" class="qr-panel">
            <img :src="qr.qrCodeDataUrl" :alt="t('B 站登录二维码')" width="192" height="192" />
            <p role="status">{{ qr.scanned ? t("已扫码，请在手机上确认登录。") : t("请用手机 B 站 App 扫码。") }}</p>
            <v-btn variant="text" size="small" :disabled="busy" @click="startQr">{{ t("刷新二维码") }}</v-btn>
          </div>
          <v-btn v-else color="primary" variant="tonal" :loading="busy" @click="startQr">{{ t("扫码登录") }}</v-btn>
          <v-btn variant="text" size="small" :disabled="busy" @click="manual = true">{{ t("改用 Cookie 登录") }}</v-btn>
        </template>
        <v-form v-else class="d-flex flex-column ga-3" @submit.prevent="saveManual">
          <v-text-field density="compact" hide-details="auto" v-model="uid" label="UID" :disabled="busy" />
          <v-text-field density="compact" hide-details="auto" v-model="sessdata" label="SESSDATA" type="password"
            autocomplete="new-password" :disabled="busy" />
          <div class="d-flex flex-wrap ga-2">
            <v-btn type="submit" color="primary" variant="tonal" :loading="busy"
              :disabled="!uid.trim() || !sessdata.trim()">{{ t("验证并保存") }}</v-btn>
            <v-btn variant="text" :disabled="busy" @click="manual = false">{{ t("返回扫码登录") }}</v-btn>
          </div>
        </v-form>
      </template>
      <p v-if="state?.message">{{ state.message }}</p>
    </template>
    <v-btn v-else-if="context?.connectionReady" color="primary" variant="tonal" :loading="store.saving"
      @click="context.connectionReady()">{{ t("添加消息端并继续授权") }}</v-btn>
    <p v-else>{{ t("请先保存消息端。") }}</p>
  </div>
</template>

<style scoped>
.bili-inbox { display: grid; gap: 12px; }
.qr-panel { display: grid; justify-items: center; gap: 8px; }
.qr-panel img { border-radius: 8px; background: #fff; }
</style>

<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { managerEventSource } from "../../../../../ribiwebgui/src/managerApi";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import type { MessageEndpointCardContext } from "../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext";

const props = defineProps<{ context?: MessageEndpointCardContext }>();
const store = useGatewayStore();
const routeId = computed(() => props.context?.routeId ?? store.selectedGateway?.id);
const active = computed(() => props.context?.active !== false);
const loginRequested = computed(() => props.context?.loginRequested === true);
type LoginState = { accountId?: string; loginRequired?: boolean; loggedIn?: boolean; credentialsRetained?: boolean; qrCodeDataUrl?: string;
  qrStatus?: string; loginAttemptId?: string; lastError?: string };
const live = shallowRef<{ routeId: string; state: LoginState | null }>();
const state = computed<LoginState | null | undefined>(() => {
  const id = routeId.value;
  if (!id) return;
  if (live.value?.routeId === id) return live.value.state;
  return store.runtimeFor(id).gatewayStatus?.messageAdapters?.weixin;
});
const qr = computed<string | undefined>(() => state.value?.qrCodeDataUrl || undefined);
const status = computed<string>(() => state.value?.qrStatus || "");
const needsPin = computed(() => status.value.includes("need_verifycode") && !!state.value?.loginAttemptId);
const authorized = computed(() => state.value?.loggedIn || state.value?.credentialsRetained);
const busy = ref(false);
const error = ref("");
const mode = ref<"owner" | "other">("owner");
const pin = ref("");
const pending = ref<"login" | "logout">();
let operationRevision = 0;
let pendingDeadline: ReturnType<typeof setTimeout> | undefined;
let previousState: LoginState | null | undefined;
let openLoginRequested = false;

function finishPending() {
  clearTimeout(pendingDeadline);
  pendingDeadline = undefined;
  previousState = undefined;
  pending.value = undefined;
}

function awaitReadback(action: "login" | "logout") {
  previousState = state.value;
  pending.value = action;
  pendingDeadline = setTimeout(() => {
    error.value = action === "login" ? "暂未获取二维码，请重试。" : "暂未确认退出登录。";
    finishPending();
  }, 30_000);
}
const qrHint = computed(() => {
  if (needsPin.value) return "输入手机微信显示的验证码";
  if (status.value === "real_name_required") return "用本人微信扫码完成实名授权";
  if (status.value === "scaned" || status.value === "scanned" || status.value === "scaned_but_redirect") {
    return "已扫码，请在手机微信确认";
  }
  return "用手机微信扫码并确认";
});

watch(routeId, () => {
  operationRevision++;
  busy.value = false;
  error.value = "";
  mode.value = "owner";
  pin.value = "";
  finishPending();
});

function startRequestedLogin() {
  if (!openLoginRequested || live.value?.routeId !== routeId.value) return;
  openLoginRequested = false;
  if (!authorized.value && !qr.value && !pending.value) {
    mode.value = "owner";
    void request("login");
  }
}

watch([routeId, active, loginRequested], ([id, visible, requested]) => {
  openLoginRequested = Boolean(id && visible && requested);
  startRequestedLogin();
}, { immediate: true });

watch([routeId, active], ([id, visible], _, cleanup) => {
  if (!id || !visible) return;
  let source: EventSource | undefined;
  function close() {
    source?.close();
    source = undefined;
  }
  function visibilityChanged() {
    if (document.hidden) { close(); return; }
    if (source) return;
    const stream = source = managerEventSource(`/api/message/weixin/routes/${encodeURIComponent(id!)}/login/events`);
    stream.addEventListener("weixin_login_status", ({ data }: MessageEvent<string>) => {
      if (source !== stream || routeId.value !== id) return;
      try {
        const result = JSON.parse(data) as { routeId: string; state: LoginState | null };
        if (result.routeId === id) {
          live.value = result;
          startRequestedLogin();
        }
      } catch { /* Ignore malformed observations, preserving the last real state. */ }
    });
    stream.addEventListener("error", () => {
      if (source !== stream || stream.readyState !== stream.CLOSED) return;
      close();
      live.value = { routeId: id!, state: null };
      openLoginRequested = false;
      finishPending();
      error.value = "微信登录状态连接暂不可用，请重新打开设置。";
    });
  }
  document.addEventListener("visibilitychange", visibilityChanged);
  visibilityChanged();
  cleanup(() => {
    close();
    document.removeEventListener("visibilitychange", visibilityChanged);
  });
}, { immediate: true });

watch(state, value => {
  if (!pending.value || !value) return;
  if (pending.value === "login") {
    const newChallenge = value.qrCodeDataUrl && (value.qrCodeDataUrl !== previousState?.qrCodeDataUrl
      || value.loginAttemptId !== previousState?.loginAttemptId);
    const endedWithoutChallenge = value.qrStatus !== previousState?.qrStatus &&
      ["expired", "real_name_failed", "binded_redirect"].includes(value.qrStatus ?? "") && !value.qrCodeDataUrl;
    if (newChallenge || authorized.value || endedWithoutChallenge) {
      if (endedWithoutChallenge && value.qrStatus !== "expired") error.value = value.lastError || "微信绑定未完成，请重试。";
      finishPending();
    }
  } else if (!authorized.value && value.loginRequired) {
    finishPending();
  }
});

onScopeDispose(finishPending);

async function request(action: "login" | "pin" | "logout"): Promise<void> {
  const id = routeId.value;
  if (!id || busy.value || pending.value) return;
  const revision = ++operationRevision;
  busy.value = true;
  error.value = "";
  if (action !== "pin") awaitReadback(action);
  try {
    const body = action === "login" ? { mode: mode.value }
      : action === "pin" ? { pin: pin.value.trim(), attemptId: state.value?.loginAttemptId } : {};
    const response = await fetch(`/api/message/weixin/routes/${encodeURIComponent(id)}/${action}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
    });
    const result = await response.json().catch(() => ({})) as { message?: string };
    if (!response.ok) throw new Error(result.message || `HTTP ${response.status}`);
    if (operationRevision !== revision) return;
    pin.value = "";
  } catch (cause) {
    if (operationRevision === revision) {
      finishPending();
      error.value = userFacingError(cause);
    }
  } finally {
    if (operationRevision === revision) busy.value = false;
  }
}
</script>

<template>
  <div v-if="routeId" class="weixin-login">
    <div v-if="authorized" class="d-flex flex-column align-center ga-2 py-4">
      <v-avatar size="64" color="success" variant="tonal"><v-icon icon="mdi-wechat" /></v-avatar>
      <strong class="text-h6" data-no-i18n>{{ state?.accountId || store.gateways?.find(item => item.id === routeId)?.name || "微信机器人" }}</strong>
      <span class="text-body-2">{{ state?.loggedIn ? "已登录" : "已授权" }}</span>
      <v-btn size="small" variant="text" :loading="busy || pending === 'logout'" @click="request('logout')">退出登录</v-btn>
    </div>

    <div v-else-if="qr" class="weixin-scan">
      <p role="status" class="text-body-2 mb-0">{{ qrHint }}</p>
      <img :src="qr" width="192" height="192" alt="微信机器人登录二维码" />
      <div v-if="needsPin" class="weixin-scan-content">
        <form class="d-flex align-start flex-wrap ga-2" @submit.prevent="request('pin')">
          <v-text-field v-model="pin" label="验证码" type="password" inputmode="numeric" maxlength="16"
            autocomplete="one-time-code" density="compact" hide-details />
          <v-btn type="submit" color="primary" variant="tonal" :loading="busy" :disabled="!pin.trim()">确认</v-btn>
        </form>
      </div>
      <v-btn v-if="loginRequested && mode === 'owner' && !needsPin && status !== 'real_name_required'"
        variant="text" size="small" :disabled="busy || !!pending" @click="mode = 'other'; request('login')">邀请他人绑定</v-btn>
    </div>

    <div v-else-if="loginRequested && (busy || pending)" class="weixin-scan" role="status">
      <v-progress-circular indeterminate color="primary" size="28" />
      <span class="text-body-2">正在获取二维码</span>
    </div>
    <div v-else class="d-flex align-center justify-center flex-wrap ga-2">
      <v-btn color="primary" variant="tonal" prepend-icon="mdi-qrcode-scan" size="small"
        :loading="mode === 'owner' && (busy || pending === 'login')" :disabled="busy || !!pending"
        @click="mode = 'owner'; request('login')">微信扫码登录</v-btn>
      <v-btn variant="text" size="small" :loading="mode === 'other' && (busy || pending === 'login')"
        :disabled="busy || !!pending" @click="mode = 'other'; request('login')">邀请他人绑定</v-btn>
    </div>

    <p v-if="error" role="alert" class="text-error text-body-2 mt-2 mb-0">{{ loginRequested ? "微信登录未完成，请重试。" : error }}</p>
    <p v-else-if="!authorized && status === 'expired'" role="status" class="text-body-2 mt-2 mb-0">二维码已过期</p>
    <p v-else-if="!authorized && !qr && state?.lastError" role="alert" class="text-error text-body-2 mt-2 mb-0">{{ loginRequested ? "微信登录未完成，请重试。" : state.lastError }}</p>
  </div>
</template>

<style scoped>
.weixin-scan {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding-block: 24px;
  gap: 16px;
}

.weixin-scan img {
  display: block;
  max-width: 100%;
  height: auto;
  border-radius: 8px;
  background: white;
}

.weixin-scan-content {
  width: 100%;
  min-width: 0;
}
</style>

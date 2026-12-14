<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "../../../../ribiwebgui/src/i18n/index";
import { useGatewayStore } from "../../../../ribiwebgui/src/stores/gatewayStore";
import type { MessageEndpointCardContext } from "../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext";
const props = defineProps<{ context?: MessageEndpointCardContext }>();
const store = useGatewayStore();
const { t } = useI18n();
const routeId = computed(() => props.context?.routeId || store.selectedGateway?.id || "");
const state = computed(() => store.selectedRuntime.gatewayStatus?.messageAdapters?.["bilibili-inbox"]);
const account = ref(""), problem = ref(""), busy = ref(false);
const uid = ref(""), sessdata = ref("");
const secure = window.isSecureContext;
async function authorize(method: "GET" | "PUT" | "DELETE", signal?: AbortSignal) {
  const id = routeId.value;
  if (!id || !store.isSavedGateway(id) || (method === "PUT" && !secure)) return;
  busy.value = true;
  problem.value = "";
  try {
    const response = await fetch("/api/message/bilibili-inbox/routes/" + encodeURIComponent(id) + "/authorization", {
      method, signal, redirect: "error",
      ...(method === "PUT" ? { headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ uid: uid.value.trim(), sessdata: sessdata.value.trim() }) } : {})
    });
    const result = await response.json();
    if (id !== routeId.value || signal?.aborted) return;
    if (!response.ok || result.code !== 0) throw new Error();
    account.value = result.data?.accountLabel || "";
    uid.value = result.data?.uid || "";
  } catch {
    if (id === routeId.value && !signal?.aborted) problem.value = t("请检查账号、授权和连接。");
  } finally {
    if (id === routeId.value && !signal?.aborted) { busy.value = false; sessdata.value = ""; }
  }
}
watch(routeId, (_, __, cleanup) => {
  const request = new AbortController();
  cleanup(() => request.abort());
  account.value = problem.value = uid.value = sessdata.value = "";
  busy.value = false;
  void authorize("GET", request.signal);
}, { immediate: true });
</script>
<template>
  <div class="d-flex flex-column ga-3">
    <p>{{ t("仅接收新私信、赞、回复和 @。请在本机或 HTTPS 页面授权，登录凭据仅在本机加密保存。") }}</p>
    <p v-if="state?.message">{{ state.message }}</p>
    <p v-if="problem" role="alert">{{ problem }}</p>
    <template v-if="routeId && store.isSavedGateway(routeId)">
      <div v-if="account">{{ account }} <v-btn variant="text" :disabled="busy" @click="authorize('DELETE')">{{ t("移除本机授权") }}</v-btn></div>
      <v-form v-if="secure" @submit.prevent="authorize('PUT')">
        <v-text-field v-model="uid" label="UID" :disabled="busy" />
        <v-text-field v-model="sessdata" label="SESSDATA" type="password" autocomplete="new-password" :disabled="busy" />
        <v-btn type="submit" :loading="busy" :disabled="!uid.trim() || !sessdata.trim()">{{ t("验证并保存") }}</v-btn>
      </v-form>
    </template>
    <p v-else>{{ t("请先保存消息端。") }}</p>
  </div>
</template>

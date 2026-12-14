<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { useGatewayStore } from "../../../../ribiwebgui/src/stores/gatewayStore";
import { useI18n } from "../../../../ribiwebgui/src/i18n/index";
import type { MessageEndpointCardContext } from "../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext";
import MessageEndpointDependencyPanel from "../../../../ribiwebgui/src/messageEndpoints/MessageEndpointDependencyPanel.vue";
import { publishedHttpCallbackUrl } from "../../../../ribiwebgui/src/webhookRuntimeEndpoint";

const props = defineProps<{ context?: MessageEndpointCardContext }>();
const { t } = useI18n();
const store = useGatewayStore();
const type = "facebook-messenger";
const gateway = computed(() => store.selectedGateway);
const saved = computed(() => Boolean(gateway.value && store.isSavedGateway(gateway.value.id)));
const routeId = computed(() => props.context?.routeId || gateway.value?.id || "");
const settings = computed(() => (gateway.value ?? {}) as unknown as {
  facebookMessengerWebhookPort?: number;
  facebookMessengerWebhookPath?: string;
});
const runtime = computed(() => store.selectedRuntime);
const state = computed(() => runtime.value.gatewayStatus?.messageAdapters?.[type]);
const callback = computed(() => publishedHttpCallbackUrl(runtime.value, type,
  settings.value.facebookMessengerWebhookPath?.trim() || "/facebook-messenger"));
const fields = reactive({ pageId: "", accessToken: "", appSecret: "", verifyToken: "" });
const account = ref<{ pageId: string; accountLabel: string } | null>(null);
const editing = ref(false);
const busy = ref(false);
const error = ref("");
const accessible = computed(() => saved.value && routeId.value === gateway.value?.id);

function clearFields(): void {
  fields.pageId = "";
  fields.accessToken = "";
  fields.appSecret = "";
  fields.verifyToken = "";
}

async function load(method = "GET", signal?: AbortSignal): Promise<void> {
  const id = routeId.value;
  if (!accessible.value || (busy.value && method !== "GET")) return;
  busy.value = true;
  error.value = "";
  try {
    const response = await fetch(`/api/message/facebook-messenger/routes/${encodeURIComponent(id)}/authorization`, {
      method, signal,
      ...(method === "PUT" ? { headers: { "content-type": "application/json" }, body: JSON.stringify(fields) } : {})
    });
    const result = await response.json();
    if (!response.ok || result?.code !== 0) throw new Error(result?.message || t("Facebook Messenger 授权请求失败"));
    if (routeId.value !== id || signal?.aborted) return;
    account.value = result.data;
    clearFields();
    editing.value = false;
    if (method !== "GET") void props.context?.refreshScan?.();
  } catch (failure) {
    if (routeId.value === id && !signal?.aborted) {
      error.value = failure instanceof Error ? failure.message : t("Facebook Messenger 授权请求失败");
    }
  } finally {
    if (routeId.value === id && !signal?.aborted) busy.value = false;
  }
}

watch([routeId, accessible], (_current, _old, onCleanup) => {
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  clearFields();
  account.value = null;
  editing.value = false;
  error.value = "";
  busy.value = false;
  void load("GET", controller.signal);
}, { immediate: true });

function start(): void {
  clearFields();
  fields.pageId = account.value?.pageId ?? "";
  editing.value = true;
}

function cancel(): void {
  clearFields();
  editing.value = false;
}
</script>

<template>
  <div v-if="gateway">
    <div class="catalog-param-grid">
      <v-text-field v-model.number="settings.facebookMessengerWebhookPort" type="number" min="0" max="65535"
        :label="t('回调端口')" placeholder="0" density="compact" hide-details @update:model-value="store.touch()" />
      <v-text-field v-model="settings.facebookMessengerWebhookPath" :label="t('回调路径')"
        placeholder="/facebook-messenger" density="compact" hide-details @update:model-value="store.touch()" />
    </div>
    <div v-if="callback" class="status-row"><span>{{ t("本机回调地址") }}</span><b>{{ callback }}</b></div>
    <p v-if="state?.message" class="text-body-2 mt-2">{{ state.message }}</p>
    <p v-if="!accessible" class="text-body-2 mt-2">{{ t("保存消息端后配置 Facebook 主页授权。") }}</p>
    <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mt-2">{{ error }}</v-alert>
    <div v-if="accessible">
      <div v-if="account" class="status-row">
        <span>{{ t("已核对的 Facebook 主页") }}</span>
        <b>{{ account.accountLabel || account.pageId }}</b>
      </div>
      <v-form v-if="editing" @submit.prevent="load('PUT')">
        <div class="catalog-param-grid mt-3">
          <v-text-field v-model="fields.pageId" label="Page ID" density="compact" :disabled="busy" />
          <v-text-field v-model="fields.accessToken" type="password" autocomplete="new-password"
            label="Page Access Token" density="compact" :disabled="busy" />
          <v-text-field v-model="fields.appSecret" type="password" autocomplete="new-password"
            label="App Secret" density="compact" :disabled="busy" />
          <v-text-field v-model="fields.verifyToken" type="password" autocomplete="new-password"
            label="Webhook Verify Token" density="compact" :disabled="busy" />
        </div>
        <v-btn type="submit" variant="tonal" class="mr-2" :loading="busy"
          :disabled="!fields.pageId || !fields.accessToken || !fields.appSecret || !fields.verifyToken">{{ t("验证并保存") }}</v-btn>
        <v-btn variant="text" :disabled="busy" @click="cancel">{{ t("取消") }}</v-btn>
      </v-form>
      <div v-else class="d-flex flex-wrap ga-2 mt-2">
        <v-btn variant="tonal" :disabled="busy" @click="start">{{ t(account ? "更新授权" : "配置授权") }}</v-btn>
        <v-btn v-if="account" variant="text" :disabled="busy" @click="load('DELETE')">{{ t("移除本机授权") }}</v-btn>
        <v-btn href="https://developers.facebook.com/docs/messenger-platform/getting-started/" target="_blank"
          rel="noopener noreferrer" variant="text">{{ t("打开 Messenger 接入指南") }}</v-btn>
      </div>
    </div>
    <MessageEndpointDependencyPanel :scan="context?.scan" :loading="context?.scanLoading"
      :error="context?.scanError" @refresh="context?.refreshScan?.()" />
  </div>
</template>

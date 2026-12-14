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
const type = "tiktok-business";
const gateway = computed(() => store.selectedGateway);
const saved = computed(() => Boolean(gateway.value && store.isSavedGateway(gateway.value.id)));
const routeId = computed(() => props.context?.routeId || gateway.value?.id || "");
const settings = computed(() => (gateway.value ?? {}) as unknown as {
  tikTokBusinessWebhookPort?: number;
  tikTokBusinessWebhookPath?: string;
});
const runtime = computed(() => store.selectedRuntime);
const state = computed(() => runtime.value.gatewayStatus?.messageAdapters?.[type]);
const callback = computed(() => publishedHttpCallbackUrl(runtime.value, type,
  settings.value.tikTokBusinessWebhookPath?.trim() || "/tiktok-business"));
const fields = reactive({ businessId: "", accessToken: "", appSecret: "", appId: "" });
const account = ref<{ businessId: string; accountLabel: string } | null>(null);
const editing = ref(false);
const busy = ref(false);
const error = ref("");
const accessible = computed(() => saved.value && routeId.value === gateway.value?.id);

function clearFields(): void {
  fields.businessId = "";
  fields.accessToken = "";
  fields.appSecret = "";
  fields.appId = "";
}

async function load(method = "GET", signal?: AbortSignal): Promise<void> {
  const id = routeId.value;
  if (!accessible.value || (busy.value && method !== "GET")) return;
  busy.value = true;
  error.value = "";
  try {
    const response = await fetch(`/api/message/tiktok-business/routes/${encodeURIComponent(id)}/authorization`, {
      method, signal,
      ...(method === "PUT" ? { headers: { "content-type": "application/json" }, body: JSON.stringify(fields) } : {})
    });
    const result = await response.json();
    if (!response.ok || result?.code !== 0) throw new Error(result?.message || t("TikTok Business 授权请求失败"));
    if (routeId.value !== id || signal?.aborted) return;
    account.value = result.data;
    clearFields();
    editing.value = false;
    if (method !== "GET") void props.context?.refreshScan?.();
  } catch (failure) {
    if (routeId.value === id && !signal?.aborted) {
      error.value = failure instanceof Error ? failure.message : t("TikTok Business 授权请求失败");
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
  fields.businessId = account.value?.businessId ?? "";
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
      <v-text-field v-model.number="settings.tikTokBusinessWebhookPort" type="number" min="0" max="65535"
        :label="t('回调端口')" placeholder="0" density="compact" hide-details @update:model-value="store.touch()" />
      <v-text-field v-model="settings.tikTokBusinessWebhookPath" :label="t('回调路径')"
        placeholder="/tiktok-business" density="compact" hide-details @update:model-value="store.touch()" />
    </div>
    <div v-if="callback" class="status-row"><span>{{ t("本机回调地址") }}</span><b>{{ callback }}</b></div>
    <p v-if="state?.message" class="text-body-2 mt-2">{{ state.message }}</p>
    <p v-if="!accessible" class="text-body-2 mt-2">{{ t("保存消息端后配置 TikTok 企业号授权。") }}</p>
    <v-alert v-if="error" type="error" variant="tonal" density="compact" class="mt-2">{{ error }}</v-alert>
    <div v-if="accessible">
      <div v-if="account" class="status-row">
        <span>{{ t("已核对的 TikTok 企业号") }}</span>
        <b>{{ account.accountLabel || account.businessId }}</b>
      </div>
      <v-form v-if="editing" @submit.prevent="load('PUT')">
        <div class="catalog-param-grid mt-3">
          <v-text-field v-model="fields.businessId" label="Business ID" density="compact" :disabled="busy" />
          <v-text-field v-model="fields.accessToken" type="password" autocomplete="new-password"
            label="Access Token" density="compact" :disabled="busy" />
          <v-text-field v-model="fields.appSecret" type="password" autocomplete="new-password"
            label="App Secret" density="compact" :disabled="busy" />
          <v-text-field v-model="fields.appId" label="App ID" density="compact" :disabled="busy" />
        </div>
        <v-btn type="submit" variant="tonal" class="mr-2" :loading="busy"
          :disabled="!fields.businessId || !fields.accessToken || !fields.appSecret || !fields.appId">{{ t("验证并保存") }}</v-btn>
        <v-btn variant="text" :disabled="busy" @click="cancel">{{ t("取消") }}</v-btn>
      </v-form>
      <div v-else class="d-flex flex-wrap ga-2 mt-2">
        <v-btn variant="tonal" :disabled="busy" @click="start">{{ t(account ? "更新授权" : "配置授权") }}</v-btn>
        <v-btn v-if="account" variant="text" :disabled="busy" @click="load('DELETE')">{{ t("移除本机授权") }}</v-btn>
        <v-btn href="https://business-api.tiktok.com/portal/docs/business-messaging-api-get-started/v1.3" target="_blank"
          rel="noopener noreferrer" variant="text">{{ t("打开 TikTok Business 接入指南") }}</v-btn>
      </div>
    </div>
    <MessageEndpointDependencyPanel :scan="context?.scan" :loading="context?.scanLoading"
      :error="context?.scanError" @refresh="context?.refreshScan?.()" />
  </div>
</template>

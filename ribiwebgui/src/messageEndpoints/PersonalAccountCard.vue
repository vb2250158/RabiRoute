<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "../i18n/index";
import { useGatewayStore } from "../stores/gatewayStore";
import type { MessageEndpointCardContext } from "./messageEndpointCardContext";
import MessageEndpointDependencyPanel from "./MessageEndpointDependencyPanel.vue";

const props = defineProps<{ platform: "douyin" | "xiaohongshu"; context?: MessageEndpointCardContext }>();
const { t } = useI18n();
const store = useGatewayStore();
const gateway = computed(() => store.selectedGateway as Record<string, unknown> | undefined);
function field(name: string) {
  const key = computed(() => props.platform + "Personal" + name);
  return computed({
    get: () => String(gateway.value?.[key.value] || ""),
    set: (value: string | null) => {
      if (!gateway.value) return;
      gateway.value[key.value] = name === "Port" ? Number(value || 0) : String(value ?? "").trim();
      store.touch();
    }
  });
}
const account = field("Account");
const port = field("Port");
const alias = field("CredentialRef");
const valid = computed(() => /^[a-zA-Z0-9\u4e00-\u9fff][a-zA-Z0-9\u4e00-\u9fff_-]{0,63}$/u.test(account.value));
const connected = computed(() => store.selectedRuntime.gatewayStatus?.messageAdapters?.[props.platform + "-personal"]?.connected);
const link = computed(() => valid.value ? "#/social-publish?" + new URLSearchParams({
  platform: props.platform, account: account.value
}).toString() : undefined);
const useBridge = computed(() => !!(port.value || alias.value));
</script>

<template>
  <div v-if="gateway">
    <p class="text-body-2 mb-3">{{ t("个人号独立登录，发布前请核对账号。") }}</p>
    <div class="d-flex align-start flex-wrap ga-3">
      <v-text-field v-model="account" class="flex-grow-1" density="compact" :label="t('账号别名')" maxlength="64"
        :rules="[() => valid || t('使用 1–64 位中文、字母或数字，可在中间加入连字符和下划线。')]" />
      <v-btn color="primary" variant="tonal" prepend-icon="mdi-open-in-new" :href="link" target="_blank" rel="noopener"
        :disabled="!valid">{{ t("登录与投稿") }}</v-btn>
    </div>
    <v-divider class="my-3" />
    <div class="d-flex align-center flex-wrap ga-2">
      <strong>{{ t("私信桥接（可选）") }}</strong>
      <v-chip v-if="useBridge" size="small" :color="connected ? 'success' : 'default'">
        {{ t(connected ? "私信桥接已连接" : "私信桥接未连接") }}
      </v-chip>
    </div>
    <p class="text-body-2 my-2">{{ t("在本机桥接工具中转交私信，回复需到原平台确认。只投稿可留空。") }}</p>
    <div class="catalog-param-grid">
      <v-text-field v-model="port" :label="t('端口')" type="number" min="1024" max="65535" placeholder="43283"
        density="compact" :rules="[() => !useBridge || (Number.isInteger(+port) && +port >= 1024 && +port <= 65535) || t('仅支持 1024–65535。')]" />
      <v-text-field v-model="alias" :label="t('凭据引用')" :hint="t('只填引用名，请勿粘贴密钥。')" persistent-hint
        placeholder="MYNAME" maxlength="48" density="compact"
        :rules="[() => !useBridge || /^[A-Z][A-Z0-9_]{0,47}$/.test(alias) || t('以大写字母开头，最多 48 位大写字母、数字和下划线。')]" />
    </div>
    <MessageEndpointDependencyPanel :scan="context?.scan" :loading="context?.scanLoading"
      :error="context?.scanError" @refresh="context?.refreshScan?.()" />
  </div>
</template>

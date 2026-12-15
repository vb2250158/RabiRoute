<script setup lang="ts">
import MailLogin from "./MailLogin.vue";
import { computed } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { applyAdapterDefaults } from "../../../../../ribiwebgui/src/utils/gatewayHelpers";
import MessageEndpointDependencyPanel from "../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointDependencyPanel.vue";

const store = useGatewayStore();

const runtime = computed(() => store.selectedRuntime);

const gateway = computed(() => store.selectedGateway);

/** 字段由本端 route-config.json 声明，宿主把它们叠加到路由配置上。 */
type EmailGatewayFields = {
  emailSmtpHost?: string;
  emailSmtpPort?: number;
  emailSmtpSecure?: boolean;
  emailImapHost?: string;
  emailImapPort?: number;
  emailUsername?: string;
  emailPassword?: string;
  emailOAuthRef?: string;
  emailFrom?: string;
  emailDisplayName?: string;
};

const fields = computed(() => (gateway.value ?? {}) as unknown as EmailGatewayFields);

const emailState = computed(() => (
  runtime.value?.gatewayStatus?.messageAdapters?.email
  || runtime.value?.gatewayStatus?.email
  || {}
) as Record<string, any>);

const enabled = computed(() => {
  const route = (gateway.value ?? {}) as unknown as {
    messageAdapters?: readonly string[];
    messageAdapterType?: string;
  };
  if (Array.isArray(route.messageAdapters) && route.messageAdapters.includes("email")) return true;
  return route.messageAdapterType === "email";
});

const transportConnected = computed(() => emailState.value.connected === true);

const authenticated = computed(() => emailState.value.authenticated === true);

const configured = computed(() => Boolean(
  fields.value.emailSmtpHost?.trim()
  && fields.value.emailImapHost?.trim()
  && fields.value.emailUsername?.trim()
  && (fields.value.emailOAuthRef || fields.value.emailPassword?.trim())
));

const canSend = computed(() => enabled.value && configured.value && transportConnected.value && authenticated.value);

const statusError = computed(() => emailState.value.status === "error"
  ? String(emailState.value.lastError || emailState.value.message || "")
  : "");

function touch(): void { if (gateway.value) applyAdapterDefaults(gateway.value); store.touch(); }

function setPort(key: "emailSmtpPort" | "emailImapPort", value: string | number | null, fallback: number): void {
  const numeric = Number(value);
  fields.value[key] = Number.isFinite(numeric) && numeric > 0 && numeric <= 65535 ? Math.trunc(numeric) : fallback;
  touch();
}

const endpointProps = defineProps<{ context?: import("../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext").MessageEndpointCardContext }>();
const context = computed(() => endpointProps.context);
</script>
<template>
  <MailLogin v-if="context?.loginRequested" :context="context" />
  <div v-else-if="gateway">
    <p class="text-body-2 mb-2">SMTP 端口 465 使用直连 TLS，587 请关闭直连以使用 STARTTLS。</p>
    <div class="catalog-param-grid">
      <v-text-field :model-value="fields.emailSmtpHost" label="SMTP 服务器" density="compact" hide-details
        placeholder="smtp.example.com"
        @update:model-value="value => { fields.emailSmtpHost = value; touch(); }" />
      <v-text-field :model-value="fields.emailSmtpPort ?? 465" label="SMTP 端口" type="number"
        min="1" max="65535" density="compact" hide-details
        @update:model-value="value => setPort('emailSmtpPort', value, 465)" />
      <v-switch :model-value="fields.emailSmtpSecure !== false" label="SMTP 直连 TLS" density="compact" hide-details
        @update:model-value="value => { fields.emailSmtpSecure = Boolean(value); touch(); }" />
      <v-text-field :model-value="fields.emailImapHost" label="IMAP 服务器" density="compact" hide-details
        placeholder="imap.example.com"
        @update:model-value="value => { fields.emailImapHost = value; touch(); }" />
      <v-text-field :model-value="fields.emailImapPort ?? 993" label="IMAP 端口" type="number"
        min="1" max="65535" density="compact" hide-details
        @update:model-value="value => setPort('emailImapPort', value, 993)" />
      <v-text-field :model-value="fields.emailUsername" label="邮箱账号" density="compact" hide-details
        autocomplete="off" placeholder="you@example.com"
        @update:model-value="value => { fields.emailUsername = value; touch(); }" />
      <v-text-field :model-value="fields.emailPassword" label="邮箱密码或授权码" type="password"
        density="compact" hide-details autocomplete="off"
        @update:model-value="value => { fields.emailPassword = value; touch(); }" />
      <v-text-field :model-value="fields.emailFrom" label="发件人地址（留空使用邮箱账号）" density="compact" hide-details
        placeholder="you@example.com"
        @update:model-value="value => { fields.emailFrom = value; touch(); }" />
      <v-text-field :model-value="fields.emailDisplayName" label="发件人显示名（可留空）" density="compact" hide-details
        @update:model-value="value => { fields.emailDisplayName = value; touch(); }" />
    </div>
    <div class="d-flex flex-column ga-1 text-body-2 mt-3">
      <div class="d-flex justify-space-between ga-3">
        <span class="text-medium-emphasis">已启用</span>
        <b>{{ enabled ? "已启用" : "未启用" }}</b>
      </div>
      <div class="d-flex justify-space-between ga-3">
        <span class="text-medium-emphasis">传输已连接</span>
        <b>{{ transportConnected ? "已连接" : "未连接" }}</b>
      </div>
      <div class="d-flex justify-space-between ga-3">
        <span class="text-medium-emphasis">已鉴权</span>
        <b>{{ authenticated ? "已鉴权" : "未鉴权" }}</b>
      </div>
      <div class="d-flex justify-space-between ga-3">
        <span class="text-medium-emphasis">可外发</span>
        <b>{{ canSend ? "可外发" : "不可外发" }}</b>
      </div>
    </div>
    <p v-if="emailState.message" class="text-body-2 mt-2 mb-0">{{ emailState.message }}</p>
    <p v-if="emailState.lastMessageAt" class="text-body-2 mb-0">
      最近消息：{{ emailState.lastMessageAt }}（累计 {{ emailState.messageCount ?? 0 }} 条）
    </p>
    <v-alert v-if="statusError" type="error" variant="tonal" density="compact" class="mt-2">
      {{ statusError }}
    </v-alert>
    <MessageEndpointDependencyPanel :scan="context?.scan" :loading="context?.scanLoading"
      :error="context?.scanError" @refresh="context?.refreshScan?.()" />
  </div>
</template>

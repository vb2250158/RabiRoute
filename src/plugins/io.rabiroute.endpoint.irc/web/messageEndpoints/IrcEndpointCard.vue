<script setup lang="ts">
import { computed } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { applyAdapterDefaults } from "../../../../../ribiwebgui/src/utils/gatewayHelpers";
import MessageEndpointDependencyPanel from "../../../../../ribiwebgui/src/messageEndpoints/MessageEndpointDependencyPanel.vue";

const store = useGatewayStore();

const runtime = computed(() => store.selectedRuntime);

const gateway = computed(() => store.selectedGateway);

/** 这七个字段由本端 route-config.json 声明，宿主把它们叠加到路由配置上。 */
type IrcGatewayFields = {
  ircHost?: string;
  ircPort?: number;
  ircTls?: boolean;
  ircNick?: string;
  ircChannels?: string;
  ircServerPassword?: string;
  ircNickPassword?: string;
};

const fields = computed(() => (gateway.value ?? {}) as unknown as IrcGatewayFields);

const ircState = computed(() => (
  runtime.value?.gatewayStatus?.messageAdapters?.irc
  || runtime.value?.gatewayStatus?.irc
  || {}
) as Record<string, any>);

const enabled = computed(() => {
  const route = (gateway.value ?? {}) as unknown as {
    messageAdapters?: readonly string[];
    messageAdapterType?: string;
  };
  if (Array.isArray(route.messageAdapters) && route.messageAdapters.includes("irc")) return true;
  return route.messageAdapterType === "irc";
});

const transportConnected = computed(() => ircState.value.connected === true);

const authenticated = computed(() => ircState.value.authenticated === true);

const canSend = computed(() => enabled.value
  && Boolean(fields.value.ircHost?.trim())
  && Boolean(fields.value.ircNick?.trim())
  && transportConnected.value
  && authenticated.value);

const statusError = computed(() => ircState.value.status === "error"
  ? String(ircState.value.lastError || ircState.value.message || "")
  : "");

function touch(): void { if (gateway.value) applyAdapterDefaults(gateway.value); store.touch(); }

function setPort(value: string | number | null): void {
  const numeric = Number(value);
  fields.value.ircPort = Number.isFinite(numeric) && numeric > 0
    ? Math.min(Math.trunc(numeric), 65535)
    : (fields.value.ircTls ? 6697 : 6667);
  touch();
}

/** 切换 TLS 时只在端口仍是另一档默认值的情况下跟随，避免覆盖用户手填的端口。 */
function setTls(value: unknown): void {
  const next = value === true;
  const current = Number(fields.value.ircPort ?? 0);
  fields.value.ircTls = next;
  if (current === 6667 && next) fields.value.ircPort = 6697;
  if (current === 6697 && !next) fields.value.ircPort = 6667;
  touch();
}

const endpointProps = defineProps<{ context?: import("../../../../../ribiwebgui/src/messageEndpoints/messageEndpointCardContext").MessageEndpointCardContext }>();
const context = computed(() => endpointProps.context);
</script>
<template>
  <div v-if="gateway">
    <p class="text-body-2 mb-2">填入 IRC 服务器地址、昵称和频道；服务器要求密码时再填服务器密码。</p>
    <div class="catalog-param-grid">
      <v-text-field :model-value="fields.ircHost" label="服务器地址" density="compact" hide-details
        placeholder="irc.example.org"
        @update:model-value="value => { fields.ircHost = value; touch(); }" />
      <v-text-field :model-value="fields.ircPort ?? 6667" label="端口" type="number"
        min="1" max="65535" density="compact" hide-details @update:model-value="setPort" />
      <v-switch :model-value="fields.ircTls === true" label="使用 TLS" color="primary" density="compact"
        hide-details @update:model-value="setTls" />
      <v-text-field :model-value="fields.ircNick" label="昵称" density="compact" hide-details autocomplete="off"
        @update:model-value="value => { fields.ircNick = value; touch(); }" />
      <v-text-field :model-value="fields.ircChannels" label="频道列表" density="compact" hide-details
        placeholder="用逗号分隔，例如 #rabi,#general"
        @update:model-value="value => { fields.ircChannels = value; touch(); }" />
      <v-text-field :model-value="fields.ircServerPassword" label="服务器密码" type="password"
        density="compact" hide-details autocomplete="off" placeholder="可留空"
        @update:model-value="value => { fields.ircServerPassword = value; touch(); }" />
      <v-text-field :model-value="fields.ircNickPassword" label="NickServ 密码" type="password"
        density="compact" hide-details autocomplete="off" placeholder="可留空；注册后自动 IDENTIFY"
        @update:model-value="value => { fields.ircNickPassword = value; touch(); }" />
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
    <p v-if="ircState.message" class="text-body-2 mt-2 mb-0">{{ ircState.message }}</p>
    <p v-if="ircState.lastMessageAt" class="text-body-2 mb-0">
      最近消息：{{ ircState.lastMessageAt }}（累计 {{ ircState.messageCount ?? 0 }} 条）
    </p>
    <v-alert v-if="statusError" type="error" variant="tonal" density="compact" class="mt-2">
      {{ statusError }}
    </v-alert>
    <MessageEndpointDependencyPanel :scan="context?.scan" :loading="context?.scanLoading"
      :error="context?.scanError" @refresh="context?.refreshScan?.()" />
  </div>
</template>

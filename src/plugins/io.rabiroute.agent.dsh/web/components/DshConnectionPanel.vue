<script setup lang="ts">
import SettingsHelp from "../../../../../ribiwebgui/src/components/SettingsHelp.vue";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { AgentAdapterCardContext } from "../../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext";
import { createDshConnectionClient, dshConnectionLabel, isLocalDshSetupPage, type DshConnection } from "../../../../../ribiwebgui/src/dshConnectionClient";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";

const props = defineProps<{ context: AgentAdapterCardContext }>();
const store = useGatewayStore();
const gateway = computed(() => store.selectedGateway?.id === props.context.routeId ? store.selectedGateway : undefined);
const baseUrl = computed(() => gateway.value?.dshBaseUrl);
const discoveredAddresses = computed(() => props.context.scanState.agents.dsh?.endpoints?.map(endpoint => endpoint.url) ?? []);
const client = createDshConnectionClient();
const localSetup = isLocalDshSetupPage(window.location);
const launchUrl = ref("");
const showLoginLink = ref(false);
const endpoints = ref<DshConnection[]>([]);
const connection = ref<DshConnection>();
const busy = ref(false);
const error = ref("");
const notice = ref("");
const confirmDisconnect = ref("");
let alive = true;
onBeforeUnmount(() => { alive = false; launchUrl.value = ""; });
function updateBaseUrl(value: string | null) {
  if (!gateway.value) return;
  gateway.value.dshBaseUrl = value ?? "";
  props.context.touch();
}
async function refresh() {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const address = baseUrl.value;
    const rows = await client.list();
    const status = address ? await client.status(address) : undefined;
    if (alive && gateway.value) { endpoints.value = rows; connection.value = status; }
  } catch (cause) { if (alive) error.value = cause instanceof Error ? cause.message : "无法读取连接状态，请稍后刷新。"; }
  finally { if (alive) busy.value = false; }
}
function selectOrigin(value: string | null) {
  if (!value || busy.value) return;
  updateBaseUrl(value);
  connection.value = endpoints.value.find(row => row.baseUrl === value);
  notice.value = "已选择地址。请点击刷新连接状态，或使用页面原有的扫描按钮获取会话。";
}
async function connect() {
  if (busy.value || !localSetup) return;
  busy.value = true; error.value = ""; notice.value = "";
  try {
    const result = await client.connect(showLoginLink.value && launchUrl.value.trim()
      ? { launchUrl: launchUrl.value.trim() } : { baseUrl: baseUrl.value });
    if (!alive || !gateway.value) return;
    connection.value = result;
    endpoints.value = [...endpoints.value.filter(row => row.baseUrl !== result.baseUrl), result];
    updateBaseUrl(result.baseUrl);
    showLoginLink.value = false;
    notice.value = result.state === "connected"
      ? "连接验证通过，授权已保存。请点击页面原有的扫描按钮获取会话；已有会话绑定未更改。"
      : "连接尚未就绪。请确认 DSH 已启动，并使用当前登录链接重新连接。";
  } catch (cause) { if (alive) { showLoginLink.value = true; error.value = cause instanceof Error ? cause.message : "连接失败，请刷新状态。"; } }
  finally { launchUrl.value = ""; if (alive) busy.value = false; }
}
async function disconnect() {
  const target = confirmDisconnect.value;
  if (busy.value || !localSetup || !target || target !== baseUrl.value) { confirmDisconnect.value = ""; return; }
  busy.value = true; error.value = ""; notice.value = "";
  try {
    await client.disconnect(target);
    if (!alive) return;
    if (baseUrl.value === target) connection.value = { baseUrl: target, state: "disconnected" };
    endpoints.value = endpoints.value.filter(row => row.baseUrl !== target);
    notice.value = "已移除 RabiRoute 保存的授权。DSH 会话和现有会话绑定未删除。";
    confirmDisconnect.value = "";
  } catch (cause) { if (alive) error.value = cause instanceof Error ? cause.message : "操作失败，请刷新状态。"; }
  finally { launchUrl.value = ""; if (alive) busy.value = false; }
}
onMounted(refresh);
</script>

<template>
  <v-combobox v-if="gateway" :model-value="baseUrl" :items="discoveredAddresses"
    label="DSH 地址" hide-details data-no-i18n class="mb-3" :disabled="busy" @update:model-value="updateBaseUrl">
    <template #append-inner>
      <SettingsHelp text="留空时从本机 DSH 启动日志自动发现。修改后请重新验证连接，再扫描会话。" />
      <v-progress-circular v-if="context.scanState.loading" size="16" width="2" indeterminate />
      <v-btn v-else icon="mdi-refresh" size="x-small" variant="text" aria-label="按当前地址扫描" @click.stop="context.refreshScan()" />
    </template>
  </v-combobox>
  <v-card variant="outlined" class="mb-3" aria-label="DSH 连接">
    <v-card-title class="d-flex flex-wrap align-center ga-2">
      <span>连接 DSH</span>
      <SettingsHelp text="授权立即加密保存到运行 RabiRoute 的电脑，重启后可沿用。授权过期、地址变更或 DSH 撤销认证后需重新连接。" />
      <v-chip size="small">{{ dshConnectionLabel(connection?.baseUrl === baseUrl ? connection?.state : undefined) }}</v-chip>
    </v-card-title>
    <v-card-text>
      <v-alert v-if="localSetup" type="warning" variant="tonal" class="mb-3">连接将允许 RabiRoute 访问此 DSH 的完整 Web 会话功能，包括读取会话和提交任务，并非仅发送消息。只连接你信任的本机 DSH。</v-alert>
      <v-alert v-if="!localSetup" type="info" variant="tonal" class="mb-3">
        请在运行 RabiRoute 的电脑上打开本机控制台，完成 DSH 授权。
      </v-alert>
      <v-autocomplete v-if="endpoints.length" hide-details class="mb-3" :model-value="baseUrl" :items="endpoints" item-title="baseUrl" item-value="baseUrl" label="已保存的 DSH 地址" :disabled="busy" @update:model-value="selectOrigin" />
      <template v-if="localSetup">
        <template v-if="showLoginLink">
          <p class="mb-2">没有有效登录时，粘贴 DSH 提供的当前登录链接。链接包含访问凭据，请勿分享；提交后此输入会清空。</p>
          <v-text-field v-model="launchUrl" type="password" label="DSH 登录链接" autocomplete="off" :spellcheck="false" :disabled="busy" @keydown.enter.prevent="(launchUrl.trim() || baseUrl) && connect()" />
        </template>
        <SettingsHelp text="优先复用已保存的授权，也支持当前浏览器在同一主机名下的 DSH 登录状态。" />
        <v-btn color="primary" prepend-icon="mdi-connection" :disabled="busy || !(baseUrl || (showLoginLink && launchUrl.trim()))" :loading="busy" @click="connect()">连接 DSH</v-btn>
        <v-btn variant="text" :disabled="busy" @click="showLoginLink = !showLoginLink; launchUrl = ''">{{ showLoginLink ? '收起登录链接' : '使用登录链接连接' }}</v-btn>
        <p v-if="!baseUrl" class="mt-2">填写 DSH 地址，或使用登录链接连接。</p>
      </template>
      <v-btn variant="text" prepend-icon="mdi-refresh" :disabled="busy" @click="refresh">刷新连接状态</v-btn>
      <p v-if="connection?.expiresAt && connection.baseUrl === baseUrl" class="mt-2">授权有效期至 {{ new Date(connection.expiresAt).toLocaleString() }}。过期后请重新连接。</p>
      <v-alert v-if="error" type="error" variant="tonal" class="mt-3" role="alert">{{ error }}</v-alert>
      <v-alert v-if="notice" type="info" variant="tonal" class="mt-3" role="status">{{ notice }}</v-alert>
      <v-btn v-if="localSetup && baseUrl" variant="text" class="mt-2" :disabled="busy" @click="confirmDisconnect = baseUrl || ''">移除保存的授权</v-btn>
      <v-alert v-if="confirmDisconnect && confirmDisconnect === baseUrl" type="warning" variant="tonal" class="mt-2">
        仅移除 {{ confirmDisconnect }} 在 RabiRoute 保存的授权，不会删除 DSH 会话或退出其他已登录的客户端。后续投递需要重新授权。
        <div class="mt-2"><v-btn :disabled="busy" @click="disconnect">确认移除</v-btn><v-btn variant="text" :disabled="busy" @click="confirmDisconnect = ''">取消</v-btn></div>
      </v-alert>
    </v-card-text>
  </v-card>
</template>

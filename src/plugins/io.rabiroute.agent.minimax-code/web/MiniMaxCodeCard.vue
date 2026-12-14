<script setup lang="ts">
import { computed, onMounted } from "vue";
import type { AgentAdapterCardContext } from "../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext";
import { useI18n } from "../../../../ribiwebgui/src/i18n";
import { useGatewayStore } from "../../../../ribiwebgui/src/stores/gatewayStore";

const props = defineProps<{ context: AgentAdapterCardContext }>();
const { t } = useI18n();
const store = useGatewayStore();
const docs = "https://github.com/MiniMax-AI/minimax-code/blob/main/docs/installation.md";
type MiniMaxBinding = { minimaxCodeSessionId?: string; minimaxCodeSessionName?: string; minimaxCodeCwd?: string };
const binding = computed(() => store.gateways.find(route => route.id === props.context.routeId) as MiniMaxBinding | undefined);
const scan = computed(() => props.context.scanState.agents.minimaxCode);
const executable = computed(() => scan.value?.installCandidates?.find(candidate => candidate.label !== "MiniMax Code Desktop" && candidate.path)?.path);
const workspaces = computed(() => [...new Set((scan.value?.projects ?? []).map(project => project.path))]);
const sessions = computed(() => (scan.value?.sessions ?? [])
  .filter(session => !binding.value?.minimaxCodeCwd || session.projectPath === binding.value.minimaxCodeCwd)
  .map(session => ({ title: session.name, value: session.id })));
onMounted(() => {
  if (binding.value && !scan.value && !props.context.scanState.loading) void props.context.refreshScan();
});

function chooseWorkspace(value: unknown): void {
  if (!binding.value) return;
  binding.value.minimaxCodeCwd = typeof value === "string" ? value.trim() : "";
  props.context.touch();
}

function chooseSession(value: unknown): void {
  if (!binding.value) return;
  const id = typeof value === "string" ? value.trim() : "";
  const native = scan.value?.sessions?.find(session => session.id === id);
  binding.value.minimaxCodeSessionId = id;
  binding.value.minimaxCodeSessionName = native?.name ?? "";
  if (native?.projectPath) binding.value.minimaxCodeCwd = native.projectPath;
  props.context.touch();
}
</script>

<template>
  <div>
    <p class="section-note mb-3">{{ t('实验接入 · 使用官方 mcode 续接已有会话') }}</p>
    <div class="d-flex align-center flex-wrap ga-2 mb-3">
      <span class="text-body-2">{{ t('环境和依赖') }} ·
        {{ t(context.scanState.loading ? '检测中…' : executable ? '已发现 mcode' : '未发现 mcode') }}
      </span>
      <span v-if="scan?.installCandidates?.some(item => item.label === 'MiniMax Code Desktop' && item.path)" class="text-body-2">{{ t('已安装桌面版') }}</span>
      <span v-if="scan?.auth?.loggedIn === false" class="text-body-2">{{ t('请先登录 MiniMax Code') }}</span>
      <v-btn variant="text" size="small" :href="docs" target="_blank" rel="noopener" prepend-icon="mdi-open-in-new">
        {{ t('打开安装与登录说明') }}
      </v-btn>
      <v-btn variant="text" size="small" :loading="context.scanState.loading" prepend-icon="mdi-refresh" @click="context.refreshScan()">
        {{ t('刷新会话') }}
      </v-btn>
    </div>
    <div v-if="executable" class="status-row compact-status-row mb-3">
      <span>{{ t('CLI 可执行路径') }}</span>
      <code class="text-break" data-no-i18n>{{ executable }}</code>
    </div>
    <v-combobox :model-value="binding?.minimaxCodeCwd" :items="workspaces" :label="t('会话工作目录')" :disabled="!binding"
      density="compact" clearable @update:model-value="chooseWorkspace" />
    <v-combobox :model-value="binding?.minimaxCodeSessionId" :items="sessions" :disabled="!binding"
      item-title="title" item-value="value" :return-object="false" :label="t('MiniMax Code 会话')"
      :hint="t('可搜索已有会话，也可输入完整会话 ID。')" persistent-hint density="compact" clearable @update:model-value="chooseSession" />
    <v-alert v-if="context.scanError || scan?.warnings?.length" class="mt-3" type="warning" variant="tonal" density="compact">
      <div v-if="context.scanError">{{ context.scanError }}</div>
      <div v-for="warning in scan?.warnings" :key="warning">{{ warning }}</div>
    </v-alert>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useGatewayStore } from "../../../../ribiwebgui/src/stores/gatewayStore";
import type { AgentAdapterCardContext } from "../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext";

const props = defineProps<{ context: AgentAdapterCardContext }>();
const store = useGatewayStore();
type Fields = { doubaoCliSessionId?: string; doubaoCliSessionName?: string; doubaoCliCwd?: string };
type Option = { title: string; value: string; cwd?: string };
const route = computed(() => store.selectedGateway?.id === props.context.routeId ? store.selectedGateway as Fields : undefined);
const scan = computed(() => props.context.scanState.agents.doubaoCli);
const sessions = computed<Option[]>(() => (scan.value?.sessions ?? [])
  .filter(session => typeof session.id === "string" && session.id.length > 0)
  .map(session => ({
    title: session.name,
    value: session.id as string,
    cwd: session.projectPath
  })));
const selected = computed(() => {
  const id = route.value?.doubaoCliSessionId;
  return id ? sessions.value.find(session => session.value === id)
    ?? { title: route.value?.doubaoCliSessionName || id, value: id } : null;
});

function select(value: string | Option | null): void {
  if (!route.value) return;
  const id = (typeof value === "string" ? value : value?.value)?.trim() || "";
  if (route.value.doubaoCliSessionId === id) return;
  const session = sessions.value.find(item => item.value === id);
  route.value.doubaoCliSessionId = id;
  route.value.doubaoCliSessionName = session?.title || id;
  route.value.doubaoCliCwd = session?.cwd || "";
  props.context.touch();
}

function setCwd(value: string | null): void {
  if (!route.value) return;
  route.value.doubaoCliCwd = value || "";
  props.context.touch();
}
</script>

<template>
  <div class="d-flex flex-column ga-3">
    <div class="d-flex flex-wrap ga-2">
      <v-btn size="small" variant="text" href="https://www.npmjs.com/package/@bytedance/doubao-cli"
        target="_blank" rel="noopener noreferrer">安装和登录</v-btn>
      <v-btn size="small" variant="text" :loading="context.scanState.loading"
        @click="context.refreshScan()">刷新会话</v-btn>
    </div>
    <v-alert v-for="warning in scan?.warnings" :key="warning" type="warning" density="compact" variant="tonal">{{ warning }}</v-alert>
    <v-alert v-if="context.scanError" type="error" density="compact" variant="tonal">{{ context.scanError }}</v-alert>
    <v-combobox :model-value="selected" :items="sessions" label="豆包工作任务"
      hint="搜索任务或输入完整会话 ID" persistent-hint clearable @update:model-value="select" />
    <v-combobox :model-value="route?.doubaoCliCwd || ''" :items="context.scanState.cwdOptions"
      label="本机工作目录" @update:model-value="setCwd" />
  </div>
</template>

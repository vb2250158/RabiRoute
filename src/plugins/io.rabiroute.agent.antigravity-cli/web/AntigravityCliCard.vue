<script setup lang="ts">
import { computed, ref } from "vue";
import { useGatewayStore } from "../../../../ribiwebgui/src/stores/gatewayStore";
import type { AgentAdapterCardContext } from "../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext";

const props = defineProps<{ context: AgentAdapterCardContext }>();
const store = useGatewayStore();
type CliFields = { antigravityCliSessionId?: string; antigravityCliSessionName?: string; antigravityCliCwd?: string };
const route = computed(() => store.selectedGateway?.id === props.context.routeId ? store.selectedGateway as CliFields : undefined);
const scan = computed(() => props.context.scanState.agents.antigravityCli);
const cwd = computed({
  get: () => route.value?.antigravityCliCwd || "",
  set(value: string | null) {
    if (!route.value) return;
    route.value.antigravityCliCwd = value || "";
    route.value.antigravityCliSessionId = "";
    route.value.antigravityCliSessionName = "";
    props.context.touch();
  }
});
const sessionId = computed(() => route.value?.antigravityCliSessionId || "");
const sessions = computed(() => {
  const items = (scan.value?.sessions ?? []).flatMap(session => session.id
    ? [{ title: session.name, value: session.id, cwd: session.projectPath || "" }] : []);
  if (sessionId.value && !items.some(session => session.value === sessionId.value)) {
    items.unshift({ title: route.value?.antigravityCliSessionName || sessionId.value, value: sessionId.value, cwd: cwd.value });
  }
  return items;
});
function setSession(value: string | null) {
  if (!route.value) return;
  const session = sessions.value.find(item => item.value === value);
  route.value.antigravityCliSessionId = session?.value || "";
  route.value.antigravityCliSessionName = session?.title || "";
  if (session?.cwd) route.value.antigravityCliCwd = session.cwd;
  props.context.touch();
}

const prompt = ref("");
const response = ref("");
const error = ref("");
const sending = ref(false);
async function send(): Promise<void> {
  const draft = route.value;
  if (!draft || sending.value || !cwd.value.trim() || !prompt.value.trim()) return;
  sending.value = true;
  error.value = "";
  response.value = "";
  try {
    const result = await fetch("/api/agent-adapters/antigravityCli/interactive-turn", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ routeId: props.context.routeId, cwd: cwd.value.trim(), sessionId: sessionId.value || undefined, prompt: prompt.value.trim() })
    });
    const data = await result.json();
    if (typeof data.sessionId === "string" && route.value === draft && !draft.antigravityCliSessionId) {
      draft.antigravityCliSessionId = data.sessionId;
      draft.antigravityCliSessionName = data.sessionId;
      props.context.touch();
    }
    if (!result.ok) throw new Error(data.message || `HTTP ${result.status}`);
    prompt.value = "";
    response.value = data.text || data.stopReason;
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <div class="d-flex flex-column ga-3">
    <div class="d-flex flex-wrap ga-2">
      <v-btn size="small" variant="text" href="https://antigravity.google/docs/cli/tutorial/" target="_blank" rel="noopener noreferrer">安装和登录</v-btn>
    </div>
    <v-alert v-for="warning in scan?.warnings" :key="warning" type="warning" density="compact" variant="tonal">{{ warning }}</v-alert>
    <v-alert v-if="context.scanError" type="error" density="compact" variant="tonal">{{ context.scanError }}</v-alert>
    <v-combobox v-model="cwd" label="工作目录" :items="context.scanState.cwdOptions" :disabled="sending" hide-details />
    <v-autocomplete :model-value="sessionId || null" :items="sessions" label="CLI 会话" clearable :disabled="sending" @update:model-value="setSession" />
    <v-textarea v-model="prompt" label="发送给 Antigravity CLI" rows="2" :disabled="sending" hide-details />
    <div class="d-flex align-center flex-wrap ga-2">
      <v-btn color="primary" :loading="sending" :disabled="!cwd.trim() || !prompt.trim()" @click="send">{{ sessionId ? '发送' : '新建会话并发送' }}</v-btn>
      <span class="text-caption">自动路由使用 Gemini API Key</span>
    </div>
    <v-alert v-if="error" type="error" density="compact" variant="tonal">{{ error }}</v-alert>
    <div v-if="response" class="antigravity-cli-response" role="status">{{ response }}</div>
  </div>
</template>

<style scoped>
.antigravity-cli-response {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>

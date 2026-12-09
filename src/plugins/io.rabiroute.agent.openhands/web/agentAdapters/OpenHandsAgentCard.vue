<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import type { AgentAdapterType, AgentScanResult, AgentScanSession } from "../../../../../ribiwebgui/src/types";
import type { AgentAdapterCardContext } from '../../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext';

const props = defineProps<{ context: AgentAdapterCardContext }>();

const store = useGatewayStore();

const gateway = computed(() => store.selectedGateway?.id === props.context.routeId ? store.selectedGateway : undefined);

const runtime = computed(() => props.context.runtime);

const agentScan = computed(() => props.context.scanState);

const AGENT_TYPE = "openhands" as AgentAdapterType;

const AGENT = { type: AGENT_TYPE };

function touch(): void { props.context.touch(); }

async function runAgentScan(): Promise<void> { await props.context.refreshScan(); }

/**
 * OpenHands route fields live in the shared GatewayDefinition, which this package
 * must not extend. Reading and writing through an opaque record keeps the card
 * honest about the fields it owns without editing shared types.
 */
function routeRecord(): Record<string, unknown> | undefined {
  return gateway.value as unknown as Record<string, unknown> | undefined;
}

function fieldValue(key: string): string {
  const value = routeRecord()?.[key];
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return "";
}

function setField(key: string, value: unknown): void {
  const record = routeRecord();
  if (!record) return;
  record[key] = typeof value === "string" ? value : String(value ?? "");
  touch();
}

type OpenHandsTriState = {
  state?: "not-installed" | "service-stopped" | "online";
  title?: string;
  detail?: string;
  commands?: string[];
};

type OpenHandsStatusPayload = {
  installed?: boolean;
  baseUrl?: string;
  forms?: {
    cli?: boolean;
    cliPath?: string;
    service?: boolean;
    dockerCli?: boolean;
    dockerCliPath?: string;
    stateDir?: boolean;
    stateDirPath?: string;
    nodeVersion?: string;
    nodeSatisfies?: boolean;
  };
  triState?: OpenHandsTriState;
  endpoint?: { url?: string; healthy?: boolean; detail?: string; status?: number };
  hasCredential?: boolean;
  commands?: Record<string, string>;
  nodeSatisfies?: boolean;
  warnings?: string[];
};

const status = ref<OpenHandsStatusPayload | null>(null);
const statusError = ref<string | null>(null);
const health = ref<{ ok?: boolean; detail?: string; checkedAt?: string; triState?: OpenHandsTriState } | null>(null);
const healthError = ref<string | null>(null);
const checking = ref(false);
const copiedCommand = ref<string | null>(null);

async function fetchStatus(): Promise<void> {
  try {
    const response = await fetch("/api/agent/openhands-status");
    const payload = await response.json() as OpenHandsStatusPayload;
    status.value = payload;
    statusError.value = null;
  } catch (error) {
    statusError.value = String(error);
  }
}

async function checkHealth(): Promise<void> {
  if (checking.value) return;
  checking.value = true;
  healthError.value = null;
  try {
    const response = await fetch("/api/agent/openhands-health", { method: "POST" });
    const payload = await response.json() as { ok?: boolean; detail?: string; checkedAt?: string; triState?: OpenHandsTriState };
    health.value = payload;
    await fetchStatus();
    await runAgentScan();
  } catch (error) {
    healthError.value = String(error);
  } finally {
    checking.value = false;
  }
}

async function copyCommand(command: string): Promise<void> {
  try {
    await navigator.clipboard?.writeText(command);
    copiedCommand.value = command;
  } catch {
    copiedCommand.value = null;
  }
}

function agentScanFor(type: AgentAdapterType): AgentScanResult | undefined {
  return agentScan.value.agents[type];
}

function stateText(key: string): string {
  const states = (runtime.value.agentStates ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const value = states[AGENT_TYPE]?.[key];
  return value === undefined || value === null ? "" : String(value);
}

function agentStateFor(type: AgentAdapterType): Record<string, any> {
  const states = (runtime.value.agentStates ?? {}) as Record<string, Record<string, unknown> | undefined>;
  return states[type] ?? {};
}

function normalizePath(value?: string): string {
  return (value || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

const sessions = computed<AgentScanSession[]>(() => {
  const all = agentScanFor(AGENT_TYPE)?.sessions ?? [];
  const selectedProject = fieldValue("openhandsWorkspace");
  if (!selectedProject) return all;
  const normalized = normalizePath(selectedProject);
  return all.filter(session => !session.projectPath || normalizePath(session.projectPath) === normalized);
});

const projectItems = computed<string[]>(() => {
  const projects = agentScanFor(AGENT_TYPE)?.projects ?? [];
  if (projects.length) return projects.map(project => project.path);
  return agentScan.value.cwdOptions ?? [];
});

const executableItems = computed<string[]>(() => {
  const candidates = agentScanFor(AGENT_TYPE)?.installCandidates ?? [];
  return [...new Set(candidates.flatMap(candidate => candidate.path ? [candidate.path] : []))];
});

function formatTime(value?: string): string {
  if (!value) return "时间未知";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString();
}

const sessionItems = computed(() => sessions.value.map(session => ({
  title: `${session.name} · ${formatTime(session.updatedAt)}`,
  value: session.id ?? session.name
})));

const selectedSessionValue = computed(() => fieldValue("openhandsConversationId"));

function pickSession(value: unknown): void {
  const id = String(value ?? "").trim();
  if (!id) {
    setField("openhandsConversationName", "");
    setField("openhandsConversationId", "");
    return;
  }
  const session = sessions.value.find(candidate => candidate.id === id) ?? sessions.value.find(candidate => candidate.name === id);
  if (!session) {
    // A typed name is a lookup hint only; the committed ID is cleared first.
    setField("openhandsConversationName", id);
    setField("openhandsConversationId", "");
    return;
  }
  setField("openhandsConversationName", session.name);
  setField("openhandsConversationId", session.id ?? "");
  if (session.projectPath && !fieldValue("openhandsWorkspace")) setField("openhandsWorkspace", session.projectPath);
}

const boundNewSessionId = computed(() => {
  const created = stateText("monitorSessionId");
  const current = fieldValue("openhandsConversationId");
  if (!created || created === current) return "";
  if (stateText("lastSessionMode") !== "create") return "";
  return created;
});

function adoptCreatedSession(): void {
  const created = boundNewSessionId.value;
  if (!created) return;
  setField("openhandsConversationId", created);
  if (!fieldValue("openhandsConversationName")) setField("openhandsConversationName", "OpenHands");
}

const triState = computed<OpenHandsTriState | undefined>(() => health.value?.triState ?? status.value?.triState);

const triStateColor = computed(() => {
  const state = triState.value?.state;
  if (state === "online") return "success";
  if (state === "service-stopped") return "warning";
  return "error";
});

const triStateLabel = computed(() => {
  const state = triState.value?.state;
  if (state === "online") return "服务在线";
  if (state === "service-stopped") return "服务未启动";
  return "未安装";
});

onMounted(() => { void fetchStatus(); });
</script>
<template>
  <div v-if="gateway">
    <div class="catalog-param-grid">
      <v-combobox :model-value="fieldValue('openhandsBaseUrl') || 'http://127.0.0.1:8000'" :items="[]" label="服务地址" placeholder="http://127.0.0.1:8000" hint="OpenHands Agent Server 的 HTTP 地址；默认端口 8000" persistent-hint @update:model-value="value => setField('openhandsBaseUrl', value)">
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading || checking" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>
      <v-combobox :model-value="fieldValue('openhandsWorkspace')" :items="projectItems" label="工作目录" placeholder="会话的工作目录；新建会话必填" hint="对应请求里的 workspace.working_dir，决定新会话在哪个目录工作" persistent-hint @update:model-value="value => setField('openhandsWorkspace', value)">
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>
      <v-combobox :model-value="selectedSessionValue" :items="sessionItems" item-title="title" item-value="value" label="会话" placeholder="选择已有会话，或留空让 Rabi 新建" hint="绑定完整会话 UUID；名称只用于显示" persistent-hint @update:model-value="pickSession">
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>
      <v-text-field :model-value="fieldValue('openhandsSessionApiKey')" label="会话 API Key" type="password" placeholder="服务端配置了密钥时必填" hint="请求头 X-Session-API-Key；只保存在本机路由配置里，不写入日志" persistent-hint @update:model-value="value => setField('openhandsSessionApiKey', value)" />
    </div>

    <div class="agent-action-bar mt-2">
      <div class="agent-action-status">
        <span v-if="status === null && !statusError" class="section-note">检测中…</span>
        <span v-else-if="statusError" class="section-note">{{ statusError }}</span>
        <template v-else-if="status">
          <v-chip size="x-small" :color="triStateColor" variant="tonal" class="mr-1">{{ triStateLabel }}</v-chip>
          <v-chip size="x-small" :color="status.endpoint?.healthy ? 'success' : 'error'" variant="tonal" class="mr-1">
            {{ status.endpoint?.healthy ? '服务在线' : '服务未启动' }}
          </v-chip>
          <v-chip size="x-small" :color="status.installed ? 'success' : 'error'" variant="tonal" class="mr-1">
            {{ status.installed ? '已安装' : '未安装' }}
          </v-chip>
          <v-chip size="x-small" :color="status.hasCredential ? 'success' : 'warning'" variant="tonal">
            {{ status.hasCredential ? '鉴权通过' : '需要 API Key' }}
          </v-chip>
        </template>
      </div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn v-if="boundNewSessionId" size="small" variant="tonal" color="secondary" prepend-icon="mdi-link-variant" @click="adoptCreatedSession">
          回填会话 ID
        </v-btn>
        <v-btn size="small" variant="tonal" color="primary" :loading="checking" prepend-icon="mdi-heart-pulse" @click="checkHealth">
          健康检查
        </v-btn>
        <v-btn size="small" variant="text" icon="mdi-refresh" title="刷新状态" @click="fetchStatus" />
      </div>
    </div>

    <v-alert v-if="triState" :type="triState.state === 'online' ? 'success' : triState.state === 'service-stopped' ? 'warning' : 'info'" variant="tonal" density="compact" class="mt-2">
      <div><b>{{ triState.title || triStateLabel }}</b></div>
      <div>{{ triState.detail }}</div>
      <div v-for="command in (triState.commands || [])" :key="command" class="d-flex align-center ga-2 mt-1">
        <code>{{ command }}</code>
        <v-icon icon="mdi-content-copy" size="16" title="复制命令" @click.stop="copyCommand(command)" />
        <span v-if="copiedCommand === command" class="section-note">已复制</span>
      </div>
    </v-alert>

    <v-alert v-if="status && !status.forms?.nodeSatisfies" type="warning" variant="tonal" density="compact" class="mt-2">
      当前 Node 版本为 {{ status.forms?.nodeVersion }}，Agent Canvas 需要 Node 24 或更高；可以改用 Docker 镜像或自行部署的 Agent Server。
    </v-alert>

    <v-alert v-if="healthError" type="error" variant="tonal" density="compact" class="mt-2">{{ healthError }}</v-alert>
    <v-alert v-else-if="health" :type="health.ok ? 'success' : 'warning'" variant="tonal" density="compact" class="mt-2">
      {{ health.detail }}<span v-if="health.checkedAt" class="section-note">（{{ formatTime(health.checkedAt) }}）</span>
    </v-alert>

    <v-alert v-if="boundNewSessionId" type="info" variant="tonal" density="compact" class="mt-2">
      首次投递已创建会话 <code>{{ boundNewSessionId }}</code>。点击「回填会话 ID」写入本路由并保存，后续投递会直接续投该会话。
    </v-alert>

    <template v-if="runtime.running !== undefined">
      <div class="mt-2">
        <template v-if="agentStateFor(AGENT.type).lastNotificationError">
          <v-alert type="warning" variant="tonal" density="compact" class="mb-1">
            {{ agentStateFor(AGENT.type).lastNotificationError }}
          </v-alert>
        </template>
        <div class="status-row"><span>最后成功</span><b>{{ agentStateFor(AGENT.type).lastNotificationAt || "-" }}</b></div>
        <div class="status-row"><span>已绑定会话</span><b>{{ agentStateFor(AGENT.type).monitorSessionId || "-" }}</b></div>
        <div class="status-row"><span>失败类别</span><b>{{ agentStateFor(AGENT.type).lastFailureClass || "-" }}</b></div>
        <div class="status-row"><span>结果是否未知</span><b>{{ agentStateFor(AGENT.type).lastDeliveryUncertain ? "是（不要自动重投）" : "否" }}</b></div>
        <div class="status-row"><span>来源</span><b>{{ agentStateFor(AGENT.type).monitorSessionSource || "-" }}</b></div>
        <div class="status-row"><span>状态文件</span><b>{{ agentStateFor(AGENT.type).statePath || "-" }}</b></div>
      </div>
    </template>

    <v-alert v-if="status?.warnings?.length" type="info" variant="tonal" density="compact" class="mt-2">
      <div v-for="warning in status.warnings" :key="warning">{{ warning }}</div>
    </v-alert>
    <v-alert v-if="agentScanFor(AGENT_TYPE)?.warnings?.length" type="info" variant="tonal" density="compact" class="mt-2">
      <div v-for="warning in agentScanFor(AGENT_TYPE)?.warnings || []" :key="warning">{{ warning }}</div>
    </v-alert>
    <v-alert type="warning" variant="tonal" density="compact" class="mt-2">
      实验（未验证）：地址、鉴权、会话扫描与投递按官方 REST 合同实现并有单测；本机未安装 OpenHands，尚未完成真实投递与同会话复用验收。
    </v-alert>
  </div>
</template>

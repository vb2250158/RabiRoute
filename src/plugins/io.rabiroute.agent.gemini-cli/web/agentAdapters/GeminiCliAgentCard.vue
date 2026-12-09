<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { resolvePrimaryAgentTarget } from "@shared/routeAgentTargets";
import type { AgentAdapterType, AgentScanResult, AgentScanSession } from "../../../../../ribiwebgui/src/types";
import type { AgentAdapterCardContext } from '../../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext';

const props = defineProps<{ context: AgentAdapterCardContext }>();

const store = useGatewayStore();

const gateway = computed(() => store.selectedGateway?.id === props.context.routeId ? store.selectedGateway : undefined);

const runtime = computed(() => props.context.runtime);

const agentScan = computed(() => props.context.scanState);

const AGENT_TYPE = "geminiCli";

const AGENT = { type: AGENT_TYPE as AgentAdapterType };

function touch(): void { props.context.touch(); }

async function runAgentScan(): Promise<void> { await props.context.refreshScan(); }

/**
 * Gemini route fields live in the shared GatewayDefinition, which this package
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

type GeminiStatusPayload = {
  installed?: boolean;
  launchKind?: string;
  executablePath?: string;
  geminiHome?: string;
  auth?: { loggedIn?: boolean; method?: string; message?: string; loginUrl?: string };
  projectCount?: number;
  sessionCount?: number;
  antigravityDirs?: string[];
  geminiCliEntries?: string[];
  looksLikeAntigravityOnly?: boolean;
  warnings?: string[];
};

const status = ref<GeminiStatusPayload | null>(null);
const statusError = ref<string | null>(null);
const installing = ref(false);
const installError = ref<string | null>(null);

async function fetchStatus(): Promise<void> {
  try {
    const response = await fetch("/api/agent/gemini-status");
    const payload = await response.json() as GeminiStatusPayload;
    status.value = payload;
    statusError.value = null;
  } catch (error) {
    statusError.value = String(error);
  }
}

async function installGeminiCli(): Promise<void> {
  if (installing.value) return;
  installing.value = true;
  installError.value = null;
  try {
    const response = await fetch("/api/agent/gemini-install", { method: "POST" });
    const payload = await response.json() as { ok?: boolean; error?: string; stderr?: string };
    if (payload.ok) await fetchStatus();
    else installError.value = payload.stderr || payload.error || "安装失败";
  } catch (error) {
    installError.value = String(error);
  } finally {
    installing.value = false;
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

function primaryAgentType(): string | undefined {
  const primary = gateway.value ? resolvePrimaryAgentTarget(gateway.value) : undefined;
  return primary?.binding ? undefined : primary?.provider;
}

function agentStateFor(type: AgentAdapterType): Record<string, any> {
  const states = (runtime.value.agentStates ?? {}) as Record<string, Record<string, unknown> | undefined>;
  if (primaryAgentType() !== type) return {};
  return states[type] ?? {};
}

function normalizePath(value?: string): string {
  return (value || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

const sessions = computed<AgentScanSession[]>(() => {
  const all = agentScanFor(AGENT_TYPE)?.sessions ?? [];
  const selectedProject = fieldValue("geminiCwd");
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

const selectedSessionValue = computed(() => {
  const sessionId = fieldValue("geminiSessionId");
  if (sessionId) return sessionId;
  return "";
});

function pickSession(value: unknown): void {
  const id = String(value ?? "").trim();
  if (!id) {
    setField("geminiSessionName", "");
    setField("geminiSessionId", "");
    return;
  }
  const session = sessions.value.find(candidate => candidate.id === id) ?? sessions.value.find(candidate => candidate.name === id);
  if (!session) {
    // A typed name is a lookup hint only; the committed ID is cleared first.
    setField("geminiSessionName", id);
    setField("geminiSessionId", "");
    return;
  }
  setField("geminiSessionName", session.name);
  setField("geminiSessionId", session.id ?? "");
  if (session.projectPath && !fieldValue("geminiCwd")) setField("geminiCwd", session.projectPath);
}

const boundNewSessionId = computed(() => {
  const created = stateText("monitorSessionId");
  const current = fieldValue("geminiSessionId");
  if (!created || created === current) return "";
  if (stateText("lastSessionMode") !== "create") return "";
  return created;
});

function adoptCreatedSession(): void {
  const created = boundNewSessionId.value;
  if (!created) return;
  setField("geminiSessionId", created);
  if (!fieldValue("geminiSessionName")) setField("geminiSessionName", "Gemini CLI");
}

const approvalModeOptions = [
  { title: "yolo（自动执行，无人值守）", value: "yolo" },
  { title: "auto_edit（自动批准编辑）", value: "auto_edit" },
  { title: "default（默认逐项确认）", value: "default" },
  { title: "plan（只规划不执行）", value: "plan" }
];

onMounted(() => { void fetchStatus(); });
</script>
<template>
  <div v-if="gateway">
    <div class="catalog-param-grid">
      <v-combobox :model-value="fieldValue('geminiCliBin')" :items="executableItems" label="CLI 可执行路径" placeholder="留空自动探测 gemini.cmd" hint="原生入口优先用 node 启动 bundle/gemini.js，避免 cmd 引号问题" persistent-hint @update:model-value="value => setField('geminiCliBin', value)">
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>
      <v-combobox :model-value="fieldValue('geminiCwd')" :items="projectItems" label="工作目录" placeholder="项目根目录，决定 --resume 命中的会话空间" hint="Gemini CLI 的会话按项目目录分组" persistent-hint @update:model-value="value => setField('geminiCwd', value)">
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>
      <v-combobox :model-value="selectedSessionValue" :items="sessionItems" item-title="title" item-value="value" label="会话" placeholder="选择已有会话，或填写名称后保存" hint="绑定完整会话 ID；名称只用于显示和无 ID 查找" persistent-hint @update:model-value="pickSession">
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>
      <v-combobox :model-value="fieldValue('geminiModel')" :items="[]" label="模型（可选）" placeholder="留空使用 Gemini CLI 默认 auto" hint="对应 --model，可填 pro / flash / flash-lite" persistent-hint @update:model-value="value => setField('geminiModel', value)" />
      <v-select :model-value="fieldValue('geminiApprovalMode') || 'yolo'" :items="approvalModeOptions" item-title="title" item-value="value" label="审批模式" hint="无人值守投递需要 yolo，否则会停在确认提示" persistent-hint @update:model-value="value => setField('geminiApprovalMode', value)" />
    </div>

    <div class="agent-action-bar mt-2">
      <div class="agent-action-status">
        <span v-if="status === null && !statusError" class="section-note">检测中…</span>
        <span v-else-if="statusError" class="section-note">{{ statusError }}</span>
        <template v-else-if="status">
          <v-chip size="x-small" :color="status.installed ? 'success' : 'error'" variant="tonal" class="mr-1">
            {{ status.installed ? '已安装' : '未安装' }}
          </v-chip>
          <v-chip size="x-small" :color="status.auth?.loggedIn ? 'success' : 'warning'" variant="tonal" class="mr-1">
            {{ status.auth?.loggedIn ? '已登录' : '未登录' }}
          </v-chip>
          <v-chip v-if="status.looksLikeAntigravityOnly" size="x-small" color="info" variant="tonal">
            已忽略 Antigravity 数据
          </v-chip>
        </template>
      </div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn v-if="status && !status.installed" size="small" variant="tonal" color="primary" :loading="installing" prepend-icon="mdi-download" @click="installGeminiCli">
          安装 Gemini CLI
        </v-btn>
        <v-btn v-if="boundNewSessionId" size="small" variant="tonal" color="secondary" prepend-icon="mdi-link-variant" @click="adoptCreatedSession">
          回填会话 ID
        </v-btn>
        <v-btn size="small" variant="text" icon="mdi-refresh" title="刷新状态" @click="fetchStatus" />
      </div>
    </div>

    <v-alert v-if="status && !status.installed" type="info" variant="tonal" density="compact" class="mt-2">
      未发现 Gemini CLI。执行 <code>npm install -g @google/gemini-cli</code> 后重启 RabiRoute，再点击刷新。Windows 需要 Node.js 20 或更高版本。
    </v-alert>
    <v-alert v-else-if="status && !status.auth?.loggedIn" type="warning" variant="tonal" density="compact" class="mt-2">
      {{ status.auth?.message || '尚未完成 Gemini CLI 认证。' }}
      在终端运行一次 <code>gemini</code> 完成 Google 账号登录，或在运行 Rabi 的环境设置 <code>GEMINI_API_KEY</code>。
    </v-alert>
    <v-alert v-if="status?.looksLikeAntigravityOnly" type="info" variant="tonal" density="compact" class="mt-2">
      <code>~/.gemini</code> 下只有 Antigravity 的数据（{{ (status.antigravityDirs || []).join('、') }}）。它们属于已单独适配的 Antigravity，不会显示为 Gemini CLI 会话。
    </v-alert>
    <v-alert v-if="installError" type="error" variant="tonal" density="compact" class="mt-2">{{ installError }}</v-alert>
    <v-alert v-if="boundNewSessionId" type="info" variant="tonal" density="compact" class="mt-2">
      首次投递已创建会话 <code>{{ boundNewSessionId }}</code>。点击「回填会话 ID」写入本路由并保存，之后的投递会直接续投该会话。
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
        <div class="status-row"><span>最近回复</span><b>{{ agentStateFor(AGENT.type).lastResponsePreview || "-" }}</b></div>
        <div class="status-row"><span>来源</span><b>{{ agentStateFor(AGENT.type).monitorSessionSource || "-" }}</b></div>
        <div class="status-row"><span>状态文件</span><b>{{ agentStateFor(AGENT.type).statePath || "-" }}</b></div>
      </div>
    </template>
    <v-alert v-if="status?.warnings?.length" type="info" variant="tonal" density="compact" class="mt-2">
      <div v-for="warning in status.warnings" :key="warning">{{ warning }}</div>
    </v-alert>
  </div>
</template>

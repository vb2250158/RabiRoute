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

const AGENT_TYPE = "qwenCode";

const AGENT = { type: AGENT_TYPE as AgentAdapterType };

function touch(): void { props.context.touch(); }

async function runAgentScan(): Promise<void> { await props.context.refreshScan(); }

/**
 * Qwen route fields live in the shared GatewayDefinition, which this package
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

type QwenStatusPayload = {
  installed?: boolean;
  launchKind?: string;
  executablePath?: string;
  qwenHome?: string;
  runtimeBaseDir?: string;
  auth?: { loggedIn?: boolean; method?: string; message?: string; loginUrl?: string; details?: string[] };
  projectCount?: number;
  sessionCount?: number;
  qwenCliEntries?: string[];
  boundSessionState?: string;
  warnings?: string[];
};

const status = ref<QwenStatusPayload | null>(null);
const statusError = ref<string | null>(null);
const installing = ref(false);
const installError = ref<string | null>(null);

async function fetchStatus(): Promise<void> {
  try {
    const response = await fetch("/api/agent/qwen-status");
    const payload = await response.json() as QwenStatusPayload;
    status.value = payload;
    statusError.value = null;
  } catch (error) {
    statusError.value = String(error);
  }
}

async function installQwenCode(): Promise<void> {
  if (installing.value) return;
  installing.value = true;
  installError.value = null;
  try {
    const response = await fetch("/api/agent/qwen-install", { method: "POST" });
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

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim());
}

const sessions = computed<AgentScanSession[]>(() => {
  const all = agentScanFor(AGENT_TYPE)?.sessions ?? [];
  const selectedProject = fieldValue("qwenCwd");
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
  title: `${session.name} · ${formatTime(session.updatedAt)}${session.userNamed ? " · 已命名" : ""}`,
  value: session.id ?? session.name
})));

const selectedSessionValue = computed(() => {
  const sessionId = fieldValue("qwenSessionId");
  if (sessionId) return sessionId;
  return "";
});

function pickSession(value: unknown): void {
  const id = String(value ?? "").trim();
  if (!id) {
    setField("qwenSessionName", "");
    setField("qwenSessionId", "");
    return;
  }
  const session = sessions.value.find(candidate => candidate.id === id) ?? sessions.value.find(candidate => candidate.name === id);
  if (!session) {
    // A typed name is a lookup hint only; the committed ID is cleared first.
    setField("qwenSessionName", id);
    setField("qwenSessionId", "");
    return;
  }
  setField("qwenSessionName", session.name);
  setField("qwenSessionId", session.id ?? "");
  if (session.projectPath && !fieldValue("qwenCwd")) setField("qwenCwd", session.projectPath);
}

const boundNewSessionId = computed(() => {
  const created = stateText("monitorSessionId");
  const current = fieldValue("qwenSessionId");
  if (!created || created === current) return "";
  if (stateText("lastSessionMode") !== "create") return "";
  return created;
});

function adoptCreatedSession(): void {
  const created = boundNewSessionId.value;
  if (!created) return;
  setField("qwenSessionId", created);
  if (!fieldValue("qwenSessionName")) setField("qwenSessionName", "Qwen Code");
}

const invalidSessionId = computed(() => {
  const current = fieldValue("qwenSessionId");
  return Boolean(current) && !isUuid(current);
});

// Qwen Code spells the edit mode `auto-edit`; `auto_edit` (Gemini CLI's spelling) is rejected.
const approvalModeOptions = [
  { title: "沿用 Qwen Code 设置", value: "" },
  { title: "yolo（自动执行，无人值守）", value: "yolo" },
  { title: "auto（分类器自动批准安全动作）", value: "auto" },
  { title: "auto-edit（自动批准文件编辑）", value: "auto-edit" },
  { title: "default（默认逐项确认）", value: "default" },
  { title: "plan（只规划不执行）", value: "plan" }
];

onMounted(() => { void fetchStatus(); });
</script>
<template>
  <div v-if="gateway">
    <v-alert v-if="status && !status.installed" type="warning" variant="tonal" density="compact" class="mb-2">
      实验（未验证）：本机尚未安装并登录 Qwen Code，本包的真实投递路径还没有端到端证据。
    </v-alert>

    <div class="catalog-param-grid">
      <v-combobox :model-value="fieldValue('qwenCliBin')" :items="executableItems" label="CLI 可执行路径" placeholder="留空自动探测 cli-entry.js / qwen.cmd" hint="原生入口优先用 node 启动 cli-entry.js，避免 cmd 引号问题" persistent-hint @update:model-value="value => setField('qwenCliBin', value)">
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>
      <v-combobox :model-value="fieldValue('qwenCwd')" :items="projectItems" label="工作目录" placeholder="项目根目录，决定 --resume 命中的会话空间" hint="Qwen Code 按项目目录分组会话，--resume 只在该目录的记录里查找" persistent-hint @update:model-value="value => setField('qwenCwd', value)">
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>
      <v-combobox :model-value="selectedSessionValue" :items="sessionItems" item-title="title" item-value="value" label="会话" placeholder="选择已有会话，或填写名称后保存" hint="绑定完整会话 UUID；名称只用于显示和无 ID 查找" persistent-hint @update:model-value="pickSession">
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>
      <v-combobox :model-value="fieldValue('qwenModel')" :items="[]" label="模型（可选）" placeholder="留空使用 Qwen Code 当前配置的模型" hint="对应 --model，例如 qwen3-coder-plus" persistent-hint @update:model-value="value => setField('qwenModel', value)" />
      <v-select :model-value="fieldValue('qwenApprovalMode') || ''" :items="approvalModeOptions" item-title="title" item-value="value" label="审批模式" hint="默认沿用 Qwen Code 设置；仅为当前路由选择要覆盖的审批模式" persistent-hint @update:model-value="value => setField('qwenApprovalMode', value)" />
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
          <v-chip v-if="status.boundSessionState && status.boundSessionState !== 'absent'" size="x-small" color="info" variant="tonal">
            已绑定会话：{{ status.boundSessionState }}
          </v-chip>
        </template>
      </div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn v-if="status && !status.installed" size="small" variant="tonal" color="primary" :loading="installing" prepend-icon="mdi-download" @click="installQwenCode">
          安装 Qwen Code
        </v-btn>
        <v-btn v-if="boundNewSessionId" size="small" variant="tonal" color="secondary" prepend-icon="mdi-link-variant" @click="adoptCreatedSession">
          回填会话 ID
        </v-btn>
        <v-btn size="small" variant="text" icon="mdi-refresh" title="刷新状态" @click="fetchStatus" />
      </div>
    </div>

    <v-alert v-if="status && !status.installed" type="info" variant="tonal" density="compact" class="mt-2">
      未发现 Qwen Code 可执行入口。可执行 <code>npm install -g @qwen-code/qwen-code</code>（需要 Node.js 22+），
      或运行官方独立安装脚本 <code>irm https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.ps1 | iex</code>，随后重启 RabiRoute 并点击刷新。
    </v-alert>
    <v-alert v-else-if="status && !status.auth?.loggedIn" type="warning" variant="tonal" density="compact" class="mt-2">
      {{ status.auth?.message || '尚未完成 Qwen Code 认证。' }}
      在终端运行一次 <code>qwen</code>，用 <code>/auth</code> 选择 Qwen 账号登录；或在运行 Rabi 的环境里设置
      <code>OPENAI_API_KEY</code> / <code>ANTHROPIC_API_KEY</code> / <code>GEMINI_API_KEY</code> 之一。
    </v-alert>
    <v-alert v-if="invalidSessionId" type="error" variant="tonal" density="compact" class="mt-2">
      已绑定的会话 ID 不是 UUID。Qwen Code 的 <code>--resume</code> 与 <code>--session-id</code> 都只接受 UUID，投递会直接失败；请重新扫描并选择会话。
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
    <div v-if="status?.runtimeBaseDir" class="status-row"><span>会话目录</span><b>{{ status.runtimeBaseDir }}</b></div>
    <v-alert v-if="status?.warnings?.length" type="info" variant="tonal" density="compact" class="mt-2">
      <div v-for="warning in status.warnings" :key="warning">{{ warning }}</div>
    </v-alert>
  </div>
</template>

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

const AGENT_TYPE = "amp";

const AGENT = { type: AGENT_TYPE as AgentAdapterType };

function touch(): void { props.context.touch(); }

async function runAgentScan(): Promise<void> { await props.context.refreshScan(); }

/**
 * Amp route fields live in the shared GatewayDefinition, which this package must
 * not extend. Reading and writing through an opaque record keeps the card honest
 * about the fields it owns without editing shared types.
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

/** Mirrors the resolver's rule: a bare `T-…` id or a pasted thread URL. */
function normalizeThreadId(value: string | undefined): string {
  const trimmed = (value || "").trim();
  if (!trimmed) return "";
  const fromUrl = /ampcode\.com\/threads\/(T-[A-Za-z0-9._-]+)/i.exec(trimmed);
  const candidate = fromUrl?.[1] ?? trimmed;
  return /^T-[A-Za-z0-9][A-Za-z0-9._-]*$/.test(candidate) ? candidate : "";
}

type AmpStatusPayload = {
  installed?: boolean;
  binPath?: string;
  launchSource?: string;
  version?: string;
  loggedIn?: boolean;
  authMethod?: string;
  authMessage?: string;
  authDetails?: string[];
  configDir?: string;
  settingsFiles?: string[];
  installHome?: string;
  installHomeExists?: boolean;
  installCommands?: { direct?: string; npm?: string };
  docsUrl?: string;
  threadUrlPrefix?: string;
  warnings?: string[];
};

const status = ref<AmpStatusPayload | null>(null);
const statusError = ref<string | null>(null);
const installing = ref(false);
const installError = ref<string | null>(null);

async function fetchStatus(): Promise<void> {
  try {
    const response = await fetch("/api/agent/amp-status");
    const payload = await response.json() as AmpStatusPayload;
    status.value = payload;
    statusError.value = null;
  } catch (error) {
    statusError.value = String(error);
  }
}

async function installAmpCli(): Promise<void> {
  if (installing.value) return;
  installing.value = true;
  installError.value = null;
  try {
    const response = await fetch("/api/agent/amp-install", { method: "POST" });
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
  const selectedProject = fieldValue("ampCwd");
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

const selectedSessionValue = computed(() => normalizeThreadId(fieldValue("ampThreadId")) || "");

const boundThreadUrl = computed(() => {
  const id = selectedSessionValue.value;
  return id ? `https://ampcode.com/threads/${id}` : "";
});

function pickSession(value: unknown): void {
  const raw = String(value ?? "").trim();
  if (!raw) {
    setField("ampThreadName", "");
    setField("ampThreadId", "");
    return;
  }
  const threadId = normalizeThreadId(raw);
  const session = sessions.value.find(candidate => candidate.id === threadId) ?? sessions.value.find(candidate => candidate.name === raw);
  if (!threadId) {
    // Text that is neither an ID nor a thread URL is only a lookup hint.
    setField("ampThreadName", raw);
    setField("ampThreadId", "");
    return;
  }
  setField("ampThreadId", threadId);
  setField("ampThreadName", session?.name || fieldValue("ampThreadName") || "Amp");
  if (session?.projectPath && !fieldValue("ampCwd")) setField("ampCwd", session.projectPath);
}

const createdThreadId = computed(() => {
  const created = stateText("monitorThreadId");
  const current = selectedSessionValue.value;
  if (!created || created === current) return "";
  return normalizeThreadId(created) ? created : "";
});

function adoptCreatedThread(): void {
  const created = createdThreadId.value;
  if (!created) return;
  setField("ampThreadId", created);
  if (!fieldValue("ampThreadName")) setField("ampThreadName", "Amp");
}

const modeOptions = [
  { title: "留空（Amp 默认）", value: "" },
  { title: "low（快、便宜）", value: "low" },
  { title: "medium（平衡）", value: "medium" },
  { title: "high（深度推理）", value: "high" },
  { title: "ultra（最难的任务）", value: "ultra" }
];

const visibilityOptions = [
  { title: "private（只有自己可见）", value: "private" },
  { title: "workspace（工作区可见）", value: "workspace" },
  { title: "unlisted（拿到链接可见）", value: "unlisted" },
  { title: "group（用户组可见，企业版）", value: "group" }
];

onMounted(() => { void fetchStatus(); });
</script>
<template>
  <div v-if="gateway">
    <div class="catalog-param-grid">
      <v-combobox :model-value="fieldValue('ampCliBin')" :items="executableItems" label="CLI 可执行路径" placeholder="留空自动探测 amp / amp.cmd" hint="优先使用 ~/.amp/bin 直装产物，其次 npm 全局 amp.cmd" persistent-hint @update:model-value="value => setField('ampCliBin', value)">
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>
      <v-combobox :model-value="fieldValue('ampCwd')" :items="projectItems" label="工作目录" placeholder="本次投递在本机的执行目录" hint="Amp 线程只有一个工作目录；继续已有线程时沿用该线程的目录" persistent-hint @update:model-value="value => setField('ampCwd', value)">
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>
      <v-combobox :model-value="selectedSessionValue" :items="sessionItems" item-title="title" item-value="value" label="Amp 线程" placeholder="选择已记录线程，或粘贴 ampcode.com/threads/… 链接" hint="绑定完整线程 ID（T-…）；名称只用于显示和查找" persistent-hint @update:model-value="pickSession">
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>
      <v-select :model-value="fieldValue('ampMode')" :items="modeOptions" item-title="title" item-value="value" label="Agent 模式（--mode）" hint="对应 amp --mode；留空使用 Amp 默认" persistent-hint @update:model-value="value => setField('ampMode', value)" />
      <v-combobox :model-value="fieldValue('ampModel')" :items="[]" label="模型（可选）" placeholder="provider/name，例如 anthropic/claude-opus-5-5" hint="对应 amp --model；留空使用模式默认模型" persistent-hint @update:model-value="value => setField('ampModel', value)" />
      <v-select :model-value="fieldValue('ampVisibility') || 'private'" :items="visibilityOptions" item-title="title" item-value="value" label="新线程可见性（--visibility）" hint="只作用于本端新建的线程；聊天内容默认 private" persistent-hint @update:model-value="value => setField('ampVisibility', value)" />
    </div>

    <div class="agent-action-bar mt-2">
      <div class="agent-action-status">
        <span v-if="status === null && !statusError" class="section-note">检测中…</span>
        <span v-else-if="statusError" class="section-note">{{ statusError }}</span>
        <template v-else-if="status">
          <v-chip size="x-small" :color="status.installed ? 'success' : 'error'" variant="tonal" class="mr-1">
            {{ status.installed ? '已安装' : '未安装' }}
          </v-chip>
          <v-chip size="x-small" :color="status.loggedIn ? 'success' : 'warning'" variant="tonal" class="mr-1">
            {{ status.loggedIn ? '已登录' : '未登录' }}
          </v-chip>
          <v-chip size="x-small" color="warning" variant="tonal">实验级</v-chip>
        </template>
      </div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn v-if="status && !status.installed" size="small" variant="tonal" color="primary" :loading="installing" prepend-icon="mdi-download" @click="installAmpCli">
          安装 Amp CLI
        </v-btn>
        <v-btn v-if="createdThreadId" size="small" variant="tonal" color="secondary" prepend-icon="mdi-link-variant" @click="adoptCreatedThread">
          回填线程 ID
        </v-btn>
        <v-btn size="small" variant="text" icon="mdi-refresh" title="刷新状态" @click="fetchStatus" />
      </div>
    </div>

    <v-alert v-if="status && !status.installed" type="info" variant="tonal" density="compact" class="mt-2">
      未发现 amp 可执行文件。官方直装 <code>{{ status.installCommands?.direct || 'curl -fsSL https://ampcode.com/install.sh | bash' }}</code>（安装到 <code>~/.amp/bin</code>），或 npm 方式 <code>{{ status.installCommands?.npm || 'npm install -g @ampcode/cli' }}</code>。安装后重启 RabiRoute 再点刷新。官方文档把 Windows 指向 WSL，npm 包内的 win32-x64 二进制属未验证路径。
    </v-alert>
    <v-alert v-else-if="status && !status.loggedIn" type="warning" variant="tonal" density="compact" class="mt-2">
      {{ status.authMessage || '尚未完成 Amp CLI 认证。' }}
      在终端运行 <code>amp login</code>，或在运行 Rabi 的环境里设置访问令牌 <code>AMP_API_KEY</code>（<code>sgamp_</code> 前缀）。
    </v-alert>
    <v-alert v-if="installError" type="error" variant="tonal" density="compact" class="mt-2">{{ installError }}</v-alert>
    <v-alert v-if="createdThreadId" type="info" variant="tonal" density="compact" class="mt-2">
      最近一次投递新建了线程 <code>{{ createdThreadId }}</code>。点击「回填线程 ID」写入本路由并保存，之后的消息会直接续投该线程。
    </v-alert>
    <v-alert v-if="stateText('threadIdMismatch') === 'true'" type="warning" variant="tonal" density="compact" class="mt-2">
      Amp 报告的 session_id 与请求的线程 ID 不一致，已记录为警告。线程身份仍以绑定的 <code>T-…</code> 为准。
    </v-alert>

    <v-alert type="info" variant="tonal" density="compact" class="mt-2">
      Amp 线程是 Amp 云端的记录（<code>ampcode.com/threads/T-…</code>）。本端只把消息交给本机 <code>amp</code> 进程执行，不保证在任何 Amp 桌面窗口或网页里实时可见，也不宣称本地桌面 owner 语义。
    </v-alert>

    <template v-if="boundThreadUrl">
      <div class="status-row"><span>线程链接</span><a :href="boundThreadUrl" target="_blank" rel="noopener noreferrer">{{ boundThreadUrl }}</a></div>
    </template>

    <template v-if="runtime.running !== undefined">
      <div class="mt-2">
        <template v-if="agentStateFor(AGENT.type).lastNotificationError">
          <v-alert type="warning" variant="tonal" density="compact" class="mb-1">
            {{ agentStateFor(AGENT.type).lastNotificationError }}
          </v-alert>
        </template>
        <div class="status-row"><span>最后成功</span><b>{{ agentStateFor(AGENT.type).lastNotificationAt || "-" }}</b></div>
        <div class="status-row"><span>已绑定线程</span><b>{{ agentStateFor(AGENT.type).monitorThreadId || "-" }}</b></div>
        <div class="status-row"><span>线程来源</span><b>{{ agentStateFor(AGENT.type).threadReason || "-" }}</b></div>
        <div class="status-row"><span>最近回复</span><b>{{ agentStateFor(AGENT.type).lastResponsePreview || "-" }}</b></div>
        <div class="status-row"><span>可用工具</span><b>{{ agentStateFor(AGENT.type).toolCount ?? "-" }}</b></div>
        <div class="status-row"><span>CLI</span><b>{{ agentStateFor(AGENT.type).monitorThreadSource || "-" }}</b></div>
        <div class="status-row"><span>收据</span><b>{{ agentStateFor(AGENT.type).lastReceiptPath || "-" }}</b></div>
        <div class="status-row"><span>状态文件</span><b>{{ agentStateFor(AGENT.type).statePath || "-" }}</b></div>
      </div>
    </template>

    <v-alert v-if="status?.authDetails?.length" type="info" variant="tonal" density="compact" class="mt-2">
      <div v-for="detail in status.authDetails" :key="detail">{{ detail }}</div>
    </v-alert>
    <v-alert v-if="status?.warnings?.length" type="info" variant="tonal" density="compact" class="mt-2">
      <div v-for="warning in status.warnings" :key="warning">{{ warning }}</div>
    </v-alert>
  </div>
</template>

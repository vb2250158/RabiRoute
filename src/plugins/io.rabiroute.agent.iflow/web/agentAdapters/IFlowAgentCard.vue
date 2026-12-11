<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { resolvePrimaryAgentTarget } from "@shared/routeAgentTargets";
import type { AgentScanResult, AgentScanSession } from "../../../../../ribiwebgui/src/types";
import type { AgentAdapterCardContext } from '../../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext';

const props = defineProps<{ context: AgentAdapterCardContext }>();

const store = useGatewayStore();

const gateway = computed(() => store.selectedGateway?.id === props.context.routeId ? store.selectedGateway : undefined);

const runtime = computed(() => props.context.runtime);

const agentScan = computed(() => props.context.scanState);

type IflowRouteFields = {
  iflowCliBin?: string;
  iflowHome?: string;
  iflowCwd?: string;
  iflowSessionId?: string;
  iflowSessionName?: string;
  iflowResumeArgs?: string;
  iflowPromptArgs?: string;
  iflowApprovalMode?: string;
  iflowModel?: string;
};

type IflowSessionView = AgentScanSession & {
  projectKey?: string;
  projectPathSource?: string;
  transcriptPath?: string;
};

type IflowProjectView = {
  label: string;
  path: string;
  exists: boolean;
  projectKey?: string;
  pathKnown?: boolean;
  sessionCount?: number;
};

type IflowScanView = AgentScanResult & {
  home?: string;
  homeSource?: string;
  homeExists?: boolean;
  entries?: string[];
  delivery?: { cliAvailable?: boolean; cliPath?: string; launchKind?: string; reason?: string };
  projectKeys?: Array<{ key: string; path?: string; sessionCount: number; lastActivity?: string }>;
  projects?: IflowProjectView[];
  sessions?: IflowSessionView[];
  unverified?: string[];
};

type IflowStatusPayload = {
  installed?: boolean;
  launchKind?: string;
  executablePath?: string;
  home?: string;
  homeSource?: string;
  homeExists?: boolean;
  auth?: { loggedIn?: boolean; method?: string; message?: string; loginUrl?: string };
};

const fields = computed<IflowRouteFields>(() => (gateway.value ?? {}) as IflowRouteFields);

const iflow = computed<IflowScanView | undefined>(() => agentScan.value.agents["iflow"] as IflowScanView | undefined);

const scanning = computed(() => agentScan.value.loading);

const iflowState = computed<Record<string, any>>(() => {
  const primary = gateway.value ? resolvePrimaryAgentTarget(gateway.value) : undefined;
  if (primary?.binding || primary?.provider !== "iflow") return {};
  return (runtime.value.agentStates?.["iflow"] ?? {}) as Record<string, any>;
});

const status = ref<IflowStatusPayload | null>(null);
const installing = ref(false);
const installError = ref<string | null>(null);
const selectionError = ref("");

async function fetchStatus(): Promise<void> {
  try {
    const response = await fetch("/api/agent/iflow-status");
    status.value = await response.json() as IflowStatusPayload;
  } catch {
    status.value = null;
  }
}

/** Explicit user click only: this runs the official global npm install once. */
async function installCli(): Promise<void> {
  if (installing.value) return;
  installing.value = true;
  installError.value = null;
  try {
    const response = await fetch("/api/agent/iflow-install", { method: "POST" });
    const payload = await response.json() as { ok?: boolean; error?: string; stderr?: string };
    if (payload.ok) {
      await fetchStatus();
      await props.context.refreshScan();
    } else {
      installError.value = payload.stderr || payload.error || "安装失败";
    }
  } catch (error) {
    installError.value = String(error);
  } finally {
    installing.value = false;
  }
}

onMounted(() => { void fetchStatus(); });

const installed = computed(() => status.value?.installed ?? iflow.value?.installed ?? false);
const loggedIn = computed(() => status.value?.auth?.loggedIn ?? iflow.value?.auth?.loggedIn ?? false);
const authMessage = computed(() => status.value?.auth?.message ?? iflow.value?.auth?.message ?? "");

const cliItems = computed(() => [...new Set([
  ...(status.value?.executablePath ? [status.value.executablePath] : []),
  ...((iflow.value?.installCandidates ?? []).flatMap(item => (item.path ? [item.path] : []))),
  ...(iflow.value?.delivery?.cliPath ? [iflow.value.delivery.cliPath] : [])
])]);

const homeItems = computed(() => [...new Set([
  ...(iflow.value?.home ? [iflow.value.home] : []),
  ...(status.value?.home ? [status.value.home] : [])
])]);

const projectItems = computed(() => [...new Set((iflow.value?.projects ?? []).filter(project => project.pathKnown !== false && project.exists).map(project => project.path))]);

const sessions = computed<IflowSessionView[]>(() => iflow.value?.sessions ?? []);

/** Mirrors the runtime project-key fold so the session list stays scoped to the chosen directory. */
function projectKeyFor(value: string | undefined): string {
  const normalized = (value ?? "").trim().replace(/\\/g, "/");
  if (!normalized) return "";
  let key = normalized
    .replace(/^\//, "")
    .replace(/\//g, "-")
    .replace(/:/g, "-")
    .replace(/\s+/g, "-")
    .replace(/[^\w\-_.]/g, "-");
  if (!key.startsWith("-")) key = `-${key}`;
  return key.replace(/-+/g, "-") || "-unnamed-project";
}

const selectedProjectKey = computed(() => projectKeyFor(fields.value.iflowCwd));

const visibleSessions = computed(() => {
  if (!selectedProjectKey.value) return sessions.value;
  const scoped = sessions.value.filter(session => (session.projectId ?? session.projectKey) === selectedProjectKey.value);
  return scoped.length > 0 ? scoped : sessions.value;
});

function sessionLabel(session: IflowSessionView): string {
  const parts = [session.name];
  if (session.projectId) parts.push(session.projectId);
  if (session.updatedAt) parts.push(session.updatedAt);
  return parts.join(" · ");
}

const visibleSessionItems = computed(() => visibleSessions.value.map(session => ({
  title: sessionLabel(session),
  value: session.id ?? session.name,
  session
})));

const selectedSessionLabel = computed(() => {
  const id = fields.value.iflowSessionId;
  if (!id) return "";
  return visibleSessionItems.value.find(item => item.value === id)?.title ?? fields.value.iflowSessionName ?? id;
});

const resumeArgConfigured = computed(() => Boolean(fields.value.iflowResumeArgs?.trim()));

const resumeArgPresets = [
  '["--resume","{sessionId}"]',
  '["-r","{sessionId}"]'
];

const approvalModeItems = [
  { title: "yolo（自动接受所有动作）", value: "yolo" },
  { title: "default（手动确认）", value: "default" },
  { title: "plan（只规划不执行）", value: "plan" },
  { title: "auto-edit（自动编辑）", value: "auto-edit" }
];

const unverifiedNote = "尚未验证的片段：iFlow 真实会话续接参数（-r/--resume 仅取自 npm 发行版包内定义）、同一会话连续两次投递、非交互模式 stdout 结构、登录凭据字段名。";

const warnings = computed(() => [
  ...((iflow.value?.warnings) ?? []),
  ...((iflow.value?.unverified) ?? [])
]);

function touch(): void { props.context.touch(); }

function writeField(name: keyof IflowRouteFields, value: string): void {
  if (!gateway.value) return;
  (gateway.value as unknown as Record<string, unknown>)[name] = value;
  touch();
}

async function runScan(): Promise<void> {
  await props.context.refreshScan();
  await fetchStatus();
}

/** A typed name is a pending state only: no id is invented and nothing is created here. */
function selectSession(value: unknown): void {
  const id = String(value ?? "").trim();
  const session = visibleSessionItems.value.find(item => item.value === id)?.session;
  if (!session) {
    writeField("iflowSessionId", "");
    writeField("iflowSessionName", id);
    selectionError.value = "已输入会话名称，但没有匹配到磁盘上的会话记录。RabiRoute 不会在扫描或输入时创建会话。";
    return;
  }
  writeField("iflowSessionId", session.id ?? "");
  writeField("iflowSessionName", session.name);
  selectionError.value = "";
}

function clearSession(): void {
  writeField("iflowSessionId", "");
  writeField("iflowSessionName", "");
  selectionError.value = "";
}
</script>
<template>
  <div v-if="gateway">
    <v-alert type="warning" variant="tonal" density="compact" class="mb-3">
      <div><strong>实验 / 未验证</strong></div>
      <div class="mt-1">{{ unverifiedNote }}</div>
    </v-alert>

    <div class="section-note mb-2">运行环境</div>
    <div class="status-row mb-1">
      <span>iFlow CLI</span>
      <b>
        <v-chip size="x-small" :color="installed ? 'success' : 'error'" variant="tonal" class="mr-1">
          {{ installed ? '已安装' : '未安装' }}
        </v-chip>
        <v-chip size="x-small" :color="loggedIn ? 'success' : 'warning'" variant="tonal" class="mr-1">
          {{ loggedIn ? '已登录' : '未登录' }}
        </v-chip>
        <v-chip size="x-small" color="info" variant="tonal" class="mr-1">
          续接参数 {{ resumeArgConfigured ? '已配置' : '未确认' }}
        </v-chip>
        <span class="section-note">{{ iflow?.home || status?.home || '' }}</span>
      </b>
    </div>
    <v-alert v-if="authMessage" type="info" variant="tonal" density="compact" class="mb-2">{{ authMessage }}</v-alert>

    <div class="catalog-param-grid">
      <v-combobox :model-value="fields.iflowCliBin || ''" :items="cliItems" label="CLI 可执行路径"
        placeholder="留空则依次查 IFLOW_CLI_BIN、npm 全局包、PATH"
        hint="命令行入口只收固定取件指令，消息正文留在本次投递的私有提示词文件中" persistent-hint
        @update:model-value="value => writeField('iflowCliBin', String(value ?? ''))">
        <template #append-inner>
          <v-progress-circular v-if="scanning" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runScan" />
        </template>
      </v-combobox>

      <v-combobox :model-value="fields.iflowHome || ''" :items="homeItems" label="iFlow 数据目录"
        placeholder="留空则使用 IFLOW_HOME，否则 ~/.iflow"
        hint="只读：扫描与投递都不会写入该目录" persistent-hint
        @update:model-value="value => writeField('iflowHome', String(value ?? ''))" />

      <v-combobox :model-value="fields.iflowCwd || ''" :items="projectItems" label="工作目录"
        placeholder="留空则使用 RabiRoute 根目录"
        hint="本次投递的执行目录；iFlow 按该目录折叠出的项目键定位会话" persistent-hint
        @update:model-value="value => writeField('iflowCwd', String(value ?? ''))">
        <template #append-inner>
          <v-progress-circular v-if="scanning" size="16" width="2" indeterminate />
          <v-icon v-else-if="projectItems.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runScan" />
        </template>
      </v-combobox>

      <v-combobox :model-value="selectedSessionLabel" :items="visibleSessionItems" item-title="title" item-value="value"
        label="会话" placeholder="选择已有 iFlow 会话"
        hint="保存完整会话 ID（session-<uuid> 文件主名）；未绑定会话时每次投递都会新开会话"
        persistent-hint @update:model-value="selectSession">
        <template #append-inner>
          <v-progress-circular v-if="scanning" size="16" width="2" indeterminate />
          <v-icon v-else-if="visibleSessionItems.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runScan" />
          <v-icon v-else-if="fields.iflowSessionId" icon="mdi-close-circle-outline" size="18" class="scan-btn" title="清除绑定" @click.stop="clearSession" />
        </template>
      </v-combobox>

      <v-combobox :model-value="fields.iflowResumeArgs || ''" :items="resumeArgPresets" label="会话续接参数（需实测）"
        placeholder='["--resume","{sessionId}"]'
        :hint="resumeArgConfigured ? '已配置；占位符 {sessionId} / {prompt} / {cwd} 会被替换' : '留空时绑定会话会拒绝投递，不会改用新会话'"
        persistent-hint @update:model-value="value => writeField('iflowResumeArgs', String(value ?? ''))" />

      <v-select :model-value="fields.iflowApprovalMode || 'yolo'" :items="approvalModeItems" item-title="title" item-value="value"
        label="审批模式" hint="非交互投递默认 yolo：否则 CLI 可能停在确认提示上直到超时" persistent-hint
        @update:model-value="value => writeField('iflowApprovalMode', String(value ?? ''))" />

      <v-text-field :model-value="fields.iflowModel || ''" label="模型"
        placeholder="留空则用 CLI 当前默认模型" hint="传给 --model；取值以客户端 /model 列表为准" persistent-hint
        @update:model-value="value => writeField('iflowModel', String(value ?? ''))" />
    </div>

    <v-alert v-if="selectionError" type="info" variant="tonal" density="compact" class="mt-2">{{ selectionError }}</v-alert>
    <v-alert v-else-if="fields.iflowSessionName && !fields.iflowSessionId" type="info" variant="tonal" density="compact" class="mt-2">
      已输入会话名称「{{ fields.iflowSessionName }}」，但还没有匹配到磁盘上的会话记录。RabiRoute 不会在扫描或失焦时创建会话。
    </v-alert>

    <div class="agent-action-bar mt-2">
      <div class="agent-action-status">
        <span v-if="!iflow" class="section-note">检测中…</span>
        <template v-else>
          <v-chip size="x-small" :color="iflow.delivery?.cliAvailable ? 'success' : 'error'" variant="tonal" class="mr-1">
            {{ iflow.delivery?.cliAvailable ? '可投递' : '不可投递' }}
          </v-chip>
          <v-chip v-if="selectedProjectKey" size="x-small" color="info" variant="tonal">项目键 {{ selectedProjectKey }}</v-chip>
        </template>
      </div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn size="small" variant="tonal" prepend-icon="mdi-refresh" :loading="scanning" @click="runScan">扫描</v-btn>
        <v-btn size="small" variant="tonal" color="primary" prepend-icon="mdi-download" :loading="installing"
          @click="installCli">安装 CLI（npm 全局）</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-book-open-variant" href="https://github.com/iflow-ai/iflow-cli#readme"
          target="_blank" rel="noopener">打开文档</v-btn>
      </div>
    </div>

    <v-alert v-if="installError" type="error" variant="tonal" density="compact" class="mt-2">{{ installError }}</v-alert>
    <v-alert v-else-if="iflow?.delivery && !iflow.delivery.cliAvailable && iflow.delivery.reason" type="warning" variant="tonal" density="compact" class="mt-2">
      {{ iflow.delivery.reason }}
    </v-alert>
    <v-alert v-else-if="installed && fields.iflowSessionId && !resumeArgConfigured" type="warning" variant="tonal" density="compact" class="mt-2">
      已绑定会话。投递前请在有 CLI 的机器执行 <code>iflow --help</code> 确认续接参数，并填入上面的「会话续接参数」。
    </v-alert>

    <div class="section-note mt-3 mb-1">诊断与环境清单</div>
    <div v-for="warning in warnings" :key="warning" class="status-row">
      <span>提示</span><b class="text-wrap">{{ warning }}</b>
    </div>
    <div class="status-row"><span>数据目录</span><b class="text-break">{{ iflow?.home || '-' }}（{{ iflow?.homeSource || '-' }}）</b></div>
    <div class="status-row"><span>CLI 入口</span><b class="text-break">{{ iflow?.delivery?.cliPath || status?.executablePath || '-' }}</b></div>
    <div class="status-row"><span>绑定会话 ID</span><b class="text-break">{{ fields.iflowSessionId || '-' }}</b></div>
    <div class="status-row"><span>项目键</span><b class="text-break">{{ selectedProjectKey || '-' }}</b></div>
    <div class="status-row"><span>最近一次 CLI 正常退出</span><b>{{ iflowState.lastNotificationAt || '-' }}</b></div>
    <div v-if="iflowState.lastDeliveryEvidence === 'cli-exit'" class="text-caption text-medium-emphasis">
      iFlow CLI 已正常退出。可在原会话核对本轮消息。
    </div>
    <div class="status-row"><span>来源</span><b>{{ iflowState.monitorSessionSource || '-' }}</b></div>
    <div class="status-row"><span>状态文件</span><b>{{ iflowState.statePath || iflow?.statePath || '-' }}</b></div>
    <div class="status-row"><span>会话记录</span><b class="text-break">{{ iflowState.lastSessionRecordPath || '-' }}</b></div>
    <v-alert v-if="iflowState.lastNotificationError" type="error" variant="tonal" density="compact" class="mt-2">
      <div>{{ iflowState.lastNotificationError }}</div>
      <div v-if="iflowState.lastNotificationRepair" class="mt-1">下一步：{{ iflowState.lastNotificationRepair }}</div>
    </v-alert>
  </div>
</template>

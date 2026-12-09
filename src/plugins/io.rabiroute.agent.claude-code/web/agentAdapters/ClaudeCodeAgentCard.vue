<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { resolvePrimaryAgentTarget } from "@shared/routeAgentTargets";
import type { AgentAdapterType, AgentScanResult, AgentScanSession } from "../../../../../ribiwebgui/src/types";
import type { AgentAdapterCardContext } from "../../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext";

const props = defineProps<{ context: AgentAdapterCardContext }>();

const store = useGatewayStore();

const gateway = computed(() => store.selectedGateway?.id === props.context.routeId ? store.selectedGateway : undefined);

const runtime = computed(() => props.context.runtime);

const agentScan = computed(() => props.context.scanState);

const adapterType: AgentAdapterType = "claudeCode";

/** Route fields owned by this package; the shared Gateway type may not declare them yet. */
type ClaudeRouteFields = {
  claudeSessionId?: string;
  claudeSessionName?: string;
  claudeCwd?: string;
  claudeBin?: string;
  claudePermissionMode?: string;
  claudeModel?: string;
};

const permissionModes = [
  { title: "默认（CLI 自身决定）", value: "" },
  { title: "acceptEdits", value: "acceptEdits" },
  { title: "plan", value: "plan" },
  { title: "auto", value: "auto" },
  { title: "dontAsk", value: "dontAsk" },
  { title: "bypassPermissions（放宽权限）", value: "bypassPermissions" }
];

type CliStatus = {
  installed?: boolean;
  binPath?: string;
  version?: string | null;
  loggedIn?: boolean;
  authMethod?: string;
  authSource?: string;
  configDirectory?: string;
  claudeHome?: string;
  sessionRoot?: string;
  desktopInstalled?: boolean;
  sessionCount?: number;
  warnings?: string[];
};

const status = ref<CliStatus | null>(null);
const statusLoading = ref(false);
const installing = ref(false);
const actionError = ref<string | null>(null);
const loginCommand = ref<string | null>(null);

/** Claude Desktop keeps its own session list; say so instead of implying the same tasks. */
const scopeChip = computed(() => status.value?.desktopInstalled ? "已安装 Claude Desktop（会话独立）" : "");

function touch(): void { props.context.touch(); }

function fields(): ClaudeRouteFields {
  return (gateway.value ?? {}) as unknown as ClaudeRouteFields;
}

function setField(key: keyof ClaudeRouteFields, value: string): void {
  const target = fields();
  target[key] = String(value || "");
  touch();
}

function normalizeClientPath(value?: string): string {
  return (value || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function samePath(left?: string, right?: string): boolean {
  const a = normalizeClientPath(left);
  const b = normalizeClientPath(right);
  return Boolean(a && b && a === b);
}

function agentScanFor(type: AgentAdapterType): AgentScanResult | undefined { return agentScan.value.agents[type]; }

function scanProjects(): string[] {
  const projects = agentScanFor(adapterType)?.projects ?? [];
  if (projects.length) return projects.filter(project => project.exists).map(project => project.path);
  return agentScan.value.cwdOptions;
}

function allSessions(): AgentScanSession[] {
  return agentScanFor(adapterType)?.sessions ?? [];
}

function projectSessions(): AgentScanSession[] {
  const selected = fields().claudeCwd || "";
  return allSessions().filter(session => !selected || !session.projectPath || samePath(session.projectPath, selected));
}

type SessionOption = Readonly<{ title: string; value: string }>;

/** The下拉 shows name + last time (disambiguation); the opaque ID stays in the value. */
function sessionOptions(): SessionOption[] {
  return projectSessions()
    .filter(session => Boolean(session.id))
    .map(session => ({
      title: [
        session.name,
        session.updatedAt ? new Date(session.updatedAt).toLocaleString() : "",
        session.projectPath || ""
      ].filter(Boolean).join(" · "),
      value: session.id as string
    }));
}

function sessionModel(): string {
  const bound = fields().claudeSessionId || "";
  if (bound && sessionOptions().some(option => option.value === bound)) return bound;
  return currentSessionName();
}

function currentSessionName(): string {
  const name = fields().claudeSessionName || "";
  if (name) return name;
  const bound = fields().claudeSessionId || "";
  const found = allSessions().find(session => session.id === bound);
  return found?.name || "";
}

function boundSessionLabel(): string {
  const id = fields().claudeSessionId || "";
  if (!id) return "未绑定（下一条消息会创建新会话）";
  const found = allSessions().find(session => session.id === id);
  return found ? `${found.name}（${found.updatedAt ? new Date(found.updatedAt).toLocaleString() : "时间未知"}）` : "已保存会话 ID，但本次扫描未找到该会话";
}

/**
 * A selected option carries the full ID; free text is a request for a new session, so the old
 * identity is cleared first and the next delivery creates the session.
 */
function selectSession(value: unknown): void {
  const raw = String(value || "");
  const target = fields();
  const found = allSessions().find(session => session.id === raw) ?? projectSessions().find(session => session.name === raw);
  if (found?.id) {
    target.claudeSessionId = found.id;
    target.claudeSessionName = found.name;
    if (found.projectPath) target.claudeCwd = found.projectPath;
  } else {
    target.claudeSessionId = "";
    target.claudeSessionName = raw;
  }
  touch();
}

function clearSession(): void {
  const target = fields();
  target.claudeSessionId = "";
  touch();
}

function adoptCreatedSession(): void {
  const created = agentStateFor(adapterType).lastCreatedSessionId as string | undefined;
  if (!created) return;
  const target = fields();
  target.claudeSessionId = created;
  const createdName = agentStateFor(adapterType).lastCreatedSessionName as string | undefined;
  if (createdName) target.claudeSessionName = createdName;
  touch();
}

async function fetchStatus(): Promise<void> {
  statusLoading.value = true;
  try {
    const response = await fetch("/api/agent/claude-code-status");
    const data = await response.json() as CliStatus;
    if (!unmounted) status.value = data;
  } catch (error) {
    actionError.value = String(error);
  } finally {
    statusLoading.value = false;
  }
}

async function installCli(): Promise<void> {
  if (installing.value) return;
  installing.value = true;
  actionError.value = null;
  try {
    const response = await fetch("/api/agent/claude-code-install", { method: "POST" });
    const data = await response.json() as { ok?: boolean; error?: string; stderr?: string };
    if (data.ok) await fetchStatus();
    else actionError.value = data.stderr || data.error || "安装失败";
  } catch (error) {
    actionError.value = String(error);
  } finally {
    installing.value = false;
  }
}

async function startLogin(): Promise<void> {
  actionError.value = null;
  try {
    const response = await fetch("/api/agent/claude-code-login", { method: "POST" });
    const data = await response.json() as { ok?: boolean; command?: string; message?: string; error?: string };
    if (data.ok && data.command) loginCommand.value = data.command;
    else actionError.value = data.error || data.message || "无法取得登录命令";
  } catch (error) {
    actionError.value = String(error);
  }
}

async function copyLoginCommand(): Promise<void> {
  if (!loginCommand.value) return;
  try { await navigator.clipboard.writeText(loginCommand.value); }
  catch { /* clipboard denial is not a delivery failure */ }
}

function agentStateFor(type: AgentAdapterType): Record<string, any> {
  const primary = gateway.value ? resolvePrimaryAgentTarget(gateway.value) : undefined;
  if (primary?.binding || (primary?.provider && primary.provider !== type)) return {};
  return (runtime.value.agentStates?.[type] ?? {}) as Record<string, any>;
}

let unmounted = false;
onBeforeUnmount(() => { unmounted = true; });
onMounted(() => { void fetchStatus(); });
</script>

<template>
  <div v-if="gateway">
    <v-alert v-if="agentScanFor(adapterType)?.warnings?.length" type="warning" variant="tonal" density="compact" class="mb-2">
      {{ agentScanFor(adapterType)?.warnings?.[0] }}
    </v-alert>

    <!-- CLI 路径 -> 项目目录 -> 会话 -->
    <div class="catalog-param-grid">
      <v-combobox
        :model-value="fields().claudeBin"
        :items="agentScanFor(adapterType)?.installCandidates?.map(item => item.path).filter(Boolean) ?? []"
        label="Claude Code 可执行路径"
        placeholder="claude"
        hint="留空则使用 PATH 或 npm 全局的 claude；安装后点右侧扫描"
        persistent-hint
        @update:model-value="(value) => setField('claudeBin', String(value ?? ''))"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="props.context.refreshScan()" />
        </template>
      </v-combobox>

      <v-combobox
        :model-value="fields().claudeCwd"
        :items="scanProjects()"
        label="项目目录"
        placeholder="选择 Claude Code 会话所属目录"
        hint="claude 进程的工作目录，决定会话归属"
        persistent-hint
        @update:model-value="(value) => setField('claudeCwd', String(value ?? ''))"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="props.context.refreshScan()" />
        </template>
      </v-combobox>

      <v-combobox
        :model-value="sessionModel()"
        :items="sessionOptions()"
        item-title="title"
        item-value="value"
        label="会话"
        placeholder="选择已有会话，或输入新名称"
        :hint="`--resume 会话；内部 ID：${fields().claudeSessionId ? '已保存' : '未保存'}`"
        persistent-hint
        @update:model-value="selectSession"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="props.context.refreshScan()" />
        </template>
      </v-combobox>

      <v-select
        :model-value="fields().claudePermissionMode"
        :items="permissionModes"
        label="权限模式"
        hint="留空沿用 CLI 默认（不自动放宽权限）"
        persistent-hint
        @update:model-value="(value) => setField('claudePermissionMode', String(value ?? ''))"
      />

      <v-text-field
        :model-value="fields().claudeModel"
        label="模型（可选）"
        placeholder="sonnet / opus / 完整模型名"
        hint="留空沿用 Claude Code 当前配置"
        persistent-hint
        @update:model-value="(value) => setField('claudeModel', String(value ?? ''))"
      />
    </div>

    <!-- 安装 / 登录 / 健康检查 -->
    <div class="agent-action-bar mt-2">
      <div class="agent-action-status">
        <span v-if="status === null && statusLoading" class="section-note">检测中…</span>
        <template v-else-if="status">
          <v-chip size="x-small" :color="status.installed ? 'success' : 'error'" variant="tonal" class="mr-1">
            {{ status.installed ? `已安装 ${status.version ?? ""}` : "未安装 Claude Code CLI" }}
          </v-chip>
          <v-chip size="x-small" :color="status.loggedIn ? 'success' : 'warning'" variant="tonal" class="mr-1">
            {{ status.loggedIn ? "已登录" : "未登录" }}
          </v-chip>
          <v-chip v-if="scopeChip" size="x-small" variant="tonal">{{ scopeChip }}</v-chip>
        </template>
        <span v-else class="section-note">状态不可用</span>
      </div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn v-if="status && !status.installed" size="small" variant="tonal" color="primary"
          :loading="installing" prepend-icon="mdi-download" @click="installCli">
          安装 Claude Code
        </v-btn>
        <v-btn v-if="status && status.installed && !status.loggedIn" size="small" variant="tonal" color="secondary"
          prepend-icon="mdi-login" @click="startLogin">
          登录方式
        </v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-refresh" :loading="statusLoading" @click="fetchStatus">
          刷新状态
        </v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-magnify" @click="props.context.refreshScan()">扫描会话</v-btn>
        <v-btn v-if="fields().claudeSessionId" size="small" variant="text" prepend-icon="mdi-link-off" @click="clearSession">
          绑定新会话
        </v-btn>
      </div>
    </div>

    <v-alert v-if="status && !status.installed" type="info" variant="tonal" density="compact" class="mt-2">
      未检测到 Claude Code CLI。安装：<code>npm install -g @anthropic-ai/claude-code</code>，或按官方文档
      <a href="https://code.claude.com/docs/en/overview" target="_blank" rel="noopener">code.claude.com/docs</a> 安装，然后回到这里点击“扫描会话”。
    </v-alert>

    <v-alert v-if="loginCommand" type="info" variant="tonal" density="compact" class="mt-2">
      <div class="d-flex align-center justify-space-between flex-wrap ga-2">
        <span>在终端运行 <code>{{ loginCommand }}</code> 完成浏览器授权，然后刷新状态。</span>
        <v-btn size="small" variant="text" prepend-icon="mdi-content-copy" @click="copyLoginCommand">复制命令</v-btn>
      </div>
    </v-alert>

    <v-alert v-if="actionError" type="error" variant="tonal" density="compact" class="mt-2">{{ actionError }}</v-alert>

    <!-- 运行时诊断 -->
    <template v-if="runtime.running !== undefined || agentStateFor(adapterType).statePath">
      <div class="mt-2">
        <template v-if="agentStateFor(adapterType).lastNotificationError">
          <v-alert type="warning" variant="tonal" density="compact" class="mb-1">
            {{ agentStateFor(adapterType).lastNotificationError }}
          </v-alert>
        </template>
        <div class="status-row"><span>绑定会话</span><b>{{ boundSessionLabel() }}</b></div>
        <div v-if="agentStateFor(adapterType).lastCreatedSessionId" class="status-row">
          <span>最近新建会话</span>
          <b>{{ agentStateFor(adapterType).lastCreatedSessionName || "Claude Code" }}</b>
          <v-btn size="x-small" variant="text" prepend-icon="mdi-link-variant" @click="adoptCreatedSession">采用</v-btn>
        </div>
        <div class="status-row"><span>最后成功</span><b>{{ agentStateFor(adapterType).lastNotificationAt || "-" }}</b></div>
        <div class="status-row"><span>CLI</span><b>{{ agentStateFor(adapterType).monitorThreadSource || "-" }}</b></div>
        <div class="status-row"><span>会话库</span><b>{{ status?.sessionRoot || "-" }}</b></div>
        <div class="status-row"><span>状态文件</span><b>{{ agentStateFor(adapterType).statePath || "-" }}</b></div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { resolvePrimaryAgentTarget } from "@shared/routeAgentTargets";
import type { AgentAdapterType, AgentScanResult, AgentScanSession, GatewayDefinition } from "../../../../../ribiwebgui/src/types";
import type { AgentAdapterCardContext } from "../../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext";

type CursorRoute = GatewayDefinition & {
  cursorThreadName?: string;
  cursorCwd?: string;
  cursorChatId?: string;
  cursorCliBin?: string;
};

type CursorScanResult = AgentScanResult & {
  installedDesktop?: boolean;
  desktopPath?: string;
  cliVersion?: string;
  authKind?: string;
  installCommands?: { windows: string; posix: string };
  loginCommand?: string;
  docsUrl?: string;
  restartManagerAfterInstall?: boolean;
};

type CursorStatus = {
  installed?: boolean;
  binPath?: string;
  cliVersion?: string;
  loggedIn?: boolean;
  authMessage?: string;
  cliConfigPath?: string;
  desktopInstalled?: boolean;
  desktopPath?: string;
  installCommands?: { windows: string; posix: string };
  loginCommand?: string;
  docsUrl?: string;
  downloadUrl?: string;
  restartManagerAfterInstall?: boolean;
};

const props = defineProps<{ context: AgentAdapterCardContext }>();
const store = useGatewayStore();

const gateway = computed(() => store.selectedGateway?.id === props.context.routeId ? store.selectedGateway : undefined);
const route = computed<CursorRoute | undefined>(() => gateway.value as CursorRoute | undefined);
const runtime = computed(() => props.context.runtime);
const agentScan = computed(() => props.context.scanState);
const agentType: AgentAdapterType = "cursorCli";

const cursorStatus = ref<CursorStatus | null>(null);
const statusLoading = ref(false);
const copied = ref<string>("");

function touch(): void { props.context.touch(); }
async function runAgentScan(): Promise<void> { await props.context.refreshScan(); }

function scanFor(): CursorScanResult | undefined {
  return agentScan.value.agents[agentType] as CursorScanResult | undefined;
}

function normalizeClientPath(value?: string): string {
  return (value || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}
function samePath(left?: string, right?: string): boolean {
  const a = normalizeClientPath(left);
  const b = normalizeClientPath(right);
  return Boolean(a && b && a === b);
}

const projectItems = computed(() => {
  const projects = scanFor()?.projects ?? [];
  if (projects.length) return projects.map(project => project.path);
  return agentScan.value.cwdOptions;
});

const sessions = computed<AgentScanSession[]>(() => scanFor()?.sessions ?? []);

const sessionItems = computed(() => sessions.value.map(session => ({
  title: `${session.name}${session.updatedAt ? ` · ${session.updatedAt}` : ""}`,
  value: session.id ?? session.name
})));

const sessionNames = computed(() => [...new Set(sessions.value.map(session => session.name))]);

const cursorBins = computed(() => {
  const candidates = (scanFor()?.installCandidates ?? []).filter(item => item.path).map(item => item.path as string);
  return [...new Set([...(cursorStatus.value?.binPath ? [cursorStatus.value.binPath] : []), ...candidates])];
});

// Writable route models: the shared gateway model has no cursor* fields yet, so the card
// owns the read/write boundary instead of relying on a widened shared type.
const cliBinModel = computed({
  get: () => route.value?.cursorCliBin ?? "",
  set: (value: string) => { if (route.value) { route.value.cursorCliBin = value; touch(); } }
});
const cwdModel = computed({
  get: () => route.value?.cursorCwd ?? "",
  set: (value: string) => { if (route.value) { route.value.cursorCwd = value; touch(); } }
});
const threadNameModel = computed({
  get: () => route.value?.cursorThreadName ?? "",
  set: (value: string) => { if (route.value) { route.value.cursorThreadName = value; touch(); } }
});
const chatIdModel = computed({
  get: () => route.value?.cursorChatId ?? "",
  set: (value: string) => {
    const target = route.value;
    if (!target) return;
    target.cursorChatId = value;
    const selected = sessions.value.find(session => (session.id ?? session.name) === value);
    if (selected) {
      target.cursorThreadName = selected.name;
      if (selected.projectPath && !target.cursorCwd) target.cursorCwd = selected.projectPath;
    }
    touch();
  }
});

const selectedSession = computed(() => sessions.value.find(session =>
  Boolean(route.value?.cursorChatId) && session.id === route.value?.cursorChatId));

const pathWarning = computed(() => {
  if (!route.value?.cursorCwd || !selectedSession.value?.projectPath) return "";
  return samePath(route.value.cursorCwd, selectedSession.value.projectPath)
    ? ""
    : `当前会话属于 ${selectedSession.value.projectPath}，和工作目录不一致。`;
});

const installed = computed(() => cursorStatus.value?.installed ?? scanFor()?.installed ?? false);
const loggedIn = computed(() => cursorStatus.value?.loggedIn ?? scanFor()?.auth?.loggedIn ?? false);
const desktopInstalled = computed(() => cursorStatus.value?.desktopInstalled ?? scanFor()?.installedDesktop ?? false);
const desktopPath = computed(() => cursorStatus.value?.desktopPath || scanFor()?.desktopPath || "");
const installCommands = computed(() => cursorStatus.value?.installCommands ?? scanFor()?.installCommands ?? {
  windows: "irm 'https://cursor.com/install?win32=true' | iex",
  posix: "curl https://cursor.com/install -fsS | bash"
});
const loginCommand = computed(() => cursorStatus.value?.loginCommand ?? scanFor()?.loginCommand ?? "cursor-agent login");
const docsUrl = computed(() => cursorStatus.value?.docsUrl ?? scanFor()?.docsUrl ?? "https://cursor.com/docs/cli");
const isWindowsClient = /^win/i.test(typeof navigator === "undefined" ? "" : navigator.platform || "");
const preferredInstallCommand = computed(() => isWindowsClient ? installCommands.value.windows : installCommands.value.posix);
const alternateInstallCommand = computed(() => isWindowsClient ? installCommands.value.posix : installCommands.value.windows);
const warnings = computed(() => scanFor()?.warnings ?? []);

async function fetchCursorStatus(): Promise<void> {
  statusLoading.value = true;
  try {
    const res = await fetch("/api/agent/cursor-status");
    cursorStatus.value = await res.json();
  } catch {
    cursorStatus.value = null;
  } finally {
    statusLoading.value = false;
  }
}

async function copyText(value: string, marker: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
    copied.value = marker;
  } catch {
    copied.value = "";
  }
}

function stateFor(): Record<string, unknown> {
  const primary = gateway.value ? resolvePrimaryAgentTarget(gateway.value) : undefined;
  if (primary?.binding || primary?.provider !== agentType) return {};
  return (runtime.value.agentStates?.[agentType] ?? {}) as Record<string, unknown>;
}

function stateText(key: string): string {
  const value = stateFor()[key];
  return typeof value === "string" && value ? value : "-";
}

onMounted(() => { void fetchCursorStatus(); });
</script>
<template>
  <div v-if="route">
    <v-alert type="warning" variant="tonal" density="compact" class="mb-2">
      实验级（未验证）：安装检测、登录判定、会话复用和真实投递尚未在登录态 Cursor CLI 上完成端到端验证。本端只驱动 cursor-agent CLI，不接管 Cursor 桌面端。
    </v-alert>
    <div class="catalog-param-grid">
      <v-combobox v-model="cliBinModel" :items="cursorBins" label="CLI 可执行路径" placeholder="cursor-agent"
        hint="留空则自动检测官方安装位置与 PATH 中的 cursor-agent" persistent-hint>
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="cursorBins.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>
      <v-combobox v-model="cwdModel" :items="projectItems" label="工作目录（--workspace）"
        placeholder="留空则使用 RabiRoute 根目录" hint="cursor-agent 以该目录作为工作区，并影响会话归属" persistent-hint>
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="projectItems.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>
      <v-combobox v-model="chatIdModel" :items="sessionItems" item-title="title" item-value="value"
        label="会话 ID（--resume）" placeholder="首次投递会自动创建并记录"
        hint="Cursor CLI 的 chat UUID；同一 ID 连续投递会续接同一会话" persistent-hint>
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="sessionItems.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>
      <v-combobox v-model="threadNameModel" :items="sessionNames" label="会话名称"
        placeholder="Cursor CLI" hint="仅用于显示与同名消歧，会话身份是上面的 chat ID" persistent-hint />
    </div>

    <div class="agent-action-bar mt-2">
      <div class="agent-action-status">
        <span v-if="cursorStatus === null" class="section-note">{{ statusLoading ? '检测中…' : '状态不可用' }}</span>
        <template v-else>
          <v-chip size="x-small" :color="installed ? 'success' : 'error'" variant="tonal" class="mr-1">
            {{ installed ? 'CLI 已安装' : 'CLI 未安装' }}
          </v-chip>
          <v-chip size="x-small" :color="loggedIn ? 'success' : 'warning'" variant="tonal" class="mr-1">
            {{ loggedIn ? '已登录' : '未登录' }}
          </v-chip>
          <v-chip size="x-small" :color="desktopInstalled ? 'info' : 'default'" variant="tonal">
            {{ desktopInstalled ? '桌面端已安装' : '桌面端未检测到' }}
          </v-chip>
        </template>
      </div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn size="small" variant="tonal" color="primary" prepend-icon="mdi-refresh"
          :loading="statusLoading" @click="fetchCursorStatus">刷新状态</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-magnify" :loading="agentScan.loading" @click="runAgentScan">扫描项目与会话</v-btn>
        <v-btn size="small" variant="text" icon="mdi-open-in-new" :href="docsUrl" target="_blank" rel="noopener noreferrer" title="打开 Cursor CLI 文档" />
      </div>
    </div>

    <v-alert v-if="cursorStatus && !installed" type="info" variant="tonal" density="compact" class="mt-2">
      <div class="font-weight-medium mb-1">未检测到 cursor-agent，按下面任一方式安装：</div>
      <div class="d-flex align-center flex-wrap ga-2 mb-1">
        <code style="word-break:break-all">{{ preferredInstallCommand }}</code>
        <v-btn size="x-small" variant="tonal" prepend-icon="mdi-content-copy" @click="copyText(preferredInstallCommand, 'install')">
          {{ copied === 'install' ? '已复制' : '复制安装命令' }}
        </v-btn>
      </div>
      <div class="section-note">另一平台命令：<code>{{ alternateInstallCommand }}</code></div>
      <div class="section-note mt-1">
        安装完成后需要重启 Manager，才会重新扫描到新的可执行文件。
        <a :href="docsUrl" target="_blank" rel="noopener noreferrer">官方文档</a>
      </div>
    </v-alert>

    <v-alert v-if="cursorStatus && installed && !loggedIn" type="warning" variant="tonal" density="compact" class="mt-2">
      <div class="d-flex align-center flex-wrap ga-2">
        <span>已安装但未登录，先在终端执行：<code>{{ loginCommand }}</code></span>
        <v-btn size="x-small" variant="tonal" prepend-icon="mdi-content-copy" @click="copyText(loginCommand, 'login')">
          {{ copied === 'login' ? '已复制' : '复制登录命令' }}
        </v-btn>
      </div>
      <div class="section-note mt-1">{{ cursorStatus.authMessage }} 无桌面环境时可先设 NO_OPEN_BROWSER=1，或改用 CURSOR_API_KEY。</div>
    </v-alert>

    <v-alert v-if="desktopInstalled" type="info" variant="tonal" density="compact" class="mt-2">
      <div>检测到 Cursor 桌面端。桌面端的工作区、历史和登录态属于桌面应用；本端投递只走 cursor-agent CLI，不会复用桌面会话。</div>
      <div v-if="desktopPath" class="section-note mt-1">{{ desktopPath }}</div>
    </v-alert>

    <v-alert v-if="pathWarning" type="warning" variant="tonal" density="compact" class="mt-2">{{ pathWarning }}</v-alert>

    <v-alert v-for="warning in warnings" :key="warning" type="info" variant="tonal" density="compact" class="mt-2">{{ warning }}</v-alert>

    <div class="mt-2">
      <template v-if="stateText('lastNotificationError') !== '-'">
        <v-alert type="warning" variant="tonal" density="compact" class="mb-1">
          {{ stateText('lastNotificationError') }}
          <span v-if="stateText('lastNotificationErrorKind') !== '-'">（{{ stateText('lastNotificationErrorKind') }}）</span>
        </v-alert>
      </template>
      <div class="status-row"><span>当前会话 ID</span><b>{{ stateText('monitorThreadId') }}</b></div>
      <div class="status-row"><span>会话来源</span><b>{{ stateText('monitorSessionSource') }}</b></div>
      <div class="status-row"><span>最后成功</span><b>{{ stateText('lastNotificationAt') }}</b></div>
      <div class="status-row"><span>CLI</span><b>{{ stateText('monitorThreadSource') }}</b></div>
      <div class="status-row"><span>工作目录</span><b>{{ stateText('monitorProjectPath') }}</b></div>
      <div class="status-row"><span>输出记录</span><b>{{ stateText('lastOutputPath') }}</b></div>
    </div>
  </div>
</template>

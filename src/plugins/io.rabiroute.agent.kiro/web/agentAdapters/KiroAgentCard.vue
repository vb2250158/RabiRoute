<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { resolvePrimaryAgentTarget } from "@shared/routeAgentTargets";
import type { AgentAdapterType, AgentScanResult, AgentScanSession, GatewayDefinition } from "../../../../../ribiwebgui/src/types";
import type { AgentAdapterCardContext } from "../../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext";

type KiroRoute = GatewayDefinition & {
  kiroSessionId?: string;
  kiroSessionName?: string;
  kiroCwd?: string;
  kiroCliBin?: string;
  kiroAgentEngine?: string;
  kiroAgent?: string;
  kiroModel?: string;
  kiroSessionMode?: string;
  kiroTrustTools?: string;
  kiroTrustAllTools?: string;
  kiroTimeoutMs?: number;
};

type KiroScanResult = AgentScanResult & {
  installedIde?: boolean;
  idePath?: string;
  configHome?: string;
  configHomeExists?: boolean;
  cliVersion?: string;
  authKind?: string;
  apiKeyPresent?: boolean;
  installCommands?: { windows: string; posix: string; brew: string };
  loginCommand?: string;
  updateCommand?: string;
  docsUrl?: string;
  headlessDocsUrl?: string;
  sessionDocsUrl?: string;
  downloadUrl?: string;
  restartManagerAfterInstall?: boolean;
  sessionListingReliable?: boolean;
  supportsSpecMode?: boolean;
};

type KiroStatus = {
  installed?: boolean;
  binPath?: string;
  cliVersion?: string;
  loggedIn?: boolean;
  authMessage?: string;
  authKind?: string;
  apiKeyPresent?: boolean;
  configHome?: string;
  configHomeExists?: boolean;
  ideInstalled?: boolean;
  idePath?: string;
  installCommands?: { windows: string; posix: string; brew: string };
  loginCommand?: string;
  updateCommand?: string;
  docsUrl?: string;
  headlessDocsUrl?: string;
  sessionDocsUrl?: string;
  downloadUrl?: string;
  restartManagerAfterInstall?: boolean;
  supportsSpecMode?: boolean;
};

const props = defineProps<{ context: AgentAdapterCardContext }>();
const store = useGatewayStore();

const gateway = computed(() => store.selectedGateway?.id === props.context.routeId ? store.selectedGateway : undefined);
const route = computed<KiroRoute | undefined>(() => gateway.value as KiroRoute | undefined);
const runtime = computed(() => props.context.runtime);
const agentScan = computed(() => props.context.scanState);
const agentType: AgentAdapterType = "kiro";

const kiroStatus = ref<KiroStatus | null>(null);
const statusLoading = ref(false);
const copied = ref<string>("");

function touch(): void { props.context.touch(); }
async function runAgentScan(): Promise<void> { await props.context.refreshScan(); }

function scanFor(): KiroScanResult | undefined {
  return agentScan.value.agents[agentType] as KiroScanResult | undefined;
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
  title: `${session.name}${session.updatedAt ? ` · ${session.updatedAt}` : ""}${session.projectPath ? ` · ${session.projectPath}` : ""}`,
  value: session.id ?? session.name
})));
const sessionNames = computed(() => [...new Set(sessions.value.map(session => session.name))]);

const kiroBins = computed(() => {
  const candidates = (scanFor()?.installCandidates ?? []).filter(item => item.path).map(item => item.path as string);
  return [...new Set([...(kiroStatus.value?.binPath ? [kiroStatus.value.binPath] : []), ...candidates])];
});

// Writable route models: the shared gateway model has no kiro* fields yet, so the card
// owns the read/write boundary instead of relying on a widened shared type.
function fieldModel(key: keyof KiroRoute, fallback = "") {
  return computed({
    get: () => (route.value?.[key] as string | undefined) ?? fallback,
    set: (value: string) => { if (route.value) { (route.value as Record<string, unknown>)[key] = value; touch(); } }
  });
}

const cliBinModel = fieldModel("kiroCliBin");
const cwdModel = fieldModel("kiroCwd");
const sessionNameModel = fieldModel("kiroSessionName");
const agentEngineModel = fieldModel("kiroAgentEngine", "v2");
const agentModel = fieldModel("kiroAgent");
const modelModel = fieldModel("kiroModel");
const sessionModeModel = fieldModel("kiroSessionMode");
const trustToolsModel = fieldModel("kiroTrustTools");
const trustAllToolsModel = fieldModel("kiroTrustAllTools");

const timeoutModel = computed({
  get: () => Number(route.value?.kiroTimeoutMs ?? 1800000),
  set: (value: number) => {
    if (!route.value) return;
    route.value.kiroTimeoutMs = Number.isFinite(value) && value > 0 ? value : 1800000;
    touch();
  }
});

const sessionIdModel = computed({
  get: () => route.value?.kiroSessionId ?? "",
  set: (value: string) => {
    const target = route.value;
    if (!target) return;
    target.kiroSessionId = value;
    const selected = sessions.value.find(session => (session.id ?? session.name) === value);
    if (selected) {
      target.kiroSessionName = selected.name;
      if (selected.projectPath && !target.kiroCwd) target.kiroCwd = selected.projectPath;
    }
    touch();
  }
});

const selectedSession = computed(() => sessions.value.find(session =>
  Boolean(route.value?.kiroSessionId) && session.id === route.value?.kiroSessionId));

const pathWarning = computed(() => {
  if (!route.value?.kiroCwd || !selectedSession.value?.projectPath) return "";
  return samePath(route.value.kiroCwd, selectedSession.value.projectPath)
    ? ""
    : `当前会话属于 ${selectedSession.value.projectPath}，和工作目录不一致。Kiro 按目录保存会话，请保持一致。`;
});

const specModeWithV2 = computed(() =>
  (route.value?.kiroSessionMode || "").trim().toLowerCase() === "spec"
  && (route.value?.kiroAgentEngine || "v2").trim().toLowerCase() !== "v3");

const installed = computed(() => kiroStatus.value?.installed ?? scanFor()?.installed ?? false);
const loggedIn = computed(() => kiroStatus.value?.loggedIn ?? scanFor()?.auth?.loggedIn ?? false);
const ideInstalled = computed(() => kiroStatus.value?.ideInstalled ?? scanFor()?.installedIde ?? false);
const idePath = computed(() => kiroStatus.value?.idePath || scanFor()?.idePath || "");
const apiKeyPresent = computed(() => kiroStatus.value?.apiKeyPresent ?? scanFor()?.apiKeyPresent ?? false);
const configHome = computed(() => kiroStatus.value?.configHome || scanFor()?.configHome || "");
const installCommands = computed(() => kiroStatus.value?.installCommands ?? scanFor()?.installCommands ?? {
  windows: "irm 'https://cli.kiro.dev/install.ps1' | iex",
  posix: "curl -fsSL https://cli.kiro.dev/install | bash",
  brew: "brew install kiro-cli"
});
const loginCommand = computed(() => kiroStatus.value?.loginCommand ?? scanFor()?.loginCommand ?? "kiro-cli login");
const updateCommand = computed(() => kiroStatus.value?.updateCommand ?? scanFor()?.updateCommand ?? "kiro-cli update");
const docsUrl = computed(() => kiroStatus.value?.docsUrl ?? scanFor()?.docsUrl ?? "https://kiro.dev/docs/cli/");
const headlessDocsUrl = computed(() => kiroStatus.value?.headlessDocsUrl ?? scanFor()?.headlessDocsUrl ?? "https://kiro.dev/docs/cli/headless/");
const sessionDocsUrl = computed(() => kiroStatus.value?.sessionDocsUrl ?? scanFor()?.sessionDocsUrl ?? "https://kiro.dev/docs/cli/chat/session-management/");
const isWindowsClient = /^win/i.test(typeof navigator === "undefined" ? "" : navigator.platform || "");
const preferredInstallCommand = computed(() => isWindowsClient ? installCommands.value.windows : installCommands.value.posix);
const alternateInstallCommand = computed(() => isWindowsClient ? installCommands.value.posix : installCommands.value.windows);
const warnings = computed(() => scanFor()?.warnings ?? []);
const engineItems = [
  { title: "Kiro 默认引擎", value: "" },
  { title: "V2（3.x 无交互默认）", value: "v2" },
  { title: "V3（支持 --mode spec）", value: "v3" }
];
const sessionModeItems = [
  { title: "默认（default）", value: "" },
  { title: "会话式 spec（仅 V3）", value: "spec" }
];

async function fetchKiroStatus(): Promise<void> {
  statusLoading.value = true;
  try {
    const res = await fetch("/api/agent/kiro-status");
    kiroStatus.value = await res.json();
  } catch {
    kiroStatus.value = null;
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

onMounted(() => { void fetchKiroStatus(); });
</script>
<template>
  <div v-if="route">
    <v-alert type="warning" variant="tonal" density="compact" class="mb-2">
      实验级（未验证）：本机未安装 kiro-cli，安装检测、登录判定、会话复用和真实投递尚未在登录态 Kiro CLI 上完成端到端验证。本端只驱动 kiro-cli，不接管 Kiro IDE。
    </v-alert>
    <div class="catalog-param-grid">
      <v-combobox v-model="cliBinModel" :items="kiroBins" label="Kiro 可执行路径" placeholder="kiro-cli"
        hint="留空则自动检测官方安装位置与 PATH 中的 kiro-cli" persistent-hint>
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="kiroBins.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>
      <v-combobox v-model="cwdModel" :items="projectItems" label="工作目录（会话按目录保存）"
        placeholder="留空则使用 RabiRoute 根目录" hint="kiro-cli 以该目录为工作区；Kiro 的会话按目录存放在 ~/.kiro" persistent-hint>
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="projectItems.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>
      <v-combobox v-model="sessionIdModel" :items="sessionItems" item-title="title" item-value="value"
        label="会话 ID（--resume-id）" placeholder="首次投递会新建会话并记入账本"
        hint="Kiro 会话 ID 是 UUID；同一 ID 连续投递会续接同一会话" persistent-hint>
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="sessionItems.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>
      <v-combobox v-model="sessionNameModel" :items="sessionNames" label="会话名称"
        placeholder="Kiro CLI" hint="仅用于显示与同名消歧；会话身份是上面的会话 ID" persistent-hint />
      <v-select v-model="agentEngineModel" :items="engineItems" item-title="title" item-value="value"
        label="Agent harness" hint="无交互运行建议固定 --v2/--v3，避免升级后默认值变化" persistent-hint />
      <v-text-field v-model="agentModel" label="自定义 agent（--agent）" placeholder="留空使用默认 agent"
        hint="Kiro 的 .kiro/agents/<name>；名称不可用时 Kiro 以退出码 4 结束" persistent-hint />
      <v-text-field v-model="modelModel" label="模型（--model）" placeholder="留空沿用 agent 或会话的模型"
        hint="显式值会覆盖 agent 配置与 chat.defaultModel" persistent-hint />
      <v-select v-model="sessionModeModel" :items="sessionModeItems" item-title="title" item-value="value"
        label="会话模式" hint="--mode 只对 V3 生效；spec 只能本地运行" persistent-hint />
      <v-text-field v-model="trustToolsModel" label="工具信任列表（--trust-tools）" placeholder="read,grep,glob"
        hint="无交互运行没有审批人：未信任的工具调用会被拒绝" persistent-hint />
      <v-text-field v-model="trustAllToolsModel" label="信任全部工具（--trust-all-tools）" placeholder="true 或留空"
        hint="等于放弃逐项审批，仅在你信任该工作目录时使用" persistent-hint />
      <v-text-field v-model.number="timeoutModel" type="number" label="超时（毫秒）"
        :hint="`默认 ${1800000} 毫秒（30 分钟）；超时后结果未知，不会自动重投`" persistent-hint />
    </div>

    <div class="agent-action-bar mt-2">
      <div class="agent-action-status">
        <span v-if="kiroStatus === null" class="section-note">{{ statusLoading ? '检测中…' : '状态不可用' }}</span>
        <template v-else>
          <v-chip size="x-small" :color="installed ? 'success' : 'error'" variant="tonal" class="mr-1">
            {{ installed ? 'CLI 已安装' : 'CLI 未安装' }}
          </v-chip>
          <v-chip size="x-small" :color="loggedIn ? 'success' : 'warning'" variant="tonal" class="mr-1">
            {{ loggedIn ? '已登录' : '未登录' }}
          </v-chip>
          <v-chip size="x-small" :color="ideInstalled ? 'info' : 'default'" variant="tonal">
            {{ ideInstalled ? 'IDE 已安装' : 'IDE 未检测到' }}
          </v-chip>
        </template>
      </div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn size="small" variant="tonal" color="primary" prepend-icon="mdi-refresh"
          :loading="statusLoading" @click="fetchKiroStatus">刷新状态</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-magnify" :loading="agentScan.loading" @click="runAgentScan">扫描项目与会话</v-btn>
        <v-btn size="small" variant="text" icon="mdi-open-in-new" :href="headlessDocsUrl" target="_blank" rel="noopener noreferrer" title="打开 Kiro 无交互模式文档" />
      </div>
    </div>

    <v-alert v-if="kiroStatus && !installed" type="info" variant="tonal" density="compact" class="mt-2">
      <div class="font-weight-medium mb-1">未检测到 kiro-cli，按下面任一方式安装：</div>
      <div class="d-flex align-center flex-wrap ga-2 mb-1">
        <code style="word-break:break-all">{{ preferredInstallCommand }}</code>
        <v-btn size="x-small" variant="tonal" prepend-icon="mdi-content-copy" @click="copyText(preferredInstallCommand, 'install')">
          {{ copied === 'install' ? '已复制' : '复制安装命令' }}
        </v-btn>
      </div>
      <div class="section-note">另一平台命令：<code>{{ alternateInstallCommand }}</code>；macOS 也可用 <code>{{ installCommands.brew }}</code></div>
      <div class="section-note mt-1">
        Windows 只在 Windows 11 + Windows Terminal/PowerShell 下受支持（不支持 cmd.exe）。安装完成后需要重启 Manager 才会重新扫描到新的可执行文件。
        <a :href="docsUrl" target="_blank" rel="noopener noreferrer">官方文档</a>
      </div>
    </v-alert>

    <v-alert v-if="kiroStatus && installed && !loggedIn" type="warning" variant="tonal" density="compact" class="mt-2">
      <div class="d-flex align-center flex-wrap ga-2">
        <span>已安装但未检测到登录态，先在终端执行：<code>{{ loginCommand }}</code></span>
        <v-btn size="x-small" variant="tonal" prepend-icon="mdi-content-copy" @click="copyText(loginCommand, 'login')">
          {{ copied === 'login' ? '已复制' : '复制登录命令' }}
        </v-btn>
      </div>
      <div class="section-note mt-1">
        {{ kiroStatus.authMessage }} 远程/无浏览器环境加 <code>--use-device-flow</code>；CI 场景可改用 <code>KIRO_API_KEY</code>（仅 Pro 及以上订阅）。
      </div>
    </v-alert>

    <v-alert v-if="apiKeyPresent" type="info" variant="tonal" density="compact" class="mt-2">
      检测到环境变量 <code>KIRO_API_KEY</code>。Kiro 的优先级是「本机登录态 &gt; API key &gt; 无凭据」，登录态存在时 API key 不会生效。
    </v-alert>

    <v-alert v-if="ideInstalled" type="info" variant="tonal" density="compact" class="mt-2">
      <div>检测到 Kiro IDE。IDE 与 CLI 是两条独立的安装与登录线，本端投递只走 kiro-cli，不会复用 IDE 窗口里的会话。</div>
      <div v-if="idePath" class="section-note mt-1">{{ idePath }}</div>
    </v-alert>

    <v-alert v-if="configHome" type="info" variant="tonal" density="compact" class="mt-2">
      Kiro 配置与会话库：<code>{{ configHome }}</code>
      <span v-if="!installed" class="section-note">（目录存在但未找到 CLI 可执行文件，请补装 kiro-cli）</span>
    </v-alert>

    <v-alert v-if="specModeWithV2" type="warning" variant="tonal" density="compact" class="mt-2">
      会话模式选了 spec 但 harness 不是 V3：Kiro 只对 V3 生效 <code>--mode</code>，本端会跳过该参数。要真正使用 spec 模式，请把 Agent harness 改成 V3。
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
      <div class="status-row"><span>更新命令</span><b>{{ updateCommand }}</b></div>
      <div class="section-note mt-1">
        会话管理来源：
        <a :href="sessionDocsUrl" target="_blank" rel="noopener noreferrer">Kiro Session Management</a>
        ·
        <a :href="headlessDocsUrl" target="_blank" rel="noopener noreferrer">Headless mode</a>
      </div>
    </div>
  </div>
</template>

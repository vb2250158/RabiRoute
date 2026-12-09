<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import type { AgentAdapterType, AgentScanResult } from "../../../../../ribiwebgui/src/types";
import type { AgentAdapterCardContext } from "../../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext";

const props = defineProps<{ context: AgentAdapterCardContext }>();

const store = useGatewayStore();

const gateway = computed(() => store.selectedGateway?.id === props.context.routeId ? store.selectedGateway : undefined);

const runtime = computed(() => props.context.runtime);

const agentScan = computed(() => props.context.scanState);

const agentType: AgentAdapterType = "aider";

/** Route fields owned by this package (declared in route-config.json). */
type AiderRouteFields = {
  aiderBin?: string;
  aiderCwd?: string;
  aiderModel?: string;
  aiderGitMode?: string;
  aiderExtraArgs?: string;
  aiderTimeoutMs?: number | string;
};

type AiderCapabilities = {
  canDeliver: boolean;
  ready: boolean;
  hasSession: false;
  canListSessions: false;
  canCreateSession: false;
  canResumeSession: false;
  canListProjects: boolean;
  runtimeMaturity: "experimental" | "stub";
};

type AiderCredentials = {
  configured: boolean;
  model: string;
  modelSource: string;
  provider: string;
  providerEnvKey: string;
  detectedProviders: readonly string[];
  missingKeys: readonly string[];
  keySource: string;
  interactiveRisk: boolean;
  message: string;
};

type AiderScanDetail = {
  cli: { detected: boolean; bin: string; binSource: string; version: string; versionSource: string; launch: { kind: string } };
  credentials: AiderCredentials;
  model: string;
  modelSource: string;
  gitMode: string;
  extraArgs: readonly string[];
  extraArgsError?: string;
  capabilities: AiderCapabilities;
  paths: {
    stateRoot: string;
    cacheDir: string;
    configFiles: readonly { path: string; exists: boolean }[];
    envFiles: readonly { path: string; exists: boolean }[];
  };
  projects: readonly { path: string; updatedAt?: string; insideGitRepository: boolean; hasChatHistory: boolean; hasInputHistory: boolean }[];
  install: { docsUrl: string; keysUrl: string; scriptingUrl: string; optionsUrl: string; commands: Record<string, string> };
};

type AiderScanView = AgentScanResult & { aider?: AiderScanDetail };

type AiderStatusPayload = {
  installed?: boolean;
  bin?: string;
  binSource?: string;
  launchKind?: string;
  version?: string;
  versionSource?: string;
  model?: string;
  modelSource?: string;
  credentials?: AiderCredentials;
  gitMode?: string;
  extraArgs?: string[];
  extraArgsError?: string;
  configFiles?: { path: string; exists: boolean }[];
  envFiles?: { path: string; exists: boolean }[];
  cacheDir?: string;
  warnings?: string[];
  commands?: Record<string, string>;
};

const route = computed(() => (gateway.value ?? {}) as unknown as AiderRouteFields);

const scan = computed<AiderScanView | undefined>(() => agentScan.value.agents[agentType] as AiderScanView | undefined);

const detail = computed<AiderScanDetail | undefined>(() => scan.value?.aider);

const status = ref<AiderStatusPayload | null>(null);

const statusLoading = ref(false);

const statusError = ref<string | null>(null);

const copied = ref<string | null>(null);

function touch(): void { props.context.touch(); }

async function runAgentScan(): Promise<void> {
  await props.context.refreshScan();
  await fetchStatus();
}

const cliCandidates = computed(() => (scan.value?.installCandidates ?? [])
  .flatMap(candidate => (candidate.path ? [candidate.path] : [])));

const projectPaths = computed(() => (scan.value?.projects ?? []).map(project => project.path));

/** Projects with a real `.aider.chat.history.md` are the ones aider already ran in. */
const projectsWithHistory = computed(() => (detail.value?.projects ?? []).filter(project => project.hasChatHistory));

const runtimeMaturity = computed(() => detail.value?.capabilities.runtimeMaturity ?? "stub");

const maturityLabel = computed(() => runtimeMaturity.value === "experimental" ? "实验（未端到端验证）" : "占位（无可用投递入口）");

const gitModeOptions = [
  { title: "自动（推荐）", value: "auto" },
  { title: "始终启用 git 集成", value: "git" },
  { title: "禁用 git 集成", value: "no-git" }
];

const extraArgsError = computed(() => {
  const raw = route.value.aiderExtraArgs?.trim();
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || !parsed.every(item => typeof item === "string")) return '额外参数必须是字符串数组，例如 ["--no-stream"]';
    return "";
  } catch {
    return "额外参数不是合法 JSON 数组，投递会直接失败。";
  }
});

const timeoutError = computed(() => {
  const raw = route.value.aiderTimeoutMs;
  if (raw === undefined || raw === null || `${raw}`.trim() === "") return "";
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? "" : "超时必须是正数毫秒数。";
});

function agentState(): Record<string, any> {
  return runtime.value.agentStates?.[agentType] ?? {};
}

async function fetchStatus(): Promise<void> {
  statusLoading.value = true;
  statusError.value = null;
  try {
    const response = await fetch("/api/agent/aider-status");
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    status.value = body as AiderStatusPayload;
  } catch (error) {
    statusError.value = userFacingError(error);
  } finally {
    statusLoading.value = false;
  }
}

async function copyCommand(kind: keyof NonNullable<AiderStatusPayload["commands"]>): Promise<void> {
  const text = status.value?.commands?.[kind] ?? "";
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    copied.value = `${kind}:${text}`;
  } catch (error) {
    copied.value = `复制失败：${userFacingError(error)}`;
  }
}

onMounted(() => { void fetchStatus(); });
</script>
<template>
  <div v-if="gateway">
    <v-alert type="warning" variant="tonal" density="compact" class="mb-2">
      <div class="font-weight-medium">Aider 端目前是「实验」能力：本机没有安装 aider，也没有完成真实端到端烟测。</div>
      <ul class="mt-1 pl-4">
        <li>只有一条真实消息路径：每次投递启动一次 <code>aider --message-file</code>，执行完退出，没有常驻进程，也没有第二条 Runtime。</li>
        <li><b>Aider 没有会话概念</b>：<code>--restore-chat-history</code> 只是把本地 chat history 重放进一段新对话，没有会话 ID、不能选择会话、也不是续投，所以这里不提供会话下拉。</li>
        <li>投递固定追加 <code>--no-check-update</code>，避免在 <code>--yes-always</code> 下自动 pip 升级；工作目录不在 git 仓库时追加 <code>--no-git</code>，避免 aider 自动 <code>git init</code> 并改写 <code>.gitignore</code>。</li>
      </ul>
    </v-alert>

    <div class="agent-action-bar mb-2">
      <div class="agent-action-status d-flex flex-wrap align-center ga-2">
        <span v-if="!scan" class="section-note">尚未扫描</span>
        <template v-else>
          <v-chip size="x-small" :color="scan.installed ? 'success' : 'error'" variant="tonal">
            {{ scan.installed ? '已安装 aider' : '未安装 aider' }}
          </v-chip>
          <v-chip size="x-small" :color="detail?.credentials.configured ? 'success' : 'warning'" variant="tonal">
            {{ detail?.credentials.configured ? '已检测到凭据' : '未检测到凭据' }}
          </v-chip>
          <v-chip size="x-small" :color="detail?.cli.launch.kind === 'none' ? 'default' : 'info'" variant="tonal">
            {{ detail?.cli.launch.kind === 'python-module' ? 'python -m aider' : detail?.cli.launch.kind === 'executable' ? 'aider 可执行文件' : '无启动入口' }}
          </v-chip>
          <v-chip size="x-small" :color="runtimeMaturity === 'experimental' ? 'info' : 'error'" variant="tonal">
            运行时能力：{{ maturityLabel }}
          </v-chip>
        </template>
      </div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn size="small" variant="tonal" prepend-icon="mdi-refresh" :loading="agentScan.loading" @click="runAgentScan">重新扫描</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-cloud-refresh-outline" :loading="statusLoading" @click="fetchStatus">刷新状态</v-btn>
      </div>
    </div>

    <v-alert v-if="statusError" type="error" variant="tonal" density="compact" class="mb-2">{{ statusError }}</v-alert>

    <div class="catalog-param-grid">
      <v-combobox
        v-model="route.aiderBin"
        :items="cliCandidates"
        label="CLI 可执行路径"
        placeholder="留空则依次使用 uv tool 目录、pip/pipx 安装目录与 PATH 中的 aider"
        hint="Route 指定值优先；都没有时退回 python -m aider（可用 AIDER_PYTHON 指定解释器）"
        persistent-hint
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="cliCandidates.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>

      <v-combobox
        v-model="route.aiderCwd"
        :items="projectPaths"
        label="工作目录"
        placeholder="本轮执行目录（aider 在该目录读写文件）"
        hint="投递前会校验目录是否存在；带「已使用」标记的目录里发现过 .aider.chat.history.md"
        persistent-hint
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="projectPaths.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>

      <v-combobox
        v-model="route.aiderModel"
        :items="[]"
        label="模型（--model）"
        placeholder="留空则使用 AIDER_MODEL 或 .aider.conf.yml 的 model"
        hint="没有模型也没有 API key 时 aider 会进入交互式 OAuth，本端会在启动前就报错"
        persistent-hint
        @update:model-value="touch"
      />

      <v-select
        v-model="route.aiderGitMode"
        :items="gitModeOptions"
        item-title="title"
        item-value="value"
        label="git 模式"
        hint="自动：在 git 仓库内保留集成，否则追加 --no-git 以避免自动 git init"
        persistent-hint
        @update:model-value="touch"
      />

      <v-text-field
        v-model="route.aiderExtraArgs"
        :error-messages="extraArgsError"
        label="额外参数（JSON 字符串数组）"
        placeholder='["--no-stream"]'
        hint="原样追加到 aider 命令行；权限类设置请留在 .aider.conf.yml 里管理"
        persistent-hint
        @update:model-value="touch"
      />

      <v-text-field
        v-model="route.aiderTimeoutMs"
        :error-messages="timeoutError"
        label="超时（毫秒）"
        placeholder="900000"
        hint="单次 aider 执行的最长等待时间，超时会终止进程树"
        persistent-hint
        @update:model-value="touch"
      />
    </div>

    <v-alert type="info" variant="tonal" density="compact" class="mt-2">
      该 Agent 没有可绑定的会话：Aider 是命令行工具，每次执行都是基于工作目录文件上下文的新对话，
      没有 session ID、没有 <code>--resume</code>/<code>--session-id</code>，也没有会话列表接口。因此这里不提供会话下拉，也不会保存会话 ID。
    </v-alert>

    <div class="agent-action-bar mt-2">
      <div class="agent-action-status section-note">安装与配置 API key 需要用户在终端完成，本端只提供可复制的官方命令，不会代为执行全局安装。</div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn size="small" variant="tonal" color="primary" prepend-icon="mdi-content-copy" @click="copyCommand('recommended')">复制安装命令</v-btn>
        <v-btn size="small" variant="tonal" prepend-icon="mdi-content-copy" @click="copyCommand('recommendedStep2')">复制 aider-install</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-content-copy" @click="copyCommand('uvTool')">复制 uv tool 命令</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-content-copy" @click="copyCommand('pip')">复制 pip 命令</v-btn>
        <v-btn v-if="detail?.install.docsUrl" size="small" variant="text" prepend-icon="mdi-book-open-variant" :href="detail?.install.docsUrl" target="_blank" rel="noopener">安装文档</v-btn>
        <v-btn v-if="detail?.install.keysUrl" size="small" variant="text" prepend-icon="mdi-key-outline" :href="detail?.install.keysUrl" target="_blank" rel="noopener">模型与 API key</v-btn>
      </div>
    </div>

    <v-alert v-if="copied" type="info" variant="tonal" density="compact" class="mt-2">
      {{ copied.startsWith('复制失败') ? copied : `已复制：${copied.slice(copied.indexOf(':') + 1)}` }}
    </v-alert>

    <div v-if="detail" class="mt-2">
      <div class="status-row"><span>CLI 版本</span><b>{{ detail.cli.version || '未知' }}（{{ detail.cli.versionSource }}）</b></div>
      <div class="status-row"><span>启动入口</span><b>{{ detail.cli.bin || '未找到' }}（{{ detail.cli.binSource }}）</b></div>
      <div class="status-row"><span>模型</span><b>{{ detail.model || '未解析' }}（{{ detail.modelSource }}）</b></div>
      <div class="status-row"><span>凭据</span><b>{{ detail.credentials.configured ? '已检测到' : '未检测到' }}（{{ detail.credentials.keySource }}）</b></div>
      <div class="status-row"><span>提供商 API key</span><b>{{ detail.credentials.providerEnvKey || (detail.credentials.provider === 'local' ? '本地端点，无需 key' : '-') }}</b></div>
      <div class="status-row"><span>已检测到的提供商</span><b>{{ detail.credentials.detectedProviders.length ? detail.credentials.detectedProviders.join('、') : '-' }}</b></div>
      <div class="status-row"><span>git 模式</span><b>{{ detail.gitMode }}</b></div>
      <div class="status-row"><span>配置文件</span><b>{{ detail.paths.configFiles.filter(f => f.exists).map(f => f.path).join('；') || '均未创建' }}</b></div>
      <div class="status-row"><span>aider 缓存目录</span><b>{{ detail.paths.cacheDir }}</b></div>
      <div class="status-row"><span>已使用过的目录</span><b>{{ projectsWithHistory.length ? projectsWithHistory.map(p => p.path).join('；') : '暂无 .aider.chat.history.md' }}</b></div>
      <div class="status-row"><span>可编程投递</span><b>{{ detail.capabilities.canDeliver ? '可用（一次执行）' : '不可用' }}</b></div>
      <div class="status-row"><span>会话能力</span><b>不可列出 / 不可创建 / 不可续接</b></div>
    </div>

    <v-alert v-if="detail?.extraArgsError" type="error" variant="tonal" density="compact" class="mt-2">{{ detail?.extraArgsError }}</v-alert>

    <v-alert v-if="detail && !detail.credentials.configured" type="warning" variant="tonal" density="compact" class="mt-2">
      {{ detail.credentials.message }}
    </v-alert>

    <template v-if="(scan?.warnings?.length ?? 0) > 0">
      <v-divider class="my-2" />
      <div class="section-note mb-1">诊断提示</div>
      <ul class="text-caption pl-4">
        <li v-for="warning in scan?.warnings ?? []" :key="warning" class="mb-1">{{ warning }}</li>
      </ul>
    </template>

    <template v-if="runtime.running !== undefined">
      <v-divider class="my-2" />
      <v-alert v-if="agentState().lastNotificationError" type="warning" variant="tonal" density="compact" class="mb-1">
        {{ agentState().lastNotificationError }}
      </v-alert>
      <div class="status-row"><span>最后成功</span><b>{{ agentState().lastNotificationAt || '-' }}</b></div>
      <div class="status-row"><span>来源</span><b>{{ agentState().monitorThreadSource || '-' }}</b></div>
      <div class="status-row"><span>执行目录</span><b>{{ agentState().monitorProjectPath || '-' }}</b></div>
      <div class="status-row"><span>本轮 git 集成</span><b>{{ agentState().lastWorkspaceIsGitRepo ? '启用' : '未启用（--no-git）' }}</b></div>
      <div class="status-row"><span>回执账本</span><b>{{ agentState().lastReceiptPath || '-' }}</b></div>
      <div class="status-row"><span>状态文件</span><b>{{ agentState().statePath || '-' }}</b></div>
    </template>
  </div>
</template>

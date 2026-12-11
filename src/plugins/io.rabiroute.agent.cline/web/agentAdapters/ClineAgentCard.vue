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

const agentType: AgentAdapterType = "cline";

/** Route fields owned by this package (declared in route-config.json). */
type ClineRouteFields = {
  clineBin?: string;
  clineCwd?: string;
  clineSessionId?: string;
  clineSessionName?: string;
  clineModel?: string;
  clineDataDir?: string;
  clineArgs?: string;
};

type ClineCapabilities = {
  canDeliver: boolean;
  ready: boolean;
  canListSessions: boolean;
  canCreateSession: boolean;
  canResumeSession: boolean;
  canOpenIde: boolean;
  extensionIsViewEntryOnly: true;
  runtimeMaturity: "experimental" | "stub";
};

type ClineScanDetail = {
  cli: { detected: boolean; bin: string; binSource: string; version: string; versionSource: string };
  extension: { detected: boolean; extensionDirs: readonly string[]; taskDirs: readonly string[]; editors: readonly string[] };
  auth: { required: true; loggedIn: boolean; source: string; detail: string };
  capabilities: ClineCapabilities;
  paths: { clineHome: string; dataDir: string; sessionsDbPath: string; providersPath: string; logPath: string };
  install: { command: string; documentationUrl: string; npmUrl: string; repositoryUrl: string; marketplaceUrl: string; extensionId: string };
  hub: { dashboardUrl: string; isDeliveryPath: false };
  history: { attempted: boolean; ok: boolean; error: string; limit: number; returned: number };
};

type ClineScanView = AgentScanResult & { cline?: ClineScanDetail };

type ClineStatusPayload = {
  installed?: boolean;
  bin?: string;
  version?: string;
  loggedIn?: boolean;
  authMessage?: string;
  extensionInstalled?: boolean;
  extensionDirs?: string[];
  taskDirs?: string[];
  dataDir?: string;
  sessionsDbPath?: string;
  providersPath?: string;
  sessionCount?: number;
  latestSession?: { sessionId: string; name: string; updatedAt: string };
  historyError?: string;
  warnings?: string[];
  commands?: Record<string, string>;
};

const route = computed(() => (gateway.value ?? {}) as unknown as ClineRouteFields);

const scan = computed<ClineScanView | undefined>(() => agentScan.value.agents[agentType] as ClineScanView | undefined);

const detail = computed<ClineScanDetail | undefined>(() => scan.value?.cline);

const status = ref<ClineStatusPayload | null>(null);

const statusLoading = ref(false);

const statusError = ref<string | null>(null);

const openResult = ref<{ ok: boolean; message: string } | null>(null);

const openingIde = ref(false);

const copied = ref<string | null>(null);

function touch(): void { props.context.touch(); }

async function runAgentScan(): Promise<void> {
  await props.context.refreshScan();
  await fetchStatus();
}

const cliCandidates = computed(() => (scan.value?.installCandidates ?? [])
  .flatMap(candidate => (candidate.path ? [candidate.path] : [])));

const projectPaths = computed(() => (scan.value?.projects ?? []).map(project => project.path));

const capabilities = computed<ClineCapabilities | undefined>(() => detail.value?.capabilities);

/**
 * A session picker is rendered only when the CLI can really list sessions. With no
 * CLI there is nothing to enumerate and the card must not fake an empty dropdown.
 */
const canListSessions = computed(() => capabilities.value?.canListSessions === true);

const runtimeMaturity = computed<"experimental" | "stub">(() => capabilities.value?.runtimeMaturity ?? "stub");

const maturityLabel = computed(() => runtimeMaturity.value === "experimental"
  ? "实验（未端到端验证）"
  : "占位（无可用投递入口）");

type SessionOption = { value: string; title: string; updatedAt: string; projectPath: string };

const sessionOptions = computed<SessionOption[]>(() => (scan.value?.sessions ?? [])
  .flatMap(session => (session.id
    ? [{
        value: session.id,
        title: session.name,
        updatedAt: session.updatedAt ?? "",
        projectPath: session.projectPath ?? ""
      }]
    : [])));

const sessionsReadFailed = computed(() => detail.value?.history.attempted === true && detail.value?.history.ok === false);

const savedSessionMissing = computed(() => {
  const id = route.value.clineSessionId?.trim();
  if (!id || !canListSessions.value || sessionsReadFailed.value) return false;
  return !sessionOptions.value.some(option => option.value === id);
});

/** Selecting a session adopts its id, its visible name and its workspace. */
function selectSession(value: unknown): void {
  const id = typeof value === "string" ? value.trim() : "";
  const picked = sessionOptions.value.find(option => option.value === id);
  if (picked) {
    route.value.clineSessionId = picked.value;
    route.value.clineSessionName = picked.title;
    if (picked.projectPath) route.value.clineCwd = picked.projectPath;
  } else {
    route.value.clineSessionId = "";
  }
  touch();
}

/**
 * Typing a new name is an explicit intent to target a different session, so the
 * stale id is cleared first and the next save resolves by name + workspace.
 */
function onSessionNameInput(value: unknown): void {
  const next = typeof value === "string" ? value : "";
  const currentId = route.value.clineSessionId?.trim() ?? "";
  if (!currentId) { touch(); return; }
  const selected = sessionOptions.value.find(option => option.value === currentId);
  if (selected && selected.title === next) { touch(); return; }
  route.value.clineSessionId = "";
  touch();
}

const argsJsonError = computed(() => {
  const raw = route.value.clineArgs?.trim();
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || !parsed.every(item => typeof item === "string")) return "额外参数必须是字符串数组，例如 [\"--auto-approve\",\"false\"]";
    return "";
  } catch {
    return "额外参数不是合法 JSON 数组，投递会直接失败。";
  }
});

function agentState(): Record<string, any> {
  return runtime.value.agentStates?.[agentType] ?? {};
}

async function fetchStatus(): Promise<void> {
  statusLoading.value = true;
  statusError.value = null;
  try {
    const response = await fetch("/api/agent/cline-status");
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    status.value = body as ClineStatusPayload;
  } catch (error) {
    statusError.value = userFacingError(error);
  } finally {
    statusLoading.value = false;
  }
}

async function openIde(): Promise<void> {
  if (openingIde.value) return;
  openingIde.value = true;
  openResult.value = null;
  try {
    // The backend infers the editor executable from the detected extension folders;
    // the card only passes the workspace folder to open.
    const folder = route.value.clineCwd?.trim() ?? "";
    const response = await fetch("/api/agent/cline-open-ide", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(folder ? { folder } : {})
    });
    const body = await response.json().catch(() => ({}));
    openResult.value = {
      ok: response.ok && body.ok !== false,
      message: body.message || (response.ok ? "已尝试打开宿主编辑器。" : "打开宿主编辑器失败。")
    };
  } catch (error) {
    openResult.value = { ok: false, message: userFacingError(error) };
  } finally {
    openingIde.value = false;
  }
}

async function copyCommand(kind: "install" | "auth" | "history" | "doctor" | "version"): Promise<void> {
  const commands = status.value?.commands ?? {
    install: "npm install -g cline",
    auth: "cline auth",
    history: "cline history --json",
    doctor: "cline doctor",
    version: "cline -V"
  };
  const text = commands[kind] ?? "";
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
      <div class="font-weight-medium">Cline 端目前是「实验」能力，且只有一条真实消息路径：一次 <code>cline</code> 子进程执行。</div>
      <ul class="mt-1 pl-4">
        <li>保存了会话 ID 时用 <code>cline --id &lt;session-id&gt;</code> 续接同一个会话；ID 失效才按名称 + 工作目录查找，零匹配才新建。</li>
        <li>Cline VS Code 扩展只作为查看入口：扩展任务在 <code>globalStorage/saoudrizwan.claude-dev/tasks</code>，与 CLI 的 <code>sessions.db</code> 不是同一个存储，本端不会向扩展任务注入。</li>
        <li>一次执行默认自动批准工具调用；需要审批请在额外参数里显式传 <code>--auto-approve false</code>（非 TTY 下需要审批的调用会被拒绝）。</li>
        <li>Roo Code / Kilo Code 是独立分支，本包不做自动回退。本机尚未完成真实端到端烟测。</li>
      </ul>
    </v-alert>

    <div class="agent-action-bar mb-2">
      <div class="agent-action-status d-flex flex-wrap align-center ga-2">
        <span v-if="!scan" class="section-note">尚未扫描</span>
        <template v-else>
          <v-chip size="x-small" :color="scan.installed ? 'success' : 'error'" variant="tonal">
            {{ scan.installed ? '已安装 Cline CLI' : '未安装 Cline CLI' }}
          </v-chip>
          <v-chip size="x-small" :color="scan.auth?.loggedIn ? 'success' : 'warning'" variant="tonal">
            {{ scan.auth?.loggedIn ? '已配置凭据' : '未确认凭据' }}
          </v-chip>
          <v-chip size="x-small" :color="detail?.extension.detected ? 'info' : 'default'" variant="tonal">
            {{ detail?.extension.detected ? 'VS Code 扩展已装（仅查看）' : '未检测到 VS Code 扩展' }}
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
        v-model="route.clineBin"
        :items="cliCandidates"
        label="CLI 可执行路径"
        placeholder="留空则依次使用 CLINE_BIN、npm 全局目录与 PATH 中的 cline"
        hint="Route 指定值优先；其次是 npm 全局安装（npm install -g cline）与 PATH"
        persistent-hint
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="cliCandidates.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>

      <v-combobox
        v-model="route.clineCwd"
        :items="projectPaths"
        label="工作目录（--cwd）"
        placeholder="本轮执行目录"
        hint="投递前会校验目录是否存在；工作目录决定 Cline 能读写的项目范围"
        persistent-hint
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="projectPaths.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>

      <template v-if="canListSessions">
        <v-autocomplete
          :model-value="route.clineSessionId ?? ''"
          :items="sessionOptions"
          item-title="title"
          item-value="value"
          label="会话（cline history）"
          placeholder="选择已有会话则续接；留空则新建"
          hint="下拉显示 CLI 真实历史里的会话；value 是完整 sessionId，保存后用它投递"
          persistent-hint
          clearable
          no-data-text="暂无会话"
          @update:model-value="selectSession"
        >
          <template #item="{ props: itemProps, item }">
            <v-list-item v-bind="itemProps" :subtitle="[item.raw.updatedAt, item.raw.projectPath].filter(Boolean).join(' · ')" />
          </template>
        </v-autocomplete>

        <v-text-field
          :model-value="route.clineSessionName ?? ''"
          label="会话名称（无 ID 时按名称查找）"
          placeholder="留空则按新建处理"
          hint="填写新名称会先清空上面的会话 ID，下次投递按名称 + 工作目录查找，找不到才新建"
          persistent-hint
          @update:model-value="onSessionNameInput"
        />
      </template>

      <v-combobox
        v-model="route.clineModel"
        :items="[]"
        label="模型（--model）"
        placeholder="留空使用上次选择的模型与 provider"
        hint="模型可用性由 provider 与账号决定"
        persistent-hint
        @update:model-value="touch"
      />

      <v-text-field
        v-model="route.clineDataDir"
        label="数据目录（CLINE_DATA_DIR）"
        placeholder="留空使用 ~/.cline/data"
        hint="会话库与凭据文件都在这里；本端不会传 --data-dir（那会开启沙箱模式），只通过环境变量选择"
        persistent-hint
        @update:model-value="touch"
      />

      <v-text-field
        v-model="route.clineArgs"
        :error-messages="argsJsonError"
        label="额外参数（JSON 字符串数组）"
        placeholder='["--auto-approve","false"]'
        hint="原样追加到 cline 执行；权限与审批请显式传入，不要在这里默认放开"
        persistent-hint
        @update:model-value="touch"
      />
    </div>

    <v-alert v-if="savedSessionMissing" type="warning" variant="tonal" density="compact" class="mt-2">
      保存的会话 ID <code>{{ route.clineSessionId }}</code> 不在最近 {{ detail?.history.limit }} 条历史里：投递时会按名称 + 工作目录重新查找，找不到才新建会话。
    </v-alert>

    <v-alert v-if="!canListSessions" type="info" variant="tonal" density="compact" class="mt-2">
      该 Agent 目前没有可列出的会话：<template v-if="!scan?.installed">Cline CLI 未安装。</template>
      <template v-else-if="sessionsReadFailed">读取 <code>cline history</code> 失败，见下方诊断。</template>
      <template v-else>历史为空。</template>
      因此这里不渲染会话下拉；安装并完成一次执行后重新扫描即可。
    </v-alert>

    <v-alert v-else type="info" variant="tonal" density="compact" class="mt-2">
      会话来自 <code>cline history --json</code>。保存后投递使用
      <code>cline --id &lt;session-id&gt; --cwd &lt;workspace&gt;</code> 续接同一个会话；只有 ID 失效或未选择时才新建。
    </v-alert>

    <div class="agent-action-bar mt-2">
      <div class="agent-action-status section-note">安装与登录需要终端交互，本端只提供可复制的官方命令，不会代为执行。</div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn size="small" variant="tonal" color="primary" prepend-icon="mdi-content-copy" @click="copyCommand('install')">复制安装命令</v-btn>
        <v-btn size="small" variant="tonal" prepend-icon="mdi-login" @click="copyCommand('auth')">复制登录命令</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-history" @click="copyCommand('history')">复制历史命令</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-stethoscope" @click="copyCommand('doctor')">复制诊断命令</v-btn>
        <v-btn
          size="small"
          variant="tonal"
          color="secondary"
          prepend-icon="mdi-open-in-app"
          :loading="openingIde"
          :disabled="openingIde || !detail?.capabilities.canOpenIde"
          @click="openIde"
        >
          打开 IDE
        </v-btn>
        <v-btn v-if="detail?.install.documentationUrl" size="small" variant="text" prepend-icon="mdi-book-open-variant" :href="detail?.install.documentationUrl" target="_blank" rel="noopener">CLI 文档</v-btn>
        <v-btn v-if="detail?.install.npmUrl" size="small" variant="text" prepend-icon="mdi-npm" :href="detail?.install.npmUrl" target="_blank" rel="noopener">npm 包</v-btn>
        <v-btn v-if="detail?.install.marketplaceUrl" size="small" variant="text" prepend-icon="mdi-puzzle-outline" :href="detail?.install.marketplaceUrl" target="_blank" rel="noopener">扩展市场</v-btn>
      </div>
    </div>

    <v-alert v-if="copied" type="info" variant="tonal" density="compact" class="mt-2">
      {{ copied.startsWith('复制失败') ? copied : `已复制：${copied.slice(copied.indexOf(':') + 1)}` }}
    </v-alert>

    <v-alert v-if="openResult" :type="openResult.ok ? 'success' : 'error'" variant="tonal" density="compact" class="mt-2">
      {{ openResult.message }}
    </v-alert>

    <div v-if="detail" class="mt-2">
      <div class="status-row"><span>CLI 版本</span><b>{{ detail.cli.version || '未知' }}（{{ detail.cli.versionSource }}）</b></div>
      <div class="status-row"><span>可执行路径</span><b>{{ detail.cli.bin || `未找到（${detail.cli.binSource}）` }}</b></div>
      <div class="status-row"><span>凭据</span><b>{{ detail.auth.loggedIn ? '已配置凭据' : '未确认凭据' }}（{{ detail.auth.source }}）</b></div>
      <div class="status-row"><span>VS Code 扩展</span><b>{{ detail.extension.detected ? '已安装（仅查看入口）' : '未安装' }}</b></div>
      <div class="status-row"><span>数据目录</span><b>{{ detail.paths.dataDir }}</b></div>
      <div class="status-row"><span>会话库</span><b>{{ detail.paths.sessionsDbPath }}</b></div>
      <div class="status-row"><span>凭据文件</span><b>{{ detail.paths.providersPath }}</b></div>
      <div class="status-row"><span>CLI 历史</span><b>{{ detail.history.ok ? `${detail.history.returned} 条（上限 ${detail.history.limit}）` : (detail.history.attempted ? '读取失败' : '未尝试（无 CLI）') }}</b></div>
      <div class="status-row"><span>可编程投递</span><b>{{ detail.capabilities.canDeliver ? '可用（一次执行）' : '不可用' }}</b></div>
      <div class="status-row"><span>会话能力</span><b>{{ detail.capabilities.canListSessions ? '可列出 / 可续接（--id）' : '不可列出 / 不可续接' }}</b></div>
      <div class="status-row"><span>Hub Dashboard</span><b>{{ detail.hub.dashboardUrl }}（浏览器面板，不是投递路径）</b></div>
    </div>

    <v-alert v-if="detail?.history.error" type="warning" variant="tonal" density="compact" class="mt-2">
      读取会话失败：{{ detail.history.error }}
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
      <v-alert v-else-if="agentState().lastBindingWarning" type="warning" variant="tonal" density="compact" class="mb-1">
        {{ agentState().lastBindingWarning }}
      </v-alert>
      <div class="status-row"><span>最近成功</span><b>{{ agentState().lastNotificationAt || '-' }}</b></div>
      <div class="status-row"><span>来源</span><b>{{ agentState().monitorThreadSource || '-' }}</b></div>
      <div class="status-row"><span>执行目录</span><b>{{ agentState().monitorProjectPath || '-' }}</b></div>
      <div class="status-row"><span>本次会话</span><b>{{ agentState().sessionId || '-' }}{{ agentState().sessionReason ? `（${agentState().sessionReason}）` : '' }}</b></div>
      <div class="status-row"><span>回执账本</span><b>{{ agentState().lastReceiptPath || '-' }}</b></div>
      <div class="status-row"><span>状态文件</span><b>{{ agentState().statePath || '-' }}</b></div>
    </template>
  </div>
</template>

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

const agentType: AgentAdapterType = "kiloCode";

/** Route fields owned by this package (declared in route-config.json). */
type KiloRouteFields = {
  kiloBin?: string;
  kiloCwd?: string;
  kiloSessionId?: string;
  kiloSessionName?: string;
  kiloModel?: string;
  kiloAgent?: string;
  kiloAutoApprove?: boolean;
  kiloArgs?: string;
};

type KiloCapabilities = {
  canDeliver: boolean;
  ready: boolean;
  canListSessions: boolean;
  canCreateSession: boolean;
  canResumeSession: boolean;
  canOpenIde: boolean;
  extensionSharesStoreWithCli: true;
  requiresAutoApproveForHeadless: true;
  runtimeMaturity: "experimental" | "stub";
};

type KiloScanDetail = {
  cli: { detected: boolean; bin: string; binSource: string; version: string; versionSource: string; aliasDetected: boolean };
  extension: { detected: boolean; extensionDirs: readonly string[]; storageDirs: readonly string[]; editors: readonly string[] };
  auth: { required: true; loggedIn: boolean; source: string; providers: readonly string[]; detail: string };
  capabilities: KiloCapabilities;
  paths: {
    dataDir: string;
    configDir: string;
    cacheDir: string;
    logDir: string;
    dbPath: string;
    authPath: string;
    dataDirSource: string;
    dbPathSource: string;
    dbPathChannelSensitive: boolean;
  };
  install: {
    command: string;
    npmPackage: string;
    documentationUrl: string;
    cliDocsUrl: string;
    npmUrl: string;
    repositoryUrl: string;
    releasesUrl: string;
    marketplaceUrl: string;
    jetbrainsUrl: string;
    extensionId: string;
  };
  interfaces: {
    localServer: { command: string; isDeliveryPath: false; protocol: string };
    acp: { command: string; isDeliveryPath: false };
    mcp: { direction: string; isDeliveryPath: false };
  };
  sessions: { attempted: boolean; ok: boolean; error: string; limit: number; returned: number; scope: string };
};

type KiloScanView = AgentScanResult & { kilo?: KiloScanDetail };

type KiloStatusPayload = {
  installed?: boolean;
  bin?: string;
  version?: string;
  loggedIn?: boolean;
  authMessage?: string;
  authProviders?: string[];
  extensionInstalled?: boolean;
  extensionDirs?: string[];
  storageDirs?: string[];
  dataDir?: string;
  configDir?: string;
  dbPath?: string;
  dbPathChannelSensitive?: boolean;
  authPath?: string;
  sessionCount?: number;
  latestSession?: { sessionId: string; name: string; updatedAt: string };
  sessionError?: string;
  warnings?: string[];
  commands?: Record<string, string>;
};

const route = computed(() => (gateway.value ?? {}) as unknown as KiloRouteFields);

const scan = computed<KiloScanView | undefined>(() => agentScan.value.agents[agentType] as KiloScanView | undefined);

const detail = computed<KiloScanDetail | undefined>(() => scan.value?.kilo);

const status = ref<KiloStatusPayload | null>(null);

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

const capabilities = computed<KiloCapabilities | undefined>(() => detail.value?.capabilities);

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

const sessionsReadFailed = computed(() => detail.value?.sessions.attempted === true && detail.value?.sessions.ok === false);

const savedSessionMissing = computed(() => {
  const id = route.value.kiloSessionId?.trim();
  if (!id || !canListSessions.value || sessionsReadFailed.value) return false;
  return !sessionOptions.value.some(option => option.value === id);
});

/** Selecting a session adopts its id, its visible name and its own directory. */
function selectSession(value: unknown): void {
  const id = typeof value === "string" ? value.trim() : "";
  const picked = sessionOptions.value.find(option => option.value === id);
  if (picked) {
    route.value.kiloSessionId = picked.value;
    route.value.kiloSessionName = picked.title;
    if (picked.projectPath) route.value.kiloCwd = picked.projectPath;
  } else {
    route.value.kiloSessionId = "";
  }
  touch();
}

/**
 * Typing a new name is an explicit intent to target a different session, so the
 * stale id is cleared first and the next delivery resolves by name + workspace.
 */
function onSessionNameInput(value: unknown): void {
  const next = typeof value === "string" ? value : "";
  const currentId = route.value.kiloSessionId?.trim() ?? "";
  if (!currentId) { touch(); return; }
  const selected = sessionOptions.value.find(option => option.value === currentId);
  if (selected && selected.title === next) { touch(); return; }
  route.value.kiloSessionId = "";
  touch();
}

const argsJsonError = computed(() => {
  const raw = route.value.kiloArgs?.trim();
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || !parsed.every(item => typeof item === "string")) return "额外参数必须是字符串数组，例如 [\"--pure\"]";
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
    const response = await fetch("/api/agent/kilo-status");
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    status.value = body as KiloStatusPayload;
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
    const folder = route.value.kiloCwd?.trim() ?? "";
    const response = await fetch("/api/agent/kilo-open-ide", {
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

async function copyCommand(kind: "install" | "auth" | "sessions" | "dbPath" | "version"): Promise<void> {
  const commands = status.value?.commands ?? {
    install: "npm install -g @kilocode/cli",
    auth: "kilo auth login",
    sessions: "kilo session list --format json --all -n 20",
    dbPath: "kilo db path",
    version: "kilo --version"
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
      <div class="font-weight-medium">Kilo Code 端目前是「实验」能力，且只有一条真实消息路径：一次 <code>kilo run --format json</code> 子进程。</div>
      <ul class="mt-1 pl-4">
        <li>保存了会话 ID 时用 <code>kilo run --session &lt;id&gt;</code> 续接同一个会话；ID 失效才按名称 + 工作目录查找，零匹配才新建（CLI 对未知 ID 直接以 “Session not found” 退出，所以先查再投）。</li>
        <li>非交互运行会把权限询问自动拒绝并导致本次失败，因此默认传 <code>--auto</code>。关掉后只有不需要工具调用的回合能跑通。</li>
        <li>Kilo Code 扩展与 CLI 共用同一个 <code>kilo.db</code> 与 <code>auth.json</code>：投递的会话会出现在 IDE 历史，但不会实时进入已打开的 IDE 聊天面板。IDE 只作为查看入口。</li>
        <li><code>kilo serve</code>（本地 HTTP + SSE 服务）与 <code>kilo acp</code> 是真实接口但不在本包投递路径内；MCP 是 Kilo 调用外部工具的方向。本机尚未完成真实端到端烟测。</li>
      </ul>
    </v-alert>

    <div class="agent-action-bar mb-2">
      <div class="agent-action-status d-flex flex-wrap align-center ga-2">
        <span v-if="!scan" class="section-note">尚未扫描</span>
        <template v-else>
          <v-chip size="x-small" :color="scan.installed ? 'success' : 'error'" variant="tonal">
            {{ scan.installed ? '已安装 Kilo Code CLI' : '未安装 Kilo Code CLI' }}
          </v-chip>
          <v-chip size="x-small" :color="scan.auth?.loggedIn ? 'success' : 'warning'" variant="tonal">
            {{ scan.auth?.loggedIn ? '已配置凭据' : '未确认凭据' }}
          </v-chip>
          <v-chip size="x-small" :color="detail?.extension.detected ? 'info' : 'default'" variant="tonal">
            {{ detail?.extension.detected ? 'IDE 扩展已装（共用会话库，仅查看）' : '未检测到 IDE 扩展' }}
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
        v-model="route.kiloBin"
        :items="cliCandidates"
        label="CLI 可执行路径"
        placeholder="留空则依次使用 KILO_BIN、npm 全局目录与 PATH 中的 kilo"
        hint="Route 指定值优先；其次是 npm 全局安装（npm install -g @kilocode/cli）与 PATH"
        persistent-hint
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="cliCandidates.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>

      <v-combobox
        v-model="route.kiloCwd"
        :items="projectPaths"
        label="工作目录"
        placeholder="新建会话时的项目目录"
        hint="投递前会校验目录是否存在；续接已有会话时以会话自己的目录为准"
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
          :model-value="route.kiloSessionId ?? ''"
          :items="sessionOptions"
          item-title="title"
          item-value="value"
          label="会话（kilo session list）"
          placeholder="选择已有会话则续接；留空则新建"
          hint="下拉来自 CLI 的真实会话列表；value 是完整 sessionID，保存后用它投递"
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
          :model-value="route.kiloSessionName ?? ''"
          label="会话名称（无 ID 时按名称查找）"
          placeholder="留空则按新建处理"
          hint="填写新名称会先清空上面的会话 ID；下次投递按名称 + 工作目录查找，找不到才新建，并把该名称作为新会话标题"
          persistent-hint
          @update:model-value="onSessionNameInput"
        />
      </template>

      <v-combobox
        v-model="route.kiloModel"
        :items="[]"
        label="模型（--model provider/model）"
        placeholder="留空使用上次选择的模型与 provider"
        hint="形如 anthropic/claude-sonnet-4-6；可用性由 provider 与账号决定，可用 `kilo models` 查看"
        persistent-hint
        @update:model-value="touch"
      />

      <v-combobox
        v-model="route.kiloAgent"
        :items="[]"
        label="Agent（--agent）"
        placeholder="留空使用 Kilo 默认 agent"
        hint="Kilo 的模式/子 agent 名称，例如 Plan、Coder"
        persistent-hint
        @update:model-value="touch"
      />

      <v-switch
        v-model="route.kiloAutoApprove"
        color="primary"
        label="自动批准（--auto）"
        hint="非交互运行下必须开启才能执行需要工具调用的回合；关闭后权限询问会被自动拒绝并使本次投递失败"
        persistent-hint
        @update:model-value="touch"
      />

      <v-text-field
        v-model="route.kiloArgs"
        :error-messages="argsJsonError"
        label="额外参数（JSON 字符串数组）"
        placeholder='["--pure"]'
        hint="原样追加到 kilo run；权限与审批请显式传入，不要在这里默认放开"
        persistent-hint
        @update:model-value="touch"
      />
    </div>

    <v-alert v-if="savedSessionMissing" type="warning" variant="tonal" density="compact" class="mt-2">
      保存的会话 ID <code>{{ route.kiloSessionId }}</code> 不在最近 {{ detail?.sessions.limit }} 条会话里：投递时会按名称 + 工作目录重新查找，找不到才新建会话。
    </v-alert>

    <v-alert v-if="!canListSessions" type="info" variant="tonal" density="compact" class="mt-2">
      该 Agent 目前没有可列出的会话：<template v-if="!scan?.installed">Kilo Code CLI 未安装。</template>
      <template v-else-if="sessionsReadFailed">读取 <code>kilo session list</code> 失败，见下方诊断。</template>
      <template v-else>会话列表为空。</template>
      因此这里不渲染会话下拉；安装并完成一次执行后重新扫描即可。
    </v-alert>

    <v-alert v-else type="info" variant="tonal" density="compact" class="mt-2">
      会话来自 <code>kilo session list --format json --all</code>。保存后投递使用
      <code>kilo run --session &lt;id&gt;</code> 续接同一个会话；只有 ID 失效或未选择时才新建。
    </v-alert>

    <div class="agent-action-bar mt-2">
      <div class="agent-action-status section-note">安装与登录需要终端交互，本端只提供可复制的官方命令，不会代为执行。</div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn size="small" variant="tonal" color="primary" prepend-icon="mdi-content-copy" @click="copyCommand('install')">复制安装命令</v-btn>
        <v-btn size="small" variant="tonal" prepend-icon="mdi-login" @click="copyCommand('auth')">复制登录命令</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-format-list-bulleted" @click="copyCommand('sessions')">复制会话命令</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-database-outline" @click="copyCommand('dbPath')">复制数据库路径命令</v-btn>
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
        <v-btn v-if="detail?.install.cliDocsUrl" size="small" variant="text" prepend-icon="mdi-book-open-variant" :href="detail?.install.cliDocsUrl" target="_blank" rel="noopener">CLI 文档</v-btn>
        <v-btn v-if="detail?.install.npmUrl" size="small" variant="text" prepend-icon="mdi-npm" :href="detail?.install.npmUrl" target="_blank" rel="noopener">npm 包</v-btn>
        <v-btn v-if="detail?.install.releasesUrl" size="small" variant="text" prepend-icon="mdi-download" :href="detail?.install.releasesUrl" target="_blank" rel="noopener">发布页</v-btn>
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
      <div class="status-row"><span>凭据</span><b>{{ detail.auth.loggedIn ? `已配置 ${detail.auth.providers.length} 个 provider` : '未确认凭据' }}（{{ detail.auth.source }}）</b></div>
      <div class="status-row"><span>IDE 扩展</span><b>{{ detail.extension.detected ? '已安装（共用会话库，仅查看入口）' : '未安装' }}</b></div>
      <div class="status-row"><span>数据目录</span><b>{{ detail.paths.dataDir }}（{{ detail.paths.dataDirSource }}）</b></div>
      <div class="status-row"><span>会话库</span><b>{{ detail.paths.dbPath }}{{ detail.paths.dbPathChannelSensitive ? '（dev 渠道可能为 kilo-&lt;channel&gt;.db，以 `kilo db path` 为准）' : '' }}</b></div>
      <div class="status-row"><span>凭据文件</span><b>{{ detail.paths.authPath }}</b></div>
      <div class="status-row"><span>会话列表</span><b>{{ detail.sessions.ok ? `${detail.sessions.returned} 条（上限 ${detail.sessions.limit}，全部项目）` : (detail.sessions.attempted ? '读取失败' : '未尝试（无 CLI）') }}</b></div>
      <div class="status-row"><span>可编程投递</span><b>{{ detail.capabilities.canDeliver ? '可用（一次 run）' : '不可用' }}</b></div>
      <div class="status-row"><span>会话能力</span><b>{{ detail.capabilities.canListSessions ? '可列出 / 可续接（--session）' : '不可列出 / 不可续接' }}</b></div>
      <div class="status-row"><span>本地服务</span><b>{{ detail.interfaces.localServer.command }}（{{ detail.interfaces.localServer.protocol }}，不是投递路径）</b></div>
      <div class="status-row"><span>ACP</span><b>{{ detail.interfaces.acp.command }}（编辑器协议，不是投递路径）</b></div>
    </div>

    <v-alert v-if="detail?.sessions.error" type="warning" variant="tonal" density="compact" class="mt-2">
      读取会话失败：{{ detail.sessions.error }}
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
      <div class="status-row"><span>最近成功</span><b>{{ agentState().lastNotificationAt || '-' }}</b></div>
      <div class="status-row"><span>来源</span><b>{{ agentState().monitorThreadSource || '-' }}</b></div>
      <div class="status-row"><span>执行目录</span><b>{{ agentState().monitorProjectPath || '-' }}</b></div>
      <div class="status-row"><span>本次会话</span><b>{{ agentState().sessionId || '-' }}{{ agentState().sessionReason ? `（${agentState().sessionReason}）` : '' }}</b></div>
      <div class="status-row"><span>自动批准</span><b>{{ agentState().autoApprove ? '已开启（--auto）' : '未开启' }}</b></div>
      <div class="status-row"><span>回执账本</span><b>{{ agentState().lastReceiptPath || '-' }}</b></div>
      <div class="status-row"><span>状态文件</span><b>{{ agentState().statePath || '-' }}</b></div>
    </template>
  </div>
</template>

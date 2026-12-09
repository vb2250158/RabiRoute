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

const agentType: AgentAdapterType = "rooCode";

/** Route fields owned by this package (declared in route-config.json). */
type RooCodeRouteFields = {
  rooBin?: string;
  rooCwd?: string;
  rooSessionId?: string;
  rooSessionName?: string;
  rooProvider?: string;
  rooModel?: string;
  rooMode?: string;
  rooArgs?: string;
  rooRequireApproval?: boolean;
};

type RooCodeCapabilities = {
  canDeliver: boolean;
  ready: boolean;
  canListSessions: boolean;
  canListSessionsByWorkspace: true;
  canListAllSessions: false;
  canCreateSession: boolean;
  canResumeSession: boolean;
  canOpenIde: boolean;
  extensionIsViewEntryOnly: true;
  cliPlatformSupported: boolean;
  runtimeMaturity: "experimental" | "stub";
};

type RooCodeScanDetail = {
  cli: { detected: boolean; bin: string; binSource: string; identityConfirmed: boolean; version: string; versionSource: string };
  extension: { detected: boolean; extensionDirs: readonly string[]; editors: readonly string[]; taskDirs: readonly string[]; customStoragePaths: readonly string[]; taskCount: number };
  auth: { required: true; loggedIn: boolean; provider: string; envVar: string; source: string; detail: string };
  capabilities: RooCodeCapabilities;
  platform: { id: string; cliSupported: boolean; publishedPlatforms: readonly string[]; nodeVersion: string; nodeSupported: boolean; minNodeMajor: number };
  paths: { rooHome: string; cliInstallDir: string; cliBinDir: string; cliTasksDir: string; cliSettingsPath: string };
  install: {
    command: string; scriptUrl: string; releasesUrl: string; readmeUrl: string; repositoryUrl: string;
    documentationUrl: string; marketplaceUrl: string; extensionId: string; customStorageSetting: string;
  };
  sessionsRead: { attempted: boolean; ok: boolean; error: string; workspaces: readonly string[]; returned: number };
  blocker: { kind: string; message: string } | null;
  providers: ReadonlyArray<{ id: string; envVar: string; active: boolean }>;
  failures: ReadonlyArray<{ kind: string; message: string }>;
};

type RooCodeScanView = AgentScanResult & { rooCode?: RooCodeScanDetail };

type RooCodeStatusPayload = {
  installed?: boolean;
  bin?: string;
  binSource?: string;
  identityConfirmed?: boolean;
  version?: string;
  loggedIn?: boolean;
  authMessage?: string;
  provider?: string;
  providerEnvVar?: string;
  extensionInstalled?: boolean;
  extensionDirs?: string[];
  taskDirs?: string[];
  customStoragePaths?: string[];
  extensionTaskCount?: number;
  rooHome?: string;
  cliInstallDir?: string;
  cliBinDir?: string;
  cliTasksDir?: string;
  cliTaskCount?: number;
  cliSettingsPath?: string;
  platform?: { id: string; cliSupported: boolean; nodeVersion: string; nodeSupported: boolean };
  historyError?: string;
  warnings?: string[];
  commands?: Record<string, string>;
};

const route = computed(() => (gateway.value ?? {}) as unknown as RooCodeRouteFields);

const scan = computed<RooCodeScanView | undefined>(() => agentScan.value.agents[agentType] as RooCodeScanView | undefined);

const detail = computed<RooCodeScanDetail | undefined>(() => scan.value?.rooCode);

const status = ref<RooCodeStatusPayload | null>(null);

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

const capabilities = computed<RooCodeCapabilities | undefined>(() => detail.value?.capabilities);

/**
 * A session picker is rendered only when the CLI can really list sessions: with no CLI
 * there is nothing to enumerate and the card must not fake an empty dropdown. Roo Code
 * lists sessions per workspace, so the picker is also pointless without one.
 */
const canListSessions = computed(() => capabilities.value?.canListSessions === true);

const hasWorkspace = computed(() => (route.value.rooCwd?.trim() ?? "") !== "");

const sessionPickerVisible = computed(() => canListSessions.value && hasWorkspace.value);

const runtimeMaturity = computed<"experimental" | "stub">(() => capabilities.value?.runtimeMaturity ?? "stub");

const maturityLabel = computed(() => runtimeMaturity.value === "experimental"
  ? "实验（未端到端验证）"
  : "占位（本机无投递入口）");

const platformUnsupported = computed(() => detail.value?.platform.cliSupported === false || detail.value?.blocker?.kind === "platform-unsupported");

const providerOptions = computed(() => (detail.value?.providers ?? []).map(item => ({
  value: item.id,
  title: `${item.id}　${item.envVar}`,
  envVar: item.envVar
})));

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

const sessionsReadFailed = computed(() => detail.value?.sessionsRead.attempted === true && detail.value?.sessionsRead.ok === false);

const savedSessionMissing = computed(() => {
  const id = route.value.rooSessionId?.trim();
  if (!id || !canListSessions.value || sessionsReadFailed.value || !hasWorkspace.value) return false;
  return !sessionOptions.value.some(option => option.value === id);
});

/**
 * Selecting a session adopts its id, its visible name and its workspace: Roo Code resolves
 * `--session-id` inside the `-w` workspace, so the workspace is part of the identity here.
 */
function selectSession(value: unknown): void {
  const id = typeof value === "string" ? value.trim() : "";
  const picked = sessionOptions.value.find(option => option.value === id);
  if (picked) {
    route.value.rooSessionId = picked.value;
    route.value.rooSessionName = picked.title;
    if (picked.projectPath) route.value.rooCwd = picked.projectPath;
  } else {
    route.value.rooSessionId = "";
  }
  touch();
}

/**
 * Typing a new name is an explicit intent to target a different session, so the stale id
 * is cleared first and the next save resolves by name + workspace.
 */
function onSessionNameInput(value: unknown): void {
  const next = typeof value === "string" ? value : "";
  const currentId = route.value.rooSessionId?.trim() ?? "";
  if (!currentId) { touch(); return; }
  const selected = sessionOptions.value.find(option => option.value === currentId);
  if (selected && selected.title === next) { touch(); return; }
  route.value.rooSessionId = "";
  touch();
}

const argsJsonError = computed(() => {
  const raw = route.value.rooArgs?.trim();
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || !parsed.every(item => typeof item === "string")) return "额外参数必须是字符串数组，例如 [\"--ephemeral\"]";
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
    const response = await fetch("/api/agent/roo-code-status");
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    status.value = body as RooCodeStatusPayload;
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
    const workspace = route.value.rooCwd?.trim() ?? "";
    const response = await fetch("/api/agent/roo-code-open-ide", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(workspace ? { workspace } : {})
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

async function copyCommand(kind: "install" | "upgrade" | "listSessions" | "help" | "resumeStream"): Promise<void> {
  const commands = status.value?.commands ?? {
    install: "curl -fsSL https://raw.githubusercontent.com/RooCodeInc/Roo-Code/main/apps/cli/install.sh | sh",
    upgrade: "roo upgrade",
    listSessions: 'roo list sessions --format json -w "<workspace>"',
    help: "roo --help",
    resumeStream: 'roo --print --output-format stream-json --stdin-prompt-stream --session-id <uuid> -w "<workspace>"'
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
      <div class="font-weight-medium">Roo Code 端目前是「实验」能力，且只有一条真实消息路径：一次 <code>roo</code> 子进程执行。</div>
      <ul class="mt-1 pl-4">
        <li>保存了会话 ID 时用 <code>--print --stdin-prompt-stream --session-id &lt;uuid&gt;</code> 把新消息投进同一个任务；CLI 拒绝「prompt + --session-id」的组合，那是 TUI 用法。</li>
        <li>会话列表、续接都按工作区：<code>roo list sessions -w &lt;workspace&gt;</code>，保存的会话不属于当前工作目录时 CLI 会明确报错。</li>
        <li>Roo Code 扩展只作为查看入口：扩展任务在 <code>globalStorage/rooveterinaryinc.roo-cline/tasks</code>，与 CLI 的 <code>~/.vscode-mock/global-storage/tasks</code> 不是同一份存储，本端不会向扩展任务注入。</li>
        <li>没有交互登录：CLI 只从 provider 环境变量取密钥。本机尚未完成真实端到端烟测。</li>
      </ul>
    </v-alert>

    <v-alert v-if="platformUnsupported" type="info" variant="tonal" density="compact" class="mb-2">
      当前平台没有官方 Roo Code CLI 构建：官方 <code>install.sh</code> 明确拒绝 Windows，<code>cli-v*</code> 发布只带
      <code>darwin-arm64 / linux-arm64 / linux-x64</code>。这里不会假装可投递——可以打开编辑器人工接力，或改在 macOS/Linux 上运行本端。
    </v-alert>

    <div class="agent-action-bar mb-2">
      <div class="agent-action-status d-flex flex-wrap align-center ga-2">
        <span v-if="!scan" class="section-note">尚未扫描</span>
        <template v-else>
          <v-chip size="x-small" :color="scan.installed ? 'success' : 'error'" variant="tonal">
            {{ scan.installed ? '已安装 Roo Code CLI' : '未安装 Roo Code CLI' }}
          </v-chip>
          <v-chip size="x-small" :color="scan.auth?.loggedIn ? 'success' : 'warning'" variant="tonal">
            {{ scan.auth?.loggedIn ? '已配置凭据' : '未确认凭据' }}
          </v-chip>
          <v-chip size="x-small" :color="detail?.cli.identityConfirmed ? 'success' : 'default'" variant="tonal">
            {{ detail?.cli.identityConfirmed ? 'CLI 身份已确认' : 'CLI 身份未确认' }}
          </v-chip>
          <v-chip size="x-small" :color="detail?.extension.detected ? 'info' : 'default'" variant="tonal">
            {{ detail?.extension.detected ? '扩展已装（仅查看）' : '未检测到扩展' }}
          </v-chip>
          <v-chip size="x-small" :color="runtimeMaturity === 'experimental' ? 'info' : 'warning'" variant="tonal">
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
        v-model="route.rooBin"
        :items="cliCandidates"
        label="CLI 可执行路径"
        placeholder="留空则依次使用 ROO_BIN、官方安装脚本目录与 PATH 中的 roo"
        hint="Route 指定值优先；扫描会用 roo --help 确认身份，同名但不是 Roo Code 的 roo 会被拒绝"
        persistent-hint
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="cliCandidates.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>

      <v-combobox
        v-model="route.rooCwd"
        :items="projectPaths"
        label="工作目录（-w / --workspace）"
        placeholder="本轮执行目录，同时决定会话归属"
        hint="会话列表与续接都按该工作区；投递前会校验目录是否存在"
        persistent-hint
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="projectPaths.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>

      <template v-if="sessionPickerVisible">
        <v-autocomplete
          :model-value="route.rooSessionId ?? ''"
          :items="sessionOptions"
          item-title="title"
          item-value="value"
          label="会话（roo list sessions，按工作区）"
          placeholder="选择已有会话则续接；留空则新建"
          hint="value 是完整任务 UUID，保存后用它投递；任务名的前半句只是首条任务文本"
          persistent-hint
          clearable
          no-data-text="该工作区暂无会话"
          @update:model-value="selectSession"
        >
          <template #item="{ props: itemProps, item }">
            <v-list-item v-bind="itemProps" :subtitle="[item.raw.updatedAt, item.raw.projectPath].filter(Boolean).join(' · ')" />
          </template>
        </v-autocomplete>

        <v-text-field
          :model-value="route.rooSessionName ?? ''"
          label="会话名称（无 ID 时按名称查找）"
          placeholder="留空则按新建处理"
          hint="填写新名称会先清空上面的会话 ID，下次投递按名称 + 工作目录查找，找不到才新建"
          persistent-hint
          @update:model-value="onSessionNameInput"
        />
      </template>

      <v-select
        v-model="route.rooProvider"
        :items="providerOptions"
        item-title="title"
        item-value="value"
        label="提供商（--provider）"
        placeholder="openrouter"
        hint="CLI 只从环境变量取密钥；括号后是该 provider 需要的变量名"
        persistent-hint
        @update:model-value="touch"
      />

      <v-combobox
        v-model="route.rooModel"
        :items="[]"
        label="模型（--model）"
        placeholder="留空使用 CLI 默认模型"
        hint="模型可用性由 provider 与账号决定"
        persistent-hint
        @update:model-value="touch"
      />

      <v-combobox
        v-model="route.rooMode"
        :items="['code', 'architect', 'ask', 'debug']"
        label="模式（--mode）"
        placeholder="留空使用 CLI 默认 code"
        hint="Roo Code 的模式决定可用工具与提示词"
        persistent-hint
        @update:model-value="touch"
      />

      <v-text-field
        v-model="route.rooArgs"
        :error-messages="argsJsonError"
        label="额外参数（JSON 字符串数组）"
        placeholder='["--ephemeral"]'
        hint="原样追加到 roo 执行；权限与审批请显式传入，不要在这里默认放开"
        persistent-hint
        @update:model-value="touch"
      />

      <v-switch
        v-model="route.rooRequireApproval"
        label="需要人工审批（--require-approval）"
        hint="无 TTY 时审批无法交互，需要确认的调用会被拒绝；默认关闭"
        persistent-hint
        color="primary"
        inset
        @update:model-value="touch"
      />
    </div>

    <v-alert v-if="savedSessionMissing" type="warning" variant="tonal" density="compact" class="mt-2">
      保存的会话 ID <code>{{ route.rooSessionId }}</code> 不在当前工作区的会话列表里：投递时会按名称 + 工作目录重新查找，找不到才新建任务。
    </v-alert>

    <v-alert v-if="!canListSessions" type="info" variant="tonal" density="compact" class="mt-2">
      该 Agent 目前没有可列出的会话：<template v-if="platformUnsupported">当前平台没有官方 CLI 构建。</template>
      <template v-else-if="!scan?.installed">Roo Code CLI 未安装。</template>
      <template v-else-if="sessionsReadFailed">读取 <code>roo list sessions</code> 失败，见下方诊断。</template>
      <template v-else>CLI 不可用。</template>
      因此这里不渲染会话下拉；安装并完成一次执行后重新扫描即可。
    </v-alert>

    <v-alert v-else-if="!hasWorkspace" type="info" variant="tonal" density="compact" class="mt-2">
      Roo Code 的会话按工作区读取：先选好上面的工作目录，再点重新扫描，这里才会出现可续接的会话。
    </v-alert>

    <v-alert v-else type="info" variant="tonal" density="compact" class="mt-2">
      会话来自 <code>roo list sessions --format json -w &lt;workspace&gt;</code>。续接投递使用
      <code>--session-id</code> 与 NDJSON <code>message</code> 命令；只有 ID 失效、ID 不属于该工作区或未选择时才新建任务。
    </v-alert>

    <div class="agent-action-bar mt-2">
      <div class="agent-action-status section-note">安装与升级需要终端交互，本端只提供可复制的官方命令，不会代为执行。</div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn size="small" variant="tonal" color="primary" prepend-icon="mdi-content-copy" @click="copyCommand('install')">复制安装命令</v-btn>
        <v-btn size="small" variant="tonal" prepend-icon="mdi-update" @click="copyCommand('upgrade')">复制升级命令</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-format-list-bulleted" @click="copyCommand('listSessions')">复制会话命令</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-help-circle-outline" @click="copyCommand('help')">复制帮助命令</v-btn>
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
        <v-btn v-if="detail?.install.readmeUrl" size="small" variant="text" prepend-icon="mdi-book-open-variant" :href="detail?.install.readmeUrl" target="_blank" rel="noopener">CLI 文档</v-btn>
        <v-btn v-if="detail?.install.releasesUrl" size="small" variant="text" prepend-icon="mdi-tag-multiple-outline" :href="detail?.install.releasesUrl" target="_blank" rel="noopener">CLI 发布</v-btn>
        <v-btn v-if="detail?.install.documentationUrl" size="small" variant="text" prepend-icon="mdi-web" :href="detail?.install.documentationUrl" target="_blank" rel="noopener">文档站点</v-btn>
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
      <div class="status-row"><span>CLI 身份</span><b>{{ detail.cli.identityConfirmed ? '已确认是 Roo Code CLI' : '未确认（可能是同名的其它 roo）' }}</b></div>
      <div class="status-row"><span>凭据</span><b>{{ detail.auth.loggedIn ? '已配置凭据' : '未确认凭据' }}（{{ detail.auth.provider }} → {{ detail.auth.envVar }}）</b></div>
      <div class="status-row"><span>平台</span><b>{{ detail.platform.cliSupported ? `受支持（${detail.platform.id}）` : `无官方 CLI 构建（${detail.platform.id || '未知平台'}）` }}，Node {{ detail.platform.nodeVersion }}</b></div>
      <div class="status-row"><span>扩展</span><b>{{ detail.extension.detected ? `已安装（仅查看入口，${detail.extension.taskCount} 个任务）` : '未安装' }}</b></div>
      <div class="status-row"><span>配置目录</span><b>{{ detail.paths.rooHome }}</b></div>
      <div class="status-row"><span>CLI 安装目录</span><b>{{ detail.paths.cliInstallDir }}</b></div>
      <div class="status-row"><span>CLI 任务存储</span><b>{{ detail.paths.cliTasksDir }}</b></div>
      <div class="status-row"><span>CLI 设置文件</span><b>{{ detail.paths.cliSettingsPath }}</b></div>
      <div class="status-row"><span>会话列表</span><b>{{ detail.sessionsRead.ok ? `${detail.sessionsRead.returned} 条（工作区 ${detail.sessionsRead.workspaces.length} 个）` : (detail.sessionsRead.attempted ? '读取失败' : '未尝试（无 CLI 或无工作区）') }}</b></div>
      <div class="status-row"><span>可编程投递</span><b>{{ detail.capabilities.canDeliver ? '可用（一次执行）' : '不可用' }}</b></div>
      <div class="status-row"><span>会话能力</span><b>{{ detail.capabilities.canListSessions ? '按工作区列出 / 可续接（--session-id）' : '不可列出 / 不可续接' }}</b></div>
      <div class="status-row"><span>全局会话列表</span><b>{{ detail.capabilities.canListAllSessions ? '宣称可列出（与官方合同不符）' : '官方无全局列表' }}</b></div>
    </div>

    <v-alert v-if="detail?.blocker" type="warning" variant="tonal" density="compact" class="mt-2">
      {{ detail.blocker.message }}
    </v-alert>

    <v-alert v-if="detail?.sessionsRead.error" type="warning" variant="tonal" density="compact" class="mt-2">
      读取会话失败：{{ detail.sessionsRead.error }}
    </v-alert>

    <template v-if="(scan?.warnings?.length ?? 0) > 0">
      <v-divider class="my-2" />
      <div class="section-note mb-1">诊断提示</div>
      <ul class="text-caption pl-4">
        <li v-for="warning in scan?.warnings ?? []" :key="warning" class="mb-1">{{ warning }}</li>
      </ul>
    </template>

    <template v-if="(detail?.failures.length ?? 0) > 0">
      <v-divider class="my-2" />
      <div class="section-note mb-1">可能失败及处理方式</div>
      <ul class="text-caption pl-4">
        <li v-for="failure in detail?.failures ?? []" :key="failure.kind" class="mb-1">
          <code>{{ failure.kind }}</code>：{{ failure.message }}
        </li>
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
      <div class="status-row"><span>投递通道</span><b>{{ agentState().deliveryMode || '-' }}</b></div>
      <div class="status-row"><span>回执账本</span><b>{{ agentState().lastReceiptPath || '-' }}</b></div>
      <div class="status-row"><span>状态文件</span><b>{{ agentState().statePath || '-' }}</b></div>
    </template>
  </div>
</template>

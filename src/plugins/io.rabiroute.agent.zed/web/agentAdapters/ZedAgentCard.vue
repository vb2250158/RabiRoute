<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import type { AgentAdapterType, AgentScanResult } from "../../../../../ribiwebgui/src/types";
import type { AgentAdapterCardContext } from '../../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext';

const props = defineProps<{ context: AgentAdapterCardContext }>();

const store = useGatewayStore();

const gateway = computed(() => store.selectedGateway?.id === props.context.routeId ? store.selectedGateway : undefined);

const runtime = computed(() => props.context.runtime);

const agentScan = computed(() => props.context.scanState);

const agentType: AgentAdapterType = "zed";

/** Route fields owned by this package (declared in route-config.json). */
type ZedRouteFields = {
  zedCwd?: string;
  zedExe?: string;
  zedOpenOnNotify?: boolean;
  zedCopyToClipboard?: boolean;
};

type ZedCapabilities = {
  canDeliverPrompt: false;
  canListSessions: false;
  canReadSessions: false;
  canCreateSession: false;
  canResumeSession: false;
  handoffOnly: true;
  canOpenEditor: boolean;
  canCopyPrompt: boolean;
  acpRole: "client";
  acceptsExternalInjection: false;
  maturity: "stub";
};

type ZedScanDetail = {
  cli: { detected: boolean; executables: readonly string[]; pathLauncher: string; version: string };
  editor: { detected: boolean; installDirs: readonly string[]; appExecutables: readonly string[]; userDataDirs: readonly string[] };
  layout: {
    configDir: string; settingsFile: string; settingsFileExists: boolean;
    dataDir: string; databaseDir: string; databaseFiles: number; databaseUpdatedAt: string;
    externalAgentsDir: string; externalAgentEntries: number; logsDir: string; logFile: string;
  };
  agentServers: { settingsFileExists: boolean; readable: boolean; configured: boolean; ids: readonly string[]; customIds: readonly string[] };
  capabilities: ZedCapabilities;
  blocker: { kind: string; message: string } | null;
  failures: ReadonlyArray<{ kind: string; message: string }>;
  install: {
    downloadUrl: string; windowsUrl: string; installDocsUrl: string; cliDocsUrl: string;
    agentsDocsUrl: string; externalAgentsDocsUrl: string; terminalThreadsDocsUrl: string; acpUrl: string;
  };
};

type ZedScanView = AgentScanResult & { zed?: ZedScanDetail };

type ZedStatusPayload = {
  installed?: boolean;
  cliDetected?: boolean;
  cliExecutables?: string[];
  cliVersion?: string;
  pathLauncher?: string;
  appExecutables?: string[];
  installDirs?: string[];
  userDataDirs?: string[];
  authMessage?: string;
  configDir?: string;
  settingsFile?: string;
  settingsFileExists?: boolean;
  dataDir?: string;
  databaseDir?: string;
  databaseFiles?: number;
  databaseUpdatedAt?: string;
  externalAgentsDir?: string;
  externalAgentEntries?: number;
  logsDir?: string;
  logFile?: string;
  agentServers?: ZedScanDetail["agentServers"];
  acp?: { role?: string; direction?: string; acceptsExternalInjection?: boolean; docsUrl?: string };
  capabilities?: ZedCapabilities;
  blocker?: { kind: string; message: string } | null;
  warnings?: string[];
  nextStep?: string;
};

const route = computed(() => (gateway.value ?? {}) as unknown as ZedRouteFields);

const scan = computed<ZedScanView | undefined>(() => agentScan.value.agents[agentType] as ZedScanView | undefined);

const detail = computed<ZedScanDetail | undefined>(() => scan.value?.zed);

const status = ref<ZedStatusPayload | null>(null);

const statusLoading = ref(false);

const statusError = ref<string | null>(null);

const openResult = ref<{ ok: boolean; message: string } | null>(null);

const opening = ref(false);

const copied = ref<string | null>(null);

function touch(): void { props.context.touch(); }

async function runAgentScan(): Promise<void> {
  await props.context.refreshScan();
  await fetchStatus();
}

const executableCandidates = computed(() => (scan.value?.installCandidates ?? [])
  .flatMap(candidate => (candidate.path ? [candidate.path] : [])));

const projectPaths = computed(() => (scan.value?.projects ?? []).map(project => project.path));

const stubNotice = computed(() => detail.value?.capabilities.maturity === "stub");

const editorDetected = computed(() => scan.value?.installed === true || status.value?.installed === true);

const cliDetected = computed(() => scan.value?.zed?.cli.detected === true || status.value?.cliDetected === true);

const cliPath = computed(() => status.value?.cliExecutables?.[0] || detail.value?.cli.executables[0] || status.value?.pathLauncher || detail.value?.cli.pathLauncher || "");

const cliVersion = computed(() => status.value?.cliVersion || detail.value?.cli.version || "");

const appPath = computed(() => status.value?.appExecutables?.[0] || detail.value?.editor.appExecutables[0] || "");

const configDir = computed(() => status.value?.configDir || detail.value?.layout.configDir || "");

const dataDir = computed(() => status.value?.dataDir || detail.value?.layout.dataDir || "");

const databaseFiles = computed(() => status.value?.databaseFiles ?? detail.value?.layout.databaseFiles ?? 0);

const databaseDir = computed(() => status.value?.databaseDir || detail.value?.layout.databaseDir || "");

const externalAgentEntries = computed(() => status.value?.externalAgentEntries ?? detail.value?.layout.externalAgentEntries ?? 0);

const agentServerIds = computed(() => (status.value?.agentServers ?? detail.value?.agentServers)?.ids ?? []);

const agentServersReadable = computed(() => {
  const servers = status.value?.agentServers ?? detail.value?.agentServers;
  if (!servers) return true;
  return !servers.settingsFileExists || servers.readable;
});

const downloadUrl = computed(() => detail.value?.install.downloadUrl ?? "https://zed.dev/download");

const installDocsUrl = computed(() => detail.value?.install.installDocsUrl ?? "https://zed.dev/docs/installation");

const cliDocsUrl = computed(() => detail.value?.install.cliDocsUrl ?? "https://zed.dev/docs/reference/cli");

const externalAgentsDocsUrl = computed(() => detail.value?.install.externalAgentsDocsUrl ?? "https://zed.dev/docs/ai/external-agents");

const terminalThreadsDocsUrl = computed(() => detail.value?.install.terminalThreadsDocsUrl ?? "https://zed.dev/docs/ai/terminal-threads");

const acpUrl = computed(() => detail.value?.install.acpUrl ?? "https://agentclientprotocol.com");

const statePath = computed(() => {
  const state = agentState() as { statePath?: string };
  return state.statePath ?? "";
});

function agentState(): Record<string, any> {
  return runtime.value.agentStates?.[agentType] ?? {};
}

async function fetchStatus(): Promise<void> {
  statusLoading.value = true;
  statusError.value = null;
  try {
    const response = await fetch("/api/agent/zed-status");
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    status.value = body as ZedStatusPayload;
  } catch (error) {
    statusError.value = userFacingError(error);
  } finally {
    statusLoading.value = false;
  }
}

async function openEditor(): Promise<void> {
  if (opening.value) return;
  opening.value = true;
  openResult.value = null;
  try {
    const executable = status.value?.cliExecutables?.[0] ?? route.value.zedExe ?? "";
    const workspace = route.value.zedCwd?.trim() ?? "";
    const response = await fetch("/api/agent/zed-open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...(executable ? { executable } : {}), ...(workspace ? { workspace } : {}) })
    });
    const body = await response.json().catch(() => ({}));
    openResult.value = {
      ok: response.ok && body.ok !== false,
      message: body.message || (response.ok ? "已尝试打开 Zed。" : "打开 Zed 失败。")
    };
  } catch (error) {
    openResult.value = { ok: false, message: userFacingError(error) };
  } finally {
    opening.value = false;
  }
}

async function copyText(kind: string, text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    copied.value = `${kind} 已复制：${text}`;
  } catch (error) {
    copied.value = `复制失败：${userFacingError(error)}`;
  }
}

onMounted(() => { void fetchStatus(); });
</script>
<template>
  <div v-if="gateway">
    <v-alert type="warning" variant="tonal" density="compact" class="mb-2">
      <div class="font-weight-medium">Zed 端是「占位」（stub）人工接力：Zed 是 ACP 客户端，没有任何可编程的消息入口。</div>
      <ul class="mt-1 pl-4">
        <li>ACP 规范里由编辑器按需启动 Agent 子进程、经 stdin/stdout 通信；Zed 是客户端（client），Agent 是它启动的子进程。</li>
        <li>Zed 的三条 agent 路径（Zed Agent、External Agents、Terminal Threads）都只能在编辑器内发起会话。</li>
        <li>自定义 Agent 配置项是 settings.json 的 <code>agent_servers</code>：那是 Zed 去启动命令的方向，不是外部向 Zed 投递的方向。</li>
        <li>因此这里不显示会话下拉，也不保存线程 ID：路由命中时会写出 prompt、放进剪贴板并打开编辑器，由你粘贴后自行确认。</li>
      </ul>
    </v-alert>

    <div class="agent-action-bar mb-2">
      <div class="agent-action-status d-flex flex-wrap align-center ga-2">
        <span v-if="!scan" class="section-note">尚未扫描</span>
        <template v-else>
          <v-chip size="x-small" :color="editorDetected ? 'success' : 'error'" variant="tonal">
            {{ editorDetected ? '已安装 Zed' : '未检测到 Zed' }}
          </v-chip>
          <v-chip size="x-small" :color="cliDetected ? 'success' : 'warning'" variant="tonal" title="只有 zed CLI 有文档化的目录参数语义">
            {{ cliDetected ? '已找到 zed CLI' : '未找到 zed CLI' }}
          </v-chip>
          <v-chip size="x-small" color="warning" variant="tonal" title="Zed 没有公开的本地登录状态查询接口">
            登录状态未知
          </v-chip>
          <v-chip size="x-small" :color="stubNotice ? 'error' : 'info'" variant="tonal">
            能力等级：占位（人工接力）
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
        v-model="route.zedCwd"
        :items="projectPaths"
        label="工作目录"
        placeholder="留空让 Zed 使用上次打开的工作区"
        hint="只在打开编辑器时作为 zed <目录> 参数传入；目录不存在时会在打开前报 workspace 错误"
        persistent-hint
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="projectPaths.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>

      <v-combobox
        v-model="route.zedExe"
        :items="executableCandidates"
        label="CLI 路径"
        placeholder="留空使用扫描到的 zed CLI、主程序或 PATH 启动器"
        hint="优先填 zed CLI（zed.exe / zed）；主程序只能直接启动，不能传工作目录"
        persistent-hint
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="executableCandidates.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>

      <v-switch
        v-model="route.zedCopyToClipboard"
        label="把 prompt 复制到剪贴板"
        hint="Windows 用 Set-Clipboard，macOS 用 pbcopy；其它平台只写 prompt 文件"
        persistent-hint
        density="compact"
        color="primary"
        hide-details="auto"
        @update:model-value="touch"
      />

      <v-switch
        v-model="route.zedOpenOnNotify"
        label="投递时自动打开编辑器"
        hint="关闭后只写出 prompt 文件并复制剪贴板，不启动 Zed"
        persistent-hint
        density="compact"
        color="primary"
        hide-details="auto"
        @update:model-value="touch"
      />
    </div>

    <v-alert type="info" variant="tonal" density="compact" class="mt-2">
      该 Agent 没有可绑定的会话：Agent Panel 的线程由 Zed 自己创建和托管，没有公开的本地列举或注入接口。
      本端因此不提供会话下拉、不保存线程 ID，也不会宣称线程注入或结果回传。
    </v-alert>

    <div class="agent-action-bar mt-2">
      <div class="agent-action-status section-note">安装与登录都需要在 Zed 里完成；本端不代为安装、不写你的用户级配置。</div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn
          size="small"
          variant="tonal"
          color="secondary"
          prepend-icon="mdi-open-in-app"
          :loading="opening"
          :disabled="opening"
          @click="openEditor"
        >
          打开 Zed
        </v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-download" :href="downloadUrl" target="_blank" rel="noopener">下载页</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-book-open-variant" :href="installDocsUrl" target="_blank" rel="noopener">安装文档</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-console" :href="cliDocsUrl" target="_blank" rel="noopener">CLI 参考</v-btn>
        <v-btn
          size="small"
          variant="text"
          prepend-icon="mdi-content-copy"
          @click="copyText('接力说明', '请在 Zed 的 Agent Panel 里粘贴剪贴板内容，并在发送前确认。Zed 是 ACP 客户端，外部进程无法把消息送进 Agent Panel。')"
        >
          复制接力说明
        </v-btn>
      </div>
    </div>

    <v-alert v-if="copied" type="info" variant="tonal" density="compact" class="mt-2">{{ copied }}</v-alert>

    <v-alert v-if="openResult" :type="openResult.ok ? 'success' : 'error'" variant="tonal" density="compact" class="mt-2">
      {{ openResult.message }}
    </v-alert>

    <div v-if="detail || status" class="mt-2">
      <div class="status-row"><span>zed CLI</span><b>{{ cliPath || '未找到' }}{{ cliVersion ? '（' + cliVersion + '）' : '' }}</b></div>
      <div class="status-row"><span>Zed 主程序</span><b>{{ appPath || '未找到' }}</b></div>
      <div class="status-row"><span>配置目录</span><b>{{ configDir || '-' }}</b></div>
      <div class="status-row"><span>数据目录</span><b>{{ dataDir || '-' }}</b></div>
      <div class="status-row"><span>本地数据库</span><b>{{ databaseFiles }} 个（{{ databaseDir || '-' }}；只计数，不解析）</b></div>
      <div class="status-row"><span>外部 Agent 条目</span><b>{{ externalAgentEntries }} 个（ACP Registry 下载，由 Zed 启动）</b></div>
      <div class="status-row">
        <span>agent_servers</span>
        <b v-if="!agentServersReadable">settings.json 无法解析（本端不改写）</b>
        <b v-else-if="agentServerIds.length > 0">{{ agentServerIds.length }} 项：{{ agentServerIds.join('、') }}（方向为 Zed → Agent）</b>
        <b v-else>未配置</b>
      </div>
      <div class="status-row"><span>ACP 角色</span><b>client（Zed 启动 Agent 子进程）</b></div>
      <div class="status-row"><span>可编程投递</span><b>不可用（人工接力）</b></div>
      <div class="status-row"><span>会话能力</span><b>不可列出 / 不可创建 / 不可续接</b></div>
      <div v-if="status?.nextStep" class="status-row"><span>下一步</span><b>{{ status.nextStep }}</b></div>
    </div>

    <v-alert v-if="detail?.blocker" type="error" variant="tonal" density="compact" class="mt-2">
      {{ detail.blocker.message }}
    </v-alert>

    <template v-if="(detail?.failures.length ?? 0) > 0">
      <v-divider class="my-2" />
      <div class="section-note mb-1">失败分类</div>
      <ul class="text-caption pl-4">
        <li v-for="failure in detail?.failures ?? []" :key="failure.kind" class="mb-1">
          <code>{{ failure.kind }}</code>：{{ failure.message }}
        </li>
      </ul>
    </template>

    <div class="d-flex ga-2 flex-wrap mt-2">
      <v-btn size="x-small" variant="text" prepend-icon="mdi-book-open-variant" :href="externalAgentsDocsUrl" target="_blank" rel="noopener">External Agents 文档</v-btn>
      <v-btn size="x-small" variant="text" prepend-icon="mdi-book-open-variant" :href="terminalThreadsDocsUrl" target="_blank" rel="noopener">Terminal Threads 文档</v-btn>
      <v-btn size="x-small" variant="text" prepend-icon="mdi-book-open-variant" :href="acpUrl" target="_blank" rel="noopener">ACP 规范</v-btn>
    </div>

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
      <div class="status-row"><span>最后 prompt 文件</span><b>{{ agentState().lastPromptPath || '-' }}</b></div>
      <div class="status-row"><span>状态文件</span><b>{{ statePath || '-' }}</b></div>
    </template>
  </div>
</template>

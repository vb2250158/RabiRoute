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

const agentType: AgentAdapterType = "warp";

/** Route fields owned by this package (declared in route-config.json). */
type WarpRouteFields = {
  warpCwd?: string;
  warpExe?: string;
  warpOpenOnNotify?: boolean;
  warpCopyToClipboard?: boolean;
};

type WarpCapabilities = {
  canDeliverPrompt: false;
  canListSessions: false;
  canReadSessions: false;
  canCreateSession: false;
  canResumeSession: false;
  resumeReopensInteractiveTui: true;
  handoffOnly: true;
  canOpenApp: boolean;
  canCopyPrompt: boolean;
  maturity: "stub";
};

type WarpSurfaces = {
  agentCli: string;
  uriScheme: string;
  hooks: string;
  mcp: string;
  localApi: string;
  legacyOzCli: string;
};

type WarpAppFacts = {
  detected: boolean;
  executables: readonly string[];
  dataDirs: readonly string[];
  configDirs: readonly string[];
  stateDirs: readonly string[];
  settingsPath: string;
  dotWarpDir: string;
  mcpConfigPath: string;
  mcpConfigured: boolean;
  skillsDir: string;
  agentConfigDir: string;
  previewDetected: boolean;
};

type WarpCliFacts = {
  installRoot: string;
  launcherPath: string;
  pathLauncher: string;
  detected: boolean;
  interactiveOnly: true;
  legacyOzLauncher: string;
};

type WarpScanDetail = {
  app: WarpAppFacts;
  cli: WarpCliFacts;
  surfaces: WarpSurfaces;
  capabilities: WarpCapabilities;
  blocker: { kind: string; message: string } | null;
  failures: ReadonlyArray<{ kind: string; message: string }>;
  install: {
    downloadUrl: string;
    documentationUrl: string;
    installDocsUrl: string;
    fileLocationsUrl: string;
    uriSchemeDocsUrl: string;
    agentCliDocsUrl: string;
    agentCliQuickstartUrl: string;
    agentCliReferenceUrl: string;
    mcpDocsUrl: string;
    ozCliDocsUrl: string;
    evidence: { noHooksIssueUrl: string; noPaneInputIssueUrl: string; noExternalApiIssueUrl: string };
  };
};

type WarpScanView = AgentScanResult & { warp?: WarpScanDetail };

type WarpStatusPayload = {
  installed?: boolean;
  appExecutables?: string[];
  dataDirs?: string[];
  configDirs?: string[];
  stateDirs?: string[];
  settingsPath?: string;
  dotWarpDir?: string;
  mcpConfigPath?: string;
  mcpConfigured?: boolean;
  skillsDir?: string;
  agentConfigDir?: string;
  previewDetected?: boolean;
  agentCli?: {
    detected?: boolean;
    installRoot?: string;
    launcherPath?: string;
    pathLauncher?: string;
    interactiveOnly?: boolean;
    legacyOzLauncher?: string;
  };
  surfaces?: WarpSurfaces;
  authMessage?: string;
  capabilities?: WarpCapabilities;
  blocker?: { kind: string; message: string } | null;
  warnings?: string[];
  nextStep?: string;
};

const route = computed(() => (gateway.value ?? {}) as unknown as WarpRouteFields);

const scan = computed<WarpScanView | undefined>(() => agentScan.value.agents[agentType] as WarpScanView | undefined);

const detail = computed<WarpScanDetail | undefined>(() => scan.value?.warp);

const status = ref<WarpStatusPayload | null>(null);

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

const appDetected = computed(() => scan.value?.installed === true || status.value?.installed === true);

const cliDetected = computed(() => status.value?.agentCli?.detected ?? detail.value?.cli.detected ?? false);

const cliLauncher = computed(() => status.value?.agentCli?.launcherPath || detail.value?.cli.launcherPath || "");

const cliPathLauncher = computed(() => status.value?.agentCli?.pathLauncher || detail.value?.cli.pathLauncher || "");

const legacyOz = computed(() => status.value?.agentCli?.legacyOzLauncher || detail.value?.cli.legacyOzLauncher || "");

const documentDirs = computed(() => {
  const dirs = [
    ...(status.value?.dataDirs ?? detail.value?.app.dataDirs ?? []),
    ...(status.value?.configDirs ?? detail.value?.app.configDirs ?? []),
    ...(status.value?.stateDirs ?? detail.value?.app.stateDirs ?? [])
  ];
  return [...new Set(dirs)];
});

const mcpConfigured = computed(() => status.value?.mcpConfigured ?? detail.value?.app.mcpConfigured ?? false);

const mcpConfigPath = computed(() => status.value?.mcpConfigPath || detail.value?.app.mcpConfigPath || "");

const downloadUrl = computed(() => detail.value?.install.downloadUrl ?? "https://www.warp.dev/download");

const installDocsUrl = computed(() => detail.value?.install.installDocsUrl ?? "https://docs.warp.dev/getting-started/quickstart/installation-and-setup");

const cliDocsUrl = computed(() => detail.value?.install.agentCliDocsUrl ?? "https://docs.warp.dev/agents/cli/");

const cliReferenceUrl = computed(() => detail.value?.install.agentCliReferenceUrl ?? "https://docs.warp.dev/agents/cli/reference/");

const uriDocsUrl = computed(() => detail.value?.install.uriSchemeDocsUrl ?? "https://docs.warp.dev/terminal/more-features/uri-scheme/");

const mcpDocsUrl = computed(() => detail.value?.install.mcpDocsUrl ?? "https://docs.warp.dev/agents/capabilities/mcp/");

const noHooksIssueUrl = computed(() => detail.value?.install.evidence.noHooksIssueUrl ?? "https://github.com/warpdotdev/warp/issues/15673");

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
    const response = await fetch("/api/agent/warp-status");
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    status.value = body as WarpStatusPayload;
  } catch (error) {
    statusError.value = userFacingError(error);
  } finally {
    statusLoading.value = false;
  }
}

async function openApp(): Promise<void> {
  if (opening.value) return;
  opening.value = true;
  openResult.value = null;
  try {
    const executable = status.value?.appExecutables?.[0] ?? route.value.warpExe ?? "";
    const workspace = route.value.warpCwd?.trim() ?? "";
    const response = await fetch("/api/agent/warp-open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...(executable ? { executable } : {}), ...(workspace ? { workspace } : {}) })
    });
    const body = await response.json().catch(() => ({}));
    openResult.value = {
      ok: response.ok && body.ok !== false,
      message: body.message || (response.ok ? "已尝试打开 Warp。" : "打开 Warp 失败。")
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
      <div class="font-weight-medium">Warp 端是「占位」（stub）人工接力，没有任何可编程的消息入口。</div>
      <ul class="mt-1 pl-4">
        <li><code>warp</code> 命令行是交互式 TUI：能自行退出的只有 <code>--version</code> / <code>--help</code> / <code>--set-provider-api-key</code>，没有「执行一条 prompt 后退出」的参数。</li>
        <li><code>warp://</code> 深链官方明确不在新标签里执行命令、脚本或 prompt，也不能操作已打开的窗格，因此只能用来打开窗口。</li>
        <li>Warp 没有公开的生命周期 Hook，也没有本地 HTTP/WS prompt 接口；MCP 的方向是 Warp Agent 调用外部工具。</li>
        <li>因此这里不显示会话下拉，也不保存会话 ID：路由命中时会写出 prompt、放进剪贴板并打开 Warp，由你粘贴后自行确认。</li>
      </ul>
    </v-alert>

    <div class="agent-action-bar mb-2">
      <div class="agent-action-status d-flex flex-wrap align-center ga-2">
        <span v-if="!scan" class="section-note">尚未扫描</span>
        <template v-else>
          <v-chip size="x-small" :color="appDetected ? 'success' : 'error'" variant="tonal">
            {{ appDetected ? '已安装 Warp' : '未检测到 Warp' }}
          </v-chip>
          <v-chip size="x-small" color="warning" variant="tonal" title="Warp 没有公开的本地登录状态查询接口">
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
        v-model="route.warpCwd"
        :items="projectPaths"
        label="工作目录"
        placeholder="留空让 Warp 使用上次打开的工作区"
        hint="只是在打开 Warp 时作为目录参数传入；不存在时会在打开前报 workspace 错误"
        persistent-hint
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="projectPaths.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>

      <v-combobox
        v-model="route.warpExe"
        :items="executableCandidates"
        label="主程序路径"
        placeholder="留空使用扫描到的安装位置或文档中的 warp:// 深链"
        hint="只在打开 Warp 时使用；它不接收 prompt，也不是 Agent CLI"
        persistent-hint
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="executableCandidates.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>

      <v-switch
        v-model="route.warpCopyToClipboard"
        label="把 prompt 复制到剪贴板"
        hint="Windows 用 Set-Clipboard，macOS 用 pbcopy；其它平台只写 prompt 文件"
        persistent-hint
        density="compact"
        color="primary"
        hide-details="auto"
        @update:model-value="touch"
      />

      <v-switch
        v-model="route.warpOpenOnNotify"
        label="投递时自动打开 Warp"
        hint="关闭后只写出 prompt 文件并复制剪贴板，不启动 Warp"
        persistent-hint
        density="compact"
        color="primary"
        hide-details="auto"
        @update:model-value="touch"
      />
    </div>

    <v-alert type="info" variant="tonal" density="compact" class="mt-2">
      该 Agent 没有可绑定的会话：Warp 的对话只存在于应用窗格或交互式 TUI 里，没有公开的本地列举或注入接口。
      本端因此不提供会话下拉、不保存会话 ID，也不会宣称线程注入或结果回传。
    </v-alert>

    <div class="agent-action-bar mt-2">
      <div class="agent-action-status section-note">安装与登录都需要在 Warp 里完成；本端不代为安装、不写你的用户级配置。</div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn
          size="small"
          variant="tonal"
          color="secondary"
          prepend-icon="mdi-open-in-app"
          :loading="opening"
          :disabled="opening"
          @click="openApp"
        >
          打开 Warp
        </v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-download" :href="downloadUrl" target="_blank" rel="noopener">下载页</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-book-open-variant" :href="installDocsUrl" target="_blank" rel="noopener">安装文档</v-btn>
        <v-btn
          size="small"
          variant="text"
          prepend-icon="mdi-content-copy"
          @click="copyText('接力说明', '请在 Warp 的新窗格里粘贴剪贴板内容并按 Enter 自行确认。Warp 没有可编程的消息入口。')"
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
      <div class="status-row"><span>Warp 主程序</span><b>{{ status?.appExecutables?.[0] || detail?.app.executables[0] || '未公布路径（使用 warp:// 深链）' }}</b></div>
      <div class="status-row"><span>Warp 文档目录</span><b>{{ documentDirs.length > 0 ? documentDirs.join(' · ') : '未发现' }}</b></div>
      <div class="status-row"><span>Warp Agent CLI</span><b>{{ cliDetected ? `已安装（交互式 TUI，不是投递通道）${cliLauncher ? ` · ${cliLauncher}` : ''}` : (cliPathLauncher ? `仅 PATH：${cliPathLauncher}` : '未发现') }}</b></div>
      <div class="status-row"><span>旧 oz CLI</span><b>{{ legacyOz ? `存在但不采用（${legacyOz}）` : '未发现' }}</b></div>
      <div class="status-row"><span>warp:// 深链</span><b>只能打开窗口，不执行 prompt</b></div>
      <div class="status-row"><span>生命周期 Hook</span><b>官方未提供</b></div>
      <div class="status-row"><span>MCP 配置</span><b>{{ mcpConfigured ? `已配置（方向为 Warp Agent → 外部）${mcpConfigPath ? ` · ${mcpConfigPath}` : ''}` : '未配置' }}</b></div>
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
      <v-btn size="x-small" variant="text" prepend-icon="mdi-book-open-variant" :href="cliDocsUrl" target="_blank" rel="noopener">Warp Agent CLI 文档</v-btn>
      <v-btn size="x-small" variant="text" prepend-icon="mdi-book-open-variant" :href="cliReferenceUrl" target="_blank" rel="noopener">CLI 参数参考</v-btn>
      <v-btn size="x-small" variant="text" prepend-icon="mdi-open-in-new" :href="uriDocsUrl" target="_blank" rel="noopener">warp:// 深链文档</v-btn>
      <v-btn size="x-small" variant="text" prepend-icon="mdi-open-in-new" :href="mcpDocsUrl" target="_blank" rel="noopener">MCP 文档</v-btn>
      <v-btn size="x-small" variant="text" prepend-icon="mdi-link-variant" :href="noHooksIssueUrl" target="_blank" rel="noopener">无 Hook 的官方记录</v-btn>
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

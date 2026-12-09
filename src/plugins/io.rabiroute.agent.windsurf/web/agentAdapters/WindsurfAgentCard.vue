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

const agentType: AgentAdapterType = "windsurf";

/** Route fields owned by this package (declared in route-config.json). */
type WindsurfRouteFields = {
  windsurfCwd?: string;
  windsurfExe?: string;
  windsurfOpenOnNotify?: boolean;
  windsurfCopyToClipboard?: boolean;
};

type WindsurfCapabilities = {
  canDeliverPrompt: false;
  canListSessions: false;
  canReadSessions: false;
  canCreateSession: false;
  canResumeSession: false;
  handoffOnly: true;
  canOpenIde: boolean;
  canCopyPrompt: boolean;
  maturity: "stub";
};

type WindsurfScanDetail = {
  ide: { detected: boolean; executables: readonly string[]; installDirs: readonly string[]; userDataDirs: readonly string[]; pathLauncher: string };
  codeium: {
    codeiumHome: string; windsurfHome: string; cascadeHistoryDir: string; cascadeHistoryEntries: number;
    cascadeHistoryUpdatedAt: string; transcriptsDir: string; transcriptCount: number; hooksConfigPath: string;
    hooksConfigured: boolean; mcpConfigPath: string; mcpConfigured: boolean; memoriesDir: string; skillsDir: string; plansDir: string;
  };
  capabilities: WindsurfCapabilities;
  blocker: { kind: string; message: string } | null;
  failures: ReadonlyArray<{ kind: string; message: string }>;
  install: {
    downloadUrl: string; nextDownloadUrl: string; documentationUrl: string;
    cascadeDocsUrl: string; hooksDocsUrl: string; mcpDocsUrl: string;
  };
};

type WindsurfScanView = AgentScanResult & { windsurf?: WindsurfScanDetail };

type WindsurfStatusPayload = {
  installed?: boolean;
  ideExecutables?: string[];
  installDirs?: string[];
  userDataDirs?: string[];
  pathLauncher?: string;
  authMessage?: string;
  codeiumHome?: string;
  windsurfHome?: string;
  cascadeHistoryDir?: string;
  cascadeHistoryEntries?: number;
  cascadeHistoryUpdatedAt?: string;
  transcriptsDir?: string;
  transcriptCount?: number;
  hooksConfigPath?: string;
  hooksConfigured?: boolean;
  mcpConfigPath?: string;
  mcpConfigured?: boolean;
  plansDir?: string;
  capabilities?: WindsurfCapabilities;
  blocker?: { kind: string; message: string } | null;
  warnings?: string[];
  nextStep?: string;
};

const route = computed(() => (gateway.value ?? {}) as unknown as WindsurfRouteFields);

const scan = computed<WindsurfScanView | undefined>(() => agentScan.value.agents[agentType] as WindsurfScanView | undefined);

const detail = computed<WindsurfScanDetail | undefined>(() => scan.value?.windsurf);

const status = ref<WindsurfStatusPayload | null>(null);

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

const cascadeHistoryCount = computed(() => status.value?.cascadeHistoryEntries ?? detail.value?.codeium.cascadeHistoryEntries ?? 0);

const transcriptCount = computed(() => status.value?.transcriptCount ?? detail.value?.codeium.transcriptCount ?? 0);

const hooksConfigured = computed(() => status.value?.hooksConfigured ?? detail.value?.codeium.hooksConfigured ?? false);

const mcpConfigured = computed(() => status.value?.mcpConfigured ?? detail.value?.codeium.mcpConfigured ?? false);

const downloadUrl = computed(() => detail.value?.install.downloadUrl ?? "https://windsurf.com/editor/download");

const docsUrl = computed(() => detail.value?.install.documentationUrl ?? "https://docs.windsurf.com/windsurf/getting-started");

const hooksDocsUrl = computed(() => detail.value?.install.hooksDocsUrl ?? "https://docs.windsurf.com/windsurf/cascade/hooks");

const mcpDocsUrl = computed(() => detail.value?.install.mcpDocsUrl ?? "https://docs.windsurf.com/windsurf/cascade/mcp");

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
    const response = await fetch("/api/agent/windsurf-status");
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    status.value = body as WindsurfStatusPayload;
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
    const executable = status.value?.ideExecutables?.[0] ?? route.value.windsurfExe ?? "";
    const workspace = route.value.windsurfCwd?.trim() ?? "";
    const response = await fetch("/api/agent/windsurf-open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...(executable ? { executable } : {}), ...(workspace ? { workspace } : {}) })
    });
    const body = await response.json().catch(() => ({}));
    openResult.value = {
      ok: response.ok && body.ok !== false,
      message: body.message || (response.ok ? "已尝试打开 Windsurf。" : "打开 Windsurf 失败。")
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
      <div class="font-weight-medium">Windsurf 端是「占位」（stub）人工接力，没有任何可编程的消息入口。</div>
      <ul class="mt-1 pl-4">
        <li>Windsurf 没有 Agent CLI：文档里的 <code>Command</code>（Cmd/Ctrl+I）是编辑器内的行内改写，不是 shell 命令。</li>
        <li>Cascade 只能在 IDE 面板里发起；<code>Agent Command Center</code>、<code>Spaces</code> 也都是 IDE 内界面。</li>
        <li>Cascade Hooks 只能观察或阻断 Cascade 事件，不能反向注入 prompt；MCP 的方向是 Cascade 调用外部工具。</li>
        <li>因此这里不显示会话下拉，也不保存会话 ID：路由命中时会写出 prompt、放进剪贴板并打开编辑器，由你粘贴后自行确认。</li>
      </ul>
    </v-alert>

    <div class="agent-action-bar mb-2">
      <div class="agent-action-status d-flex flex-wrap align-center ga-2">
        <span v-if="!scan" class="section-note">尚未扫描</span>
        <template v-else>
          <v-chip size="x-small" :color="editorDetected ? 'success' : 'error'" variant="tonal">
            {{ editorDetected ? '已安装 Windsurf' : '未检测到 Windsurf' }}
          </v-chip>
          <v-chip size="x-small" color="warning" variant="tonal" title="Windsurf 没有公开的本地登录状态查询接口">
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
        v-model="route.windsurfCwd"
        :items="projectPaths"
        label="工作目录"
        placeholder="留空让 Windsurf 使用上次打开的工作区"
        hint="只是在打开编辑器时作为目录参数传入；不存在时会在打开前报 workspace 错误"
        persistent-hint
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="projectPaths.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>

      <v-combobox
        v-model="route.windsurfExe"
        :items="executableCandidates"
        label="主程序路径"
        placeholder="留空使用扫描到的安装目录或 PATH 启动器"
        hint="只在打开编辑器时使用；它不接收 prompt，也不是 Agent CLI"
        persistent-hint
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="executableCandidates.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>

      <v-switch
        v-model="route.windsurfCopyToClipboard"
        label="把 prompt 复制到剪贴板"
        hint="Windows 用 Set-Clipboard，macOS 用 pbcopy；其它平台只写 prompt 文件"
        persistent-hint
        density="compact"
        color="primary"
        hide-details="auto"
        @update:model-value="touch"
      />

      <v-switch
        v-model="route.windsurfOpenOnNotify"
        label="投递时自动打开编辑器"
        hint="关闭后只写出 prompt 文件并复制剪贴板，不启动 Windsurf"
        persistent-hint
        density="compact"
        color="primary"
        hide-details="auto"
        @update:model-value="touch"
      />
    </div>

    <v-alert type="info" variant="tonal" density="compact" class="mt-2">
      该 Agent 没有可绑定的会话：Cascade 会话只存在于 IDE 内部，Windsurf 没有公开的本地列举或注入接口。
      本端因此不提供会话下拉、不保存会话 ID，也不会宣称线程注入或结果回传。
    </v-alert>

    <div class="agent-action-bar mt-2">
      <div class="agent-action-status section-note">安装与登录都需要在 Windsurf 里完成；本端不代为安装、不写你的用户级配置。</div>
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
          打开 Windsurf
        </v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-download" :href="downloadUrl" target="_blank" rel="noopener">下载页</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-book-open-variant" :href="docsUrl" target="_blank" rel="noopener">安装文档</v-btn>
        <v-btn
          size="small"
          variant="text"
          prepend-icon="mdi-content-copy"
          @click="copyText('接力说明', '请在 Windsurf 的 Cascade 面板里粘贴剪贴板内容，并在发送前确认。Windsurf 没有可编程的消息入口。')"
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
      <div class="status-row"><span>Windsurf 主程序</span><b>{{ status?.ideExecutables?.[0] || detail?.ide.executables[0] || `未找到（${detail?.ide.pathLauncher ? `仅 PATH 启动器 ${detail.ide.pathLauncher}` : '无'}）` }}</b></div>
      <div class="status-row"><span>配置目录</span><b>{{ status?.windsurfHome || detail?.codeium.windsurfHome || '-' }}</b></div>
      <div class="status-row"><span>Cascade 本地记录</span><b>{{ cascadeHistoryCount }} 项（只计数，不解析）</b></div>
      <div class="status-row"><span>hook transcript</span><b>{{ transcriptCount }} 个</b></div>
      <div class="status-row"><span>Cascade Hooks</span><b>{{ hooksConfigured ? '已配置（只观察/阻断，不注入）' : '未配置' }}</b></div>
      <div class="status-row"><span>MCP 配置</span><b>{{ mcpConfigured ? '已配置（方向为 Cascade → 外部）' : '未配置' }}</b></div>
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
      <v-btn size="x-small" variant="text" prepend-icon="mdi-book-open-variant" :href="hooksDocsUrl" target="_blank" rel="noopener">Cascade Hooks 文档</v-btn>
      <v-btn size="x-small" variant="text" prepend-icon="mdi-book-open-variant" :href="mcpDocsUrl" target="_blank" rel="noopener">MCP 文档</v-btn>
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

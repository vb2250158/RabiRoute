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

const agentType: AgentAdapterType = "trae";

/** Route fields owned by this package (declared in route-config.json). */
type TraeRouteFields = {
  traeBin?: string;
  traeCwd?: string;
  traeProfile?: string;
  traeModel?: string;
  traeArgs?: string;
};

type TraeCapabilities = {
  canDeliver: boolean;
  ready: boolean;
  canListSessions: false;
  canCreateSession: false;
  canResumeSession: false;
  canOpenIde: boolean;
  ideIsViewEntryOnly: true;
  runtimeMaturity: "experimental" | "stub";
};

type TraeScanDetail = {
  cli: { detected: boolean; bin: string; binSource: string; version: string; versionSource: string; installDir: string; launcherPath: string; nativeExePath: string };
  ide: { detected: boolean; executables: readonly string[]; userDataDirs: readonly string[] };
  auth: { required: true; loggedIn: boolean; source: string; detail: string };
  capabilities: TraeCapabilities;
  paths: { traeHome: string; cliHome: string; stateDir: string; configPath: string; configExists: boolean };
  install: { command: string; documentationUrl: string; downloadUrl: string };
};

type TraeScanView = AgentScanResult & { trae?: TraeScanDetail };

type TraeStatusPayload = {
  installed?: boolean;
  bin?: string;
  version?: string;
  loggedIn?: boolean;
  authMessage?: string;
  patConfigured?: boolean;
  ideInstalled?: boolean;
  ideExecutables?: string[];
  traeHome?: string;
  stateDir?: string;
  configPath?: string;
  configExists?: boolean;
  warnings?: string[];
  commands?: Record<string, string>;
};

const route = computed(() => (gateway.value ?? {}) as unknown as TraeRouteFields);

const scan = computed<TraeScanView | undefined>(() => agentScan.value.agents[agentType] as TraeScanView | undefined);

const detail = computed<TraeScanDetail | undefined>(() => scan.value?.trae);

const status = ref<TraeStatusPayload | null>(null);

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

const runtimeMaturity = computed(() => detail.value?.capabilities.runtimeMaturity ?? "stub");

const maturityLabel = computed(() => runtimeMaturity.value === "experimental" ? "实验（未端到端验证）" : "占位（无可用投递入口）");

const argsJsonError = computed(() => {
  const raw = route.value.traeArgs?.trim();
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || !parsed.every(item => typeof item === "string")) return "额外参数必须是字符串数组，例如 [\"--skip-git-repo-check\"]";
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
    const response = await fetch("/api/agent/trae-status");
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    status.value = body as TraeStatusPayload;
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
    const executable = status.value?.ideExecutables?.[0] ?? "";
    const response = await fetch("/api/agent/trae-open-ide", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(executable ? { executable } : {})
    });
    const body = await response.json().catch(() => ({}));
    openResult.value = {
      ok: response.ok && body.ok !== false,
      message: body.message || (response.ok ? "已尝试打开 Trae IDE。" : "打开 Trae IDE 失败。")
    };
  } catch (error) {
    openResult.value = { ok: false, message: userFacingError(error) };
  } finally {
    openingIde.value = false;
  }
}

async function copyCommand(kind: "install" | "login" | "loginStatus" | "doctor"): Promise<void> {
  const commands = status.value?.commands ?? {
    install: "irm https://trae.cn/trae-cli/install_v2.ps1 | iex",
    login: "traecli login",
    loginStatus: "traecli login status",
    doctor: "traecli doctor"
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
      <div class="font-weight-medium">Trae 端目前是「实验」能力，且只有一条真实消息路径：<code>traecli exec</code> 一次性执行。</div>
      <ul class="mt-1 pl-4">
        <li>Trae IDE 只能作为查看入口，没有文档化的 headless/会话注入接口，本端不会把消息交给 IDE。</li>
        <li><code>traecli exec</code> 没有公开的 <code>--resume</code>：每次投递都是新的 Trae 会话，不能续接同一段对话，所以这里不显示会话下拉。</li>
        <li>本机尚未完成真实端到端烟测；未安装或未登录时能力降级为「占位」。</li>
      </ul>
    </v-alert>

    <div class="agent-action-bar mb-2">
      <div class="agent-action-status d-flex flex-wrap align-center ga-2">
        <span v-if="!scan" class="section-note">尚未扫描</span>
        <template v-else>
          <v-chip size="x-small" :color="scan.installed ? 'success' : 'error'" variant="tonal">
            {{ scan.installed ? '已安装 TraeCode CLI' : '未安装 TraeCode CLI' }}
          </v-chip>
          <v-chip size="x-small" :color="scan.auth?.loggedIn ? 'success' : 'warning'" variant="tonal">
            {{ scan.auth?.loggedIn ? '已登录' : '未确认登录' }}
          </v-chip>
          <v-chip size="x-small" :color="detail?.ide.detected ? 'info' : 'default'" variant="tonal">
            {{ detail?.ide.detected ? 'Trae IDE 已安装（仅查看）' : '未检测到 Trae IDE' }}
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
        v-model="route.traeBin"
        :items="cliCandidates"
        label="CLI 可执行路径"
        placeholder="留空则依次使用安装目录 traex.exe / traecli.cmd 与 PATH 中的 traecli"
        hint="Route 指定值优先；其次是 TRAECLI_INSTALL_DIR 与安装目录，最后是 PATH"
        persistent-hint
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="cliCandidates.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>

      <v-combobox
        v-model="route.traeCwd"
        :items="projectPaths"
        label="工作目录（traecli exec -C）"
        placeholder="本轮执行目录"
        hint="投递前会校验目录是否存在；工作目录决定 Trae 能读写的项目范围"
        persistent-hint
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="projectPaths.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
        </template>
      </v-combobox>

      <v-combobox
        v-model="route.traeProfile"
        :items="[]"
        label="配置档（--profile）"
        placeholder="留空使用 traecli.toml 默认配置"
        hint="对应 $TRAE_HOME/<profile>.traecli.toml"
        persistent-hint
        @update:model-value="touch"
      />

      <v-combobox
        v-model="route.traeModel"
        :items="[]"
        label="模型（-m）"
        placeholder="留空使用配置档里的模型"
        hint="模型可用性由 Trae 账号与组织分配决定"
        persistent-hint
        @update:model-value="touch"
      />

      <v-text-field
        v-model="route.traeArgs"
        :error-messages="argsJsonError"
        label="额外参数（JSON 字符串数组）"
        placeholder='["--skip-git-repo-check"]'
        hint="原样追加到 traecli exec；权限与审批请留在 traecli.toml 里管理，不要在这里默认放开"
        persistent-hint
        @update:model-value="touch"
      />
    </div>

    <v-alert type="info" variant="tonal" density="compact" class="mt-2">
      该 Agent 没有可绑定的会话：TraeCode CLI <code>exec</code> 只能一次性执行，<code>resume</code>/<code>fork</code>
      只在交互式 TUI 里恢复本地会话，不能作为投递目标。因此这里不提供会话下拉，也不会保存会话 ID。
    </v-alert>

    <div class="agent-action-bar mt-2">
      <div class="agent-action-status section-note">安装与登录需要终端交互，本端只提供可复制的官方命令，不会代为执行。</div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn size="small" variant="tonal" color="primary" prepend-icon="mdi-content-copy" @click="copyCommand('install')">复制安装命令</v-btn>
        <v-btn size="small" variant="tonal" prepend-icon="mdi-login" @click="copyCommand('login')">复制登录命令</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-shield-check-outline" @click="copyCommand('loginStatus')">复制登录状态命令</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-stethoscope" @click="copyCommand('doctor')">复制诊断命令</v-btn>
        <v-btn
          size="small"
          variant="tonal"
          color="secondary"
          prepend-icon="mdi-open-in-app"
          :loading="openingIde"
          :disabled="openingIde"
          @click="openIde"
        >
          打开 Trae IDE
        </v-btn>
        <v-btn v-if="detail?.install.documentationUrl" size="small" variant="text" prepend-icon="mdi-book-open-variant" :href="detail?.install.documentationUrl" target="_blank" rel="noopener">安装文档</v-btn>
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
      <div class="status-row"><span>登录</span><b>{{ detail.auth.loggedIn ? '已登录' : '未确认登录' }}（{{ detail.auth.source }}）</b></div>
      <div class="status-row"><span>TRAE_HOME</span><b>{{ detail.paths.traeHome }}</b></div>
      <div class="status-row"><span>配置</span><b>{{ detail.paths.configExists ? detail.paths.configPath : `${detail.paths.configPath}（未创建）` }}</b></div>
      <div class="status-row"><span>运行目录</span><b>{{ detail.paths.stateDir }}</b></div>
      <div class="status-row"><span>可编程投递</span><b>{{ detail.capabilities.canDeliver ? '可用（一次执行）' : '不可用' }}</b></div>
      <div class="status-row"><span>会话能力</span><b>不可列出 / 不可创建 / 不可续接</b></div>
    </div>

    <v-alert v-if="status?.patConfigured" type="info" variant="tonal" density="compact" class="mt-2">
      检测到 <code>TRAECLI_PERSONAL_ACCESS_TOKEN</code>，但它只说明配置了 PAT，不等同于已登录；请用 <code>traecli login status</code> 或一次真实执行确认。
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
      <div class="status-row"><span>回执账本</span><b>{{ agentState().lastReceiptPath || '-' }}</b></div>
      <div class="status-row"><span>状态文件</span><b>{{ agentState().statePath || '-' }}</b></div>
    </template>
  </div>
</template>

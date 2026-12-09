<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import type { AgentScanResult } from "../../../../../ribiwebgui/src/types";
import type { AgentAdapterCardContext } from '../../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext';

const props = defineProps<{ context: AgentAdapterCardContext }>();

const store = useGatewayStore();

const gateway = computed(() => store.selectedGateway?.id === props.context.routeId ? store.selectedGateway : undefined);

const scan = computed(() => props.context.scanState);

/**
 * These Route fields are declared by this package's `route-config.json` and are
 * persisted verbatim by the Manager. The host Route type is owned elsewhere, so
 * the card views them through a local shape instead of widening it.
 */
type CodebuddyRouteFields = {
  codebuddySessionId?: string;
  codebuddySessionName?: string;
  codebuddyCwd?: string;
  codebuddyCliBin?: string;
  codebuddyPermissionMode?: string;
};
const route = computed(() => gateway.value as unknown as (CodebuddyRouteFields & Record<string, unknown>) | undefined);

type CodebuddyStatus = {
  installed?: boolean;
  binPath?: string;
  version?: string;
  source?: string;
  home?: string;
  loggedIn?: boolean | null;
  authMessage?: string;
  statePath?: string;
  lastDeliveryAt?: string;
  lastDeliverySessionId?: string;
  lastDeliveryObserved?: boolean | null;
  lastDeliveryErrorCategory?: string;
  lastDeliveryError?: string;
  lastReplyPreview?: string;
};

const status = ref<CodebuddyStatus | null>(null);
const statusError = ref<string | null>(null);
const checking = ref(false);
const checkResult = ref<{ loggedIn: boolean; detail: string } | null>(null);

const agentScan = computed<AgentScanResult | undefined>(() => scan.value.agents.codebuddy);

/**
 * Delivery diagnostics come from the Gateway that actually ran the CLI, pushed
 * through the Manager's agent-state channel. The Manager's own status file can
 * never show a Gateway delivery, so the two sources stay separate.
 */
const runtimeState = computed<Record<string, any>>(() => props.context.runtime.agentStates?.codebuddy ?? {});

const cliCandidates = computed(() => (agentScan.value?.installCandidates ?? []).map(item => item.path ?? "").filter(Boolean));
const projectOptions = computed(() => (agentScan.value?.projects ?? []).map(project => project.path));
const sessions = computed(() => agentScan.value?.sessions ?? []);

const normalize = (value?: string) => (value || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const samePath = (left?: string, right?: string) => Boolean(normalize(left) && normalize(left) === normalize(right));

function sessionItems() {
  const cwd = route.value?.codebuddyCwd;
  return sessions.value
    .filter(session => !cwd || !session.projectPath || samePath(session.projectPath, cwd))
    .map(session => ({
      title: `${session.name}${session.projectPath ? ` · ${session.projectPath}` : ""}${session.updatedAt ? ` · ${session.updatedAt.slice(0, 16).replace("T", " ")}` : ""}`,
      value: session.id ?? ""
    }));
}

function touch(): void { props.context.touch(); }

async function refreshScan(): Promise<void> { await props.context.refreshScan(); }

async function fetchStatus(): Promise<void> {
  try {
    const response = await fetch("/api/agent/codebuddy-status");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    status.value = await response.json() as CodebuddyStatus;
    statusError.value = null;
  } catch (error) {
    statusError.value = error instanceof Error ? error.message : String(error);
  }
}

async function checkLogin(): Promise<void> {
  if (checking.value) return;
  checking.value = true;
  checkResult.value = null;
  try {
    const response = await fetch("/api/agent/codebuddy-auth", { method: "POST" });
    const data = await response.json() as { ok?: boolean; loggedIn?: boolean; detail?: string; error?: string };
    if (data.ok === false) checkResult.value = { loggedIn: false, detail: data.error ?? "探测失败" };
    else checkResult.value = { loggedIn: data.loggedIn === true, detail: data.detail ?? "" };
    await fetchStatus();
  } catch (error) {
    checkResult.value = { loggedIn: false, detail: error instanceof Error ? error.message : String(error) };
  } finally {
    checking.value = false;
  }
}

function selectSession(): void {
  const selected = sessions.value.find(session => session.id === route.value?.codebuddySessionId);
  if (!selected) return;
  if (route.value) route.value.codebuddySessionName = selected.name;
  if (selected.projectPath && route.value) route.value.codebuddyCwd = selected.projectPath;
  touch();
}

onMounted(() => { void fetchStatus(); });
</script>

<template>
  <div v-if="gateway && route">
    <v-alert v-if="agentScan?.maturity === 'experimental'" type="info" variant="tonal" density="compact" class="mb-2">
      实验状态：扫描、绑定、同会话连续投递与失败诊断已在本机验证；成功应答仍取决于本机 CodeBuddy 的登录状态。
    </v-alert>

    <div class="catalog-param-grid">
      <v-combobox v-model="route.codebuddyCliBin" :items="cliCandidates" label="CLI 路径" placeholder="留空自动发现 codebuddy"
        hint="留空则依次检查 PATH、npm 全局目录和 RabiRoute 配套安装目录" persistent-hint @update:model-value="touch">
        <template #append-inner>
          <v-progress-circular v-if="scan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="refreshScan" />
        </template>
      </v-combobox>

      <v-combobox v-model="route.codebuddyCwd" :items="projectOptions" label="工作目录" placeholder="留空则使用会话自身目录"
        hint="CodeBuddy 按项目目录存放会话；续接会话时目录必须与该会话一致" persistent-hint @update:model-value="touch">
        <template #append-inner>
          <v-progress-circular v-if="scan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-folder-search-outline" size="18" class="scan-btn" title="扫描" @click.stop="refreshScan" />
        </template>
      </v-combobox>

      <v-combobox v-model="route.codebuddySessionId" :items="sessionItems()" item-title="title" item-value="value"
        label="会话" placeholder="从扫描结果选择，或留空按名称绑定" hint="会话以 CodeBuddy 原生会话 ID 绑定" persistent-hint
        @update:model-value="selectSession">
        <template #append-inner>
          <v-progress-circular v-if="scan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-refresh" size="18" class="scan-btn" title="扫描" @click.stop="refreshScan" />
        </template>
      </v-combobox>

      <v-text-field v-model="route.codebuddySessionName" label="会话名（用于新建）" placeholder="例如 CodeBuddy 主角色"
        hint="没有会话 ID 时按名称 + 工作目录绑定唯一最新会话，零匹配才新建" persistent-hint @update:model-value="touch" />

      <v-text-field v-model="route.codebuddyPermissionMode" label="权限模式（可选）" placeholder="留空沿用 CodeBuddy 自己的设置"
        hint="例如 default / acceptEdits / plan / dontAsk；适配器不会替你放宽权限" persistent-hint @update:model-value="touch" />
    </div>

    <div class="agent-action-bar mt-2">
      <div class="agent-action-status">
        <span v-if="status === null && !statusError" class="section-note">检测中…</span>
        <template v-else-if="status">
          <v-chip size="x-small" :color="status.installed ? 'success' : 'error'" variant="tonal" class="mr-1">
            {{ status.installed ? '已安装' : '未安装' }}
          </v-chip>
          <v-chip v-if="status.version" size="x-small" variant="tonal" class="mr-1">v{{ status.version }}</v-chip>
          <v-chip size="x-small"
            :color="status.loggedIn === true ? 'success' : status.loggedIn === false ? 'error' : 'warning'" variant="tonal">
            {{ status.loggedIn === true ? '已登录' : status.loggedIn === false ? '未登录' : '登录态未验证' }}
          </v-chip>
        </template>
        <span v-else class="section-note">{{ statusError }}</span>
      </div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn size="small" variant="tonal" color="secondary" :loading="checking" prepend-icon="mdi-login-variant"
          @click="checkLogin">检查登录</v-btn>
        <v-btn size="small" variant="text" icon="mdi-refresh" title="刷新状态" @click="fetchStatus" />
      </div>
    </div>

    <v-alert v-if="status?.authMessage" type="info" variant="tonal" density="compact" class="mt-2">{{ status.authMessage }}</v-alert>
    <v-alert v-if="checkResult" :type="checkResult.loggedIn ? 'success' : 'warning'" variant="tonal" density="compact" class="mt-2">
      {{ checkResult.detail }}
    </v-alert>

    <div v-if="status" class="mt-2">
      <div class="status-row"><span>安装位置</span><b>{{ status.binPath || "-" }}</b></div>
      <div class="status-row"><span>来源</span><b>{{ status.source || "-" }}</b></div>
    </div>

    <div v-if="runtimeState.lastNotificationAt || runtimeState.lastNotificationError || runtimeState.monitorSessionId" class="mt-2">
      <div class="status-row"><span>最后成功</span><b>{{ runtimeState.lastNotificationAt || "-" }}</b></div>
      <div class="status-row"><span>目标会话</span><b>{{ runtimeState.lastDeliverySessionId || runtimeState.monitorSessionId || "-" }}</b></div>
      <div class="status-row"><span>最近一次投递</span><b>{{ runtimeState.lastDeliveryCreated ? "新建" : "续接" }} · {{ runtimeState.lastDeliveryObserved ? "已确认落盘" : "未确认" }}</b></div>
      <div class="status-row"><span>工作目录</span><b>{{ runtimeState.monitorProjectPath || "-" }}</b></div>
      <div class="status-row"><span>状态文件</span><b>{{ runtimeState.statePath || status?.statePath || "-" }}</b></div>
    </div>
    <div v-else class="section-note mt-2">尚无运行态：该 Route 还没有投递过一次真实消息。</div>

    <v-alert v-if="runtimeState.lastNotificationError" type="warning" variant="tonal" density="compact" class="mt-2">
      {{ runtimeState.lastDeliveryErrorCategory ? `[${runtimeState.lastDeliveryErrorCategory}] ` : "" }}{{ runtimeState.lastNotificationError }}
    </v-alert>
    <v-alert v-else-if="runtimeState.lastReplyPreview" type="success" variant="tonal" density="compact" class="mt-2">
      最近一次回复：{{ runtimeState.lastReplyPreview }}
    </v-alert>
  </div>
</template>

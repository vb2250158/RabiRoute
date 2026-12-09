<script setup lang="ts">
import { computed, ref } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { resolvePrimaryAgentTarget } from "@shared/routeAgentTargets";
import type { AgentAdapterType, AgentScanResult, AgentScanSession } from "../../../../../ribiwebgui/src/types";
import type { AgentAdapterCardContext } from "../../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext";
import {
  clearCrushSession, crushAuthModels, crushAuthProviders, crushLoginCommand, crushPaths, crushProjectItems,
  crushRoute, crushSessionItems, crushSessionSource, crushSessions, selectCrushSession, selectedCrushSessionLabel,
  sessionsForProject
} from "../crushRouteConfig";

const props = defineProps<{ context: AgentAdapterCardContext }>();

const store = useGatewayStore();

const gateway = computed(() => store.selectedGateway?.id === props.context.routeId ? store.selectedGateway : undefined);

const route = computed(() => crushRoute(gateway.value));

const runtime = computed(() => props.context.runtime);

const agentScan = computed(() => props.context.scanState);

const scan = computed<AgentScanResult | undefined>(() => agentScan.value.agents.crush);

const sessions = computed<AgentScanSession[]>(() => crushSessions(scan.value));

const projectPath = computed(() => route.value?.crushCwd || "");

const visibleSessions = computed(() => sessionsForProject(sessions.value, projectPath.value));

const sessionItems = computed(() => crushSessionItems(visibleSessions.value));

const boundSessionLabel = computed(() => route.value ? selectedCrushSessionLabel(route.value, sessions.value) : "");

const savedSessionMissing = computed(() => Boolean(route.value?.crushSessionId) && sessions.value.length > 0
  && !sessions.value.some(session => session.id === route.value?.crushSessionId));

const primaryAgent = computed(() => gateway.value ? resolvePrimaryAgentTarget(gateway.value) : undefined);

const primaryLocalAgentType = computed(() => primaryAgent.value?.binding ? undefined : primaryAgent.value?.provider);

function agentStateFor(type: AgentAdapterType): Record<string, any> {
  // Provider-only runtime state belongs to the selected owner, not every same-provider card.
  if (primaryAgent.value?.binding || primaryLocalAgentType.value !== type) return {};
  return runtime.value.agentStates?.[type] ?? {};
}

const state = computed(() => agentStateFor("crush"));

const verified = computed(() => scan.value?.maturity === "verified");

const versionText = computed(() => (scan.value as { version?: string } | undefined)?.version ?? "");

const sessionCount = computed(() => (scan.value as { sessionCount?: number } | undefined)?.sessionCount ?? sessions.value.length);

const paths = computed(() => crushPaths(scan.value));

const sessionSource = computed(() => crushSessionSource(scan.value));

const authModels = computed(() => crushAuthModels(scan.value));

const authProviders = computed(() => crushAuthProviders(scan.value));

const authDetail = computed(() => scan.value?.auth?.message ?? "");

const maturityWarning = computed(() => verified.value ? "" : (scan.value?.warnings?.find(warning => warning.includes("端到端")) || "该适配器尚未完成完整端到端验证，投递结果请在 Crush 里复核。"));

function touch(): void { props.context.touch(); }

async function runScan(): Promise<void> { await props.context.refreshScan(); }

function selectSession(value: unknown): void {
  if (!route.value) return;
  selectCrushSession(route.value, sessions.value, value);
  touch();
}

function clearSession(): void {
  if (!route.value) return;
  clearCrushSession(route.value);
  touch();
}

const copied = ref("");

async function copyText(value: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
    copied.value = label;
    setTimeout(() => { if (copied.value === label) copied.value = ""; }, 2500);
  } catch {
    copied.value = "";
  }
}

function openDocs(): void {
  window.open("https://crush.charm.land", "_blank", "noopener");
}
</script>
<template>
  <div v-if="route">
    <v-alert v-if="maturityWarning" type="warning" variant="tonal" density="compact" class="mb-3">
      {{ maturityWarning }}
    </v-alert>

    <div class="catalog-param-grid">
      <v-combobox
        v-model="route.crushCliBin"
        :items="scan?.installCandidates?.map(item => item.path).filter(Boolean) ?? []"
        label="CLI 路径"
        placeholder="留空则使用 PATH、WinGet、Scoop、npm 或 go 安装的 crush"
        hint="指向 crush 可执行文件；.cmd 包装器也能投递"
        persistent-hint
        clearable
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="刷新扫描" @click.stop="runScan" />
        </template>
      </v-combobox>

      <v-combobox
        v-model="route.crushCwd"
        :items="crushProjectItems(scan)"
        label="工作目录"
        placeholder="留空则使用所选会话自己的项目目录"
        hint="Crush 的会话属于它自己的项目；这里只用于筛选和消歧"
        persistent-hint
        clearable
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="crushProjectItems(scan).length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="刷新扫描" @click.stop="runScan" />
        </template>
      </v-combobox>

      <v-autocomplete
        :model-value="route.crushSessionId || null"
        :items="sessionItems"
        item-title="title"
        item-value="value"
        label="会话"
        placeholder="选择已扫描到的 Crush 会话，或输入名称"
        :hint="boundSessionLabel ? `已绑定：${boundSessionLabel}` : '保存会话 ID 后，消息投递给该会话'"
        persistent-hint
        clearable
        :loading="agentScan.loading"
        @update:model-value="selectSession"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="sessionItems.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="刷新扫描" @click.stop="runScan" />
        </template>
      </v-autocomplete>

      <v-combobox
        v-model="route.crushModel"
        :items="[]"
        label="模型"
        placeholder="留空则使用 Crush 自己为该会话保存的模型"
        hint="填写 Crush 的 provider/model，例如 anthropic/claude-sonnet-4"
        persistent-hint
        clearable
        @update:model-value="touch"
      />

      <v-text-field
        v-model="route.crushDataDir"
        label="数据目录覆盖"
        placeholder="留空则使用 %LOCALAPPDATA%\crush"
        hint="对应 CRUSH_GLOBAL_DATA；只在扫描与诊断时使用，投递不改它"
        persistent-hint
        clearable
        @update:model-value="touch"
      />
    </div>

    <div class="status-row mt-2">
      <span>会话 ID</span>
      <code class="text-break">{{ route.crushSessionId || "尚未绑定" }}</code>
    </div>
    <v-btn v-if="route.crushSessionId" size="x-small" variant="text" class="mt-1" prepend-icon="mdi-close-circle-outline" @click="clearSession">
      清除绑定
    </v-btn>
    <v-alert v-if="savedSessionMissing" type="warning" variant="tonal" density="compact" class="mt-2">
      已保存的会话不在当前扫描结果里；它可能被删除或所在项目未被跟踪。请刷新扫描后重新选择，或清除绑定。
    </v-alert>

    <div class="agent-action-bar mt-2">
      <div class="agent-action-status">
        <span v-if="agentScan.loading && !scan" class="section-note">检测中…</span>
        <template v-else-if="scan">
          <v-chip size="x-small" :color="scan.installed ? 'success' : 'error'" variant="tonal" class="mr-1">
            {{ scan.installed ? '已安装' : '未安装' }}
          </v-chip>
          <v-chip v-if="versionText" size="x-small" variant="tonal" class="mr-1">{{ versionText }}</v-chip>
          <v-chip size="x-small" :color="scan.auth?.loggedIn ? 'success' : 'warning'" variant="tonal" class="mr-1">
            {{ scan.auth?.loggedIn ? '已配置 provider' : '未配置 provider' }}
          </v-chip>
          <v-chip size="x-small" variant="tonal">{{ sessionCount }} 个会话</v-chip>
        </template>
        <span v-else class="section-note">尚未扫描</span>
      </div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn size="small" variant="tonal" prepend-icon="mdi-refresh" :loading="agentScan.loading" @click="runScan">刷新扫描</v-btn>
        <v-btn v-if="scan && !scan.auth?.loggedIn" size="small" variant="tonal" prepend-icon="mdi-login"
          @click="copyText(crushLoginCommand(scan), 'login')">复制登录命令</v-btn>
        <v-btn v-if="scan && !scan.installed" size="small" variant="tonal" prepend-icon="mdi-download" @click="openDocs">安装说明</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-book-open-variant" @click="openDocs">打开文档</v-btn>
      </div>
    </div>

    <v-alert v-if="copied" type="success" variant="tonal" density="compact" class="mt-2">已复制{{ copied === 'login' ? '登录命令' : '内容' }}。</v-alert>
    <v-alert v-if="scan && !scan.auth?.loggedIn" type="info" variant="tonal" density="compact" class="mt-2">
      在终端运行 <code>{{ crushLoginCommand(scan) }}</code>，或在 <code>crush</code> 里用模型选择器粘贴 API key。Rabi 只读取配置里的 provider 名称与环境变量名，不读取凭据值。
    </v-alert>
    <v-alert v-if="props.context.scanError" type="error" variant="tonal" density="compact" class="mt-2">{{ props.context.scanError }}</v-alert>
    <v-alert v-for="warning in scan?.warnings ?? []" :key="warning" type="warning" variant="tonal" density="compact" class="mt-2">
      {{ warning }}
    </v-alert>

    <div v-if="scan" class="mt-3">
      <div class="status-row"><span>数据目录</span><b class="text-break">{{ paths.dataDir || "-" }}</b></div>
      <div class="status-row"><span>项目清单</span><b class="text-break">{{ paths.projectsFile || "-" }}</b></div>
      <div class="status-row"><span>配置文件</span><b class="text-break">{{ paths.configFile || "-" }}</b></div>
      <div class="status-row"><span>会话读取来源</span><b class="text-break">{{ sessionSource || "-" }}</b></div>
      <div class="status-row"><span>provider</span><b class="text-break">{{ authProviders.length ? authProviders.join('、') : "-" }}</b></div>
      <div class="status-row"><span>已选模型</span><b class="text-break">{{ authModels.length ? authModels.join('、') : "-" }}</b></div>
      <div v-if="authDetail" class="status-row"><span>登录方式</span><b class="text-break">{{ authDetail }}</b></div>
    </div>

    <template v-if="runtime.running !== undefined">
      <div class="mt-3">
        <v-alert v-if="state.lastNotificationError" type="warning" variant="tonal" density="compact" class="mb-1">
          {{ state.lastNotificationError }}
        </v-alert>
        <div class="status-row"><span>最后成功</span><b>{{ state.lastNotificationAt || "-" }}</b></div>
        <div class="status-row"><span>最后错误</span><b>{{ state.lastNotificationErrorAt || "-" }}</b></div>
        <div class="status-row"><span>投递次数</span><b>{{ state.notificationCount ?? 0 }}</b></div>
        <div class="status-row"><span>回复预览</span><b class="text-break">{{ state.lastReplyPreview || "-" }}</b></div>
        <div class="status-row"><span>来源</span><b class="text-break">{{ state.monitorThreadSource || scan?.binPath || "-" }}</b></div>
        <div class="status-row"><span>状态文件</span><b class="text-break">{{ state.statePath || "-" }}</b></div>
      </div>
    </template>
  </div>
</template>

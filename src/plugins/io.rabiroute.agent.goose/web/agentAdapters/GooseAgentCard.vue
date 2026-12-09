<script setup lang="ts">
import { computed, ref } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { resolvePrimaryAgentTarget } from "@shared/routeAgentTargets";
import type { AgentAdapterType, AgentScanResult, AgentScanSession } from "../../../../../ribiwebgui/src/types";
import type { AgentAdapterCardContext } from "../../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext";
import {
  GOOSE_UNIX_INSTALL_FALLBACK,
  clearGooseSession, gooseInstallCommand, gooseLoginCommand, gooseProjectItems, gooseRoute, gooseScanExtras,
  gooseSessionItems, gooseSessionStoreLabel, gooseSessions, selectGooseSession, selectedGooseSessionLabel, sessionsForProject
} from "../gooseRouteConfig";

const props = defineProps<{ context: AgentAdapterCardContext }>();

const store = useGatewayStore();

const gateway = computed(() => store.selectedGateway?.id === props.context.routeId ? store.selectedGateway : undefined);

const route = computed(() => gooseRoute(gateway.value));

const runtime = computed(() => props.context.runtime);

const agentScan = computed(() => props.context.scanState);

const scan = computed<AgentScanResult | undefined>(() => agentScan.value.agents.goose);

const extras = computed(() => gooseScanExtras(scan.value));

const sessions = computed<AgentScanSession[]>(() => gooseSessions(scan.value));

const projectPath = computed(() => route.value?.gooseCwd || "");

const visibleSessions = computed(() => sessionsForProject(sessions.value, projectPath.value));

const sessionItems = computed(() => gooseSessionItems(visibleSessions.value));

const boundSessionLabel = computed(() => route.value ? selectedGooseSessionLabel(route.value, sessions.value) : "");

const savedSessionMissing = computed(() => Boolean(route.value?.gooseSessionId) && sessions.value.length > 0
  && !sessions.value.some(session => session.id === route.value?.gooseSessionId));

const primaryAgent = computed(() => gateway.value ? resolvePrimaryAgentTarget(gateway.value) : undefined);

const primaryLocalAgentType = computed(() => primaryAgent.value?.binding ? undefined : primaryAgent.value?.provider);

function agentStateFor(type: AgentAdapterType): Record<string, any> {
  // Provider-only runtime state belongs to the selected owner, not every same-provider card.
  if (primaryAgent.value?.binding || primaryLocalAgentType.value !== type) return {};
  return runtime.value.agentStates?.[type] ?? {};
}

const state = computed(() => agentStateFor("goose"));

const verified = computed(() => scan.value?.maturity === "verified");

const versionText = computed(() => extras.value.version ?? "");

const sessionCount = computed(() => extras.value.sessionCount ?? sessions.value.length);

const providerConfigured = computed(() => scan.value?.auth?.loggedIn === true || Boolean(extras.value.provider && extras.value.model));

const maturityWarning = computed(() => verified.value
  ? ""
  : "该适配器为实验状态（未完成端到端验证）：本机未安装 goose CLI，只用官方合同与单测验证过扫描、参数构造和失败分类。投递结果请在 goose 里复核。");

const runModeItems = [
  { title: "沿用 goose 自己的设置", value: "" },
  { title: "auto", value: "auto" },
  { title: "approve", value: "approve" },
  { title: "smart_approve", value: "smart_approve" }
];

function touch(): void { props.context.touch(); }

async function runScan(): Promise<void> { await props.context.refreshScan(); }

function selectSession(value: unknown): void {
  if (!route.value) return;
  selectGooseSession(route.value, sessions.value, value);
  touch();
}

function clearSession(): void {
  if (!route.value) return;
  clearGooseSession(route.value);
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

function openUrl(url: string): void {
  window.open(url, "_blank", "noopener");
}
</script>
<template>
  <div v-if="route">
    <v-alert v-if="maturityWarning" type="warning" variant="tonal" density="compact" class="mb-3">
      {{ maturityWarning }}
    </v-alert>

    <div class="catalog-param-grid">
      <v-combobox
        v-model="route.gooseBin"
        :items="scan?.installCandidates?.map(item => item.path).filter(Boolean) ?? []"
        label="CLI 路径"
        placeholder="留空则使用安装器默认目录或 PATH 上的 goose"
        hint="指向 goose 可执行文件；官方 Windows 安装器写到 %USERPROFILE%\.local\bin\goose.exe"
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
        v-model="route.gooseCwd"
        :items="gooseProjectItems(scan)"
        label="工作目录"
        placeholder="留空则使用所选会话自己的 working_dir"
        hint="goose 续接时以该目录为进程 cwd；会话自己的目录优先"
        persistent-hint
        clearable
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="gooseProjectItems(scan).length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="刷新扫描" @click.stop="runScan" />
        </template>
      </v-combobox>

      <v-autocomplete
        :model-value="route.gooseSessionId || null"
        :items="sessionItems"
        item-title="title"
        item-value="value"
        label="会话"
        placeholder="选择已扫描到的 goose 会话，或输入新名称"
        :hint="boundSessionLabel ? `已绑定：${boundSessionLabel}` : '保存会话 ID 后，消息续接到该会话'"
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
        v-model="route.gooseProvider"
        :items="extras.provider ? [extras.provider] : []"
        label="提供方"
        placeholder="留空则沿用 goose 配置里的 active_provider"
        hint="对应 goose run --provider；不写入 goose 的配置文件"
        persistent-hint
        clearable
        @update:model-value="touch"
      />

      <v-combobox
        v-model="route.gooseModel"
        :items="extras.model ? [extras.model] : []"
        label="模型"
        placeholder="留空则沿用 goose 配置里的 model"
        hint="对应 goose run --model"
        persistent-hint
        clearable
        @update:model-value="touch"
      />

      <v-select
        v-model="route.gooseMode"
        :items="runModeItems"
        label="运行模式"
        hint="对应进程级 GOOSE_MODE；留空不覆盖 goose 自己的设置"
        persistent-hint
        @update:model-value="touch"
      />
    </div>

    <div class="status-row mt-2">
      <span>会话 ID</span>
      <code class="text-break">{{ route.gooseSessionId || "尚未绑定" }}</code>
    </div>
    <v-btn v-if="route.gooseSessionId" size="x-small" variant="text" class="mt-1" prepend-icon="mdi-close-circle-outline" @click="clearSession">
      清除绑定
    </v-btn>
    <v-alert v-if="savedSessionMissing" type="warning" variant="tonal" density="compact" class="mt-2">
      已保存的会话不在当前扫描结果里；请刷新扫描后重新选择，或清除绑定。
    </v-alert>
    <div v-if="gooseSessionStoreLabel(scan)" class="status-row mt-2">
      <span>会话库</span>
      <b class="text-break">{{ gooseSessionStoreLabel(scan) }}</b>
    </div>

    <div class="agent-action-bar mt-2">
      <div class="agent-action-status">
        <span v-if="agentScan.loading && !scan" class="section-note">检测中…</span>
        <template v-else-if="scan">
          <v-chip size="x-small" :color="scan.installed ? 'success' : 'error'" variant="tonal" class="mr-1">
            {{ scan.installed ? '已安装' : '未安装' }}
          </v-chip>
          <v-chip v-if="versionText" size="x-small" variant="tonal" class="mr-1">{{ versionText }}</v-chip>
          <v-chip size="x-small" :color="providerConfigured ? 'success' : 'warning'" variant="tonal" class="mr-1">
            {{ providerConfigured ? '已配置' : '未配置' }}
          </v-chip>
          <v-chip size="x-small" variant="tonal">{{ sessionCount }} 个会话</v-chip>
        </template>
        <span v-else class="section-note">尚未扫描</span>
      </div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn size="small" variant="tonal" prepend-icon="mdi-refresh" :loading="agentScan.loading" @click="runScan">刷新扫描</v-btn>
        <v-btn v-if="scan && !scan.installed" size="small" variant="tonal" prepend-icon="mdi-download"
          @click="copyText(gooseInstallCommand(scan), 'install')">复制安装命令</v-btn>
        <v-btn v-if="scan && !providerConfigured" size="small" variant="tonal" prepend-icon="mdi-cog"
          @click="copyText(gooseLoginCommand(scan), 'configure')">复制配置命令</v-btn>
        <v-btn v-if="scan && !scan.installed" size="small" variant="tonal" prepend-icon="mdi-open-in-new"
          @click="openUrl('https://goose-docs.ai/docs/getting-started/installation')">安装说明</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-book-open-variant"
          @click="openUrl('https://goose-docs.ai/docs/guides/goose-cli-commands')">打开文档</v-btn>
      </div>
    </div>

    <v-alert v-if="copied" type="success" variant="tonal" density="compact" class="mt-2">
      已复制{{ copied === 'install' ? '安装命令' : copied === 'configure' ? '配置命令' : '内容' }}。
    </v-alert>
    <v-alert v-if="scan && !scan.installed" type="info" variant="tonal" density="compact" class="mt-2">
      在 PowerShell 运行 <code>{{ gooseInstallCommand(scan) }}</code>；macOS/Linux 用
      <code>{{ GOOSE_UNIX_INSTALL_FALLBACK }}</code>。安装器默认写到 <code>%USERPROFILE%\.local\bin</code>，装好后重启 RabiRoute 再刷新。
    </v-alert>
    <v-alert v-if="scan && !providerConfigured" type="info" variant="tonal" density="compact" class="mt-2">
      在终端运行 <code>{{ gooseLoginCommand(scan) }}</code> 选择 provider 与 model；凭据由 goose 自己保存在系统钥匙串或
      <code>{{ extras.configFile || '~/.config/goose/config.yaml' }}</code> 同级目录，Rabi 只读取 provider 名称与配置状态。
    </v-alert>
    <v-alert v-if="props.context.scanError" type="error" variant="tonal" density="compact" class="mt-2">{{ props.context.scanError }}</v-alert>
    <v-alert v-for="warning in scan?.warnings ?? []" :key="warning" type="warning" variant="tonal" density="compact" class="mt-2">
      {{ warning }}
    </v-alert>

    <template v-if="runtime.running !== undefined">
      <div class="mt-3">
        <v-alert v-if="state.lastNotificationError" type="warning" variant="tonal" density="compact" class="mb-1">
          {{ state.lastNotificationError }}
        </v-alert>
        <div class="status-row"><span>最后成功</span><b>{{ state.lastNotificationAt || "-" }}</b></div>
        <div class="status-row"><span>最后错误</span><b>{{ state.lastNotificationErrorAt || "-" }}</b></div>
        <div class="status-row"><span>投递次数</span><b>{{ state.notificationCount ?? 0 }}</b></div>
        <div class="status-row"><span>运行模式</span><b>{{ state.sessionMode === 'create' ? '新建会话' : state.sessionMode === 'resume' ? '续接会话' : "-" }}</b></div>
        <div class="status-row"><span>回复预览</span><b class="text-break">{{ state.lastReplyPreview || "-" }}</b></div>
        <div class="status-row"><span>来源</span><b class="text-break">{{ state.monitorThreadSource || scan?.binPath || "-" }}</b></div>
        <div class="status-row"><span>状态文件</span><b class="text-break">{{ state.statePath || "-" }}</b></div>
      </div>
    </template>
  </div>
</template>

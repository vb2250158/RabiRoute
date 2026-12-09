<script setup lang="ts">
import { computed, ref } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { resolvePrimaryAgentTarget } from "@shared/routeAgentTargets";
import type { AgentAdapterType, AgentScanResult, AgentScanSession } from "../../../../../ribiwebgui/src/types";
import type { AgentAdapterCardContext } from "../../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext";
import {
  clearOpencodeSession, opencodeLoginCommand, opencodeModelItems, opencodeProjectItems, opencodeRoute,
  opencodeSessionItems, opencodeSessions, selectOpencodeSession, selectedOpencodeSessionLabel, sessionsForProject
} from "../opencodeRouteConfig";

const props = defineProps<{ context: AgentAdapterCardContext }>();

const store = useGatewayStore();

const gateway = computed(() => store.selectedGateway?.id === props.context.routeId ? store.selectedGateway : undefined);

const route = computed(() => opencodeRoute(gateway.value));

const runtime = computed(() => props.context.runtime);

const agentScan = computed(() => props.context.scanState);

const scan = computed<AgentScanResult | undefined>(() => agentScan.value.agents.opencode);

const sessions = computed<AgentScanSession[]>(() => opencodeSessions(scan.value));

const projectPath = computed(() => route.value?.opencodeCwd || "");

const visibleSessions = computed(() => sessionsForProject(sessions.value, projectPath.value));

const sessionItems = computed(() => opencodeSessionItems(visibleSessions.value));

const boundSessionLabel = computed(() => route.value ? selectedOpencodeSessionLabel(route.value, sessions.value) : "");

const savedSessionMissing = computed(() => Boolean(route.value?.opencodeThreadId) && sessions.value.length > 0
  && !sessions.value.some(session => session.id === route.value?.opencodeThreadId));

const primaryAgent = computed(() => gateway.value ? resolvePrimaryAgentTarget(gateway.value) : undefined);

const primaryLocalAgentType = computed(() => primaryAgent.value?.binding ? undefined : primaryAgent.value?.provider);

function agentStateFor(type: AgentAdapterType): Record<string, any> {
  // Provider-only runtime state belongs to the selected owner, not every same-provider card.
  if (primaryAgent.value?.binding || primaryLocalAgentType.value !== type) return {};
  return runtime.value.agentStates?.[type] ?? {};
}

const state = computed(() => agentStateFor("opencode"));

const verified = computed(() => scan.value?.maturity === "verified");

const versionText = computed(() => (scan.value as { version?: string } | undefined)?.version ?? "");

const sessionCount = computed(() => (scan.value as { sessionCount?: number } | undefined)?.sessionCount ?? sessions.value.length);

const authFilePath = computed(() => (scan.value as { authFile?: string } | undefined)?.authFile ?? "");

const maturityWarning = computed(() => verified.value ? "" : (scan.value?.warnings?.find(warning => warning.includes("端到端")) || "该适配器尚未完成完整端到端验证，投递结果请在 opencode 里复核。"));

function touch(): void { props.context.touch(); }

async function runScan(): Promise<void> { await props.context.refreshScan(); }

function selectSession(value: unknown): void {
  if (!route.value) return;
  selectOpencodeSession(route.value, sessions.value, value);
  touch();
}

function clearSession(): void {
  if (!route.value) return;
  clearOpencodeSession(route.value);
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
  window.open("https://opencode.ai/docs/", "_blank", "noopener");
}
</script>
<template>
  <div v-if="route">
    <v-alert v-if="maturityWarning" type="warning" variant="tonal" density="compact" class="mb-3">
      {{ maturityWarning }}
    </v-alert>

    <div class="catalog-param-grid">
      <v-combobox
        v-model="route.opencodeCliBin"
        :items="scan?.installCandidates?.map(item => item.path).filter(Boolean) ?? []"
        label="CLI 路径"
        placeholder="留空则使用 PATH 或 npm 全局安装的 opencode"
        hint="指向 opencode 可执行文件；.cmd 包装器也能投递"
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
        v-model="route.opencodeCwd"
        :items="opencodeProjectItems(scan)"
        label="工作目录"
        placeholder="留空则使用所选会话自己的目录"
        hint="opencode 会话绑定自己的目录；这里只用于筛选和新建会话"
        persistent-hint
        clearable
        @update:model-value="touch"
      >
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else-if="opencodeProjectItems(scan).length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="刷新扫描" @click.stop="runScan" />
        </template>
      </v-combobox>

      <v-autocomplete
        :model-value="route.opencodeThreadId || null"
        :items="sessionItems"
        item-title="title"
        item-value="value"
        label="会话"
        placeholder="选择已扫描到的 opencode 会话，或输入新名称"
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
        v-model="route.opencodeModel"
        :items="opencodeModelItems(scan)"
        item-title="title"
        item-value="value"
        label="模型"
        placeholder="留空则使用 opencode 自己的默认模型"
        hint="provider/model，例如 opencode/deepseek-v4.1-flash-free"
        persistent-hint
        clearable
        @update:model-value="touch"
      />
    </div>

    <div class="status-row mt-2">
      <span>会话 ID</span>
      <code class="text-break">{{ route.opencodeThreadId || "尚未绑定" }}</code>
    </div>
    <v-btn v-if="route.opencodeThreadId" size="x-small" variant="text" class="mt-1" prepend-icon="mdi-close-circle-outline" @click="clearSession">
      清除绑定
    </v-btn>
    <v-alert v-if="savedSessionMissing" type="warning" variant="tonal" density="compact" class="mt-2">
      已保存的会话不在当前扫描结果里；它可能被删除或尚未加载。请刷新扫描后重新选择，或清除绑定。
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
            {{ scan.auth?.loggedIn ? '已登录' : '未登录' }}
          </v-chip>
          <v-chip size="x-small" variant="tonal">{{ sessionCount }} 个会话</v-chip>
        </template>
        <span v-else class="section-note">尚未扫描</span>
      </div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn size="small" variant="tonal" prepend-icon="mdi-refresh" :loading="agentScan.loading" @click="runScan">刷新扫描</v-btn>
        <v-btn v-if="scan && !scan.auth?.loggedIn" size="small" variant="tonal" prepend-icon="mdi-login"
          @click="copyText(opencodeLoginCommand(scan), 'login')">复制登录命令</v-btn>
        <v-btn v-if="scan && !scan.installed" size="small" variant="tonal" prepend-icon="mdi-download" @click="openDocs">安装说明</v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-book-open-variant" @click="openDocs">打开文档</v-btn>
      </div>
    </div>

    <v-alert v-if="copied" type="success" variant="tonal" density="compact" class="mt-2">已复制{{ copied === 'login' ? '登录命令' : '内容' }}。</v-alert>
    <v-alert v-if="scan && !scan.auth?.loggedIn" type="info" variant="tonal" density="compact" class="mt-2">
      在终端运行 <code>{{ opencodeLoginCommand(scan) }}</code> 完成登录；凭据保存在 {{ authFilePath }}，Rabi 只读取 provider 名称。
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
        <div class="status-row"><span>回复预览</span><b class="text-break">{{ state.lastReplyPreview || "-" }}</b></div>
        <div class="status-row"><span>来源</span><b class="text-break">{{ state.monitorThreadSource || scan?.binPath || "-" }}</b></div>
        <div class="status-row"><span>状态文件</span><b class="text-break">{{ state.statePath || "-" }}</b></div>
      </div>
    </template>
  </div>
</template>

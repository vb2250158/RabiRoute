<script setup lang="ts">
import { computed, ref } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { resolvePrimaryAgentTarget } from "@shared/routeAgentTargets";
import type { AgentScanResult, AgentScanSession } from "../../../../../ribiwebgui/src/types";
import type { AgentAdapterCardContext } from '../../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext';

const props = defineProps<{ context: AgentAdapterCardContext }>();

const store = useGatewayStore();

const gateway = computed(() => store.selectedGateway?.id === props.context.routeId ? store.selectedGateway : undefined);

const runtime = computed(() => props.context.runtime);

const agentScan = computed(() => props.context.scanState);

/** Route fields owned by this package; the shared gateway type catches up independently. */
type OpenClawRoute = {
  openclawAgentId?: string;
  openclawSessionId?: string;
  openclawSessionName?: string;
  openclawGatewayUrl?: string;
  openclawRuntimeRoot?: string;
};

type OpenClawRuntimeInfo = {
  installed?: boolean;
  unpacked?: boolean;
  appVersion?: string | null;
  runtimeVersion?: string | null;
  versionDir?: string | null;
  runtimeRoot?: string | null;
  cliEntry?: string | null;
  nodeBinary?: string | null;
  pendingArchives?: number;
  configFile?: string | null;
  deviceAuth?: boolean;
  deviceIdentity?: boolean;
};

type OpenClawGatewayInfo = {
  url?: string;
  healthy?: boolean;
  bind?: string | null;
  authMode?: string | null;
  configured?: boolean;
  pendingPairings?: number;
  pairedDevices?: number;
  pairingRequestIds?: string[];
  pairingLocalFallback?: boolean;
  detail?: string;
};

type OpenClawScan = AgentScanResult & {
  /** Manager scan reports the OpenClaw home it read for diagnostics. */
  statePath?: string;
  runtime?: OpenClawRuntimeInfo;
  gateway?: OpenClawGatewayInfo;
  hasProject?: false;
};

const route = computed<OpenClawRoute>(() => (gateway.value ?? {}) as unknown as OpenClawRoute);

function touch(): void { props.context.touch(); }

async function runAgentScan(): Promise<void> { await props.context.refreshScan(); }

function openclawScan(): OpenClawScan | undefined {
  return agentScan.value.agents.openclaw as OpenClawScan | undefined;
}

const sessions = computed<AgentScanSession[]>(() => openclawScan()?.sessions ?? []);

const agentIds = computed<string[]>(() => [...new Set(sessions.value.map(session => session.ownerId).filter((value): value is string => Boolean(value)))]);

const sessionItems = computed(() => sessions.value.map(session => ({
  title: session.updatedAt ? `${session.name} · ${session.updatedAt}` : session.name,
  subtitle: session.live ? "网关在线" : "网关离线（会话仍可读取）",
  value: session.id ?? session.name
})));


function selectSession(value: unknown): void {
  if (!gateway.value) return;
  const id = String(value ?? "");
  route.value.openclawSessionId = id;
  const selected = sessions.value.find(session => (session.id ?? session.name) === id);
  if (selected) {
    route.value.openclawSessionName = selected.name;
    if (selected.ownerId) route.value.openclawAgentId = selected.ownerId;
  }
  touch();
}

const copiedHint = ref("");

async function copyCommand(kind: "gateway" | "approve"): Promise<void> {
  const info = openclawScan()?.gateway;
  const command = kind === "gateway"
    ? "openclaw gateway"
    : `openclaw devices approve ${info?.pairingRequestIds?.[0] ?? "<requestId>"}`;
  try {
    await navigator.clipboard.writeText(command);
    copiedHint.value = `已复制：${command}`;
  } catch {
    copiedHint.value = `复制失败，请手动执行：${command}`;
  }
}

const primaryAgent = computed(() => gateway.value ? resolvePrimaryAgentTarget(gateway.value) : undefined);

const primaryLocalAgentType = computed(() => primaryAgent.value?.binding ? undefined : primaryAgent.value?.provider);

function agentStateFor(type: string): Record<string, any> {
  if (primaryAgent.value?.binding || primaryLocalAgentType.value !== type) return {};
  return runtime.value.agentStates?.[type] ?? {};
}

const openclawState = computed(() => agentStateFor("openclaw"));

const runtimeInfo = computed(() => openclawScan()?.runtime);

const gatewayInfo = computed(() => openclawScan()?.gateway);

const scanWarnings = computed(() => openclawScan()?.warnings ?? []);
</script>
<template>
  <div v-if="gateway">
    <!-- 未验证范围：与 manifest/README 三处一致说明 -->
    <v-alert type="warning" variant="tonal" density="compact" class="mb-2">
      实验状态：本机 OpenClaw 未完成设备配对与模型凭据，扫描 → 绑定 → 同一会话连续两条投递这一段尚未跑通。
      扫描与失败分类已验证；真实投递请以诊断区原文为准。
    </v-alert>

    <!-- 1. 运行时与服务地址 -->
    <div class="status-row mb-1">
      <span>QClaw</span>
      <b>
        <template v-if="runtimeInfo?.installed">
          {{ runtimeInfo.appVersion || "版本未知" }}
          <v-chip size="x-small" class="ml-1" :color="runtimeInfo.unpacked ? 'success' : 'warning'" variant="tonal">
            {{ runtimeInfo.unpacked ? "运行时已解包" : "运行时尚未解包" }}
          </v-chip>
        </template>
        <template v-else>未安装 QClaw</template>
      </b>
    </div>
    <div class="status-row mb-1">
      <span>OpenClaw 运行时</span>
      <b><code class="text-break">{{ runtimeInfo?.cliEntry || "等待解包（缺少 openclaw.mjs）" }}</code></b>
    </div>
    <div class="status-row mb-1">
      <span>网关</span>
      <b>
        <code class="text-break">{{ gatewayInfo?.url || "(未配置)" }}</code>
        <v-chip size="x-small" class="ml-1" :color="gatewayInfo?.healthy ? 'success' : 'warning'" variant="tonal">
          {{ gatewayInfo?.healthy ? "在线" : "未启动" }}
        </v-chip>
        <v-chip v-if="gatewayInfo?.pendingPairings" size="x-small" class="ml-1" color="warning" variant="tonal">
          待配对 {{ gatewayInfo.pendingPairings }}
        </v-chip>
      </b>
    </div>

    <!-- 2. 服务地址与 agent -->
    <div class="catalog-param-grid">
      <v-combobox
        v-model="route.openclawGatewayUrl"
        :items="[gatewayInfo?.url || 'ws://127.0.0.1:18789']"
        label="网关地址"
        placeholder="ws://127.0.0.1:18789"
        hint="留空则读取 ~/.openclaw/openclaw.json 的 gateway.port，默认 18789"
        persistent-hint
        @update:model-value="touch">
        <template #append-inner>
          <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-refresh" size="18" class="scan-btn" title="刷新" @click.stop="runAgentScan" />
        </template>
      </v-combobox>

      <v-combobox
        v-model="route.openclawAgentId"
        :items="agentIds"
        label="Agent"
        placeholder="main"
        hint="OpenClaw agent id；会话所属 agent 会自动回填"
        persistent-hint
        clearable
        @update:model-value="touch" />
    </div>

    <!-- 3. 会话：显示名称与最后时间，绑定完整 sessionId -->
    <v-combobox
      :model-value="route.openclawSessionId || null"
      :items="sessionItems"
      item-title="title"
      item-value="value"
      :loading="agentScan.loading"
      label="会话"
      placeholder="选择一个 OpenClaw 会话"
      :hint="route.openclawSessionId ? `已绑定：${route.openclawSessionName || route.openclawSessionId}` : '会话 ID 是投递身份；同一 ID 连续投递不会新建会话'"
      persistent-hint
      clearable
      class="mt-2"
      @update:model-value="selectSession">
      <template #append-inner>
        <v-progress-circular v-if="agentScan.loading" size="16" width="2" indeterminate />
        <v-icon v-else-if="sessionItems.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runAgentScan" />
      </template>
    </v-combobox>

    <!-- 4. 安装 / 配对 / 健康检查动作 -->
    <div class="agent-action-bar mt-2">
      <div class="agent-action-status">
        <v-chip size="x-small" :color="runtimeInfo?.unpacked ? 'success' : 'warning'" variant="tonal" class="mr-1">
          {{ runtimeInfo?.unpacked ? "运行时可用" : "运行时未就绪" }}
        </v-chip>
        <v-chip size="x-small" :color="gatewayInfo?.healthy ? 'success' : 'error'" variant="tonal">
          {{ gatewayInfo?.healthy ? "网关在线" : "网关未启动" }}
        </v-chip>
      </div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn size="small" variant="tonal" prepend-icon="mdi-refresh" :loading="agentScan.loading" @click="runAgentScan">
          刷新 OpenClaw
        </v-btn>
        <v-btn v-if="runtimeInfo?.unpacked && !gatewayInfo?.healthy" size="small" variant="tonal" color="primary"
          prepend-icon="mdi-content-copy" @click="copyCommand('gateway')">
          复制网关启动命令
        </v-btn>
        <v-btn v-if="gatewayInfo?.pendingPairings" size="small" variant="tonal" color="secondary"
          prepend-icon="mdi-link-variant" @click="copyCommand('approve')">
          复制配对批准命令
        </v-btn>
        <v-btn size="small" variant="text" prepend-icon="mdi-book-open-variant"
          href="https://docs.openclaw.ai/cli/agent" target="_blank" rel="noopener noreferrer">
          打开 OpenClaw 文档
        </v-btn>
      </div>
    </div>

    <v-alert v-if="copiedHint" type="info" variant="tonal" density="compact" class="mt-2">{{ copiedHint }}</v-alert>

    <!-- 5. 运行时诊断 -->
    <div class="mt-2">
      <v-alert v-if="openclawState.lastNotificationError" type="warning" variant="tonal" density="compact" class="mb-1">
        {{ openclawState.lastNotificationError }}
      </v-alert>
      <div class="status-row"><span>最后成功</span><b>{{ openclawState.lastNotificationAt || "-" }}</b></div>
      <div class="status-row"><span>来源</span><b>{{ openclawState.monitorThreadSource || "-" }}</b></div>
      <div class="status-row"><span>状态文件</span><b>{{ openclawState.statePath || openclawScan()?.statePath || "-" }}</b></div>
      <div v-if="runtimeInfo?.pendingArchives" class="status-row">
        <span>待解包分片</span><b>{{ runtimeInfo.pendingArchives }}</b>
      </div>
      <div v-if="gatewayInfo?.detail" class="status-row">
        <span>网关原文</span><b class="text-break">{{ gatewayInfo.detail }}</b>
      </div>
    </div>

    <v-alert v-for="warning in scanWarnings" :key="warning" type="info" variant="tonal" density="compact" class="mt-1">
      {{ warning }}
    </v-alert>

    <div v-if="!scanWarnings.length && !sessions.length" class="section-note mt-2">
      未发现 OpenClaw 会话：先在 OpenClaw 里完成一次对话，或点「刷新 OpenClaw」。
    </div>
  </div>
</template>

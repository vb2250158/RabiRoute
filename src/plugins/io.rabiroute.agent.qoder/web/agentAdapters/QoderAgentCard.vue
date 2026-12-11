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

type QoderRouteFields = {
  qoderVariant?: string;
  qoderHome?: string;
  qoderCliBin?: string;
  qoderCwd?: string;
  qoderSessionId?: string;
  qoderSessionName?: string;
  qoderResumeArgs?: string;
};

type QoderVariantView = {
  variant: "global" | "cn";
  label: string;
  home: string;
  homeSource?: string;
  homeExists?: boolean;
  installed?: boolean;
  idePath?: string;
  cliPath?: string;
  cliSource?: string;
  loggedIn?: boolean;
  accountName?: string;
  clientVersion?: string;
  snapshotAt?: string;
  ideRunning?: boolean;
  sessionCount?: number;
  documentationUrl?: string;
  warnings?: string[];
};

type QoderSessionView = AgentScanSession & {
  /** Kept as string so the shared scan session type stays assignable; `variantLabel` handles unknown values. */
  variant?: string;
  home?: string;
  projectPathSource?: string;
};

type QoderScanView = AgentScanResult & {
  variants?: QoderVariantView[];
  delivery?: { cliAvailable?: boolean; cliPath?: string; variant?: string; reason?: string };
  sessions?: QoderSessionView[];
  projects?: Array<{ label: string; path: string; exists: boolean; variant?: string; pathSource?: string }>;
};

const fields = computed<QoderRouteFields>(() => (gateway.value ?? {}) as QoderRouteFields);

const qoder = computed<QoderScanView | undefined>(() => agentScan.value.agents["qoder"] as QoderScanView | undefined);

const variants = computed<QoderVariantView[]>(() => qoder.value?.variants ?? []);

const cliFound = computed(() => variants.value.some(variant => variant.cliPath));

const delivery = computed(() => qoder.value?.delivery);

const resumeArgsConfigured = computed(() => Boolean(fields.value.qoderResumeArgs?.includes("{sessionId}")));

const scanning = computed(() => agentScan.value.loading);

const qoderState = computed<Record<string, any>>(() => {
  const primary = gateway.value ? resolvePrimaryAgentTarget(gateway.value) : undefined;
  if (primary?.binding || primary?.provider !== "qoder") return {};
  return (runtime.value.agentStates?.["qoder"] ?? {}) as Record<string, any>;
});

const variantItems = computed(() => [
  { title: "自动（优先已登录且存在 CLI 的发行版）", value: "auto" },
  ...variants.value.map(variant => ({ title: variant.label, value: variant.variant }))
]);

function variantLabel(variant?: string): string {
  return variant === "cn" ? "国内版" : variant === "global" ? "国际版" : "";
}

const homeItems = computed(() => [...new Set(variants.value.filter(variant => variant.home).map(variant => variant.home))]);

const cliItems = computed(() => [...new Set(variants.value.flatMap(variant => (variant.cliPath ? [variant.cliPath] : [])))]);

const projectItems = computed(() => [...new Set((qoder.value?.projects ?? []).filter(project => project.exists).map(project => project.path))]);

const selectedProject = computed(() => (fields.value.qoderCwd ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase());

/** Sessions stay labelled by distribution so a global and a China session never look interchangeable. */
const visibleSessions = computed(() => (qoder.value?.sessions ?? []).filter(session => {
  if (!selectedProject.value || !session.projectPath) return true;
  const project = session.projectPath.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return project === selectedProject.value;
}));

function sessionLabel(session: QoderSessionView): string {
  const parts = [session.name];
  if (session.variant) parts.push(variantLabel(session.variant));
  if (session.updatedAt) parts.push(session.updatedAt);
  return parts.join(" · ");
}

/** The saved value is the session name; the visible label also carries its distribution and time. */
const visibleSessionItems = computed(() => visibleSessions.value.map(session => ({
  title: sessionLabel(session),
  value: session.name,
  session
})));

const selectedSessionLabel = computed(() => {
  const name = fields.value.qoderSessionName;
  if (!name) return "";
  return visibleSessionItems.value.find(item => item.value === name)?.title ?? name;
});

const resumeArgPresets = [
  '["--resume","{sessionId}"]',
  '["--session-id","{sessionId}"]',
  '["--continue","{sessionId}"]'
];

const warnings = computed(() => [
  "本端等级为实验：扫描与登录状态可读，但本机未安装 Qoder CLI，绑定、连续两次同会话投递和失败诊断尚未真实跑通。",
  ...((qoder.value?.warnings) ?? [])
]);

const experimentalNote = "尚未验证的片段：qodercli 真实会话续接参数、同一会话连续两次投递、超时与登录过期的失败诊断。";

const selectionError = ref("");

function touch(): void { props.context.touch(); }

function writeField(name: keyof QoderRouteFields, value: string): void {
  if (!gateway.value) return;
  (gateway.value as unknown as Record<string, unknown>)[name] = value;
  touch();
}

async function runScan(): Promise<void> { await props.context.refreshScan(); }

/** Changing the distribution invalidates a saved session id from the other one. */
function selectVariant(value: unknown): void {
  const next = String(value ?? "").trim() || "auto";
  writeField("qoderVariant", next);
  if (next === "auto") return;
  const bound = (qoder.value?.sessions ?? []).find(session => session.id === fields.value.qoderSessionId);
  if (bound?.variant && bound.variant !== next) {
    writeField("qoderSessionId", "");
    writeField("qoderSessionName", "");
    selectionError.value = `已清除上一次绑定的${variantLabel(bound.variant)}会话，请重新选择${variantLabel(next)}会话。`;
    return;
  }
  selectionError.value = "";
}

function selectSession(value: unknown): void {
  const label = String(value ?? "").trim();
  const session = visibleSessionItems.value.find(item => item.title === label)?.session
    ?? visibleSessions.value.find(candidate => candidate.name === label);
  if (!session) {
    // A typed name is a pending state only: no id is invented and nothing is created here.
    writeField("qoderSessionName", label);
    writeField("qoderSessionId", "");
    return;
  }
  writeField("qoderSessionName", session.name);
  writeField("qoderSessionId", session.id ?? "");
  if (session.variant && (!fields.value.qoderVariant || fields.value.qoderVariant === "auto")) writeField("qoderVariant", session.variant);
  if (session.projectPath) writeField("qoderCwd", session.projectPath);
  selectionError.value = "";
}
</script>
<template>
  <div v-if="gateway">
    <v-alert type="warning" variant="tonal" density="compact" class="mb-3">
      <div><strong>实验 / 未验证</strong></div>
      <div class="mt-1">{{ experimentalNote }}</div>
    </v-alert>

    <div class="section-note mb-2">运行环境</div>
    <div v-for="variant in variants" :key="variant.variant" class="status-row mb-1">
      <span>{{ variant.label }}</span>
      <b>
        <v-chip size="x-small" :color="variant.installed ? 'success' : 'error'" variant="tonal" class="mr-1">
          {{ variant.installed ? '已安装' : '未安装' }}
        </v-chip>
        <v-chip size="x-small" :color="variant.cliPath ? 'success' : 'warning'" variant="tonal" class="mr-1">
          CLI {{ variant.cliPath ? '可用' : '缺失' }}
        </v-chip>
        <v-chip size="x-small" :color="variant.loggedIn ? 'success' : 'warning'" variant="tonal" class="mr-1">
          {{ variant.loggedIn ? '已登录' : '未登录' }}
        </v-chip>
        <span class="section-note">{{ variant.accountName || variant.home }}</span>
      </b>
    </div>
    <v-alert v-if="!variants.length" type="info" variant="tonal" density="compact" class="mb-2">
      未发现 Qoder 用户数据目录（~/.qoder 或 ~/.qoder-cn）。安装后点扫描。
    </v-alert>

    <div class="catalog-param-grid">
      <v-select :model-value="fields.qoderVariant || 'auto'" :items="variantItems" item-title="title" item-value="value"
        label="数据目录变体" hint="自动 = 优先已登录且存在 CLI 的发行版；两个发行版的数据目录彼此独立"
        persistent-hint @update:model-value="selectVariant" />

      <v-combobox :model-value="fields.qoderHome || ''" :items="homeItems" label="Qoder 数据目录"
        placeholder="留空则使用 ~/.qoder 或 ~/.qoder-cn"
        hint="显式目录优先于环境变量与默认目录" persistent-hint
        @update:model-value="value => writeField('qoderHome', String(value ?? ''))">
        <template #append-inner>
          <v-progress-circular v-if="scanning" size="16" width="2" indeterminate />
          <v-icon v-else icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runScan" />
        </template>
      </v-combobox>

      <v-combobox :model-value="fields.qoderCliBin || ''" :items="cliItems" label="CLI 可执行路径"
        placeholder="留空则依次查 QODER_CLI_BIN、PATH、数据目录 bin"
        hint="命令行入口只收固定取件指令，消息正文留在私有提示词文件中" persistent-hint
        @update:model-value="value => writeField('qoderCliBin', String(value ?? ''))">
        <template #append-inner>
          <v-progress-circular v-if="scanning" size="16" width="2" indeterminate />
          <v-icon v-else-if="cliItems.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runScan" />
        </template>
      </v-combobox>

      <v-combobox :model-value="fields.qoderCwd || ''" :items="projectItems" label="工作目录"
        placeholder="留空则使用 RabiRoute 根目录" hint="本次投递的执行目录；选择会话时会回填其项目目录" persistent-hint
        @update:model-value="value => writeField('qoderCwd', String(value ?? ''))">
        <template #append-inner>
          <v-progress-circular v-if="scanning" size="16" width="2" indeterminate />
          <v-icon v-else-if="projectItems.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runScan" />
        </template>
      </v-combobox>

      <v-combobox :model-value="selectedSessionLabel" :items="visibleSessionItems" item-title="title" item-value="value"
        label="会话" placeholder="选择已有 Qoder 会话"
        hint="保存完整 opaque 会话 ID 与所在发行版；Qoder 无官方会话标题，显示名为项目名 + 会话短 ID"
        persistent-hint @update:model-value="selectSession">
        <template #append-inner>
          <v-progress-circular v-if="scanning" size="16" width="2" indeterminate />
          <v-icon v-else-if="visibleSessionItems.length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runScan" />
        </template>
      </v-combobox>

      <v-combobox :model-value="fields.qoderResumeArgs || ''" :items="resumeArgPresets" label="会话续接参数（需实测）"
        placeholder='["--resume","{sessionId}"]'
        :hint="resumeArgsConfigured ? '已配置；占位符 {sessionId} / {prompt} / {cwd} 会被替换' : '绑定会话时，续接参数必须包含 {sessionId}'"
        persistent-hint @update:model-value="value => writeField('qoderResumeArgs', String(value ?? ''))" />
    </div>

    <v-alert v-if="selectionError" type="info" variant="tonal" density="compact" class="mt-2">{{ selectionError }}</v-alert>
    <v-alert v-else-if="fields.qoderSessionName && !fields.qoderSessionId" type="info" variant="tonal" density="compact" class="mt-2">
      已输入新名称「{{ fields.qoderSessionName }}」，但还没有匹配到既有会话。RabiRoute 不会在扫描或失焦时创建会话。
    </v-alert>

    <div class="agent-action-bar mt-2">
      <div class="agent-action-status">
        <span v-if="!qoder" class="section-note">检测中…</span>
        <template v-else>
          <v-chip size="x-small" :color="delivery?.cliAvailable ? 'success' : 'error'" variant="tonal" class="mr-1">
            {{ delivery?.cliAvailable ? '可投递' : '不可投递' }}
          </v-chip>
          <v-chip v-if="delivery?.variant" size="x-small" color="info" variant="tonal">{{ variantLabel(delivery.variant) }}</v-chip>
        </template>
      </div>
      <div class="d-flex ga-2 flex-wrap">
        <v-btn size="small" variant="tonal" prepend-icon="mdi-refresh" :loading="scanning" @click="runScan">扫描</v-btn>
        <v-btn v-for="variant in variants.filter(item => !item.cliPath)" :key="`doc-${variant.variant}`" size="small"
          variant="tonal" color="primary" prepend-icon="mdi-download" :href="variant.documentationUrl" target="_blank" rel="noopener">
          {{ variant.label }} 下载 / 安装 CLI
        </v-btn>
      </div>
    </div>

    <v-alert v-if="delivery && !delivery.cliAvailable && delivery.reason" type="warning" variant="tonal" density="compact" class="mt-2">
      {{ delivery.reason }}
    </v-alert>
    <v-alert v-else-if="cliFound && !resumeArgsConfigured" type="warning" variant="tonal" density="compact" class="mt-2">
      已找到 Qoder CLI。投递前请在终端执行 <code>qodercli --help</code> 确认会话续接参数，并填入上面的「会话续接参数」。
    </v-alert>

    <div class="section-note mt-3 mb-1">诊断与环境清单</div>
    <div v-for="warning in warnings" :key="warning" class="status-row">
      <span>提示</span><b class="text-wrap">{{ warning }}</b>
    </div>
    <div v-for="variant in variants" :key="`detail-${variant.variant}`" class="status-row">
      <span>{{ variant.label }}</span>
      <b class="text-wrap">
        {{ variant.home }}
        <template v-if="variant.cliSource">（CLI 来源：{{ variant.cliSource }}）</template>
        <template v-if="variant.idePath"> · IDE：{{ variant.idePath }}</template>
        <template v-if="variant.ideRunning !== undefined"> · IDE {{ variant.ideRunning ? '在运行' : '未运行' }}</template>
        <template v-if="variant.sessionCount !== undefined"> · 会话 {{ variant.sessionCount }}</template>
        <template v-if="variant.snapshotAt"> · 状态快照 {{ variant.snapshotAt }}</template>
      </b>
    </div>
    <div class="status-row"><span>绑定会话 ID</span><b class="text-break">{{ fields.qoderSessionId || '-' }}</b></div>
    <div class="status-row"><span>最后成功</span><b>{{ qoderState.lastNotificationAt || '-' }}</b></div>
    <div class="status-row"><span>来源</span><b>{{ qoderState.monitorThreadSource || '-' }}</b></div>
    <div class="status-row"><span>状态文件</span><b>{{ qoderState.statePath || '-' }}</b></div>
    <v-alert v-if="qoderState.lastNotificationError" type="error" variant="tonal" density="compact" class="mt-2">
      <div>{{ qoderState.lastNotificationError }}</div>
      <div v-if="qoderState.lastNotificationRepair" class="mt-1">下一步：{{ qoderState.lastNotificationRepair }}</div>
    </v-alert>
  </div>
</template>

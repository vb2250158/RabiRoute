<script setup lang="ts">
import SettingsHelp from "../../../../../ribiwebgui/src/components/SettingsHelp.vue";
import { userFacingError } from "../../../../../ribiwebgui/src/userFacingError";
import { computed, ref, watch } from "vue";
import { useGatewayStore } from "../../../../../ribiwebgui/src/stores/gatewayStore";
import { resolvePrimaryAgentTarget } from "@shared/routeAgentTargets";
import { postRouteAgentThreadAction } from "../../../../../ribiwebgui/src/routeAgentThreadClient";
import { managerAccessToken } from "../../../../../ribiwebgui/src/managerApi";
import { chooseDsBot, readDsBotCatalog, type DsBotCatalog } from "../../../../../ribiwebgui/src/dsBotCatalog";
import type { AgentAdapterType, AgentScanResult } from "../../../../../ribiwebgui/src/types";
import { dshModelPickerItems, dshModelValue, parseDshModelValue, reasoningEffortPickerItems } from "../../../../../ribiwebgui/src/agentModelPicker";
import { initializeAgentSessionForRoute } from "@shared/codexSessionInitialization";
import type { AgentAdapterCardContext, AgentCardScanOptions } from '../../../../../ribiwebgui/src/agentAdapters/agentAdapterCardContext';

const props = defineProps<{ context: AgentAdapterCardContext }>();

const store = useGatewayStore();

const gateway = computed(() => store.selectedGateway?.id === props.context.routeId ? store.selectedGateway : undefined);

const agentScan = computed(() => props.context.scanState);

const dshScanLoading = computed(() => props.context.scanState.loading);

function touch(): void { props.context.touch(); }

async function runDshAgentScan(options: AgentCardScanOptions = {}): Promise<void> { await props.context.refreshScan(options); }

const codexBinding = ref({ loading: false, error: "", pending: false });

const managedAgentSessionAction = ref({ loading: false, message: "", error: "" });
const botCatalog = ref<DsBotCatalog>();
const botLoading = ref(false);
const botError = ref("");
const botRefresh = ref(0);
const destinationMode = ref<"session" | "ds_bot">("session");
const canSelectBot = computed(() => props.context.targetId === "local:dsh" && gateway.value?.primaryAgentTarget === "local:dsh");
const selectedBot = computed(() => gateway.value?.dshPrimaryBot);
const botOrigin = computed(() => selectedBot.value?.dshBaseUrl || gateway.value?.dshBaseUrl?.trim());
const botItems = computed(() => {
  const catalog = botCatalog.value;
  const items = (catalog?.bots ?? []).map(bot => ({ title: bot.botName, value: bot.botId, props: { disabled: false } }));
  const saved = selectedBot.value;
  if (saved && (catalog?.botScopeId !== saved.botScopeId || !items.some(bot => bot.value === saved.botId))) {
    items.unshift({ title: saved.botName, value: "$saved", props: { disabled: true } });
  }
  return items;
});
const botValue = computed(() => selectedBot.value && (botItems.value[0]?.value === "$saved" ? "$saved" : selectedBot.value.botId));

watch(() => [gateway.value?.id, canSelectBot.value, selectedBot.value?.botId] as const, () => {
  destinationMode.value = canSelectBot.value && selectedBot.value ? "ds_bot" : "session";
}, { immediate: true });

watch(() => [gateway.value?.id, canSelectBot.value, destinationMode.value, botOrigin.value, botRefresh.value] as const, async ([, eligible, mode, origin], _, onCleanup) => {
  botCatalog.value = undefined;
  botError.value = "";
  botLoading.value = false;
  if (!eligible || mode !== "ds_bot") return;
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  const { signal } = controller;
  botLoading.value = true;
  botError.value = "";
  try {
    const response = await postRouteAgentThreadAction({ action: "ds_bot_catalog", agentAdapter: "dsh", ...(origin ? { dshBaseUrl: origin } : {}) },
      undefined, { accessToken: managerAccessToken, signal });
    if (!signal.aborted) botCatalog.value = readDsBotCatalog(response.dsBot);
  } catch (error) {
    if (!signal.aborted) botError.value = userFacingError(error);
  } finally {
    if (!signal.aborted) botLoading.value = false;
  }
}, { immediate: true });

function selectDestinationMode(mode: "session" | "ds_bot"): void {
  if (!canSelectBot.value || !gateway.value) return;
  destinationMode.value = mode;
  if (mode === "session" && gateway.value.dshPrimaryBot) {
    gateway.value.dshPrimaryBot = undefined;
    touch();
  }
}

function selectBot(botId: string): void {
  if (!canSelectBot.value || !gateway.value || !botCatalog.value) return;
  const bot = chooseDsBot({ id: "local:dsh", provider: "dsh" }, botCatalog.value, botId);
  if (!bot) return;
  gateway.value.dshPrimaryBot = bot;
  touch();
}

const dshModelItems = computed(() => dshModelPickerItems(agentScan.value.agents.dsh?.models ?? []));

const configuredDshModelValue = computed(() => dshModelValue(
  gateway.value?.dshModelProvider,
  gateway.value?.dshModel
));

const dshReasoningEffortItems = computed(() => reasoningEffortPickerItems(
  agentScan.value.agents.dsh?.models ?? [],
  gateway.value?.dshModel,
  gateway.value?.dshModelProvider
));

function selectDshModel(value: unknown): void {
  if (!gateway.value) return;
  const parsed = parseDshModelValue(value, agentScan.value.agents.dsh?.models ?? []);
  gateway.value.dshModelProvider = parsed.provider;
  gateway.value.dshModel = parsed.model;
  const selected = agentScan.value.agents.dsh?.models?.find(model => (
    model.provider === parsed.provider && model.id === parsed.model
  ));
  const efforts = selected?.reasoningEfforts?.map(effort => effort.id) ?? [];
  if (!parsed.model || (selected && gateway.value.dshReasoningEffort && !efforts.includes(gateway.value.dshReasoningEffort))) {
    gateway.value.dshReasoningEffort = "";
  }
  touch();
}

function agentScanFor(type: AgentAdapterType): AgentScanResult | undefined { return agentScan.value.agents[type]; }

function fallbackCodexThreadName(): string {
  if (!gateway.value) return "RabiRoute";
  return gateway.value.routeName || gateway.value.name || store.configNameFor(gateway.value) || gateway.value.id || "RabiRoute";
}

function agentProjectItems(type: AgentAdapterType): string[] {
  const projects = agentScanFor(type)?.projects ?? [];
  if (projects.length) return projects.map(project => project.path);
  return agentScan.value.cwdOptions;
}

const dshSessionItems = computed(() => {
  const sessions = (agentScanFor("dsh")?.sessions ?? []).flatMap(session => session.id
    ? [{ title: session.name || session.id, value: session.id, projectPath: session.projectPath }]
    : []);
  const current = gateway.value;
  if (current?.dshSessionId && !sessions.some(session => session.value === current.dshSessionId)) {
    sessions.unshift({ title: current.dshSessionName || current.dshSessionId, value: current.dshSessionId, projectPath: current.dshCwd });
  }
  return sessions;
});

function selectDshSession(value: unknown): void {
  if (!gateway.value) return;
  const raw = String(value || "").trim();
  const selected = dshSessionItems.value.find((session) => session.value === raw);
  if (selected) {
    gateway.value.dshSessionId = selected.value;
    gateway.value.dshSessionName = selected.title;
    if (selected.projectPath) gateway.value.dshCwd = selected.projectPath;
  } else {
    gateway.value.dshSessionId = "";
    gateway.value.dshSessionName = raw;
  }
  codexBinding.value.error = "";
  codexBinding.value.pending = false;
  touch();
}

function managedAgentSessionContext(type: AgentAdapterType) {
  if (!gateway.value || type !== "dsh") return null;
  return { agentAdapter: "dsh" as const, sessionId: String(gateway.value.dshSessionId || "").trim(),
    sessionName: String(gateway.value.dshSessionName || fallbackCodexThreadName()).trim(), workspace: String(gateway.value.dshCwd || "").trim(),
    dshBaseUrl: String(gateway.value.dshBaseUrl || "").trim() || undefined };
}

function hasManagedAgentSessionBinding(type: "codex" | "dsh"): boolean {
  const session = managedAgentSessionContext(type);
  return Boolean(session?.sessionId && session.workspace);
}

async function openManagedAgentSession(agentAdapter: "codex" | "dsh"): Promise<void> {
  if (managedAgentSessionAction.value.loading) return;
  const session = managedAgentSessionContext(agentAdapter);
  if (!session?.sessionId || !session.workspace) return;
  managedAgentSessionAction.value = { loading: true, message: "", error: "" };
  try {
    await postAgentThreadAction({
      action: "open",
      agentAdapter: session.agentAdapter,
      threadId: session.sessionId,
      cwd: session.workspace,
      ...(session.dshBaseUrl ? { dshBaseUrl: session.dshBaseUrl } : {})
    });
    managedAgentSessionAction.value = {
      loading: false,
      message: agentAdapter === "dsh" ? "已在 DSH 中定位主角色会话。" : "已在 Codex Desktop 中定位主角色任务。",
      error: ""
    };
  } catch (error) {
    managedAgentSessionAction.value = {
      loading: false,
      message: "",
      error: userFacingError(error)
    };
  }
}

async function initializeManagedAgentSession(agentAdapter: "codex" | "dsh"): Promise<void> {
  if (!gateway.value || managedAgentSessionAction.value.loading) return;
  managedAgentSessionAction.value = { loading: true, message: "", error: "" };
  try {
    await initializeAgentSessionForRoute({
      agentAdapter,
      save: () => store.save(props.context.routeId),
      currentGatewayId: () => store.selectedGateway?.id || "",
      deliver: async ({ gatewayId, text }) => {
        const response = await fetch("/api/role-panel/messages", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ gatewayId, text, attachments: [] })
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok || body.code !== 0) {
          throw new Error(body.message || "角色初始化消息投递失败。");
        }
      }
    });
    managedAgentSessionAction.value = {
      loading: false,
      message: agentAdapter === "dsh"
        ? "已保存名称 + 会话 ID，并通过 DSH owner 投递角色初始化消息。"
        : "已保存名称 + 线程 ID，并通过 Desktop owner 投递角色初始化消息。",
      error: ""
    };
    await store.load();
  } catch (error) {
    managedAgentSessionAction.value = {
      loading: false,
      message: "",
      error: userFacingError(error)
    };
  }
}

async function postAgentThreadAction(payload: Record<string, unknown>, target?: ReturnType<typeof resolvePrimaryAgentTarget>): Promise<Record<string, any>> {
  return postRouteAgentThreadAction(payload, target, { accessToken: managerAccessToken });
}
</script>
<template>
  <div v-if="gateway" class="mb-4">
    <section>
      <h3 class="text-subtitle-2 d-flex align-center ga-1 mb-2">
        {{ canSelectBot ? "主控接收对象" : "主控会话" }}
        <SettingsHelp text="发给主控 Agent 的消息使用这里选定的接收对象。" />
      </h3>
      <v-autocomplete
        v-if="canSelectBot"
        :model-value="destinationMode"
        :items="[{ title: 'DSH 会话', value: 'session' }, { title: 'DSBot', value: 'ds_bot' }]"
        label="接收对象"
        density="compact"
        variant="outlined"
        hide-details
        class="mb-2"
        @update:model-value="selectDestinationMode"
      />
      <template v-if="canSelectBot && destinationMode === 'ds_bot'">
        <v-autocomplete
          :model-value="botValue"
          :items="botItems"
          :filter-keys="['title', 'value']"
          :loading="botLoading"
          label="指定 DSBot"
          density="compact"
          variant="outlined"
          hide-details
          placeholder="搜索名称或 ID"
          @update:model-value="selectBot"
        >
          <template #item="{ props, item }">
            <v-list-item v-bind="props" :subtitle="item.raw.value === '$saved' ? '已保存的目标，待核对' : item.raw.value" />
          </template>
        </v-autocomplete>
        <v-alert v-if="botError" type="error" variant="tonal" density="compact" class="mt-2">
          {{ botError }}
          <v-btn variant="text" size="small" @click="botRefresh++">重试</v-btn>
        </v-alert>
      </template>
      <template v-else>
      <div class="d-flex flex-column ga-2">
        <v-combobox
          :model-value="gateway.dshSessionId || gateway.dshSessionName"
          :items="dshSessionItems"
          item-title="title"
          item-value="value"
          :return-object="false"
          :filter-keys="['title', 'value']"
          label="指定会话"
          density="compact"
          variant="outlined"
          hide-details
          placeholder="搜索名称或 ID，或输入新会话名"
          @update:model-value="selectDshSession"
        >
          <template #item="{ props, item }">
            <v-list-item v-bind="props">
              <template #subtitle>
                <div class="text-truncate">{{ item.raw.value }}</div>
                <div v-if="item.raw.projectPath" class="text-truncate">{{ item.raw.projectPath }}</div>
              </template>
            </v-list-item>
          </template>
          <template #append-inner>
            <SettingsHelp text="选择已有会话会保存完整 ID、名称和工作目录。输入新名称后，保存时查找或创建会话。" />
            <v-progress-circular v-if="dshScanLoading" size="16" width="2" indeterminate />
            <v-icon v-else icon="mdi-refresh" size="18" class="scan-btn" title="刷新会话" @click.stop="runDshAgentScan" />
          </template>
        </v-combobox>
        <v-combobox
          v-model="gateway.dshCwd"
          :readonly="Boolean(gateway.dshSessionId && gateway.dshCwd)"
          :items="agentProjectItems('dsh')"
          label="工作目录"
          density="compact"
          variant="outlined"
          hide-details
          placeholder="填写新会话的工作目录"
          @update:model-value="touch"
        >
          <template #append-inner>
            <SettingsHelp text="用于区分同名会话和创建新会话。选择已有会话时自动填写对应目录。" />
            <v-progress-circular v-if="dshScanLoading" size="16" width="2" indeterminate />
            <v-icon v-else-if="agentProjectItems('dsh').length === 0" icon="mdi-magnify" size="18" class="scan-btn" title="扫描" @click.stop="runDshAgentScan" />
          </template>
        </v-combobox>
      </div>
      <details class="mt-3">
        <summary class="text-caption">
          {{ configuredDshModelValue || gateway.dshAgentPreset ? "高级设置 · 已覆盖会话设置" : "高级设置 · 沿用会话设置" }}
        </summary>
        <div class="catalog-param-grid mt-2">
          <v-combobox
            :model-value="configuredDshModelValue"
            :items="dshModelItems"
            item-title="title"
            item-value="value"
            :return-object="false"
            label="模型"
            density="compact"
            variant="outlined"
            hide-details
            placeholder="沿用会话模型"
            clearable
            data-no-i18n
            @update:model-value="selectDshModel"
          >
            <template #item="{ props, item }">
              <v-list-item v-bind="props" :subtitle="item.raw.subtitle" />
            </template>
            <template #append-inner>
              <SettingsHelp text="留空沿用会话模型。填写 provider/model 或选择模型后，下次投递会应用此设置。" />
              <v-progress-circular v-if="dshScanLoading" size="16" width="2" indeterminate />
              <v-icon v-else icon="mdi-refresh" size="18" class="scan-btn" title="重新读取模型" @click.stop="runDshAgentScan" />
            </template>
          </v-combobox>
          <v-combobox
            v-model="gateway.dshReasoningEffort"
            :items="dshReasoningEffortItems"
            label="推理强度"
            :disabled="!configuredDshModelValue"
            placeholder="沿用模型设置"
            density="compact"
            variant="outlined"
            hide-details
            clearable
            data-no-i18n
            @update:model-value="touch"
          >
            <template #append-inner><SettingsHelp text="选定覆盖模型后可单独设置推理强度。留空使用模型的默认设置。" /></template>
          </v-combobox>
          <v-combobox
            v-model="gateway.dshAgentPreset"
            :items="agentScanFor('dsh')?.agentPresets?.filter(preset => !preset.broken).map(preset => ({ title: preset.name || preset.id, value: preset.id })) ?? []"
            item-title="title"
            item-value="value"
            :return-object="false"
            label="会话模式"
            placeholder="沿用会话模式"
            density="compact"
            variant="outlined"
            hide-details
            clearable
            @update:model-value="touch"
          >
            <template #append-inner><SettingsHelp text="留空沿用当前模式。已有对话的会话需要新建会话才能切换模式。" /></template>
          </v-combobox>
        </div>
      </details>
      <div class="d-flex align-center ga-2 flex-wrap mt-3">
        <v-btn
          v-if="hasManagedAgentSessionBinding('dsh')"
          color="primary"
          variant="tonal"
          prepend-icon="mdi-crosshairs-gps"
          :loading="managedAgentSessionAction.loading"
          :disabled="managedAgentSessionAction.loading"
          @click="openManagedAgentSession('dsh')"
        >
          定位会话
        </v-btn>
        <v-btn
          v-else
          color="primary"
          variant="tonal"
          prepend-icon="mdi-account-sync-outline"
          :loading="managedAgentSessionAction.loading"
          :disabled="managedAgentSessionAction.loading"
          @click="initializeManagedAgentSession('dsh')"
        >
          自动初始化会话
        </v-btn>
      </div>
      <v-alert v-if="managedAgentSessionAction.error" type="error" variant="tonal" density="compact" class="mt-2">
        {{ managedAgentSessionAction.error }}
      </v-alert>
      <v-alert v-else-if="managedAgentSessionAction.message" type="success" variant="tonal" density="compact" class="mt-2">
        {{ managedAgentSessionAction.message }}
      </v-alert>
      </template>
    </section>
  </div>
</template>

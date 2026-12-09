<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import AgentAvatar from "../../../../../ribiwebgui/src/components/AgentAvatar.vue";
import WorkbenchTargetMenu from "./WorkbenchTargetMenu.vue";
import {
  workbenchAgentCatalog, workbenchAgentGroups, workbenchAgentLoading,
  loadWorkbenchAgentCatalog, loadWorkbenchAgentSessions, selectedEntryKey, workbenchCliProviders,
  type WorkbenchAgentEntry, type WorkbenchAgentSelection, type WorkbenchAgentSession,
} from "./workbenchAgentCatalog";

type AgentTarget = Exclude<WorkbenchAgentSelection, { kind: "model-service" }>;
const props = defineProps<{ modelValue?: WorkbenchAgentSelection; config?: Record<string, any>; textOnlyCli?: boolean }>();
const emit = defineEmits<{ "update:modelValue": [value: AgentTarget | undefined]; settings: [] }>();

const open = ref(false);
const search = ref("");
const browsing = ref("");
const controller = new AbortController();
const sessionLists = ref(new Map<string, { rows?: WorkbenchAgentSession[]; error?: string }>());

const entries = computed(() => workbenchAgentCatalog.value.entries.filter(entry =>
  entry.kind === "session" || (entry.kind === "cli" && (props.textOnlyCli ||
    !workbenchCliProviders.value.some(provider => provider.id === entry.provider && provider.workbenchTextModel === 1))),
));
const entryKey = computed(() => selectedEntryKey(entries.value, props.modelValue));
const selected = computed(() => entries.value.find(entry => entry.key === entryKey.value));
const bound = computed(() => Boolean(props.config?.agentBindingKey));
const triggerLabel = computed(() => {
  const selection = props.modelValue;
  if (selection?.kind === "cli") {
    const model = cliModels(selected.value).find(row => row.id === selection.model);
    const label = selected.value?.label || selection.provider;
    return selection.model ? `${label} · ${model?.label || selection.model}` : label;
  }
  if (selection?.kind === "session") {
    const session = sessionLists.value.get(entryKey.value)?.rows?.find(row => row.id === selection.threadId);
    return [selected.value?.label || selection.agentName || selection.provider, session?.name].filter(Boolean).join(" · ");
  }
  return bound.value ? "沿用已绑定会话" : "选择 Agent";
});

function cliModels(entry?: WorkbenchAgentEntry) {
  const provider = workbenchCliProviders.value.find(row => row.id === entry?.provider);
  const models = (provider?.models ?? []).filter(model => props.textOnlyCli || model.workspaceAvailable !== false);
  if (provider?.workbenchTextModel === 1) return models;
  return [{ id: "", label: "默认模型" }, ...models];
}

function sessionChoices(entry: WorkbenchAgentEntry) {
  const rows = sessionLists.value.get(entry.key)?.rows ?? [];
  const current = entry.key === entryKey.value && props.modelValue?.kind === "session" ? props.modelValue : undefined;
  const defaultId = entry.sessionId || current?.threadId;
  if (!defaultId || rows.some(row => row.id === defaultId)) return rows;
  const workspace = entry.sessionId ? entry.workspace : current?.cwd;
  return [{ id: defaultId, name: entry.sessionId ? "默认会话" : "当前会话", workspace }, ...rows];
}

const term = computed(() => search.value.trim().toLowerCase());
function matches(...values: (string | undefined)[]) {
  return values.some(value => value?.toLowerCase().includes(term.value));
}
function sourceMatches(entry: WorkbenchAgentEntry) {
  return matches(entry.label, entry.detail, entry.workspace, entry.provider);
}
function choiceMatches(entry: WorkbenchAgentEntry) {
  if (entry.kind === "cli") return cliModels(entry).some(model => matches(model.label, model.id));
  return sessionChoices(entry).some(row => matches(row.name, row.id, row.workspace));
}

const matchingEntries = computed(() => term.value
  ? entries.value.filter(entry => sourceMatches(entry) || choiceMatches(entry))
  : entries.value);
const visibleEntries = computed(() => {
  if (matchingEntries.value.length) return matchingEntries.value;
  return entries.value.filter(entry => entry.kind === "session");
});
const groups = computed(() => workbenchAgentGroups(visibleEntries.value));
const active = computed(() => visibleEntries.value.find(entry => entry.key === browsing.value)
  ?? matchingEntries.value.find(entry => entry.key === entryKey.value && !entry.disabled)
  ?? matchingEntries.value.find(entry => !entry.disabled)
  ?? entries.value.find(entry => entry.kind === "session" && !entry.disabled));
const activeSessions = computed(() => active.value?.kind === "session" ? sessionLists.value.get(active.value.key) : undefined);
const rightLabel = computed(() => active.value?.kind === "session" ? "会话" : "模型");
const models = computed(() => {
  const entry = active.value;
  if (entry?.kind !== "cli") return [];
  return cliModels(entry).filter(model => sourceMatches(entry) || matches(model.label, model.id));
});
const sessions = computed(() => {
  const entry = active.value;
  if (entry?.kind !== "session") return [];
  return sessionChoices(entry).filter(row => sourceMatches(entry) || matches(row.name, row.id, row.workspace));
});

onMounted(() => { void loadWorkbenchAgentCatalog(); });
onBeforeUnmount(() => controller.abort());
watch([open, active], ([visible, entry]) => {
  if (visible && entry?.kind === "session" && !sessionLists.value.has(entry.key)) void readSessions(entry);
});

async function readSessions(entry: WorkbenchAgentEntry) {
  sessionLists.value.set(entry.key, {});
  try {
    const rows = await loadWorkbenchAgentSessions(entry, controller.signal);
    sessionLists.value.set(entry.key, { rows });
  } catch (cause) {
    if (!controller.signal.aborted) {
      sessionLists.value.set(entry.key, { error: cause instanceof Error ? cause.message : String(cause) });
    }
  }
}
function toggle(visible: boolean) {
  open.value = visible;
  if (!visible) return;
  search.value = "";
  browsing.value = "";
}
function searchTargets(value: string) {
  search.value = value;
  // Keep browsing an Agent when searching its sessions, even before its list arrives.
  if (matchingEntries.value.length && !matchingEntries.value.some(entry => entry.key === browsing.value)) browsing.value = "";
}
function commit(selection?: AgentTarget) {
  emit("update:modelValue", selection);
  open.value = false;
}
function chooseSession(entry: WorkbenchAgentEntry, row: WorkbenchAgentSession) {
  commit({
    kind: "session", provider: entry.provider, threadId: row.id,
    ...(entry.binding ? { instanceBinding: entry.binding } : {}),
    ...(row.workspace ? { cwd: row.workspace } : {}),
    ...(entry.deviceName ? { deviceName: entry.deviceName } : {}),
    ...(entry.agentName ? { agentName: entry.agentName } : {}),
  });
}
</script>

<template>
  <WorkbenchTargetMenu :open="open" :search="search" :label="`Agent 执行目标，${triggerLabel}`" :title="triggerLabel"
    search-label="搜索 Agent、模型或会话" @update:open="toggle" @update:search="searchTargets">
    <template #selection><span>{{ triggerLabel }}</span></template>
    <template #sources>
      <template v-for="group in groups" :key="group.group">
        <v-list-subheader>{{ group.label }}</v-list-subheader>
        <v-list-item v-for="entry in group.entries" :key="entry.key" :title="entry.label" :subtitle="entry.detail" class="agent-source"
          :disabled="entry.disabled" :active="entry.key === active?.key" :aria-pressed="entry.key === active?.key"
          :aria-description="entry.detail" color="primary" append-icon="mdi-chevron-right" link @click="browsing = entry.key">
          <template #prepend><AgentAvatar :provider="entry.provider" :size="22" class="entry-icon" /></template>
        </v-list-item>
      </template>
      <v-list-item v-if="workbenchAgentCatalog.cliError" title="重试检测本机 CLI" :subtitle="workbenchAgentCatalog.cliError"
        link @click="loadWorkbenchAgentCatalog(false, true)" />
      <template v-if="workbenchAgentCatalog.directoryError && !visibleEntries.some(entry => entry.kind === 'session')">
        <v-list-subheader>已接入 Agent</v-list-subheader>
        <v-list-item title="重试读取会话目录" link @click="loadWorkbenchAgentCatalog(false, true)" />
      </template>
      <v-list-subheader v-if="!groups.length" role="status">
        {{ workbenchAgentLoading ? "正在读取 Agent…" : term ? "没有匹配的 Agent" : "暂无可选 Agent" }}
      </v-list-subheader>
    </template>
    <template #choices>
      <v-list-subheader>{{ rightLabel }}</v-list-subheader>
      <template v-if="active?.kind === 'cli'">
        <v-list-item v-for="model in models" :key="model.id" :title="model.label" prepend-icon="mdi-brain"
          :active="active.key === entryKey && model.id === (modelValue?.kind === 'cli' ? modelValue.model ?? '' : '')"
          color="primary" link @click="commit({ kind: 'cli', provider: active.provider, ...(model.id ? { model: model.id } : {}) })" />
        <v-list-subheader v-if="!models.length" role="status">{{ term ? "没有匹配的模型" : "暂无可用模型" }}</v-list-subheader>
      </template>
      <template v-else-if="active?.kind === 'session'">
        <v-list-item v-for="row in sessions" :key="row.id" :title="row.name" :subtitle="row.workspace"
          prepend-icon="mdi-message-text-outline" color="primary" link
          :active="active.key === entryKey && modelValue?.kind === 'session' && modelValue.threadId === row.id"
          @click="chooseSession(active, row)" />
        <v-list-subheader v-if="activeSessions?.error" role="status">无法读取会话</v-list-subheader>
        <v-list-item v-if="activeSessions?.error" title="重试" :subtitle="activeSessions.error" link @click="readSessions(active)" />
        <v-list-subheader v-else-if="!activeSessions?.rows" role="status">正在读取会话…</v-list-subheader>
        <v-list-subheader v-else-if="!sessions.length" role="status">{{ term ? "没有匹配的会话" : "暂无可选会话" }}</v-list-subheader>
        <v-list-item v-if="workbenchAgentCatalog.directoryError" title="重试读取会话目录" :subtitle="workbenchAgentCatalog.directoryError"
          link @click="loadWorkbenchAgentCatalog(false, true)" />
      </template>
    </template>
    <template #footer>
      <div v-if="modelValue || !groups.length || selected?.disabled" class="picker-footer">
        <v-btn v-if="modelValue" size="small" variant="text" @click="commit()">{{ bound ? "沿用已绑定会话" : "清除选择" }}</v-btn>
        <v-btn v-if="!groups.length || selected?.disabled" size="small" variant="text"
          @click="open = false; emit('settings')">打开 CLI 设置</v-btn>
      </div>
    </template>
  </WorkbenchTargetMenu>
</template>

<style scoped>
.agent-source { padding-inline: 8px; }
.agent-source :deep(.v-list-item__append .v-list-item__spacer) { width: 4px; }
.entry-icon { margin-inline-end: 8px; }
.picker-footer { padding-top: 4px; border-top: 1px solid var(--rr-border); }
</style>

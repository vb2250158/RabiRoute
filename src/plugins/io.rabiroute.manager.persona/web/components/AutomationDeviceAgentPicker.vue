<script setup lang="ts">
import { computed, ref, resolveComponent } from "vue";
import { useI18n } from "../../../../../ribiwebgui/src/i18n/index";

const props = defineProps<{
  devices: readonly { value: string; title: string; subtitle?: string }[];
  agents: readonly { id: string; title: string; device: string; subtitle?: string }[];
  modelValue?: string;
  loading?: boolean;
  deviceLabel?: string;
  dialogTitle?: string;
}>();
const emit = defineEmits<{ "update:modelValue": [id: string]; open: [] }>();
const { t } = useI18n();
const open = ref(false);
const query = ref("");
const device = ref("");
const searchField = ref<{ focus: () => void }>();
const dialog = resolveComponent("VDialog");
const menu = resolveComponent("VMenu");
let pendingAgent: string | undefined;
const selected = computed(() => props.agents.find(agent => agent.id === props.modelValue));
const label = computed(() => {
  if (!selected.value) return t("选择设备和 Agent 端");
  const host = props.devices.find(item => item.value === selected.value?.device);
  return [host?.title, selected.value.title].filter(Boolean).join(" · ");
});
const search = computed(() => query.value.trim().toLocaleLowerCase());
const matches = (value: string) => value.toLocaleLowerCase().includes(search.value);
const matchesTitle = (item: { title: string; subtitle?: string }) => matches(item.title) || matches(item.subtitle ?? "");
const matchesAgent = (agent: typeof props.agents[number]) => matchesTitle(agent) || matches(agent.id);
const visibleDevices = computed(() => props.devices.filter(item => matchesTitle(item)
  || props.agents.some(agent => agent.device === item.value && matchesAgent(agent))));
const activeDevice = computed(() => visibleDevices.value.find(item => item.value === device.value) ?? visibleDevices.value[0]);
const visibleAgents = computed(() => props.agents.filter(agent => agent.device === activeDevice.value?.value
  && (matchesTitle(activeDevice.value) || matchesAgent(agent))));
function toggle(value: boolean) {
  open.value = value;
  if (value) {
    pendingAgent = undefined;
    query.value = "";
    device.value = selected.value?.device ?? props.devices[0]?.value ?? "";
    emit("open");
  }
}
function choose(id: string) {
  if (props.dialogTitle) pendingAgent = id;
  else emit("update:modelValue", id);
  toggle(false);
}

function applyPendingAgent() {
  const id = pendingAgent;
  pendingAgent = undefined;
  if (id !== undefined) emit("update:modelValue", id);
}
</script>

<template>
  <component :is="dialogTitle ? dialog : menu" :model-value="open"
    v-bind="dialogTitle
      ? { maxWidth: 960, 'aria-label': dialogTitle }
      : { closeOnContentClick: false, location: $slots.activator ? 'bottom end' : 'bottom start', offset: 4 }"
    @update:model-value="toggle" @after-enter="searchField?.focus()" @after-leave="applyPendingAgent">
    <template #activator="{ props: menuProps }">
      <slot name="activator" :props="menuProps">
        <v-btn v-bind="menuProps" class="agent-picker-trigger text-none" block variant="outlined" append-icon="mdi-menu-down">
          <span class="text-truncate" data-no-i18n>{{ label }}</span>
        </v-btn>
      </slot>
    </template>
    <v-card class="agent-picker-panel" :class="{ 'agent-picker-dialog': dialogTitle }" @keydown.esc.stop.prevent="toggle(false)">
      <v-card-title v-if="dialogTitle" class="d-flex align-center justify-space-between">
        <span>{{ dialogTitle }}</span>
        <v-btn icon="mdi-close" variant="text" density="comfortable" :aria-label="t('关闭')" @click="toggle(false)" />
      </v-card-title>
      <v-text-field ref="searchField" v-model="query" autofocus prepend-inner-icon="mdi-magnify" :label="t('搜索设备或 Agent 端')"
        density="compact" variant="outlined" hide-details class="ma-3" />
      <div class="agent-picker-columns">
        <v-list :aria-label="deviceLabel ?? t('接收设备')" density="compact">
          <v-list-subheader>{{ deviceLabel ?? t('接收设备') }}</v-list-subheader>
          <v-list-item v-for="item in visibleDevices" :key="item.value" :title="item.title" :subtitle="item.subtitle"
            :active="activeDevice?.value === item.value" append-icon="mdi-chevron-right" @click="device = item.value" />
        </v-list>
        <v-list :key="activeDevice?.value" :aria-label="t('Agent 端')" density="compact">
          <v-list-subheader>{{ t('Agent 端') }}</v-list-subheader>
          <div class="agent-picker-options">
            <v-list-item v-for="agent in visibleAgents" :key="agent.id" :title="agent.title" :subtitle="agent.subtitle"
              :active="agent.id === modelValue" @click="choose(agent.id)">
              <template v-if="$slots['agent-prepend']" #prepend><slot name="agent-prepend" :agent="agent" /></template>
            </v-list-item>
          </div>
          <v-progress-linear v-if="loading && !visibleAgents.length" indeterminate />
          <v-list-item v-else-if="!visibleAgents.length" :title="t('没有匹配的 Agent 端')" />
        </v-list>
      </div>
      <div v-if="$slots.footer" class="agent-picker-footer"><slot name="footer" /></div>
    </v-card>
  </component>
</template>

<style scoped>
.agent-picker-trigger { justify-content: space-between; border-color: rgba(var(--v-theme-on-surface), .38); }
.agent-picker-trigger :deep(.v-btn__content) { min-width: 0; justify-content: start; }
.agent-picker-panel { width: min(520px, calc(100vw - 32px)); }
.agent-picker-columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.agent-picker-columns > * { max-height: min(320px, 32vh); overflow-y: auto; }
.agent-picker-columns > :last-child { border-inline-start: 1px solid rgba(var(--v-border-color), var(--v-border-opacity)); }
.agent-picker-options { display: contents; }
.agent-picker-dialog {
  width: 100%;
  height: min(680px, calc(100dvh - 48px));
  display: flex;
  flex-direction: column;
}
.agent-picker-dialog .v-text-field { flex: 0 0 auto; }
.agent-picker-dialog .agent-picker-columns {
  flex: 1 1 auto;
  min-height: 0;
  grid-template-columns: minmax(160px, 24%) minmax(0, 1fr);
}
.agent-picker-dialog .agent-picker-columns > * { max-height: none; min-height: 0; }
.agent-picker-dialog .agent-picker-options {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 8px;
  padding-inline: 8px;
}
.agent-picker-dialog .agent-picker-options :deep(.v-list-item) { min-height: 48px; }
.agent-picker-dialog .agent-picker-footer { max-height: 28%; overflow: auto; }
@media (max-width: 760px) {
  .agent-picker-dialog .agent-picker-options { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 540px) {
  .agent-picker-columns { grid-template-columns: minmax(0, 1fr); }
  .agent-picker-columns > * { max-height: min(184px, 24vh); }
  .agent-picker-columns > :last-child { border-inline-start: 0; border-block-start: 1px solid rgba(var(--v-border-color), var(--v-border-opacity)); }
  .agent-picker-dialog .agent-picker-columns {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, max-content) minmax(0, 1fr);
  }
  .agent-picker-dialog .agent-picker-columns > :first-child { max-height: min(144px, 24dvh); }
}
</style>

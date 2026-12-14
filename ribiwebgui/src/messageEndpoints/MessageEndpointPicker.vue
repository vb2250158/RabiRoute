<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "../i18n/index";
import MessageEndpointIcon from "./MessageEndpointIcon.vue";
import type { MessageEndpointCatalogEntry } from "./messageEndpointCatalog";

const props = withDefaults(defineProps<{
  modelValue?: boolean;
  endpoints: readonly MessageEndpointCatalogEntry[];
  title?: string;
  selected?: string;
  loading?: boolean;
}>(), { modelValue: false, title: "", selected: "", loading: false });

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  choose: [type: string];
}>();

type PickerChoice = { type: string; title: string; note: string; icon: string };
type PickerGroup = { key: string; title: string; note: string; order: number; choices: PickerChoice[] };

const { t } = useI18n();
const query = ref("");
const groupKey = ref("");
const searchField = ref<{ focus: () => void }>();

const groups = computed<PickerGroup[]>(() => {
  const byKey = new Map<string, PickerGroup>();
  for (const item of props.endpoints) {
    let group = byKey.get(item.group.id);
    if (!group) {
      group = { key: item.group.id, title: item.group.title, note: item.group.note, order: item.group.order, choices: [] };
      byKey.set(group.key, group);
    }
    group.choices.push({ type: item.type, title: item.title, note: item.note, icon: item.icon });
  }
  const sorted = [...byKey.values()].sort((left, right) => left.order - right.order || left.title.localeCompare(right.title));
  for (const group of sorted) group.choices.sort((left, right) => left.title.localeCompare(right.title));
  return sorted;
});

const keyword = computed(() => query.value.trim().toLocaleLowerCase().replace(/b\s+站/g, "b站"));
function matches(...fields: Array<string | undefined>) {
  const text = fields.filter(Boolean).join(" ").toLocaleLowerCase().replace(/b\s+站/g, "b站");
  return keyword.value.split(/\s+/).every(word => text.includes(word));
}

const visibleGroups = computed<PickerGroup[]>(() => {
  if (!keyword.value) return groups.value;
  return groups.value.flatMap(group => {
    if (matches(group.title, group.note)) return [group];
    const choices = group.choices.filter(item => matches(item.title, item.note, item.type));
    return choices.length ? [{ ...group, choices }] : [];
  });
});

const activeGroup = computed(() => visibleGroups.value.find(group => group.key === groupKey.value) ?? visibleGroups.value[0]);
const activeKey = computed(() => activeGroup.value?.key ?? "");

watch(() => props.modelValue, open => {
  if (!open) return;
  query.value = "";
  groupKey.value = groups.value.find(group => group.choices.some(item => item.type === props.selected))?.key
    ?? groups.value[0]?.key ?? "";
});

function choose(item: PickerChoice) {
  emit("choose", item.type);
}
</script>

<template>
  <v-dialog :model-value="modelValue" max-width="960" :aria-label="title || t('添加消息端')"
    @update:model-value="value => emit('update:modelValue', value)" @after-enter="searchField?.focus()">
    <v-card class="endpoint-picker-dialog" @keydown.esc.stop.prevent="emit('update:modelValue', false)">
      <v-card-title class="d-flex align-center justify-space-between">
        <span>{{ title || t('添加消息端') }}</span>
        <v-btn icon="mdi-close" variant="text" density="comfortable" :aria-label="t('关闭')" @click="emit('update:modelValue', false)" />
      </v-card-title>
      <v-text-field ref="searchField" v-model="query" autofocus prepend-inner-icon="mdi-magnify"
        :label="t('搜索消息端')" density="compact" variant="outlined" hide-details class="ma-3" />
      <div class="endpoint-picker-columns">
        <v-list v-if="visibleGroups.length" :aria-label="t('用途')" density="compact">
          <v-list-subheader>{{ t('用途') }}</v-list-subheader>
          <v-list-item v-for="group in visibleGroups" :key="group.key" :title="t(group.title)" :subtitle="t(group.note)"
            :active="activeKey === group.key" append-icon="mdi-chevron-right" @click="groupKey = group.key" />
        </v-list>
        <v-list v-if="activeGroup" :key="activeGroup.key" :aria-label="t('消息端')" density="compact">
          <v-list-subheader>{{ t(activeGroup.title) }}</v-list-subheader>
          <div class="endpoint-picker-options">
            <v-list-item v-for="item in activeGroup.choices" :key="item.type" :title="t(item.title)" :subtitle="t(item.note)"
              :active="item.type === selected" @click="choose(item)">
              <template #prepend>
                <MessageEndpointIcon :endpoint="item.type" :fallback="item.icon" :size="28" class="me-3" />
              </template>
            </v-list-item>
          </div>
        </v-list>
        <div v-else class="endpoint-picker-empty">
          <p role="status" class="text-body-2 text-medium-emphasis ma-4">{{ loading ? t('正在读取消息端…') : t('没有匹配的消息端') }}</p>
        </div>
      </div>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.endpoint-picker-dialog {
  width: 100%;
  height: min(680px, calc(100dvh - 48px));
  display: flex;
  flex-direction: column;
}
.endpoint-picker-dialog .v-text-field { flex: 0 0 auto; }
.endpoint-picker-columns {
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(160px, 24%) minmax(0, 1fr);
}
.endpoint-picker-columns > * { min-height: 0; overflow-y: auto; }
.endpoint-picker-columns > :last-child { border-inline-start: 1px solid rgba(var(--v-border-color), var(--v-border-opacity)); }
.endpoint-picker-options {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 8px;
  padding-inline: 8px;
}
.endpoint-picker-options :deep(.v-list-item) { min-height: 48px; }
.endpoint-picker-empty { display: flex; align-items: center; justify-content: center; }
@media (max-width: 760px) {
  .endpoint-picker-options { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 540px) {
  .endpoint-picker-columns { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, max-content) minmax(0, 1fr); }
  .endpoint-picker-columns > :first-child { max-height: min(144px, 24dvh); }
  .endpoint-picker-columns > :last-child { border-inline-start: 0; border-block-start: 1px solid rgba(var(--v-border-color), var(--v-border-opacity)); }
}
</style>

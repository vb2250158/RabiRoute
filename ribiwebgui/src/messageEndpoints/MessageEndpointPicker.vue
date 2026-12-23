<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "../i18n/index";
import PickerSections, { pickerDialogSize } from "../components/PickerSections.vue";
import MessageEndpointIcon from "./MessageEndpointIcon.vue";
import type { MessageEndpointCatalogMetadata } from "../pluginRenderers";

const props = withDefaults(defineProps<{
  modelValue?: boolean;
  endpoints: readonly (PickerChoice & Pick<MessageEndpointCatalogMetadata, "group">)[];
  initialGroup?: string;
  title?: string;
  selected?: string;
  loading?: boolean;
}>(), { modelValue: false, title: "", selected: "", loading: false });

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  choose: [type: string];
}>();

type PickerChoice = { type: string; title: string; note: string; icon: string; brand?: string; keywords?: readonly string[] };
type PickerGroup = { key: string; title: string; note: string; order: number; choices: PickerChoice[] };

const { t } = useI18n();
const query = ref("");

const searchField = ref<{ focus: () => void }>();

const groups = computed<PickerGroup[]>(() => {
  const byKey = new Map<string, PickerGroup>();
  for (const item of props.endpoints) {
    let group = byKey.get(item.group.id);
    if (!group) {
      group = { key: item.group.id, title: item.group.title, note: item.group.note, order: item.group.order, choices: [] };
      byKey.set(group.key, group);
    }
    group.choices.push(item);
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
    if (matches(group.title, group.note, t(group.title), t(group.note))) return [group];
    const choices = group.choices.filter(item => matches(item.title, item.note, item.type, t(item.title), t(item.note), ...(item.keywords ?? [])));
    return choices.length ? [{ ...group, choices }] : [];
  });
});

const selectedGroup = computed(() => props.initialGroup || groups.value.find(group => group.choices.some(item => item.type === props.selected))?.key);
const sections = computed(() => visibleGroups.value.map(group => ({ ...group, title: t(group.title) })));
watch(() => props.modelValue, open => { if (open) query.value = ""; });

function choose(item: PickerChoice) {
  emit("choose", item.type);
}
</script>

<template>
  <v-dialog :model-value="modelValue" v-bind="pickerDialogSize" :aria-label="title || t('添加消息端')"
    @update:model-value="value => emit('update:modelValue', value)" @after-enter="searchField?.focus()">
    <v-card class="endpoint-picker-dialog" @keydown.esc.stop.prevent="emit('update:modelValue', false)">
      <v-card-title class="d-flex align-center justify-space-between">
        <span>{{ title || t('添加消息端') }}</span>
        <v-btn icon="mdi-close" variant="text" density="comfortable" :aria-label="t('关闭')" @click="emit('update:modelValue', false)" />
      </v-card-title>
      <v-text-field ref="searchField" v-model="query" autofocus prepend-inner-icon="mdi-magnify"
        :label="t('搜索消息端')" density="compact" variant="outlined" hide-details class="ma-3" />
      <PickerSections :groups="sections" :query="query" :initial-key="selectedGroup"
        :navigation-label="t('用途')" :results-label="t('消息端')">
        <template #default="{ group }">
          <v-list-item v-for="item in group.choices" :key="item.type" :title="t(item.title)" :subtitle="t(item.note)"
            :active="item.type === selected" @click="choose(item)">
            <template #prepend>
              <MessageEndpointIcon :endpoint="item.brand || item.type" :fallback="item.icon" :size="28" class="me-3" />
            </template>
          </v-list-item>
        </template>
        <template #empty>
          <p class="text-body-2 text-medium-emphasis">{{ loading ? t('正在读取消息端…') : t('没有匹配的消息端') }}</p>
        </template>
      </PickerSections>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.endpoint-picker-dialog { height: 100%; display: flex; flex-direction: column; }
.endpoint-picker-dialog .v-text-field { flex: 0 0 auto; }
</style>

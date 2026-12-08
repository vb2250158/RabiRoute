<script setup lang="ts">
import { computed } from "vue";
import type { FlowNode } from "./workbenchEditor";

type Source = { producerNodeId?: string; artifactKey?: string; ref?: { root: string; path: string } };
type ItemList = { source: Source; keyField: string; valueField?: string; concurrency?: number; onFailure?: "continue" | "stop" };
const props = defineProps<{ modelValue?: ItemList; nodes: FlowNode[]; nodeId: string }>();
const emit = defineEmits<{ "update:modelValue": [value?: ItemList] }>();
const producers = computed(() => props.nodes.filter(node => node.id !== props.nodeId && (node.config.textOutput || node.requirements?.length))
  .map(node => ({ title: node.title || node.id, value: node.id })));
const selectedProducer = computed(() => props.nodes.find(node => node.id === props.modelValue?.source.producerNodeId));
function enable(enabled: boolean) {
  emit("update:modelValue", enabled ? { source: { ref: { root: "canvas", path: "" } }, keyField: "id" } : undefined);
}
function change(values: Partial<ItemList>) {
  if (props.modelValue) emit("update:modelValue", { ...props.modelValue, ...values });
}
</script>

<template>
  <section class="list-settings">
    <label><input type="checkbox" :checked="!!modelValue" @change="enable(($event.target as HTMLInputElement).checked)" /> 按清单执行</label>
    <template v-if="modelValue">
      <v-radio-group label="清单来源" :model-value="modelValue.source.ref ? 'file' : 'producer'" hide-details inline
        @update:model-value="kind => change({ source: kind === 'file' ? { ref: {root: 'canvas', path: ''} } : {} })">
        <v-radio label="绑定文件" value="file" /><v-radio label="上游输出" value="producer" />
      </v-radio-group>
      <template v-if="modelValue.source.ref">
        <v-combobox label="目录绑定" :items="['canvas', 'materials', 'output', 'runtime']" :model-value="modelValue.source.ref.root" hide-details
          @update:model-value="root => change({ source: { ref: { root: root ?? '', path: modelValue!.source.ref!.path } } })" />
        <v-text-field label="JSON 相对路径" :model-value="modelValue.source.ref.path" hide-details
          @update:model-value="path => change({ source: { ref: { root: modelValue!.source.ref!.root, path } } })" />
      </template>
      <template v-else>
        <v-autocomplete label="上游节点" :items="producers" :model-value="modelValue.source.producerNodeId" hide-details
          @update:model-value="producerNodeId => change({ source: { producerNodeId } })" />
        <v-autocomplete v-if="selectedProducer?.requirements?.length" label="产物文件（留空读取输出文本）" clearable hide-details
          :items="selectedProducer.requirements.map(row => row.key)" :model-value="modelValue.source.artifactKey"
          @update:model-value="artifactKey => change({ source: { ...modelValue!.source, artifactKey: artifactKey ?? undefined } })" />
      </template>
      <v-text-field label="唯一键字段" :model-value="modelValue.keyField" hide-details @update:model-value="keyField => change({ keyField })" />
      <v-text-field label="注入字段（留空使用整项）" :model-value="modelValue.valueField" hide-details @update:model-value="valueField => change({ valueField: valueField || undefined })" />
      <v-text-field label="并发上限" type="number" min="1" :model-value="modelValue.concurrency ?? 1" hide-details @update:model-value="value => change({ concurrency: Number(value) })" />
      <v-radio-group label="有一项失败时" :model-value="modelValue.onFailure ?? 'continue'" hide-details inline
        @update:model-value="value => change({ onFailure: value === 'stop' ? 'stop' : 'continue' })">
        <v-radio label="继续其余项" value="continue" /><v-radio label="停止派发" value="stop" />
      </v-radio-group>
      <small v-pre>在提示词或参数中使用 ${listValue}。整项 JSON 用 ${listItem}，唯一键用 ${listKey}。</small>
    </template>
  </section>
</template>

<style scoped>
.list-settings { display:grid; gap:.65rem; min-width:0; margin-block:.65rem; }
.list-settings small { color:var(--rr-muted); }
</style>

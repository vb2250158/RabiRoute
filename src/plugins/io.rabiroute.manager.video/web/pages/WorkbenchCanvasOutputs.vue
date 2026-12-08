<script setup lang="ts">
import { computed, ref } from "vue";
import type { FlowNode } from "./workbenchEditor";
import { canvasOutputSources, validatedCanvasOutputs, type CanvasOutput } from "./workbenchCanvasOutputs";

const props = defineProps<{
  outputs: readonly CanvasOutput[];
  nodes: readonly FlowNode[];
  save: (outputs: CanvasOutput[]) => Promise<unknown>;
}>();
const emit = defineEmits<{ close: [] }>();
let nextRowId = 0;
const rows = ref(props.outputs.map(output => ({ id: nextRowId++, output: { ...output } })));
const suggestions = computed(() => canvasOutputSources(props.nodes));
const error = ref("");
const saving = ref(false);
const dirty = computed(() => JSON.stringify(rows.value.map(row => row.output)) !== JSON.stringify(props.outputs));

function pickSource(output: CanvasOutput, value: string | null) {
  const source = suggestions.value.find(item => item.value === value);
  output.nodeId = source?.nodeId ?? "";
  output.artifactKey = source?.artifactKey ?? "";
}

async function save() {
  if (saving.value || !dirty.value) return;
  error.value = "";
  saving.value = true;
  try {
    await props.save(validatedCanvasOutputs(rows.value.map(row => row.output), props.nodes));
    emit("close");
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : "产物配置保存失败。";
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <v-dialog :model-value="true" max-width="720" scrollable :persistent="dirty || saving"
    aria-label="画布对外产物" @update:model-value="open => { if (!open) emit('close'); }">
    <v-card>
      <v-card-title>画布对外产物</v-card-title>
      <v-card-text>
        <p class="output-hint">选择要交付的节点文件。Agent 可用执行 ID 查询本次产物。</p>
        <v-alert v-if="error" type="error" variant="tonal" class="mb-4">{{ error }}</v-alert>
        <p v-if="!suggestions.length" class="output-hint">在节点的「输入材料 · 产物」里添加文件产物，即可在这里选择。</p>
        <div v-for="(row, index) in rows" :key="row.id" class="output-row">
          <v-autocomplete :model-value="row.output.nodeId ? JSON.stringify([row.output.nodeId, row.output.artifactKey]) : null"
            :items="suggestions" item-title="title" item-value="value" :label="`第 ${index + 1} 项来源文件`"
            :custom-filter="(title, query, item) => `${title} ${item?.raw.path || ''}`.toLowerCase().includes(query.toLowerCase())"
            variant="outlined" density="compact" hide-details :disabled="saving" @update:model-value="value => pickSource(row.output, value)">
            <template #item="{ props: itemProps, item }"><v-list-item v-bind="itemProps" :subtitle="item.raw.path" /></template>
          </v-autocomplete>
          <v-text-field v-model="row.output.key" label="产物标识" maxlength="100" variant="outlined" density="compact" hide-details :disabled="saving" />
          <v-text-field v-model="row.output.label" label="显示名称（可选）" maxlength="200" variant="outlined" density="compact" hide-details :disabled="saving" />
          <v-btn icon="mdi-delete-outline" size="small" variant="text" :aria-label="`移除第 ${index + 1} 项产物`" :disabled="saving" @click="rows.splice(index, 1)" />
        </div>
        <v-btn class="output-add" prepend-icon="mdi-plus" variant="tonal" size="small" :disabled="!suggestions.length || saving"
          @click="rows.push({ id: nextRowId++, output: { key: '', nodeId: '', artifactKey: '' } })">添加产物</v-btn>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn variant="text" :disabled="saving" @click="emit('close')">取消</v-btn>
        <v-btn variant="flat" color="primary" :disabled="!dirty" :loading="saving" @click="save">保存</v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<style scoped>
.output-hint { color: var(--rr-muted); margin-bottom: 12px; }
.output-row { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1fr) auto; gap: 8px; align-items: center; margin-top: 12px; }
.output-add { margin-top: 12px; }
@media (max-width: 650px) {
  .output-row { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; }
  .output-row > :first-child { grid-column: 1 / -1; }
}
</style>

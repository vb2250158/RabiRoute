<script setup lang="ts">
import { computed, ref } from 'vue';

type Condition = { step: string; path: string; equals: unknown };
type Step = { id: string; kind: string; label?: string; action?: string; resource?: string; image?: string;
  milliseconds?: number; parameters?: Record<string, unknown>; when?: Condition; text?: string };
type Program = { steps: Step[]; completeWhen: Condition };
const props = defineProps<{ modelValue: string; english: boolean; attachments: string[] }>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();
const message = (zh: string, en: string) => props.english ? en : zh;
const error = ref('');
const parsed = computed<Program | undefined>(() => {
  try {
    const value = JSON.parse(props.modelValue);
    if (!Array.isArray(value?.steps) || !value.steps.every((step: unknown) => step && typeof step === 'object'
      && 'id' in step && typeof step.id === 'string' && 'kind' in step && typeof step.kind === 'string')) return;
    const completion = value.completeWhen;
    if (completion && typeof completion.step === 'string' && typeof completion.path === 'string' && Object.hasOwn(completion, 'equals')) return value;
  }
  catch { return undefined; }
});
const eventValue = (event: Event) => (event.target as HTMLInputElement | HTMLTextAreaElement | null)?.value ?? '';
const state = computed<Program>(() => parsed.value ?? { steps: [], completeWhen: { step: '', path: '/state', equals: 'matched' } });
const kinds = computed(() => [{ title: message('设备指令', 'Device action'), value: 'device' }, { title: message('等待', 'Wait'), value: 'wait' },
  { title: 'OCR', value: 'ocr' }, { title: message('模板匹配', 'Template match'), value: 'template' }, { title: message('运行脚本', 'Run script'), value: 'script' }]);
const update = (value: Program) => { error.value = ''; emit('update:modelValue', JSON.stringify(value, null, 2)); };
function patch(index: number, values: Partial<Step>) {
  update({ ...state.value, steps: state.value.steps.map((step, position) => index === position ? { ...step, ...values } : step) });
}
function replaceKind(index: number, kind: string) {
  const old = state.value.steps[index];
  const common = { id: old.id, label: old.label, when: old.when };
  const options = kind === 'wait' ? { milliseconds: 200 } : kind === 'device' ? { action: 'screen.capture', parameters: {} }
    : kind === 'script' ? { resource: '' } : kind === 'template' ? { image: '', resource: '' } : { image: '' };
  update({ ...state.value, steps: state.value.steps.map((step, position) => position === index ? { ...common, kind, ...options } : step) });
}
function add() {
  let number = 1;
  const ids = new Set(state.value.steps.map(step => step.id));
  while (ids.has(`step_${number}`)) number++;
  const id = `step_${number}`;
  update({ ...state.value, steps: [...state.value.steps, { id, kind: 'device', action: 'screen.capture', parameters: {} }],
    completeWhen: state.value.completeWhen.step ? state.value.completeWhen : { step: id, path: '/mimeType', equals: 'image/png' } });
}
function remove(index: number) { update({ ...state.value, steps: state.value.steps.filter((_step, position) => position !== index) }); }
function move(index: number, offset: number) {
  const steps = [...state.value.steps];
  const item = steps.splice(index, 1)[0];
  steps.splice(index + offset, 0, item);
  update({ ...state.value, steps });
}
function patchJson(index: number, field: 'parameters' | 'when', value: string) {
  try { patch(index, { [field]: value.trim() ? JSON.parse(value) : undefined }); }
  catch { error.value = message('JSON 格式有误', 'Invalid JSON'); }
}
function patchCompletion(field: keyof Condition, value: string) {
  try { update({ ...state.value, completeWhen: { ...state.value.completeWhen, [field]: field === 'equals' ? JSON.parse(value) : value } }); }
  catch { error.value = message('完成条件的值须为 JSON，例如 "matched" 或 true。', 'Use a JSON value, such as "matched" or true.'); }
}
</script>

<template>
  <section class="step-editor" :aria-label="message('操控步骤', 'Control steps')">
    <div class="d-flex align-center ga-2">
      <strong>{{ message('操控步骤', 'Control steps') }}</strong><v-spacer />
      <v-btn variant="tonal" prepend-icon="mdi-plus" size="small" :disabled="state.steps.length >= 32" @click="add">{{ message('添加步骤', 'Add step') }}</v-btn>
    </div>
    <v-alert v-if="error || (modelValue.trim() && !parsed)" type="warning" variant="tonal" density="compact">
      {{ error || message('请先修正下方的 JSON。', 'Correct the JSON below first.') }}
    </v-alert>
    <div v-for="(step, index) in state.steps" :key="`${step.id}:${index}`" class="step-editor-row">
      <div class="d-flex align-center ga-1">
        <strong>{{ index + 1 }}. {{ step.label || step.id }}</strong><v-spacer />
        <v-btn icon="mdi-chevron-up" variant="text" size="small" :aria-label="message('向上移动', 'Move up')" :disabled="index === 0" @click="move(index, -1)" />
        <v-btn icon="mdi-chevron-down" variant="text" size="small" :aria-label="message('向下移动', 'Move down')" :disabled="index === state.steps.length - 1" @click="move(index, 1)" />
        <v-btn icon="mdi-close" variant="text" size="small" :aria-label="message('移除步骤', 'Remove step')" @click="remove(index)" />
      </div>
      <div class="step-fields">
        <v-autocomplete :model-value="step.kind" :items="kinds" :label="message('类型', 'Type')" density="compact" hide-details
          @update:model-value="value => replaceKind(index, value)" />
        <v-text-field :model-value="step.label" :label="message('步骤说明', 'Step description')" density="compact" hide-details
          @update:model-value="value => patch(index, { label: value || undefined })" />
        <v-text-field v-if="step.kind === 'device'" :model-value="step.action" :label="message('设备指令名', 'Device action')" density="compact" hide-details
          @update:model-value="value => patch(index, { action: value })" />
        <v-text-field v-if="step.kind === 'wait'" :model-value="step.milliseconds" type="number" :label="message('毫秒', 'Milliseconds')" density="compact" hide-details
          @update:model-value="value => patch(index, { milliseconds: Number(value) })" />
        <v-combobox v-if="step.kind === 'script' || step.kind === 'template'" :model-value="step.resource" :items="attachments" :label="message('附件名称', 'Attachment name')" density="compact" hide-details
          @update:model-value="value => patch(index, { resource: String(value ?? '') })" />
        <v-autocomplete v-if="step.kind === 'ocr' || step.kind === 'template'" :model-value="step.image" :items="state.steps.slice(0,index).map(item => item.id)"
          :label="message('截图步骤', 'Screenshot step')" density="compact" hide-details @update:model-value="value => patch(index, { image: value })" />
        <v-text-field v-if="step.kind === 'ocr'" :model-value="step.text" :label="message('查找文字', 'Find text')" density="compact" hide-details
          @update:model-value="value => patch(index, { text: value || undefined })" />
      </div>
      <details class="mt-1">
        <summary>{{ message('参数和执行条件', 'Arguments and condition') }}</summary>
        <v-textarea v-if="step.kind === 'device' || step.kind === 'script'" :model-value="JSON.stringify(step.parameters ?? {}, null, 2)"
          :label="message('参数 JSON', 'Arguments JSON')" rows="3" spellcheck="false" @change="(event: Event) => patchJson(index, 'parameters', eventValue(event))" />
        <v-textarea :model-value="step.when ? JSON.stringify(step.when, null, 2) : ''" :label="message('仅在条件匹配时执行', 'Run only if the condition matches')"
          placeholder='{"step":"observe","path":"/state","equals":"matched"}' rows="2" spellcheck="false" @change="(event: Event) => patchJson(index, 'when', eventValue(event))" />
      </details>
    </div>
    <div v-if="state.steps.length" class="step-fields">
      <v-autocomplete :model-value="state.completeWhen.step" :items="state.steps.map(step => step.id)" :label="message('完成判定步骤', 'Completion step')"
        density="compact" hide-details @update:model-value="value => patchCompletion('step', value)" />
      <v-text-field :model-value="state.completeWhen.path" :label="message('结果字段', 'Result path')" density="compact" hide-details
        @update:model-value="value => patchCompletion('path', value)" />
      <v-text-field :model-value="JSON.stringify(state.completeWhen.equals)" :label="message('匹配值 JSON', 'Expected JSON value')" density="compact" hide-details
        @change="(event: Event) => patchCompletion('equals', eventValue(event))" />
    </div>
    <details>
      <summary>{{ message('查看或编辑 JSON', 'View or edit JSON') }}</summary>
      <p class="text-caption mt-2">{{ message('在顶层添加 parameters 声明运行参数。步骤的参数值可用 {"$param":"name"} 引用。',
        'Declare run parameters in the top-level parameters array. Reference them in step arguments with {"$param":"name"}.') }}</p>
      <v-textarea :model-value="modelValue" :label="message('可执行步骤 JSON', 'Executable steps JSON')" rows="8" spellcheck="false"
        @update:model-value="emit('update:modelValue', $event)" />
    </details>
  </section>
</template>

<style scoped>
.step-editor { display: grid; gap: 10px; margin-block-end: 14px; }
.step-editor-row { padding: 8px 12px; border: 1px solid var(--rr-border-soft); border-radius: 7px; }
.step-fields { display: grid; gap: 8px; grid-template-columns: repeat(auto-fit, minmax(min(11rem, 100%), 1fr)); }
</style>

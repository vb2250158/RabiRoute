<script setup lang="ts">
import { ref } from 'vue';
import type { WorkflowRules } from './workflowParameters';
import { mediaRule } from './workflowParameters';
const props = defineProps<{rules: WorkflowRules; modelValue: Record<string, unknown>;
  uploadMedia?: (kind: string, file: File) => Promise<{assetId: string}>}>();
const emit = defineEmits<{'update:modelValue':[Record<string, unknown>]}>();
const pending = ref('');
const files = ref<Record<string, File>>({});
const failure = ref('');
function update(key:string, value:unknown) {
  const next = {...props.modelValue};
  if (value === '' || value == null) delete next[key]; else next[key] = value;
  emit('update:modelValue', next);
}
async function upload(key: string, kind: string, selection: File | File[] | null) {
  const file = Array.isArray(selection) ? selection[0] : selection;
  if (pending.value || !props.uploadMedia) return;
  if (!file) { delete files.value[key]; update(key, undefined); return; }
  pending.value = key;
  failure.value = '';
  try {
    const asset = await props.uploadMedia(kind, file);
    files.value[key] = file;
    update(key, asset);
  } catch (error) {
    failure.value = error instanceof Error ? error.message : '素材上传失败。';
  } finally { pending.value = ''; }
}
</script>
<template>
  <fieldset><legend>工作流参数</legend>
    <template v-for="(rule,key) in rules" :key="key">
      <v-switch v-if="rule.type==='boolean'" :label="key" :model-value="modelValue[key] === true" @update:model-value="update(key,$event)" />
      <v-autocomplete v-else-if="rule.options?.length" :label="key + (rule.required ? ' *' : '')" :items="rule.options.map(option=>option.label)" :model-value="modelValue[key] == null ? null : String(modelValue[key])" @update:model-value="update(key,$event)" />
      <v-textarea v-else-if="rule.type==='prompt'" :label="key + (rule.required ? ' *' : '')" :maxlength="rule.max_length" :model-value="String(modelValue[key] ?? '')" rows="2" auto-grow @update:model-value="update(key,$event)" />
      <template v-else-if="mediaRule(rule) && uploadMedia">
        <v-file-input :label="key + (rule.required ? ' *' : '')" :accept="rule.type === 'image' ? 'image/png,image/jpeg,image/webp' : rule.type === 'video' ? 'video/mp4' : '.wav,audio/wav'"
          :model-value="files[key]" :loading="pending === key" :disabled="!!pending"
          @update:model-value="upload(key, rule.type, $event)" />
        <v-text-field :label="key + ' 素材网址'" type="url" :disabled="!!pending" :maxlength="8192"
          :model-value="typeof modelValue[key] === 'string' ? modelValue[key] : ''"
          :placeholder="modelValue[key] && typeof modelValue[key] === 'object' ? '已上传素材' : 'https://…'"
          @update:model-value="delete files[key]; update(key, $event)" />
      </template>
      <v-text-field v-else :label="key + (rule.required ? ' *' : '')" :type="mediaRule(rule) ? 'url' : ['integer','float','number'].includes(rule.type) ? 'number' : 'text'" :min="rule.min" :max="rule.max" :step="rule.type==='integer' ? 1 : 'any'" :maxlength="mediaRule(rule) ? 8192 : rule.max_length" :model-value="modelValue[key]" @update:model-value="update(key,$event)" />
    </template>
    <p v-if="failure" role="alert">{{ failure }}</p>
  </fieldset>
</template>

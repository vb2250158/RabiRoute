<script setup lang="ts">
import type { WorkflowRules } from './workflowParameters';
import { mediaRule } from './workflowParameters';
const props = defineProps<{rules: WorkflowRules; modelValue: Record<string, unknown>}>();
const emit = defineEmits<{'update:modelValue':[Record<string, unknown>]}>();
function update(key:string, value:unknown) {
  const next = {...props.modelValue};
  if (value === '' || value == null) delete next[key]; else next[key] = value;
  emit('update:modelValue', next);
}
</script>
<template>
  <fieldset><legend>工作流参数</legend>
    <template v-for="(rule,key) in rules" :key="key">
      <v-switch v-if="rule.type==='boolean'" :label="key" :model-value="modelValue[key] === true" @update:model-value="update(key,$event)" />
      <v-autocomplete v-else-if="rule.options?.length" :label="key + (rule.required ? ' *' : '')" :items="rule.options.map(option=>option.label)" :model-value="modelValue[key] == null ? null : String(modelValue[key])" @update:model-value="update(key,$event)" />
      <v-textarea v-else-if="rule.type==='prompt'" :label="key + (rule.required ? ' *' : '')" :maxlength="rule.max_length" :model-value="String(modelValue[key] ?? '')" rows="2" auto-grow @update:model-value="update(key,$event)" />
      <v-text-field v-else :label="key + (rule.required ? ' *' : '')" :type="mediaRule(rule) ? 'url' : ['integer','float','number'].includes(rule.type) ? 'number' : 'text'" :min="rule.min" :max="rule.max" :step="rule.type==='integer' ? 1 : 'any'" :maxlength="mediaRule(rule) ? 8192 : rule.max_length" :hint="mediaRule(rule) ? '填写服务可访问的媒体网址（最多 8192 字符，不含账号密码） · '+(rule.accept_types || []).join('、') : undefined" persistent-hint :model-value="modelValue[key]" @update:model-value="update(key,$event)" />
    </template>
  </fieldset>
</template>

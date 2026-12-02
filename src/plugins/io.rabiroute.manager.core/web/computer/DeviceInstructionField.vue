<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from '../../../../../ribiwebgui/src/i18n/index';
import type { InstructionShape } from './deviceInstructionCatalog';
import { instructionConstraints, instructionType } from './deviceInstructionReference';

const props = defineProps<{ name: string; shape: InstructionShape; presence?: string; description?: string }>();
const { t } = useI18n();
const spec = computed(() => instructionConstraints(props.shape));
const nested = computed(() => {
  const shape = props.shape.items ?? props.shape;
  return (shape.anyOf ?? shape.oneOf ?? [shape]).filter(variant => variant.properties || variant.items || variant.description);
});
</script>

<template>
  <div class="instruction-field">
    <div class="field-identity">
      <code>{{ name }}</code>
      <span class="field-type">{{ instructionType(shape) }}</span>
      <span v-if="presence" class="field-presence" :class="{ required: presence === '必填' }">{{ t(presence) }}</span>
    </div>
    <p v-if="description || shape.description">{{ t(description || shape.description || '') }}</p>
    <p v-if="spec.values.length || spec.defaultValue !== undefined || spec.min !== undefined || spec.max !== undefined" class="field-constraints">
      <span v-if="spec.values.length">{{ t('可用值') }} <code>{{ spec.values.map(value => JSON.stringify(value)).join(' · ') }}</code></span>
      <span v-if="spec.defaultValue !== undefined">{{ t('默认值') }} <code>{{ JSON.stringify(spec.defaultValue) }}</code></span>
      <span v-if="spec.min !== undefined || spec.max !== undefined">
        {{ t(shape.type === 'array' ? '元素数量' : shape.type === 'string' ? '长度' : '范围') }}
        <code>{{ spec.min ?? '—' }} – {{ spec.max ?? '—' }}</code>
      </span>
    </p>
    <details v-if="nested.some(option => option.properties || option.items)" class="field-nested">
      <summary>{{ t(shape.items ? '查看数组成员' : '查看内部字段') }}</summary>
      <div v-for="(option, index) in nested" :key="index" class="field-variant">
        <p v-if="nested.length > 1" class="field-type">{{ option.properties?.type?.const ?? option.properties?.scope?.const ?? instructionType(option) }}</p>
        <DeviceInstructionField v-for="(child, key) in option.properties" :key="key" :name="String(key)" :shape="child"
          :presence="option.required?.includes(String(key)) ? '必填' : '选填'" />
        <DeviceInstructionField v-if="option.items" name="[]" :shape="option.items" />
        <DeviceInstructionField v-else-if="!option.properties" :name="String(index + 1)" :shape="option" />
      </div>
    </details>
  </div>
</template>

<style scoped>
.instruction-field { padding-block: 10px; min-width: 0; overflow-wrap: anywhere; }
.instruction-field + .instruction-field { border-top: 1px solid var(--rr-divider); }
.field-identity, .field-constraints { display: flex; align-items: baseline; gap: 4px 10px; flex-wrap: wrap; }
.field-identity > code { font-weight: 600; font-size: .9rem; }
.field-type, .field-presence, .field-constraints { color: var(--rr-text-muted, var(--rr-text)); font-size: .76rem; }
.field-presence.required { color: rgb(var(--v-theme-primary)); font-weight: 600; }
p { margin-top: 4px; font-size: .82rem; line-height: 1.5; }
.field-nested { margin-top: 5px; }
.field-nested summary { cursor: pointer; font-size: .82rem; }
.field-variant { border-inline-start: 1px solid var(--rr-divider); margin-inline-start: 4px; padding-inline-start: 12px; }
</style>
